// What an entry is about, so that later ones about the same can be connected to it.

import { isStopped, memoryPrompt, warn } from '../models.ts'
import type { PolicyAsk, Log } from '../models.ts'
import { onlyKnown } from '../options.ts'
import { foldCase, isBlank, trim } from '../text/search-terms.ts'
import { noAnnotation } from './contracts.ts'
import type { Annotate, Annotation } from './contracts.ts'

export interface AskAnnotationOptions {
  /** Runs on every write, so a small fast model will do, without reasoning. It has to know every language that you store. */
  ask: PolicyAsk
  /** Requested model. Defaults to the client's choice. */
  model?: string
  /** Most subjects to take from a reply. 0 or less takes none. Defaults to 4. */
  maxSubjects?: number
  /** Let the model make an entry authoritative, which then never fades. Defaults to false. */
  suggestGrade?: boolean
  /** Defaults to a process warning. */
  log?: Log
}

// neither names a language nor has examples in one, or subjects would come in that one and not match those of the others
const system = `You label a fact with the entities or topics it is about, so that later facts about the same thing
can be connected.

Reply with ONLY a JSON object: {"subjects":["..."]}

Rules:
- REUSE an existing subject whenever the fact concerns the same thing. Copy it EXACTLY. Inventing a
  new name for something already listed is the main way this fails: two facts connect only when
  their subjects are identical.
- Only invent a subject when the fact is about something not already listed.
- Each subject is a SHORT, STABLE handle for one entity or topic — the same handle you would produce
  again for any other fact about that same thing. Prefer the enduring thing over the passing detail:
  a fact about a person's job is about the PERSON, not the job; a fact about where two people met is
  about the PEOPLE, not the place.
- Write each subject in the SAME LANGUAGE as the fact. Never translate.
- Resolve pronouns using the earlier facts when they are given.
- Return an empty list if the fact is about nothing worth connecting.`

const gradeInstruction = `
Also judge whether the fact is an EXACT, durable fact that should always be available verbatim —
a definition, an identifier, a rule, a stable preference — as opposed to an ordinary observation
that may fade. Add one more field to the JSON object: {"subjects":["..."],"grade":"authoritative"}
Use the value "authoritative" for such a fact, and omit the field entirely otherwise. Be sparing:
an authoritative fact is kept and returned in full for the rest of the memory's life.`

const unanswered: Annotation = { subjects: [], answered: false }

/** Ask a model for the subjects of every entry. An entry is stored without them if it fails. */
export function askAnnotation(options: AskAnnotationOptions): Annotate {
  onlyKnown('askAnnotation', options, ['ask', 'model', 'maxSubjects', 'suggestGrade', 'log'] satisfies (keyof AskAnnotationOptions)[])
  const { ask, model, maxSubjects = 4, suggestGrade = false, log = warn } = options

  // Only what the model said for certain counts: a subject guessed from a broken reply would link two entries for good
  const read = (reply: string): Annotation => {
    const answer = jsonIn(reply)
    if (!answer) {
      log({ level: 'info', message: 'annotation reply held no JSON object; storing without subjects' })
      return unanswered
    }
    const listed = answer.subjects
    if (!Array.isArray(listed)) return unanswered
    const said = listed.filter((one) => typeof one === 'string')
    // only a list that is empty says that it is about nothing
    if (listed.length > 0 && said.length === 0) return unanswered
    const subjects = new Map<string, string>()
    for (const one of said) {
      if (subjects.size >= maxSubjects) break
      const subject = trim(checked(one)), key = foldCase(subject)
      if (subject !== '' && !subjects.has(key)) subjects.set(key, subject)
    }
    const isAuthoritative = suggestGrade && typeof answer.grade === 'string' && checked(answer.grade).toLowerCase() === 'authoritative'
    if (subjects.size === 0 && !isAuthoritative) return noAnnotation
    return { subjects: [...subjects.values()], ...(isAuthoritative && { grade: 'authoritative' }) }
  }

  return async ({ write, recent, known }, cancel) => {
    // what there is to choose from comes before what is to be labelled
    const parts = [
      known.length > 0 && `Existing subjects — reuse one of these when it fits, copied exactly:\n${known.map((subject) => `- ${subject}`).join('\n')}`,
      recent.length > 0 && `Earlier facts, oldest last:\n${recent.map((fact) => `- ${fact}`).join('\n')}`,
      `Fact:\n${write.content}`,
    ]
    try {
      cancel?.signal?.throwIfAborted()
      const reply = await ask(memoryPrompt(suggestGrade ? system + gradeInstruction : system, parts.filter((part) => part !== false).join('\n\n'), model), cancel)
      if (typeof reply !== 'string') {
        log({ level: 'info', message: `annotation returned ${reply.failure}; storing without subjects` })
        return unanswered
      }
      if (!isBlank(reply)) return read(reply)
      log({ level: 'info', message: 'annotation returned nothing; storing without subjects' })
      return unanswered
    } catch (error) {
      // the model's own timeout is a failure like any other
      if (isStopped(cancel) && error === cancel?.signal?.reason) throw error
      log({ level: 'info', message: 'annotation failed; storing without subjects', error })
      return unanswered
    }
  }
}

function checked(text: string): string {
  if (!text.isWellFormed()) throw new Error('the reply holds half of a surrogate pair')
  return text
}

// ——— JSON in the reply of a model ———

/** The most `{` to try. A reply with more of them before its answer has none. */
const mostTried = 8
/** The most objects and arrays within one another. */
const deepest = 64

/** Where the object that starts here closes, or -1 if it never does. */
function closingOf(text: string, start: number): number {
  let depth = 0, isInString = false
  for (let i = start; i < text.length; i++) {
    const char = text[i]
    if (isInString) {
      if (char === '\\') i++
      else if (char === '"') isInString = false
    } else if (char === '"') isInString = true
    else if (char === '{') depth++
    else if (char === '}' && --depth === 0) return i
  }
  return -1
}

const pieces = /"[^"\\]*(?:\\[^][^"\\]*)*"|\/\/[^\n\r]*|\/\*[^]*?\*\/|[ \t\n\r]+|[^]/g

/** Without comments and without a comma after the last member. `undefined` for the few that are refused even so. */
function strict(json: string): string | undefined {
  const kept: string[] = []
  let last = '', comma = -1, depth = 0, isCommented = false
  for (const [piece] of json.matchAll(pieces)) {
    if (piece.startsWith('//') || piece.startsWith('/*')) {
      if (piece.startsWith('//') && /[\u2028\u2029]/.test(piece)) return undefined
      isCommented = true
      kept.push(' ')
    } else if (/^[ \t\n\r]/.test(piece)) kept.push(piece)
    else {
      if (piece === ':' && isCommented) return undefined
      if ((piece === '{' || piece === '[') && ++depth > deepest) return undefined
      if (piece === '}' || piece === ']') {
        depth--
        if (comma >= 0) kept[comma] = ''
      }
      comma = piece === ',' && !['{', '[', ',', ':'].includes(last) ? kept.length : -1
      kept.push(piece)
      last = piece
      isCommented = false
    }
  }
  return kept.join('')
}

/**
 * The first object in a reply that reads as JSON, whatever is written around it. Comments and trailing commas are let pass, since
 * asking again would cost more. An object that is cut off ends the search: a smaller one within it is not the answer.
 */
export function jsonIn(reply: string, revive?: (key: string, value: unknown, context?: { source?: string }) => unknown): Record<string, unknown> | undefined {
  for (let tried = 0, from = 0; tried < mostTried; tried++) {
    const start = reply.indexOf('{', from), end = start < 0 ? -1 : closingOf(reply, start)
    if (end < 0) return undefined
    const text = reply.slice(start, end + 1), json = text.isWellFormed() ? strict(text) : undefined
    if (json !== undefined) try { return JSON.parse(json, revive) as Record<string, unknown> } catch { /* braces in prose */ }
    from = end + 1
  }
  return undefined
}
