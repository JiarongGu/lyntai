// Tools by which a model reads an engine and writes to it. The application says whose memory it is, how an entry is graded and what is
// noted of who wrote it, and a model never does.

import { AsyncLocalStorage } from 'node:async_hooks'
import type { Tool } from '../types.ts'
import type { MemoryEngine } from './engine.ts'
import { ArgumentError } from './errors.ts'
import { changeGate, isRefusal, roundTrip, type Approver, type ChangeResult, type ChangeTarget } from './gate.ts'
import { isStopped, type Cancel } from './models.ts'
import { onlyKnown } from './options.ts'
import { isSameRef, ranOf, refKey, type MemoryItem, type MemoryRecall, type MemoryRef, type MemoryWrite, type Metadata, type UpdateCandidate } from './records.ts'
import { isBlank } from './text/search-terms.ts'

// ——— whose memory it is ———

interface ToolScope {
  taskKey: string
  scope?: string
}

const current = new AsyncLocalStorage<ToolScope>()

/** Run `work` with its tool calls on this task and scope, in place of those the tools were made with. Such as one turn of a conversation. */
export function withToolScope<T>(taskKey: string, scope: string | undefined, work: () => T): T {
  if (isBlank(taskKey)) throw new ArgumentError('`withToolScope` needs a task that isn\'t blank.')
  return current.run({ taskKey, scope }, work)
}

// ——— references as text ———

const separator = '::'
export const refText = ({ engine, id }: MemoryRef): string => `${engine}${separator}${id}`

/** The last separator counts: a name can have one in it, an ID can't. */
export function refIn(text: string | undefined): MemoryRef | undefined {
  if (text === undefined || isBlank(text)) return undefined
  const at = text.lastIndexOf(separator)
  return at <= 0 || at + separator.length >= text.length ? undefined : { engine: text.slice(0, at), id: text.slice(at + separator.length) }
}

/** The name of an engine as a tool can have it: `project/graph` becomes `project_graph`. */
export const toolPrefix = (engine: string): string =>
  engine.split('').map((char) => {
    const lower = char.toLowerCase()
    return !/^[\p{L}\p{Nd}]$/u.test(char) ? '_' : lower.length === 1 ? lower : char
  }).join('').replace(/^_+|_+$/g, '')

// ——— what a model passes ———

/** Something the model has to pass in another way. */
class Mistake extends Error {}

type Given = Readonly<Record<string, unknown>>

/** The arguments, as an object or as its JSON. `undefined` for anything else. */
function givenIn(given: unknown): Given | undefined {
  let value = given
  if (typeof given === 'string') try { value = JSON.parse(given) } catch { return undefined }
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Given : undefined
}

const fieldIn = (given: Given, name: string): unknown => (Object.hasOwn(given, name) ? given[name] : undefined)
/** An empty text is one that the model left out. */
const textIn = (given: Given, name: string): string | undefined => {
  const value = fieldIn(given, name)
  return typeof value === 'string' && value !== '' ? value : undefined
}

function wholeIn(given: Given, name: string): number | undefined {
  const value = fieldIn(given, name)
  if (value === undefined) return undefined
  if (typeof value !== 'number') throw new Mistake(`'${name}' is a whole number, and not ${JSON.stringify(value)}`)
  return Number.isInteger(value) && value >= -(2 ** 31) && value < 2 ** 31 ? value : undefined
}

const mostShown = 64
/** Enough to know it again, and no half of a character. */
const quoted = (text: string): string => (text.length <= mostShown ? text : `${text.slice(0, /[\ud800-\udbff]/.test(text[mostShown - 1]!) ? mostShown - 1 : mostShown)}...`)

const instantPattern = /^\s*(\d{4})-(\d\d?)(?:-(\d\d?))?(?:(?:T|\s)\s*(\d\d):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?)?\s*(?:Z|([+-])(\d\d?)(?::?(\d\d))?)?\s*$/i

/** An ISO 8601 date, or a date and a time. In UTC where no offset is stated. */
function instantOf(text: string): Date | undefined {
  const [, year = '0000', month = '', day = '1', hour = '00', minute = '00', second = '00', fraction = '', sign = '+', offsetHours = '0', offsetMinutes = '0'] = instantPattern.exec(text) ?? []
  const at = new Date(`${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour}:${minute}:${second}.${fraction.slice(0, 3).padEnd(3, '0')}Z`), offset = Number(offsetHours) * 60 + Number(offsetMinutes)
  // February 30 would be a day in March
  if (year === '0000' || Number.isNaN(at.getTime()) || at.getUTCDate() !== Number(day) || Number(offsetMinutes) > 59 || offset > 14 * 60) return undefined
  return new Date(at.getTime() - (sign === '-' ? -offset : offset) * 60_000)
}

/** One that can't be read is refused. Taken for none, the model would think that it was noted. */
function instantIn(given: Given, name: string): Date | undefined {
  const value = fieldIn(given, name)
  if (value === undefined || value === null) return undefined
  const at = typeof value === 'string' ? instantOf(value) : undefined
  if (at) return at
  throw new Mistake(`'${name}' is '${quoted(typeof value === 'string' ? value : JSON.stringify(value))}', not an ISO 8601 instant such as 2026-11-15T09:30:00Z; correct it or leave it out`)
}

/** Entries that the model names, each as its ref or as an object with `ref` and `revision`. */
function targetsIn(given: Given, name: string): (Omit<ChangeTarget, 'revision'> & { revision?: string })[] {
  const list = fieldIn(given, name)
  if (!Array.isArray(list)) return []
  return list.map((one: unknown) => {
    const named = givenIn(typeof one === 'string' ? undefined : one), text = named ? textIn(named, 'ref') : one
    if (text !== undefined && text !== null && typeof text !== 'string') throw new Mistake(`'${name}' lists refs, and ${JSON.stringify(one)} is none`)
    const reference = refIn(text ?? undefined)
    if (!reference) throw new Mistake(`'${text ?? '(not a string)'}' is not a ref returned by the matching recall tool`)
    return { reference, revision: named && textIn(named, 'revision') }
  })
}

const errorText = (message: string): string => JSON.stringify({ error: message })

/** Runs what a tool does. A mistake of the model is told to it, and an error of the engine or its store is for the application. */
async function answering(work: () => Promise<string>): Promise<string> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof Mistake) return errorText(error.message)
    throw error
  }
}

// ——— what a model is told ———

/** `no-approver` as `NoApprover`, as the .NET library names it. */
const titled = (name: string): string => name.replace(/(?:^|-)(.)/g, (_, first: string) => first.toUpperCase())
const timeText = (at: Date): string => at.toISOString().replace(/\.?0*Z$/, '+00:00')

/** To three digits, and a half to the even one. */
function rounded(value: number): number {
  const scaled = value * 1000, floor = Math.floor(scaled)
  return (scaled - floor === 0.5 ? floor + (floor % 2 === 0 ? 0 : 1) : Math.round(scaled)) / 1000
}

function itemTold(item: MemoryItem, show: readonly string[], cosine: number | undefined): object {
  const { reference, headline, content, grade, metadata = {}, degree, retrievability, validity, relations = [], revision, reach } = item, shown = show.filter((key) => Object.hasOwn(metadata, key))
  return {
    ref: refText(reference), headline,
    // null says that there is more to read, and leaving it out would say nothing
    content: content ?? null,
    grade: titled(grade),
    // nothing but what the application named: the rest may not be for a model to read
    ...(shown.length > 0 && { metadata: Object.fromEntries(shown.map((key) => [key, metadata[key]])) }),
    links: degree, retrievability: rounded(retrievability),
    ...(validity?.from && { validFrom: timeText(validity.from) }), ...(validity?.to && { validTo: timeText(validity.to) }), ...(validity?.supersededAt && { supersededAt: timeText(validity.supersededAt) }),
    ...(validity?.supersededBy && { supersededBy: refText(validity.supersededBy) }), endedReason: validity?.endedReason,
    ...(relations.length > 0 && { relations: relations.map(({ relation, other, assertedByThis }) => ({ relation, other: refText(other), assertedByThis })) }),
    revision, ...(reach && { reach: { steps: reach.steps, from: refText(reach.from), via: reach.kind === '' ? 'untyped' : reach.kind } }),
    ...(cosine !== undefined && { cosine: rounded(cosine) }),
  }
}

/** A recall as text for the model. `cosines` are by `refKey`. */
function recallText({ ran, items }: MemoryRecall, show: readonly string[], cosines?: ReadonlyMap<string, number>): string {
  return JSON.stringify({ ran: ranOf(...ran).map(titled).join(', ') || 'None', items: items.map((item) => itemTold(item, show, cosines?.get(refKey(item.reference)))) })
}

const text = (description: string) => ({ type: 'string', description }), integer = (description: string) => ({ type: 'integer', description })

// ——— reading ———

export interface EngineToolsOptions {
  /** The task to read, unless `withToolScope` says otherwise. */
  taskKey: string
  /** Where to look unless the model names another scope. Defaults to all of the task. */
  scope?: string
  /** What the names of the tools begin with. Defaults to the name of the engine. */
  prefix?: string
  /** Lens of the recall tool. `'lookup'` makes it change nothing. Defaults to the engine's own way. */
  recallLens?: string
  /** Lens of the expand tool. Defaults to the engine's own way. */
  expandLens?: string
  /** Add a tool that looks up without changing anything, and says how close each result is. Defaults to false. */
  lookupTool?: boolean
  /** Metadata keys to tell with each entry. Defaults to none. */
  showMetadata?: readonly string[]
}

/** The most items that a model gets for one call, whatever it asks for. */
export const mostRecalled = 50

/**
 * Tools to recall and to open entries, named `<prefix>_recall` and `<prefix>_expand`, and `<prefix>_lookup` with `lookupTool`. They
 * read one task. A mistake in the arguments is answered as JSON with an `error`; if the engine fails, the call rejects.
 */
export function engineTools(engine: MemoryEngine, options: EngineToolsOptions): Tool[] {
  onlyKnown('engineTools', options, ['taskKey', 'scope', 'prefix', 'recallLens', 'expandLens', 'lookupTool', 'showMetadata'] satisfies (keyof EngineToolsOptions)[])
  const { taskKey, scope, prefix = toolPrefix(engine.name), recallLens, expandLens, lookupTool = false, showMetadata = [] } = options, show = [...showMetadata]
  if (isBlank(taskKey)) throw new ArgumentError('`engineTools` needs a task that isn\'t blank.')
  const place = (): ToolScope => current.getStore() ?? { taskKey, scope }
  const queryIn = (given: Given) => {
    const { taskKey: task, scope: own } = place(), limit = wholeIn(given, 'limit')
    return { taskKey: task, scope: textIn(given, 'scope') ?? own, query: textIn(given, 'query'), limit: limit === undefined ? undefined : Math.min(Math.max(limit, 1), mostRecalled) }
  }
  const where = { scope: text('Optional variant to search within.'), limit: integer('Maximum items to return, at most 50.') }

  const recall: Tool = {
    name: `${prefix}_recall`,
    description: `Search remembered context in '${engine.name}'. Returns short headlines with a 'ref' for each — call ${prefix}_expand with a ref to read the full text and what it is linked to. Items marked Authoritative are exact facts and already carry their full content.`,
    parameters: { type: 'object', properties: { query: text('What to look for. Omit for the most recently used.'), ...where } },
    run: (given) => answering(async () => recallText(await engine.recall({ ...queryIn(givenIn(given) ?? {}), lens: recallLens }), show)),
  }
  const expand: Tool = {
    name: `${prefix}_expand`,
    description: `Read the full text of one item in '${engine.name}' and the headlines of what it is linked to. Pass the 'ref' from a ${prefix}_recall result.`,
    parameters: { type: 'object', required: ['ref'], properties: { ref: text('The \'ref\' of an item from the matching recall tool.'), hops: integer('How far to walk from it. Defaults to 1.') } },
    run: (given) => answering(async () => {
      const asked = givenIn(given) ?? {}, reference = refIn(textIn(asked, 'ref'))
      if (!reference) return errorText('pass the \'ref\' of an item returned by the matching recall tool')
      if (!engine.expand) return errorText('this memory cannot be expanded')
      const found = await engine.expand({ reference, hops: wholeIn(asked, 'hops') ?? 1, taskKey: place().taskKey, lens: expandLens })
      // whether it is another task's or isn't there is not for the model to know
      return found.items.length === 0 ? errorText('no such item in this task\'s memory; pass a \'ref\' returned by the matching recall tool') : recallText(found, show)
    }),
  }
  const lookup: Tool = {
    name: `${prefix}_lookup`,
    description: `Look up facts in '${engine.name}' without changing what it remembers. Each item carries 'cosine', how close its meaning is to the query (1 is identical); an empty result or only low values means nothing close is known.`,
    parameters: { type: 'object', required: ['query'], properties: { query: text('What to look up.'), ...where } },
    run: (given) => answering(async () => {
      const found = await engine.recall({ ...queryIn(givenIn(given) ?? {}), lens: 'lookup', explain: true })
      return recallText(found, show, cosinesOf(found))
    }),
  }
  return [recall, expand, ...(lookupTool ? [lookup] : [])]
}

/** What the channel by meaning says of each candidate. */
function cosinesOf({ candidates = [] }: MemoryRecall): Map<string, number> {
  return new Map(candidates.flatMap(({ reference, ranks }) => ranks.flatMap(({ source, relevance }): [string, number][] => (source === 'semantic' && relevance !== undefined ? [[refKey(reference), relevance]] : []))))
}

// ——— writing ———

export interface EngineWriteToolsOptions {
  /** The task to write to, unless `withToolScope` says otherwise. */
  taskKey: string
  /** Where to write. */
  scope: string
  /** What the names of the tools begin with. Defaults to the name of the engine. */
  prefix?: string
  /** Decide on each replacement and each end. All have to approve. Without any, nothing ends. */
  approvers?: readonly Approver[]
  /** Noted of every new entry, such as who wrote it. One that is there already keeps what it has. */
  metadata?: Metadata
  /** Longest content, headline, reason or evidence in characters. A longer one is refused. Defaults to 2,000. */
  maxContentChars?: number
  /** Most entries that one call can name in each list. Defaults to 20. */
  maxRefs?: number
  /** Defaults to false. */
  modelMayNameScope?: boolean
  /** Let a model say when a fact held. That can end an entry, or make one hold again, without anybody's approval. Defaults to false. */
  modelMayStateValidity?: boolean
  /** The clock by which an end may not lie ahead. Defaults to the system's. */
  now?: () => Date
  /** How many entries to suggest that a write may replace. Defaults to 10. 0 suggests none. */
  candidateLimit?: number
}

/**
 * Tools to remember and to end entries, named `<prefix>_remember` and `<prefix>_end`. A new entry is associative, and is stored
 * whether or not it may replace another. What the model did wrong and what the engine refuses is answered as JSON with an `error`; if
 * the store fails, the call rejects.
 */
export function engineWriteTools(engine: MemoryEngine, options: EngineWriteToolsOptions): Tool[] {
  onlyKnown('engineWriteTools', options, [
    'taskKey', 'scope', 'prefix', 'approvers', 'metadata', 'maxContentChars', 'maxRefs', 'modelMayNameScope', 'modelMayStateValidity', 'now', 'candidateLimit',
  ] satisfies (keyof EngineWriteToolsOptions)[])
  const {
    taskKey, scope, prefix = toolPrefix(engine.name), approvers = [], metadata, maxContentChars = 2000, maxRefs = 20, modelMayNameScope = false, modelMayStateValidity = false, now = () => new Date(), candidateLimit = 10,
  } = options
  if (isBlank(taskKey) || isBlank(scope)) throw new ArgumentError('`engineWriteTools` needs a task and a scope that aren\'t blank.')
  const gate = changeGate(approvers), place = (): ToolScope => current.getStore() ?? { taskKey, scope }

  /** Every text is stored as it is passed. */
  const checkLengths = (given: Given, ...names: string[]): void => {
    for (const name of names) {
      const length = textIn(given, name)?.length ?? 0
      if (length > maxContentChars) throw new Mistake(`'${name}' is ${length} characters and at most ${maxContentChars} are kept; shorten it`)
    }
  }
  /** What the engine refuses, the model is told in its words. */
  const refusing = async (work: () => Promise<string>): Promise<string> => {
    try {
      return await work()
    } catch (error) {
      if (error instanceof Mistake || !isRefusal(error)) throw error
      return errorText(error.message)
    }
  }

  const writtenText = async (write: MemoryWrite, reference: MemoryRef | undefined, change?: ChangeResult, cancel?: Cancel): Promise<string> => {
    let candidates: UpdateCandidate[] = []
    // a suggestion that fails costs the list, and not the write
    if (candidateLimit > 0) try { candidates = await engine.findUpdates?.(write, candidateLimit, cancel) ?? [] } catch (error) { if (isStopped(cancel)) throw error }
    return JSON.stringify({
      ref: reference && refText(reference), ...(change && { status: titled(change.status), message: change.message }),
      ...(candidateLimit > 0 && {
        mayUpdate: candidates.filter(({ item }) => !reference || !isSameRef(item.reference, reference)).map(({ item, byWords, byMeaning }) => ({
          ref: refText(item.reference), headline: item.headline, revision: item.revision, basis: [...(byWords ? ['Lexical'] : []), ...(byMeaning ? ['Similarity'] : [])].join(', '),
        })),
      }),
    })
  }

  const remember: Tool = {
    name: `${prefix}_remember`,
    description: `Remember one fact in '${engine.name}'. Returns its 'ref' and 'mayUpdate': the live entries this may update, each with its 'ref' and 'revision'. Writing does not replace them. To replace one, pass 'supersedes' with its ref and revision and a `
      + '\'reason\'; a person or check decides whether it applies. \'disputes\' and \'amends\' name entries you assert this disagrees with or corrects; they change nothing.',
    parameters: {
      type: 'object', required: ['content'], properties: {
        content: text('The fact, stated on its own.'), headline: text('Optional one-line form.'),
        ...(modelMayStateValidity && { validFrom: text('When it started holding, ISO 8601.'), validTo: text('When it stopped holding, ISO 8601.') }),
        supersedes: {
          type: 'array', description: 'Entries this replaces, each as its ref and the revision you read.',
          items: { type: 'object', required: ['ref', 'revision'], properties: { ref: { type: 'string' }, revision: { type: 'string' } } },
        },
        reason: text('Why it replaces them; required with supersedes.'), evidence: text('What supports it.'),
        disputes: { type: 'array', description: 'Refs of entries you say this contradicts.', items: { type: 'string' } },
        amends: { type: 'array', description: 'Refs of entries this corrects or extends in one claim.', items: { type: 'string' } },
        scope: text('Only where the host allows a model to name one.'),
      },
    },
    run: (given) => answering(async () => {
      const asked = givenIn(given)
      if (!asked) return errorText('pass a JSON object with the \'content\' to remember')
      const content = textIn(asked, 'content')
      if (content === undefined || isBlank(content)) return errorText('\'content\' is required: the claim to remember')
      checkLengths(asked, 'content', 'headline', 'reason', 'evidence')
      for (const name of ['supersedes', 'disputes', 'amends']) {
        const list = fieldIn(asked, name)
        if (Array.isArray(list) && list.length > maxRefs) return errorText(`'${name}' lists ${list.length} refs and at most ${maxRefs} are taken; name fewer`)
      }
      const { taskKey: task, scope: own } = place(), supersedes = targetsIn(asked, 'supersedes'), [disputes, amends] = ['disputes', 'amends'].map((name) => targetsIn(asked, name).map(({ reference }) => reference)) as [MemoryRef[], MemoryRef[]]
      const stated = ['validFrom', 'validTo'].find((name) => (fieldIn(asked, name) ?? null) !== null)
      if (!modelMayStateValidity && stated !== undefined) {
        return errorText(`'${stated}' is not taken here: when a fact held is the host's to state. To say an entry no longer holds, call '${prefix}_end' with its 'ref', 'revision' and a 'reason'.`)
      }
      const headline = textIn(asked, 'headline'), validFrom = instantIn(asked, 'validFrom'), validTo = instantIn(asked, 'validTo')
      const write: MemoryWrite = {
        taskKey: task, scope: (modelMayNameScope ? textIn(asked, 'scope') : undefined) ?? own ?? scope, content, ...(headline !== undefined && { headline }), grade: 'associative', ...(metadata && { metadata }),
        ...(validFrom && { validFrom }), ...(validTo && { validTo }), ...(disputes.length > 0 && { disputes }), ...(amends.length > 0 && { amends }),
        // what the application noted of an entry stays, whoever says the same again
        keepStoredGrade: true, keepStoredMetadata: true,
      }
      return refusing(async () => {
        if (supersedes.length === 0) return writtenText(write, (await engine.remember(write)).reference)
        const reason = textIn(asked, 'reason'), evidence = textIn(asked, 'evidence')
        if (reason === undefined || isBlank(reason)) return errorText('\'reason\' is required with \'supersedes\': say why it replaces them')
        const targets = supersedes.flatMap(({ reference, revision }): ChangeTarget[] => (revision === undefined || isBlank(revision) ? [] : [{ reference, revision }]))
        if (targets.length < supersedes.length) return errorText('each \'supersedes\' entry needs its \'ref\' and the \'revision\' you read in the recall')
        const change = await gate.supersede(engine, { write, targets, reason, evidence })
        return writtenText(write, change.successor, change)
      })
    }),
  }

  const end: Tool = {
    name: `${prefix}_end`,
    description: `Propose that an item in '${engine.name}' is no longer true. It is applied only if an approver approves, and only if it is still at the 'revision' you read; otherwise you are told why. Give the 'ref' and 'revision' from the recall, and a 'reason'.`,
    parameters: {
      type: 'object', required: ['ref', 'revision', 'reason'], properties: {
        ref: text('The \'ref\' of the item, from a recall.'), revision: text('The \'revision\' of the item as you read it.'), reason: text('Why it is no longer true.'),
        by: text('Optional ref of the item that replaced it.'), at: text('Optional ISO 8601 instant it stopped holding, not after now.'), evidence: text('What supports ending it.'),
      },
    },
    run: (given) => answering(async () => {
      const asked = givenIn(given)
      if (!asked) return errorText('pass a JSON object with \'ref\', \'revision\' and \'reason\'')
      checkLengths(asked, 'reason', 'evidence')
      const entry = refIn(textIn(asked, 'ref')), byText = textIn(asked, 'by'), by = refIn(byText)
      if (!entry) return errorText('pass the \'ref\' of an item returned by the matching recall tool')
      if (byText !== undefined && !by) return errorText(`'${byText}' is not a ref returned by the matching recall tool`)
      const at = instantIn(asked, 'at'), today = now()
      if (at && at > today) return errorText(`'at' is ${roundTrip(at)}, after now (${roundTrip(today)}): say when it stopped holding, which has happened. Leave 'at' out for now.`)
      return refusing(async () => {
        const { status, message, revisions = [] } = await gate.end(engine, { taskKey: place().taskKey, entry, revision: textIn(asked, 'revision') ?? '', reason: textIn(asked, 'reason') ?? '', evidence: textIn(asked, 'evidence'), by, at })
        return JSON.stringify({ status: titled(status), message, ...(revisions.length > 0 && { currentRevisions: Object.fromEntries(revisions.map(({ reference, revision }) => [refText(reference), revision])) }) })
      })
    }),
  }
  return [remember, end]
}
