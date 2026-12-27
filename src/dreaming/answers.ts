// What a model is told of a reading, and what is made of its answers. What does not hold together is left out, and what nobody could check is no finding.

import { dayOf, whenOf } from '../entries.ts'
import type { Ask, MemoryItem } from '../types.ts'
import type { Dropped, Finding } from './index.ts'
import type { Reading } from './reading.ts'
import { checking, reviewing } from './words.ts'

type Raw = Record<string, unknown>

/** What is told of an entry: its words, whose they are and of what day; and where it took the place of another, the reason somebody gave for that. */
const lineOf = (item: MemoryItem) => ({ date: dayOf(whenOf(item)), by: item.by, kind: item.kind, story: item.story, note: item.note, reason: item.earlier?.[0]?.reason, text: item.content })

/** The records in lines of JSON; nothing where there is nothing to put together. */
export function recordsOf({ rows }: Reading): string | undefined {
  if (new Set(rows.map((r) => r.item.content)).size < 2) return undefined
  const number = new Map(rows.map((r, i) => [r.item.id, i + 1])), isMixed = new Set(rows.map((r) => r.item.scope)).size > 1
  const numbers = (ids: number[]) => ids.flatMap((id) => number.get(id) ?? []).sort((a, b) => a - b)
  return rows.map(({ item, linked, known, originals }, i) => JSON.stringify(originals
    ? { source: i + 1, dream: true, from: numbers(originals), text: item.content }
    : { source: i + 1, known, ...lineOf(item), scope: isMixed ? item.scope : undefined, linked: numbers(linked).length > 0 ? numbers(linked) : undefined })).join('\n')
}

/** A whole number as a model writes one, be it as a text; NaN for anything else, `true` and `[1]` among it, which JavaScript would make a number of. */
const numberIn = (said: unknown): number => (typeof said === 'number' || (typeof said === 'string' && /^\s*\d+\s*$/.test(said)) ? Number(said) : NaN)

/** What names a passage, in the languages that models were seen to do it in. */
const naming = /\b(?:records?|passages?|sources?)\b|记录|来源|出处/i
const reference = /\s*[(（]\s*(?:(?:records?|passages?|sources?)\b|记录|来源|出处)\s*[:：]?\s*(\d+(?:\s*(?:[,，、和]|and)\s*\d+)*)\s*[)）]/gi
/**
 * A text without the passages of that night which it names in brackets, as "(record 3)": by day the number would be that of another entry. Only what can be nothing else is taken out. A number that
 * stands there alone may be a hall or a count, and where the people themselves speak of a record or a source it may be theirs: it stays, for what is lost here nobody could find again.
 */
const withoutNumbers = (text: string, cited: number[], sources: Reading['rows']): string =>
  (sources.some((r) => naming.test(r.item.content!)) ? text : text.replace(reference, (all, numbers: string) => (numbers.split(/\D+/).every((n) => cited.includes(Number(n))) ? '' : all)))

/** Whether two findings say one thing. The words of an entry are the entry, while what is said of a tie can be said of another as well. */
export const isSame = (a: Finding, b: Finding): boolean =>
  a.what === b.what && 'text' in a && 'text' in b && a.text === b.text && (a.what === 'entry' || a.from.every((id) => b.from.includes(id)))

/** What becomes of one proposal: a finding that rests on entries that were read, or why it is none. */
function findingOf(change: unknown, rows: Reading['rows'], isFold: boolean): Finding | Dropped['why'] {
  if (change === null || typeof change !== 'object') return 'form'
  const { kind, evidence, revises, promote } = change as Raw, numbers = Array.isArray(evidence) ? evidence.map((e) => numberIn(e !== null && typeof e === 'object' ? (e as Raw).source : e)) : [NaN]
  const cited = [...new Set(numbers.map((n) => rows[n - 1]))]
  if ((kind !== 'link' && kind !== 'rule' && kind !== 'topic' && kind !== 'merge') || cited.includes(undefined)) return 'form'
  const sources = cited as Reading['rows'], parents = sources.filter((r) => r.originals), from = [...new Set(sources.flatMap((r) => r.originals ?? [r.item.id]))]
  const [text, reason] = [(change as Raw).text, (change as Raw).reason].map((said) => (typeof said === 'string' ? withoutNumbers(said, numbers, sources).trim() : '')) as [string, string]
  if (!text) return 'form'
  if (new Set(sources.map((r) => r.item.content)).size < 2) return 'evidence'
  if (kind === 'link') return isFold || sources.length !== 2 || parents.length > 0 ? 'evidence' : { what: 'link', text, from }
  // a merge says once what was said twice, so it is made of what people said; and what must not be forgotten is not folded away
  if ((kind === 'merge' && parents.length > 0) || ((kind === 'merge' || isFold) && rows.some((r) => (sources.includes(r) || from.includes(r.item.id)) && r.item.grade === 'authoritative'))) return 'evidence'
  const revised = revises === undefined || revises === null ? undefined : parents.find((r) => r === rows[numberIn(revises) - 1])
  if (revises !== undefined && revises !== null && !revised) return 'evidence'
  const builtOn = parents.filter((r) => r !== revised).map((r) => r.item.id)
  return {
    what: 'entry', form: kind, text, from, ...(reason ? { reason } : {}), ...(kind === 'rule' && promote === true ? { general: true } : {}),
    ...(builtOn.length > 0 ? { builtOn } : {}), ...(revised ? { revises: revised.item.id } : {}),
  }
}

/** What a model proposes: the findings, and what is none, each with the reason. `before` holds the texts that dreams told, which are not told again. */
export async function proposedBy(ask: Ask, prompt: Parameters<Ask>[0], { rows }: Reading, isFold: boolean, before: Set<string>): Promise<{ found: Finding[]; dropped: Dropped[] }> {
  const told = new Set([...before, ...rows.map((r) => r.item.content!)])
  return listFrom(ask, prompt, 'changes', (changes) => {
    const all = changes.map((proposal) => ({ proposal, is: findingOf(proposal, rows, isFold) })), revised = all.map(({ is }) => (typeof is === 'object' && is.what === 'entry' ? is.revises : undefined)), found: Finding[] = [], dropped: Dropped[] = []
    for (const [i, { proposal, is }] of all.entries()) {
      // of two that revise one the first stands, and nothing is built on what is revised
      const why = typeof is === 'string' ? is : (is.what === 'entry' && told.has(is.text)) || found.some((f) => isSame(f, is)) ? 'there'
        : is.what === 'entry' && ((is.revises !== undefined && revised.indexOf(is.revises) !== i) || is.builtOn?.some((id) => revised.includes(id))) ? 'evidence' : undefined
      if (why) dropped.push({ proposal, why })
      else found.push(is as Finding)
    }
    // what was read counts as read once this is accepted, so an answer of which nothing can be used is no answer
    if (found.length === 0 && dropped.some((d) => d.why === 'form')) throw new Error(`the model answered with 'changes', and none of them in the form that was asked for: ${JSON.stringify(changes).slice(0, 200)}`)
    return { found, dropped }
  })
}

/** A text by its sentences. One that goes on in a small letter has not ended, as after "6 a.m.", nor has one whose quotation closes there: a model counts it as one, and a check that counts otherwise is lost. */
const statementsOf = (text: string): string[] => text.split(/(?<=[.!?])\s+(?![\s\p{Ll}])|(?<=[。！？])(?![”’」』）])\s*|\n+/u).map((s) => s.trim()).filter(Boolean)

/**
 * Has each finding judged against the words it came from. What contradicts them, or says of one thing what they say of another, is left out, and so is what nobody judged. What says more
 * than they do is a hunch. A link may be no more than an association: it is judged along with others where there is room, and stays unless it is refused. An entry that comes back without a
 * judgement is asked about a second time, and either request is made once more where no JSON can be read from the answer: that is four at the most.
 */
export async function checked(ask: Ask, how: 'soft' | 'strict', findings: Finding[], { rows }: Reading, { characters, isFold }: { characters: number; isFold: boolean }): Promise<Finding[]> {
  const items = new Map(rows.map((r) => [r.item.id, r.item])), told = findings.map((finding) => {
    if (finding.what === 'verdict') return undefined
    const { text, from } = finding, reason = finding.what === 'entry' ? finding.reason : undefined, statements = finding.what === 'link' ? [text] : [...statementsOf(text), ...(reason ? [reason] : [])]
    const fold = isFold || (how === 'strict' && finding.what === 'entry' && finding.form === 'merge')
    return { finding, statements, sources: from.length, fold, line: { statements, hasReason: reason !== undefined, ...(finding.what === 'link' ? { link: true } : {}), sources: from.map((id) => lineOf(items.get(id)!)), fold } }
  }).filter((row) => row !== undefined)
  const [entries, links] = [told.filter((r) => r.finding.what === 'entry'), told.filter((r) => r.finding.what === 'link')], batches: (typeof told)[] = [[]], size = (row: (typeof told)[number]) => JSON.stringify(row.line).length + 12
  const room = () => characters - batches.at(-1)!.reduce((sum, row) => sum + size(row), 0)
  for (const row of entries) {
    if (batches.at(-1)!.length > 0 && size(row) > room()) batches.push([])
    batches.at(-1)!.push(row)
  }
  if (entries.length === 0) return findings
  for (const row of links) if (size(row) <= room()) batches.at(-1)!.push(row)

  const verdicts = new Map<Finding, Raw>(), isNumber = (n: unknown, { sources }: (typeof told)[number]): boolean => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= sources
  const isRefused = ({ contradicts, misattributed, wrongSpeaker }: Raw) => contradicts === true || misattributed === true || wrongSpeaker === true
  /** Whether an answer says anything of what was asked: it refuses it, or says of each statement which of its sources bear it out. */
  const isAnswer = (row: (typeof told)[number], said: Raw) => row.finding.what === 'link' || isRefused(said) || (said.contradicts === false && said.misattributed === false && (said.wrongSpeaker ?? false) === false
    && Array.isArray(said.support) && said.support.length === row.statements.length && said.support.every((s) => Array.isArray(s) && s.every((n) => isNumber(n, row))) && (!row.fold || Array.isArray(said.kept)))
  for (const batch of batches) {
    // what comes back unanswered, or as an answer to something else, is asked once more by itself: it would be lost for good, since what it came from has been read
    for (let left = batch, isAgain = false; left.length > 0; isAgain = true) {
      const asked = left, checks = await listFrom(ask, { system: checking[how](isFold), user: `[${asked.map(({ line }, i) => JSON.stringify({ id: i + 1, ...line })).join(',\n')}]` }, 'checks')
      for (const [i, row] of asked.entries()) {
        const own = checks.filter((c): c is Raw => c !== null && typeof c === 'object' && numberIn((c as Raw).id) === i + 1)
        if (own.length === 1 && isAnswer(row, own[0]!)) verdicts.set(row.finding, own[0]!)
      }
      left = isAgain ? [] : asked.filter(({ finding }) => finding.what === 'entry' && !verdicts.has(finding))
    }
  }
  return told.flatMap((row): Finding[] => {
    const { finding, sources, fold } = row, said = verdicts.get(finding)
    if (finding.what !== 'entry') return said && isRefused(said) ? [] : [finding]
    if (!said || isRefused(said) || (fold && new Set((said.kept as unknown[]).filter((n) => isNumber(n, row))).size !== sources)) return []
    return [(said.support as unknown[][]).every((s) => s.length > 0) ? finding : { ...finding, hunch: true as const }]
  })
}

/** Holds the hunches of earlier dreams that were read again against what is new: one entry of these can bear one out, or say that it was wrong. */
export async function reviewed(ask: Ask, { rows, read }: Reading, found: Finding[]): Promise<Finding[]> {
  const revised = new Set(found.map((f) => (f.what === 'entry' ? f.revises : undefined))), hunches = rows.filter((r) => r.originals && r.item.metadata?.['dream.hunch'] && !revised.has(r.item.id)).map((r) => r.item)
  const fresh = rows.filter((r) => !r.originals && read.includes(r.item.id)).map((r) => r.item)
  if (hunches.length === 0 || fresh.length === 0) return []
  const user = JSON.stringify({ targets: hunches.map((h) => ({ text: h.content, reason: h.metadata!['dream.reason'] ?? '', intuitionAt: dayOf(h.written) })), sources: fresh.map((item) => ({ original: true, ...lineOf(item) })) })
  return listFrom(ask, { system: reviewing, user }, 'reviews', (reviews) => {
    const all = reviews.map((review) => { const { target, source, outcome } = (review ?? {}) as Raw; return { hunch: hunches[numberIn(target) - 1], original: fresh[numberIn(source) - 1], outcome } }), verdicts = new Map<number, Finding>()
    if (all.length > 0 && !all.some((r) => r.hunch && r.original)) throw new Error(`the model answered with 'reviews', and none of them in the form that was asked for: ${JSON.stringify(reviews).slice(0, 200)}`)
    for (const { hunch, original, outcome } of all) if (hunch && original && !verdicts.has(hunch.id) && (outcome === 'confirmed' || outcome === 'corrected')) verdicts.set(hunch.id, { what: 'verdict', of: hunch.id, outcome, from: [original.id] })
    return [...verdicts.values()]
  })
}

/**
 * What is made of the list a model was asked for, by its name. One bracket amiss and nothing of an answer can be read, and the next one is sound as a rule: so it is asked a second time, and no
 * more. `read` throws as well where nothing in the list can be used.
 */
async function listFrom<T = unknown[]>(ask: Ask, prompt: Parameters<Ask>[0], name: string, read: (list: unknown[]) => T = (list) => list as T): Promise<T> {
  for (let isAgain = false; ; isAgain = true) {
    const reply = await ask(prompt)
    try {
      const list = objectIn(reply, name)[name]
      if (!Array.isArray(list)) throw new Error(`the model answered with '${name}' that is no list: ${reply.slice(0, 80)}`)
      return read(list)
    } catch (error) {
      if (isAgain) throw error
    }
  }
}

/** Where the object that begins here ends, by its braces outside of any text; -1 when it does not. */
function endOf(reply: string, start: number): number {
  let depth = 0, quoted = false
  for (let i = start; i < reply.length; i++) {
    const c = reply[i]
    if (quoted) { if (c === '\\') i++; else if (c === '"') quoted = false }
    else if (c === '"') quoted = true
    else if (c === '{') depth++
    else if (c === '}' && --depth === 0) return i + 1
  }
  return -1
}

/** The object in an answer that has this part. It may stand among other words, with braces of their own. */
function objectIn(reply: string, part: string): Raw {
  for (let start = reply.indexOf('{'); start >= 0; start = reply.indexOf('{', start + 1)) {
    const end = endOf(reply, start)
    if (end < 0) continue
    try {
      const answer = JSON.parse(reply.slice(start, end)) as Raw
      if (part in answer) return answer
    } catch { /* no JSON, or not from here */ }
  }
  throw new Error(`the model did not answer with a JSON object that has '${part}': ${reply.slice(0, 80)}`)
}
