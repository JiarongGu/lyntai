// What a journal keeps, as the JSON the .NET library keeps of it, and what each original was when it was read.

import { createHash } from 'node:crypto'
import { InvalidDataError } from '../core/errors.ts'
import type { Relation } from '../core/records.ts'
import { finerTimes, jsonText, setFiner, timeFrom, timeText, type JsonValue } from './json.ts'
import type { DreamCall, DreamChange, DreamEvidence, DreamFeedback, DreamGeneration, DreamSource } from './records.ts'

/** What a journal may read. */
export interface DreamScope {
  taskKey: string
  scope: string
  /** A conversation to read as well. The task doesn't grant that by itself. */
  threadId?: string
  /** A graph engine whose current entries are read as well, by its own name, such as `mind/graph`. */
  graphEngine?: string
  /** Read the texts of the word store too. Defaults to false. */
  includeLog?: boolean
}

export interface DreamState {
  /** Tells one journal from another that took its row. */
  journal: string
  selection: DreamScope
  revision: number
  history: readonly DreamGeneration[]
  /** Originals that a fold is about to delete, with what each was. */
  pending?: Readonly<Record<string, string>>
}

// ——— the names it has there ———

// an older journal lacks some of these, and what is empty can be null
type Stored<T> = { readonly [K in keyof T]?: T[K] | null }
type StoredEvidence = Stored<{ Key: string; Quote: string; CreatedAt: string; Revision: number }>
type StoredChange = Stored<{
  Kind: DreamChange['kind']; Text: string; Reason: string; Evidence: StoredEvidence[]; CallIndex: number; Parents: string[]; ParentDates: Record<string, string>; OriginDate: string; IntuitionAt: string
  Revises: string; Rebuilds: string; Feedback: number; Promote: boolean; Accepted: boolean; Origin: string; Relation: number
}>
type StoredCall = Stored<{ Client: string; Provider: string; Model: string; Usage: Stored<{ InputTokens: number; OutputTokens: number; CacheReadTokens: number; CostUsd: number }>; Issue: string; Status: number; Rejected: number; Checking: boolean }>
type StoredGeneration = Stored<{
  Id: string; ProposedAt: string; Inputs: Record<string, string>; Changes: StoredChange[]; Calls: StoredCall[]; SkippedSources: number; Deferred: string[]; OldestNext: boolean; DeleteOriginals: boolean
  Retained: StoredChange[]; Rebuilds: Stored<{ Key: string; Sources: string[] }>[]
}>
type StoredState = Stored<{
  Journal: string; Selection: Stored<{ TaskKey: string; Scope: string; ThreadId: string; GraphEngine: string; IncludeLog: boolean }>; Revision: number; History: StoredGeneration[]; Pending: Record<string, string>
}>

// what is chosen from a few is a number there, in this order
const statuses: DreamCall['status'][] = ['unknown', 'readable', 'invalid-response', 'failed']
const feedbacks: DreamFeedback[] = ['confirmed', 'corrected', 'wrong-answer']
const relations: Relation[] = ['disputes', 'amends']

// ——— writing it ———

const placeOf = <T>(all: readonly T[], one: T | undefined): number | null => (one === undefined ? null : all.indexOf(one))
const orNull = <T>(value: T | undefined): T | null => value ?? null

const evidenceJson = ({ key, quote, createdAt, revision }: DreamEvidence): JsonValue => ({ Key: key, Quote: quote, CreatedAt: orNull(createdAt), Revision: orNull(revision) })
const changeJson = (c: DreamChange): JsonValue => ({
  Kind: c.kind, Text: c.text, Reason: c.reason, Evidence: c.evidence.map(evidenceJson), CallIndex: orNull(c.callIndex), Parents: c.parents, ParentDates: c.parentDates, OriginDate: orNull(c.originDate), IntuitionAt: orNull(c.intuitionAt),
  Revises: orNull(c.revises), Rebuilds: orNull(c.rebuilds), Feedback: placeOf(feedbacks, c.feedback), Promote: c.promote, Accepted: c.accepted, Origin: orNull(c.origin), Relation: placeOf(relations, c.relation),
})
const callJson = ({ client, provider, model, usage, issue, status, rejected, checking }: DreamCall): JsonValue => ({
  Client: client, Provider: orNull(provider), Model: orNull(model), Usage: usage ? { InputTokens: usage.inputTokens, OutputTokens: usage.outputTokens, CacheReadTokens: usage.cacheReadTokens, CostUsd: orNull(usage.costUsd) } : null,
  Issue: orNull(issue), Status: placeOf(statuses, status), Rejected: rejected, Checking: checking,
})
const generationJson = (g: DreamGeneration): JsonValue => ({
  Id: g.id, ProposedAt: g.proposedAt, Inputs: g.inputs, Changes: g.changes.map(changeJson), Calls: g.calls.map(callJson), SkippedSources: g.skippedSources, Deferred: g.deferred, OldestNext: g.oldestNext, DeleteOriginals: g.deleteOriginals,
  Retained: g.retained.map(changeJson), Rebuilds: g.rebuilds.map(({ key, sources }) => ({ Key: key, Sources: sources })),
})
export const stateText = ({ journal, selection: { taskKey, scope, threadId, graphEngine, includeLog = false }, revision, history, pending }: DreamState): string => jsonText({
  Journal: journal, Selection: { TaskKey: taskKey, Scope: scope, ThreadId: orNull(threadId), GraphEngine: orNull(graphEngine), IncludeLog: includeLog }, Revision: revision, History: history.map(generationJson), Pending: orNull(pending),
})

// ——— reading it ———

/** The fields that have a value. */
const given = <T extends object>(fields: { [K in keyof T]: T[K] | null | undefined }): T => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined && value !== null)) as T
const timeOf = (text: string | null | undefined): Date | undefined => (typeof text === 'string' ? timeFrom(text) : undefined)
const needed = <T>(value: T | null | undefined, name: string): T => {
  if (value === null || value === undefined) throw new SyntaxError(`${name} is missing`)
  return value
}

const evidenceFrom = (e: StoredEvidence): DreamEvidence => given<DreamEvidence>({ key: needed(e.Key, 'Key'), quote: e.Quote ?? '', createdAt: timeOf(e.CreatedAt), revision: e.Revision })
const changeFrom = (c: StoredChange): DreamChange => given<DreamChange>({
  kind: needed(c.Kind, 'Kind'), text: needed(c.Text, 'Text'), reason: c.Reason ?? '', evidence: (c.Evidence ?? []).map(evidenceFrom), callIndex: c.CallIndex, parents: c.Parents ?? [],
  parentDates: Object.fromEntries(Object.entries(c.ParentDates ?? {}).map(([key, time]) => [key, timeFrom(time)])), originDate: timeOf(c.OriginDate), intuitionAt: timeOf(c.IntuitionAt), revises: c.Revises, rebuilds: c.Rebuilds,
  feedback: feedbacks[c.Feedback ?? -1], promote: c.Promote === true, accepted: c.Accepted === true, origin: c.Origin, relation: relations[c.Relation ?? -1],
})
const callFrom = ({ Usage: u, ...c }: StoredCall): DreamCall => given<DreamCall>({
  client: c.Client ?? '', provider: c.Provider, model: c.Model, usage: u && given({ inputTokens: u.InputTokens ?? 0, outputTokens: u.OutputTokens ?? 0, cacheReadTokens: u.CacheReadTokens ?? 0, costUsd: u.CostUsd }), issue: c.Issue,
  status: statuses[c.Status ?? 0] ?? 'unknown', rejected: c.Rejected ?? 0, checking: c.Checking === true,
})
const generationFrom = (g: StoredGeneration): DreamGeneration => ({
  id: needed(g.Id, 'Id'), proposedAt: timeFrom(needed(g.ProposedAt, 'ProposedAt')), inputs: g.Inputs ?? {}, changes: (g.Changes ?? []).map(changeFrom), calls: (g.Calls ?? []).map(callFrom), skippedSources: g.SkippedSources ?? 0, deferred: g.Deferred ?? [],
  oldestNext: g.OldestNext === true, deleteOriginals: g.DeleteOriginals === true, retained: (g.Retained ?? []).map(changeFrom), rebuilds: (g.Rebuilds ?? []).map((r) => ({ key: needed(r.Key, 'Key'), sources: r.Sources ?? [] })),
})

/** Throws `InvalidDataError` for a text that isn't the state of a journal. */
export function stateFrom(content: string): DreamState {
  try {
    const stored = JSON.parse(content) as StoredState, of = needed(stored.Selection, 'Selection')
    return given<DreamState>({
      journal: needed(stored.Journal, 'Journal'), revision: needed(stored.Revision, 'Revision'), history: (stored.History ?? []).map(generationFrom), pending: stored.Pending,
      selection: given<DreamScope>({ taskKey: needed(of.TaskKey, 'TaskKey'), scope: needed(of.Scope, 'Scope'), threadId: of.ThreadId, graphEngine: of.GraphEngine, includeLog: of.IncludeLog === true }),
    })
  } catch (cause) {
    throw new InvalidDataError('Missing or externally edited dream journal.', { cause })
  }
}

// ——— what an original was ———

const gradeNumbers = { associative: 1, authoritative: 2 } as const

/** Hashes a source as .NET does, for as many times of its making as are asked for. */
function hasher({ key, kind, text, revision, grade, sequence }: DreamSource): (time: string) => string {
  const begun = createHash('sha256').update(`${jsonText({ Key: key, Kind: kind, Text: text }).slice(0, -1)},"CreatedAt":"`)
  const rest = `",${jsonText({ Revision: orNull(revision), Grade: gradeNumbers[grade], Sequence: orNull(sequence) }).slice(1)}`
  return (time) => begun.copy().update(time + rest).digest('hex')
}

function firstOf(times: Iterable<string>, isIt: (time: string) => boolean): string | undefined {
  for (const time of times) if (isIt(time)) return time
  return undefined
}

/** What was looked for before, by the hashes that decide it. */
const looked = new Map<string, string | undefined>()

/**
 * What the sources of a journal are now, compared with what it knows of them. What .NET wrote was made at a fraction of a
 * millisecond that a store here doesn't tell. So where the journal knows a source as something else, that fraction is looked for:
 * in what cites it, and else among all there can be, which takes some milliseconds for each source once per process.
 */
export class Fingerprints {
  readonly #sources: ReadonlyMap<string, DreamSource>
  readonly #known = new Map<string, Set<string>>()
  readonly #times = new Map<string, Set<string>>()
  readonly #read = new Map<string, string>()

  constructor(sources: readonly DreamSource[], { history, pending = {} }: DreamState) {
    this.#sources = new Map(sources.map((source) => [source.key, source]))
    const note = (into: Map<string, Set<string>>, key: string, what: string) => { if (this.#sources.has(key)) into.set(key, (into.get(key) ?? new Set()).add(what)) }
    for (const inputs of [...history.map((g) => g.inputs), pending]) for (const [key, hash] of Object.entries(inputs)) note(this.#known, key, hash)
    for (const { key, createdAt } of history.flatMap((g) => [...g.retained, ...g.changes]).flatMap((change) => change.evidence)) if (createdAt) note(this.#times, key, timeText(createdAt))
  }

  has(key: string): boolean { return this.#sources.has(key) }

  of(key: string): string | undefined {
    const source = this.#sources.get(key), read = this.#read.get(key)
    if (!source || read !== undefined) return read
    const hash = hasher(source), known = this.#known.get(key), plain = hash(timeText(source.createdAt))
    let now = plain
    if (known && !known.has(plain)) {
      const asked = [plain, ...known].join(' '), at = source.createdAt.getTime()
      const isIt = (time: string) => known.has(hash(time)), cited = [...this.#times.get(key) ?? []].filter((time) => new Date(time).getTime() === at)
      if (!looked.has(asked)) looked.set(asked, firstOf(cited, isIt) ?? firstOf(finerTimes(source.createdAt), isIt))
      const time = looked.get(asked)
      if (time !== undefined) {
        // from now on it is told as it was
        setFiner(source.createdAt, time)
        now = hash(time)
      }
    }
    this.#read.set(key, now)
    return now
  }

  all(): Map<string, string> {
    return new Map([...this.#sources.keys()].map((key) => [key, this.of(key)!]))
  }
}
