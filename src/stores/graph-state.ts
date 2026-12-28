// The graph that both stores of this process hold, so that they can't differ. A change is planned first, which alters nothing, and
// then applied: the store in memory applies it at once, and the one in files writes it down in between.

import { runNow } from '../core/graph/steps.ts'
import type { Provenance } from '../core/provenance.ts'
import { anchorPosition, anchorTime, anchorWhole } from '../core/anchor.ts'
import { ArgumentError, ArgumentRangeError, KeyConflictError } from '../core/errors.ts'
import { finiteDifficulty, finiteStability, finiteWeight, minimumStability, touchedStability, unsetStability } from '../core/finite.ts'
import { compareOrdinal } from '../core/keys.ts'
import { crossesTrimBoundary } from '../core/pacing.ts'
import type { Grade, Metadata, OperationOutcome, Signals } from '../core/records.ts'
import { difficultyOf, salienceOf } from '../core/signals.ts'
import { checkPreceding } from '../core/store.ts'
import type {
  AgeSample, EntryStore, GraphConfirm, GraphConfirmResult, GraphCountsKept, StoredEdgeWrite, GraphEnd, GraphEndResult, StoredExport, StoredLink, StoredNeighbour, GraphNode, GraphNodeImport, GraphNodeWrite, GraphPredecessor,
  GraphPredecessorResult, GraphReceipt, GraphSupersedeResult, GraphSupersession, GraphTouch, Keyed, NeighbourRequest, OperationKey, PrecedingRequest, Restated, Review, ReviewWrite, TypedLink, Which,
} from '../core/store.ts'
import { isBlank, matchCount, substringTerms } from '../core/text/search-terms.ts'
import { canonicalSubjects, isUsableSubject, normalizeSubject } from '../core/text/subject.ts'
import { isUnchanged } from '../core/unchanged.ts'
import { checkedTime } from '../core/time.ts'

// Everything below is replaced and never altered, so that a plan can hold what was and what will be. Times are milliseconds.

/** What an entry says and until when it holds. Using the entry changes none of it. */
export interface EntryRecord {
  id: number
  engine: string
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: Grade
  createdAt: number
  metadata?: Metadata
  validFrom?: number
  validTo?: number
  supersededBy?: number
  supersededAt?: number
  endedReason?: string
  /** Moves on with every change of these fields. */
  revision: number
  recheck?: string
  confirmedAt?: number
  occurrence?: string
}

/** Where an engine stands: the position its aging policy moves, and what moves with every write whatever the policy. */
export interface Totals {
  position: number
  /** Writes. */
  ordinal: number
  /** Characters written. */
  chars: number
  /** The latest write. */
  at: number
}

/** What retention goes by. The marks of `Totals` tell when the entry was last used. */
export interface EntryState extends Totals {
  recallCount: number
  stability: number
  difficulty: number
  signals: Signals
  provenanceRetrievability: Provenance
  provenanceSalience: Provenance
}

export interface Row {
  record: EntryRecord
  state: EntryState
}

/** A link, with the marks of when it was last strengthened. */
export interface Edge extends TypedLink, Totals {
  weight: number
  connects: boolean
  note?: string
  seen?: string
  derived?: true
}

export interface TaskNote {
  engine: string
  taskKey: string
  name: string
  /** Absent once it is deleted. */
  value?: string
}

/** What a mutation will do. Each part is a whole new state and no difference. */
export interface GraphChange {
  totals: Map<string, Totals>
  /** `before` is absent for a new entry. */
  rows: { before?: Row; after: Row }[]
  edges: Edge[]
  /** Applied after `edges`. */
  removedEdges: TypedLink[]
  /** An empty list clears them. */
  subjects: { engine: string; nodeId: number; subjects: string[] }[]
  removed: number[]
  reviews: Review[]
  trimmedReviews: number[]
  reviewCounters: Map<string, number>
  receipts: { engine: string; receipt: GraphReceipt }[]
  /** Keys of expired receipts. */
  purgedReceipts: string[]
  notes: TaskNote[]
  /** Never give out an ID up to this one. */
  reserved?: number
}

export const newChange = (): GraphChange => ({ totals: new Map(), rows: [], edges: [], removedEdges: [], subjects: [], removed: [], reviews: [], trimmedReviews: [], reviewCounters: new Map(), receipts: [], purgedReceipts: [], notes: [] })

/** Of an engine nothing was written to. Its time is the first of year 1, as in the .NET library. */
const nothingYet: Totals = { position: 0, ordinal: 0, chars: 0, at: -62_135_596_800_000 }

const day = 86_400_000
const time = (date: Date | undefined): number | undefined => date === undefined ? undefined : checkedTime(date)

/** The store's own copy, which its caller can't alter. */
export const ownMetadata = <T extends Metadata | undefined>(metadata: T): T => metadata && Object.freeze({ ...metadata })

/** The signals that are finite numbers, which is all that a database can keep. */
export const ownSignals = (signals: Signals = {}): Signals => Object.freeze(Object.fromEntries(Object.entries(signals).filter(([, value]) => Number.isFinite(value))))

export const ownReceipt = (receipt: GraphReceipt): GraphReceipt => ({ ...receipt, at: new Date(receipt.at), expiresAt: new Date(receipt.expiresAt) })
const ownReview = (review: Review): Review => ({ ...review, createdAt: new Date(review.createdAt) })

const isSameMetadata = (a: Metadata = {}, b: Metadata = {}): boolean => {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
}

const recordFields = ['id', 'engine', 'taskKey', 'scope', 'headline', 'content', 'grade', 'createdAt', 'validFrom', 'validTo', 'supersededBy', 'supersededAt', 'endedReason', 'revision', 'recheck', 'confirmedAt', 'occurrence'] as const
export const isSameRecord = (a: EntryRecord, b: EntryRecord): boolean => a === b || (recordFields.every((field) => a[field] === b[field]) && isSameMetadata(a.metadata, b.metadata))

/** The next record with its revision moved on, or the one before if nothing changed. */
const revised = (before: EntryRecord, next: EntryRecord): EntryRecord => (isSameRecord(before, next) ? before : { ...next, revision: before.revision + 1 })

/** Whether an entry has an end, reached or not. Such an entry is history: no use refreshes it, and no pruning removes it. */
export const statesEnd = ({ supersededAt, validTo, endedReason }: EntryRecord): boolean => supersededAt !== undefined || validTo !== undefined || endedReason !== undefined

/** One infinite step would make every age infinite for good. */
const advanceOf = (advance: number): number => (Number.isFinite(advance) ? Math.max(0, advance) : 0)

const identityKey = (engine: string, taskKey: string, scope: string, entry: { content: string; occurrence?: string; metadata?: Metadata }): string => JSON.stringify([engine, taskKey, scope, entry.content, entry.occurrence])
const identityOfRecord = (record: EntryRecord): string => identityKey(record.engine, record.taskKey, record.scope, record)
const receiptKey = (engine: string, taskKey: string, key: string): string => JSON.stringify([engine, taskKey, key])
const noteKey = ({ engine, taskKey, name }: TaskNote): string => JSON.stringify([engine, taskKey, name])
const endKey = (id: number, kind: string): string => `${id} ${kind}`

const byEnds = (a: TypedLink, b: TypedLink): number => a.from - b.from || a.to - b.to || compareOrdinal(a.kind, b.kind)
const most = (values: readonly number[]): number => values.reduce((a, b) => Math.max(a, b))

export class GraphState {
  readonly #now: () => number
  readonly #rows = new Map<number, Row>()
  readonly #byIdentity = new Map<string, number>()
  /** Links by the entry they leave and by the one they reach, then by the other end and the kind. */
  readonly #out = new Map<number, Map<string, Edge>>()
  readonly #in = new Map<number, Map<string, Edge>>()
  /** By entry, then by the engine that recorded them. */
  readonly #subjects = new Map<number, Map<string, string[]>>()
  readonly #totals = new Map<string, Totals>()
  readonly #reviews = new Map<number, Review>()
  /** Reviews each engine wrote since the start, which paces the trimming. */
  readonly #reviewCounters = new Map<string, number>()
  readonly #receipts = new Map<string, { engine: string; receipt: GraphReceipt }>()
  readonly #notes = new Map<string, TaskNote>()
  #highest = 0
  #highestReview = 0
  /** How to put back what the current attempt changed, latest last. */
  #undo?: (() => void)[]

  constructor(now: () => Date = () => new Date()) {
    this.#now = () => checkedTime(now())
  }

  /** The highest ID ever given or set aside. */
  get highest(): number { return this.#highest }
  get highestReview(): number { return this.#highestReview }

  totals(engine: string): Totals { return this.#totals.get(engine) ?? nothingYet }
  row(id: number): Row | undefined { return this.#rows.get(id) }
  rows(): Iterable<Row> { return this.#rows.values() }
  edge({ from, to, kind }: TypedLink): Edge | undefined { return this.#out.get(from)?.get(endKey(to, kind)) }
  edgesFrom(id: number): Iterable<Edge> { return this.#out.get(id)?.values() ?? [] }
  *subjectSets(engine: string): Generator<{ nodeId: number; subjects: string[] }> {
    for (const [nodeId, byEngine] of this.#subjects) if (byEngine.has(engine)) yield { nodeId, subjects: byEngine.get(engine)! }
  }
  reviewsOf(engine: string): Review[] { return [...this.#reviews.values()].filter((review) => review.engine === engine).sort((a, b) => a.id - b.id) }
  receiptsOf(engine: string): GraphReceipt[] { return [...this.#receipts.values()].filter((held) => held.engine === engine).map((held) => held.receipt) }
  notesOf(engine: string): TaskNote[] { return [...this.#notes.values()].filter((note) => note.engine === engine) }

  #within(engine: string, id: number): Row | undefined {
    const row = this.#rows.get(id)
    return row?.record.engine === engine ? row : undefined
  }

  #inScope(engine: string, taskKey: string, scope: string | undefined): Row[] {
    return [...this.#rows.values()].filter(({ record }) => record.engine === engine && record.taskKey === taskKey && (scope === undefined || record.scope === scope))
  }

  // ——— receipts ———

  /** Judged by the time of the caller, who may have another clock. */
  liveReceipt(engine: string, taskKey: string, key: string, now: Date): GraphReceipt | undefined {
    const held = this.#receipts.get(receiptKey(engine, taskKey, key))?.receipt
    return held && held.expiresAt > now ? ownReceipt(held) : undefined
  }

  #replay(engine: string, { key, taskKey, kind, fingerprint, at }: OperationKey): GraphReceipt | undefined {
    const held = this.liveReceipt(engine, taskKey, key, at)
    if (held && (held.kind !== kind || held.fingerprint !== fingerprint)) throw new KeyConflictError(key, taskKey, held.kind)
    return held
  }

  /** Every call with a key removes what expired, so nothing needs a timer. */
  #purge(engine: string, now: Date, change: GraphChange): void {
    for (const [key, held] of this.#receipts) if (held.engine === engine && held.receipt.expiresAt <= now) change.purgedReceipts.push(key)
  }

  #stamp(change: GraphChange, engine: string, { key, taskKey, kind, fingerprint, at, expiresAt }: OperationKey, nodeId: number, revision: number, outcome: OperationOutcome): GraphReceipt {
    const receipt = ownReceipt({ key, taskKey, kind, fingerprint, nodeId, revision, outcome, at, expiresAt })
    change.receipts.push({ engine, receipt })
    return ownReceipt(receipt)
  }

  // ——— plans, which alter nothing ———

  planUpsert(write: GraphNodeWrite): GraphChange {
    if (typeof write.engine !== 'string') throw new ArgumentError('A write names the engine it is for. Nothing was written.')
    const now = this.#now()
    const prior = this.totals(write.engine)
    // moved on first, so that the age of the entry is 0. All but the position moves whatever the policy says.
    const totals = { position: prior.position + advanceOf(write.advance), ordinal: prior.ordinal + 1, chars: prior.chars + write.content.length, at: now }
    const change = newChange()
    change.totals.set(write.engine, totals)
    const id = this.#byIdentity.get(identityKey(write.engine, write.taskKey, write.scope, write))
    const before = id === undefined ? undefined : this.#rows.get(id)
    change.rows.push(before ? { before, after: refreshed(before, write, totals) } : {
      after: {
        record: {
          id: this.#highest + 1, engine: write.engine, taskKey: write.taskKey, scope: write.scope, headline: write.headline, content: write.content, grade: write.grade, createdAt: now, metadata: ownMetadata(write.metadata),
          validFrom: time(write.validFrom ?? write.validFromIfUnset), validTo: time(write.validTo), revision: 0, recheck: write.recheck, occurrence: write.occurrence,
        },
        state: {
          ...totals, recallCount: 0, stability: finiteStability(write.initialStability), difficulty: difficultyOf(write.signals ?? {}), signals: ownSignals(write.signals),
          provenanceRetrievability: write.provenanceRetrievability ?? 0, provenanceSalience: write.provenanceSalience ?? 0,
        },
      },
    })
    return change
  }

  planTouch(engine: string, touches: readonly GraphTouch[], change = newChange()): GraphChange {
    // where the engine stands: a use moves nothing on
    const totals = this.totals(engine)
    const planned = new Map<number, Row>()
    for (const { id, stability, provenanceRetrievability = 0, difficulty = 5 } of touches) {
      const row = planned.get(id) ?? this.#within(engine, id)
      if (!row || statesEnd(row.record)) continue
      planned.set(id, { record: row.record, state: { ...row.state, ...totals, stability: touchedStability(stability) ?? row.state.stability, difficulty: finiteDifficulty(difficulty), provenanceRetrievability, recallCount: row.state.recallCount + 1 } })
    }
    for (const [id, after] of planned) change.rows.push({ before: this.#rows.get(id)!, after })
    return change
  }

  planLink(engine: string, edges: readonly StoredEdgeWrite[], change = newChange()): GraphChange {
    // one position for all of them, since one event strengthened them
    const totals = this.totals(engine)
    const planned = new Map<string, Edge>()
    const strengthen = (from: number, to: number, write: StoredEdgeWrite): void => {
      const { kind = '', weight = 1, connects = true, accumulate = true } = write
      const key = `${from} ${endKey(to, kind)}`
      const stored = planned.get(key) ?? this.edge({ from, to, kind })
      const note = write.note ?? stored?.note
      const seen = write.seen ?? stored?.seen
      planned.set(key, {
        from, to, kind, ...totals,
        weight: stored ? stored.weight + (accumulate ? finiteWeight(weight) : 0) : finiteWeight(weight),
        connects: connects ?? stored?.connects ?? true,
        ...(note !== undefined && { note }), ...(seen !== undefined && { seen }), ...((write.derived ?? stored?.derived) && { derived: true as const }),
      })
    }
    for (const write of edges) {
      // an entry can be deleted between a recall and what the recall writes back
      if (write.from === write.to || !this.#rows.has(write.from) || !this.#rows.has(write.to)) continue
      strengthen(write.from, write.to, write)
      if (write.symmetric) strengthen(write.to, write.from, write)
    }
    change.edges.push(...planned.values())
    return change
  }

  planSubjects(engine: string, nodeId: number, subjects: readonly string[]): GraphChange {
    const change = newChange()
    change.subjects.push({ engine, nodeId, subjects: this.#within(engine, nodeId) ? canonicalSubjects(subjects) : [] })
    return change
  }

  planReviews(engine: string, reviews: readonly ReviewWrite[], cap: number): GraphChange {
    const change = newChange()
    if (reviews.length === 0) return change
    const now = this.#now()
    change.reviews = reviews.map((r, i) => ({
      id: this.#highestReview + 1 + i, engine, createdAt: new Date(now), nodeId: r.nodeId, batchId: r.batchId, preAge: r.preAge, preStability: finiteStability(r.preStability), preDifficulty: finiteDifficulty(r.preDifficulty), preStrength: r.preStrength,
      preStrengthAge: r.preStrengthAge, postStability: finiteStability(r.postStability), postDifficulty: finiteDifficulty(r.postDifficulty), provenanceRetrievability: r.provenanceRetrievability ?? 0,
      ...(r.reviewGrade !== undefined && { reviewGrade: r.reviewGrade }), ...(r.verified !== undefined && { verified: r.verified }),
    }))
    const kept = Math.max(0, cap)
    const before = this.#reviewCounters.get(engine) ?? 0
    change.reviewCounters.set(engine, before + reviews.length)
    if (crossesTrimBoundary(before, reviews.length, kept)) change.trimmedReviews.push(...[...this.reviewsOf(engine), ...change.reviews].reverse().slice(kept).map((review) => review.id))
    return change
  }

  planSupersede(engine: string, supersessions: readonly GraphSupersession[]): { change: GraphChange; written: number } {
    const change = newChange()
    const planned = new Map<number, Row>()
    let written = 0
    for (const { superseded, by, at } of supersessions) {
      const row = planned.get(superseded) ?? this.#within(engine, superseded)
      if (!row || (by !== undefined && this.#isTaken(row.record, by))) continue
      planned.set(superseded, { ...row, record: { ...row.record, supersededBy: by ?? row.record.supersededBy, supersededAt: checkedTime(at), revision: row.record.revision + 1 } })
      written++
    }
    for (const [id, after] of planned) change.rows.push({ before: this.#rows.get(id)!, after })
    return { change, written }
  }

  /** Whether an entry other than `by` took its place already. One that was deleted since doesn't count. */
  #isTaken({ supersededBy }: EntryRecord, by: number): boolean {
    return supersededBy !== undefined && supersededBy !== by && this.#rows.has(supersededBy)
  }

  planEnd(engine: string, { id, reason, at: end, by, expectedRevision }: GraphEnd): { change: GraphChange; result: GraphEndResult } {
    const change = newChange()
    const row = this.#within(engine, id)
    if (!row) return { change, result: { outcome: 'missing' } }
    const { record } = row
    const { revision } = record
    if (expectedRevision !== undefined && expectedRevision !== revision) return { change, result: { outcome: 'changed', revision } }
    if (by !== undefined && this.#isTaken(record, by)) return { change, result: { outcome: 'refused', revision } }
    if (record.endedReason !== undefined) return { change, result: { outcome: 'already-ended', revision } }
    const at = checkedTime(end)
    change.rows.push({
      before: row,
      after: {
        ...row,
        record: {
          ...record, endedReason: reason, revision: revision + 1,
          // without a successor it ends where it was to end anyway, or here if that is earlier
          ...(by === undefined ? { validTo: record.validTo === undefined || record.validTo > at ? at : record.validTo } : { supersededBy: by, supersededAt: at }),
        },
      },
    })
    return { change, result: { outcome: 'ended', revision: revision + 1 } }
  }

  planConfirm(engine: string, { id, at: confirmed, expectedRevision }: GraphConfirm): { change: GraphChange; result: GraphConfirmResult } {
    const change = newChange()
    const row = this.#within(engine, id)
    if (!row) return { change, result: { outcome: 'missing' } }
    const { record } = row
    const { revision } = record
    if (expectedRevision !== undefined && expectedRevision !== revision) return { change, result: { outcome: 'changed', revision } }
    if (record.endedReason !== undefined) return { change, result: { outcome: 'ended', revision } }
    const at = checkedTime(confirmed)
    if (record.confirmedAt !== undefined && record.confirmedAt >= at) return { change, result: { outcome: 'unchanged', revision } }
    change.rows.push({ before: row, after: { ...row, record: { ...record, confirmedAt: at, revision: revision + 1 } } })
    return { change, result: { outcome: 'stamped', revision: revision + 1 } }
  }

  // ——— plans of calls with a key: the effect and its receipt are one change ———

  planUpsertKeyed(write: GraphNodeWrite, key: OperationKey): { change: GraphChange; result: Keyed<number> } {
    const held = this.#replay(write.engine, key)
    if (held) return { change: newChange(), result: { value: held.nodeId, replayed: true, receipt: held } }
    const change = this.planUpsert(write)
    this.#purge(write.engine, key.at, change)
    const { before, after: { record } } = change.rows[0]!
    return { change, result: { value: record.id, replayed: false, receipt: this.#stamp(change, write.engine, key, record.id, record.revision, before ? 'refreshed' : 'created') } }
  }

  planLinkKeyed(engine: string, edge: StoredEdgeWrite, key: OperationKey): { change: GraphChange; result: Keyed<boolean> } {
    const held = this.#replay(engine, key)
    if (held) return { change: newChange(), result: { value: true, replayed: true, receipt: held } }
    // without a key a link goes by the IDs alone, and here an entry of another engine writes nothing
    const from = this.#within(engine, edge.from)
    const change = from && this.#within(engine, edge.to) ? this.planLink(engine, [edge]) : newChange()
    this.#purge(engine, key.at, change)
    if (change.edges.length === 0) return { change, result: { value: false, replayed: false } }
    return { change, result: { value: true, replayed: false, receipt: this.#stamp(change, engine, key, edge.from, from!.record.revision, 'applied') } }
  }

  planConfirmKeyed(engine: string, confirm: GraphConfirm, key: OperationKey): { change: GraphChange; result: Keyed<GraphConfirmResult> } {
    const held = this.#replay(engine, key)
    if (held) return { change: newChange(), result: { value: { outcome: 'unchanged', revision: held.revision }, replayed: true, receipt: held } }
    const { change, result } = this.planConfirm(engine, confirm)
    this.#purge(engine, key.at, change)
    return { change, result: { value: result, replayed: false, ...(result.outcome === 'stamped' && { receipt: this.#stamp(change, engine, key, confirm.id, result.revision!, 'applied') }) } }
  }

  planEndKeyed(engine: string, end: GraphEnd, key: OperationKey): { change: GraphChange; result: Keyed<GraphEndResult> } {
    const held = this.#replay(engine, key)
    if (held) return { change: newChange(), result: { value: { outcome: 'already-ended', revision: held.revision }, replayed: true, receipt: held } }
    const { change, result } = this.planEnd(engine, end)
    this.#purge(engine, key.at, change)
    return { change, result: { value: result, replayed: false, ...(result.outcome === 'ended' && { receipt: this.#stamp(change, engine, key, end.id, result.revision!, 'applied') }) } }
  }

  /** The change has the successor first and every predecessor after it, or nothing at all if one of them stands in the way. */
  planSupersedeWith(successor: GraphNodeWrite, predecessors: readonly GraphPredecessor[], reason: string | undefined, at: Date, key: OperationKey | undefined): { change: GraphChange; result: GraphSupersedeResult } {
    const { engine } = successor
    if (predecessors.length === 0 || new Set(predecessors.map((p) => p.id)).size !== predecessors.length) throw new ArgumentError('A supersession names at least one predecessor, and each only once.')
    const held = key && this.#replay(engine, key)
    if (held) {
      return {
        change: newChange(),
        result: {
          applied: true, successorId: held.nodeId, successorRevision: held.revision, replayed: true, receipt: held,
          predecessors: predecessors.map(({ id }): GraphPredecessorResult => {
            const record = this.#within(engine, id)?.record
            return record ? { id, standing: record.supersededBy === held.nodeId ? 'ended' : 'changed', revision: record.revision } : { id, standing: 'missing' }
          }),
        },
      }
    }

    const change = this.planUpsert(successor)
    const { record: after } = change.rows[0]!.after
    const start = after.validFrom ?? checkedTime(at)
    // the words may be those of an entry that has ended by then, and such a one takes no place
    const isOver = after.endedReason !== undefined || (after.supersededAt !== undefined && after.supersededAt <= start) || (after.validTo !== undefined && after.validTo <= start)
    const ended: Row[] = []
    const results = predecessors.map(({ id, expectedRevision }): GraphPredecessorResult => {
      const row = this.#within(engine, id)
      if (!row) return { id, standing: 'missing' }
      const { record } = row
      const { revision } = record
      if (id === after.id || isOver) return { id, standing: 'refused', revision }
      // without a reason, one the entry has already stays
      if ((expectedRevision !== undefined && expectedRevision !== revision) || (reason !== undefined && record.endedReason !== undefined)) return { id, standing: 'changed', revision }
      if (this.#isTaken(record, after.id) || (record.validFrom !== undefined && start < record.validFrom)) return { id, standing: 'refused', revision }
      ended.push({ ...row, record: { ...record, endedReason: reason ?? record.endedReason, supersededBy: after.id, supersededAt: start, revision: revision + 1 } })
      return { id, standing: 'ended', revision: revision + 1 }
    })
    if (ended.length < results.length) {
      return { change: newChange(), result: { applied: false, replayed: false, predecessors: results.map((r) => (r.standing === 'ended' ? { id: r.id, standing: 'unmoved', revision: r.revision! - 1 } : r)) } }
    }

    change.rows.push(...ended.map((row) => ({ before: this.#rows.get(row.record.id)!, after: row })))
    if (key) this.#purge(engine, key.at, change)
    return {
      change,
      result: { applied: true, successorId: after.id, successorRevision: after.revision, predecessors: results, replayed: false, ...(key && { receipt: this.#stamp(change, engine, key, after.id, after.revision, 'applied') }) },
    }
  }

  planRemove(ids: readonly number[]): GraphChange {
    return { ...newChange(), removed: [...ids] }
  }

  planRemoveEdges(engine: string, taskKey: string, scope: string | undefined, kinds: readonly string[]): GraphChange {
    const wanted = new Set(kinds)
    return { ...newChange(), removedEdges: this.#inScope(engine, taskKey, scope).flatMap(({ record }) => [...this.edgesFrom(record.id)].filter((edge) => wanted.has(edge.kind))) }
  }

  /** Each entry keeps its distance to where the engine stands. The import moves nothing on. */
  planImportNodes(engine: string, taskKey: string, nodes: readonly GraphNodeImport[]): { change: GraphChange; results: { id: number; inserted: boolean }[] } {
    const change = newChange()
    if (nodes.length === 0) return { change, results: [] }
    let head = this.#totals.get(engine)
    if (!head) change.totals.set(engine, head = { position: 0, ordinal: 0, chars: 0, at: this.#now() })
    const planned = new Map<string, number>()
    let highest = this.#highest
    const results = nodes.map((node) => {
      const identity = identityKey(engine, taskKey, node.scope, node)
      const held = this.#byIdentity.get(identity) ?? planned.get(identity)
      if (held !== undefined) return { id: held, inserted: false }
      const id = ++highest
      planned.set(identity, id)
      change.rows.push({
        after: {
          record: {
            id, engine, taskKey, scope: node.scope, headline: node.headline, content: node.content, grade: node.grade, createdAt: node.createdAt.getTime(), metadata: Object.keys(node.metadata ?? {}).length > 0 ? ownMetadata(node.metadata) : undefined,
            validFrom: time(node.validFrom), validTo: time(node.validTo), supersededAt: time(node.supersededAt), endedReason: node.endedReason, revision: 0, recheck: node.recheck, confirmedAt: time(node.confirmedAt), occurrence: node.occurrence,
          },
          state: {
            ...marksBehind(head, node), recallCount: node.recallCount, stability: finiteStability(node.stability), difficulty: finiteDifficulty(node.difficulty), signals: ownSignals(node.signals),
            provenanceRetrievability: node.provenanceRetrievability, provenanceSalience: node.provenanceSalience,
          },
        },
      })
      const subjects = canonicalSubjects(node.subjects)
      if (subjects.length > 0) change.subjects.push({ engine, nodeId: id, subjects })
      return { id, inserted: true }
    })
    return { change, results }
  }

  planImportLinks(engine: string, links: readonly StoredLink[]): GraphChange {
    const head = this.totals(engine)
    const planned = new Map<string, Edge>()
    for (const link of links) {
      const { from, to, kind, note, seen, derived } = link
      const key = `${from} ${endKey(to, kind)}`
      if (from === to || !this.#within(engine, from) || !this.#within(engine, to) || this.edge(link) || planned.has(key)) continue
      planned.set(key, { from, to, kind, ...marksBehind(head, link), weight: finiteWeight(link.weight), connects: link.connects, ...(note !== undefined && { note }), ...(seen !== undefined && { seen }), ...(derived && { derived }) })
    }
    return { ...newChange(), edges: [...planned.values()] }
  }

  // ——— plans of what only `EntryStore` has ———

  planRestate(engine: string, id: number, fields: Restated): GraphChange {
    const change = newChange()
    const row = this.#within(engine, id)
    if (!row) return change
    const { record, state } = row
    const next = revised(record, {
      ...record, headline: fields.headline ?? record.headline, grade: fields.grade ?? record.grade, occurrence: fields.occurrence ?? record.occurrence,
      metadata: fields.metadata === undefined ? record.metadata : ownMetadata(fields.metadata ?? undefined),
      endedReason: fields.endedReason === undefined || (record.supersededAt === undefined && record.validTo === undefined) ? record.endedReason : fields.endedReason ?? undefined,
    })
    const identity = identityOfRecord(next)
    const owner = this.#byIdentity.get(identity)
    if (owner !== undefined && owner !== id && identity !== identityOfRecord(record)) throw new ArgumentRangeError(`Entry ${id} would be the same as entry ${owner} then; nothing was written.`)
    const { signals } = fields
    change.rows.push({
      before: row,
      after: {
        record: next,
        state: {
          ...state, provenanceSalience: fields.provenanceSalience ?? state.provenanceSalience,
          ...(signals && { signals: ownSignals(signals), difficulty: Object.hasOwn(signals, 'difficulty') ? difficultyOf(signals) : state.difficulty }),
        },
      },
    })
    return change
  }

  planUnlink(engine: string, links: readonly TypedLink[]): GraphChange {
    return { ...newChange(), removedEdges: links.filter((link) => this.#within(engine, link.from) && this.edge(link)) }
  }

  planReopen(engine: string, id: number): GraphChange {
    const change = newChange()
    const row = this.#within(engine, id)
    if (!row || (row.record.supersededAt === undefined && row.record.endedReason === undefined)) return change
    const { supersededBy: _by, supersededAt, endedReason, validTo, ...record } = row.record
    // an end with a reason and no successor set the end of its validity. One that its writer had stated stays.
    const isOwnEnd = endedReason !== undefined && (supersededAt === undefined || (validTo !== undefined && validTo <= supersededAt))
    change.rows.push({ before: row, after: { ...row, record: { ...record, validTo: isOwnEnd ? undefined : validTo, revision: record.revision + 1 } } })
    return change
  }

  planNote(engine: string, taskKey: string, name: string, value: string | undefined): GraphChange {
    return { ...newChange(), notes: [{ engine, taskKey, name, ...(value !== undefined && { value }) }] }
  }

  // ——— which entries a removal takes ———

  pruneIds(engine: string, taskKey: string, scope: string | undefined, maxAgeOverStability: number | undefined, olderThan: number | undefined, unset: number | undefined): number[] {
    const initial = unsetStability(unset)
    const { position } = this.totals(engine)
    const createdBefore = olderThan === undefined ? undefined : this.#now() - olderThan
    const isFaded = ({ stability, position: used }: EntryState): boolean => {
      // without a stability, and nothing to take for it, an entry can't be judged
      const judged = stability > 0 ? Math.max(stability, minimumStability) : initial
      return maxAgeOverStability !== undefined && judged !== undefined && (position - used) / judged > maxAgeOverStability
    }
    return this.#inScope(engine, taskKey, scope)
      .filter((row) => row.record.grade !== 'authoritative' && !statesEnd(row.record) && (isFaded(row.state) || (createdBefore !== undefined && row.record.createdAt < createdBefore)))
      .map((row) => row.record.id)
  }

  deleteIds(engine: string, ids: readonly number[]): number[] {
    return [...new Set(ids)].filter((id) => this.#within(engine, id))
  }

  unchangedIds(engine: string, judged: readonly GraphNode[]): number[] {
    const first = new Map<number, GraphNode>()
    for (const node of judged) if (!first.has(node.id)) first.set(node.id, node)
    return [...first.values()].filter((node) => { const now = this.get(engine, node.id); return now && isUnchanged(node, now) }).map((node) => node.id)
  }

  /** The notes of a task go with the whole of it. */
  planForget(engine: string, taskKey: string, scope: string | undefined): GraphChange {
    return {
      ...this.planRemove(this.#inScope(engine, taskKey, scope).map((row) => row.record.id)),
      notes: scope === undefined ? this.notesOf(engine).filter((note) => note.taskKey === taskKey).map(({ name }) => ({ engine, taskKey, name })) : [],
    }
  }

  // ——— applying ———

  /** Every alteration goes through here, so that an attempt can take it back. */
  #set<K, V>(map: Map<K, V>, key: K, value: V | undefined): void {
    const held = map.get(key)
    this.#undo?.push(() => { if (held === undefined) map.delete(key); else map.set(key, held) })
    if (value === undefined) map.delete(key)
    else map.set(key, value)
  }

  #setWithin<K, L, V>(map: Map<K, Map<L, V>>, key: K, inner: L, value: V | undefined): void {
    let held = map.get(key)
    if (!held) {
      if (value === undefined) return
      this.#set(map, key, held = new Map<L, V>())
    }
    this.#set(held, inner, value)
    if (held.size === 0) this.#set(map, key, undefined)
  }

  apply(change: GraphChange): void {
    for (const [engine, totals] of change.totals) this.#set(this.#totals, engine, totals)
    for (const { after } of change.rows) this.#setRow(after)
    for (const edge of change.edges) this.#setEdge(edge, edge)
    for (const edge of change.removedEdges) this.#setEdge(edge, undefined)
    for (const { engine, nodeId, subjects } of change.subjects) this.#setWithin(this.#subjects, nodeId, engine, subjects.length > 0 ? subjects : undefined)
    for (const id of change.removed) this.#remove(id)
    for (const review of change.reviews) {
      this.#set(this.#reviews, review.id, review)
      this.reserve(0, review.id)
    }
    for (const id of change.trimmedReviews) this.#set(this.#reviews, id, undefined)
    for (const [engine, count] of change.reviewCounters) this.#set(this.#reviewCounters, engine, count)
    for (const key of change.purgedReceipts) this.#set(this.#receipts, key, undefined)
    for (const held of change.receipts) this.#set(this.#receipts, receiptKey(held.engine, held.receipt.taskKey, held.receipt.key), held)
    for (const note of change.notes) this.#set(this.#notes, noteKey(note), note.value === undefined ? undefined : note)
    if (change.reserved !== undefined) this.reserve(change.reserved)
  }

  /** Never give out these IDs or lower ones, deleted or not: somebody may still hold a reference. */
  reserve(id: number, review = 0): void {
    if (id <= this.#highest && review <= this.#highestReview) return
    const [highest, highestReview] = [this.#highest, this.#highestReview]
    this.#undo?.push(() => { this.#highest = highest; this.#highestReview = highestReview })
    this.#highest = Math.max(highest, id)
    this.#highestReview = Math.max(highestReview, review)
  }

  #setRow(row: Row): void {
    const { record } = row
    const before = this.#rows.get(record.id)
    this.#set(this.#rows, record.id, row)
    this.reserve(record.id)
    // a use leaves the record as it is, and the identity takes a hash
    if (before?.record === record) return
    if (before) this.#release(before.record)
    this.#set(this.#byIdentity, identityOfRecord(record), record.id)
  }

  /** Two files can hold entries with one identity, and then it belongs to the later. */
  #release(record: EntryRecord): void {
    const identity = identityOfRecord(record)
    if (this.#byIdentity.get(identity) === record.id) this.#set(this.#byIdentity, identity, undefined)
  }

  #setEdge({ from, to, kind }: TypedLink, edge: Edge | undefined): void {
    this.#setWithin(this.#out, from, endKey(to, kind), edge)
    this.#setWithin(this.#in, to, endKey(from, kind), edge)
  }

  /** With its links and subjects, and the receipts that would refer to nothing. */
  #remove(id: number): void {
    const row = this.#rows.get(id)
    if (!row) return
    this.#set(this.#rows, id, undefined)
    this.#release(row.record)
    for (const edge of [...this.edgesFrom(id), ...this.#in.get(id)?.values() ?? []]) this.#setEdge(edge, undefined)
    this.#set(this.#subjects, id, undefined)
    for (const [key, { engine, receipt }] of [...this.#receipts]) if (receipt.nodeId === id && engine === row.record.engine) this.#set(this.#receipts, key, undefined)
  }

  /**
   * Take in the receipts read from a file, except those whose entry is gone. Returns those that name a revision their entry never
   * reached: what they are for was never written, and a later write could bring the entry to that revision.
   */
  restore(receipts: Iterable<{ engine: string; receipt: GraphReceipt }>): { engine: string; receipt: GraphReceipt }[] {
    const unlanded: { engine: string; receipt: GraphReceipt }[] = []
    for (const held of receipts) {
      const row = this.#within(held.engine, held.receipt.nodeId)
      if (!row) continue
      if (held.receipt.revision > row.record.revision) unlanded.push(held)
      else this.#set(this.#receipts, receiptKey(held.engine, held.receipt.taskKey, held.receipt.key), held)
    }
    return unlanded
  }

  /** Do the work, and take back all that was applied in it if it throws. */
  attempt<T>(work: () => T): T {
    const outer = this.#undo
    const undo: (() => void)[] = this.#undo = []
    const takeBack = (): void => { while (undo.length > 0) undo.pop()!() }
    try {
      const result = work()
      outer?.push(takeBack)
      return result
    } catch (error) {
      takeBack()
      throw error
    } finally {
      this.#undo = outer
    }
  }

  // ——— reads ———

  seed(engine: string, taskKey: string, scope: string | undefined, query: string | undefined, limit: number): GraphNode[] {
    if (!(limit > 0)) return []
    const asked = !isBlank(query)
    const terms = substringTerms(query)
    return this.#inScope(engine, taskKey, scope)
      .map((row) => ({ row, count: asked ? matchCount([row.record.content, row.record.headline], terms, query) : 0, isExact: row.record.grade === 'authoritative' }))
      .filter(({ count, isExact }) => !asked || count > 0 || isExact)
      // what is authoritative first, or the limit would cut the one that was not used for longest
      .sort((a, b) => Number(b.isExact) - Number(a.isExact) || b.count - a.count || salienceOf(b.row.state.signals) - salienceOf(a.row.state.signals) || b.row.state.position - a.row.state.position || b.row.record.id - a.row.record.id)
      .slice(0, limit)
      .map(({ row, count }) => Object.assign(this.#node(row), { relevance: !asked || count > 0 ? 1 : 0, matched: !asked || count > 0 }))
  }

  neighbours(engine: string, taskKey: string, { ids, limitPerKind, includedKinds, excludedKinds, maxNeighbours = Infinity }: NeighbourRequest): StoredNeighbour[] {
    if (ids.length === 0 || !(limitPerKind > 0) || !(maxNeighbours > 0) || includedKinds?.length === 0) return []
    const from = new Set(ids)
    const isWanted = ({ to, kind }: Edge): boolean => {
      const record = this.#within(engine, to)?.record
      return !from.has(to) && (!includedKinds || includedKinds.includes(kind)) && !excludedKinds?.includes(kind) && record?.taskKey === taskKey
    }
    const heaviest = (a: Edge, b: Edge): number => b.weight - a.weight || b.to - a.to || compareOrdinal(a.kind, b.kind) || b.from - a.from
    const seen = new Set<string>()
    const perKind = new Map<string, number>()
    const { position, ordinal, chars, at } = this.totals(engine)
    return [...from].flatMap((id) => [...this.edgesFrom(id)].filter(isWanted)).sort(heaviest)
      // the heaviest link of each kind to each entry, and then the first of each kind
      .filter((edge) => !seen.has(endKey(edge.to, edge.kind)) && seen.add(endKey(edge.to, edge.kind)))
      .filter(({ kind }) => { const n = (perKind.get(kind) ?? 0) + 1; perKind.set(kind, n); return n <= limitPerKind })
      .slice(0, maxNeighbours)
      .map((edge) => ({
        node: this.#node(this.#rows.get(edge.to)!), from: edge.from, kind: edge.kind, weight: edge.weight, age: position - edge.position,
        ages: { ordinal: ordinal - edge.ordinal, volume: chars - edge.chars, elapsedDays: (at - edge.at) / day }, ...(edge.note !== undefined && { note: edge.note }),
      }))
  }

  linksAmong(engine: string, taskKey: string, ids: readonly number[], kinds: readonly string[]): TypedLink[] {
    const among = new Set(ids.filter((id) => this.#within(engine, id)?.record.taskKey === taskKey))
    return [...among].flatMap((id) => [...this.edgesFrom(id)]).filter(({ to, kind }) => among.has(to) && kinds.includes(kind)).map(({ from, to, kind }) => ({ from, to, kind })).sort(byEnds)
  }

  get(engine: string, id: number): GraphNode | undefined {
    const row = this.#within(engine, id)
    return row && this.#node(row)
  }

  find(engine: string, taskKey: string, scope: string, content: string, occurrence: string | undefined, metadata?: Metadata): GraphNode | undefined {
    const id = this.#byIdentity.get(identityKey(engine, taskKey, scope, { content, occurrence, metadata }))
    return id === undefined ? undefined : this.get(engine, id)
  }

  preceding(engine: string, taskKey: string, { beforeId, scope, metadataKey, metadataValue }: PrecedingRequest): GraphNode | undefined {
    const isWanted = ({ record: { engine: owner, taskKey: task, scope: in_, metadata = {} } }: Row): boolean => owner === engine && task === taskKey && (scope === undefined || in_ === scope)
      && (metadataKey === undefined || (Object.hasOwn(metadata, metadataKey) && metadata[metadataKey] === metadataValue))
    // every write asks for the entry before it, which is mostly the one next to it. To go through all of them each time would take
    // four times as long for twice as many
    let id = Math.min(Math.ceil(beforeId) - 1, this.#highest)
    for (let steps = this.#rows.size; id > 0 && steps > 0; id--, steps--) {
      const row = this.#rows.get(id)
      if (row && isWanted(row)) return this.#node(row)
    }
    // the numbers can have gaps far wider than there are entries, and then the rest is looked through
    let latest: Row | undefined
    if (id > 0) for (const row of this.#rows.values()) if (row.record.id <= id && isWanted(row) && !(latest && latest.record.id > row.record.id)) latest = row
    return latest && this.#node(latest)
  }

  due(engine: string, taskKey: string, scope: string | undefined, notConfirmedSince: Date, now: Date, limit: number): GraphNode[] {
    if (!(limit > 0)) return []
    const since = checkedTime(notConfirmedSince)
    const at = checkedTime(now)
    return this.#inScope(engine, taskKey, scope)
      .filter(({ record: r }) => r.recheck !== undefined && r.endedReason === undefined && (r.confirmedAt === undefined || r.confirmedAt < since)
        && (r.validTo === undefined || r.validTo > at) && (r.supersededAt === undefined || r.supersededAt > at) && (r.validFrom === undefined || r.validFrom <= at))
      .sort(({ record: a }, { record: b }) => Number(a.confirmedAt !== undefined) - Number(b.confirmedAt !== undefined) || (a.confirmedAt ?? 0) - (b.confirmedAt ?? 0) || a.id - b.id)
      .slice(0, limit)
      .map((row) => this.#node(row))
  }

  reviews(engine: string): Review[] {
    return this.reviewsOf(engine).map(ownReview)
  }

  export(engine: string, taskKey: string, scope: string | undefined): StoredExport {
    const rows = this.#inScope(engine, taskKey, scope).sort((a, b) => a.record.id - b.record.id)
    return {
      nodes: rows.map((row) => this.#node(row)),
      links: rows.flatMap(({ record }) => [...this.edgesFrom(record.id)]).filter((edge) => this.#within(engine, edge.to)?.record.taskKey === taskKey).sort(byEnds).map((edge) => this.#link(engine, edge)),
      subjects: new Map(rows.flatMap(({ record: { id } }) => { const subjects = this.subjectsOf(engine, id); return subjects.length > 0 ? [[id, subjects]] : [] })),
    }
  }

  count(engine: string, taskKey: string, scope: string | undefined): GraphCountsKept {
    const rows = this.#inScope(engine, taskKey, scope)
    return {
      entries: rows.length, authoritative: rows.filter((row) => row.record.grade === 'authoritative').length,
      links: rows.reduce((sum, row) => sum + (this.#out.get(row.record.id)?.size ?? 0), 0), subjects: new Set(this.#subjectRows(engine, taskKey, scope).map((row) => row.subject)).size,
    }
  }

  knownSubjects(engine: string, taskKey: string, scope: string | undefined, limit: number): string[] {
    if (!(limit > 0)) return []
    const uses = new Map<string, number>()
    for (const { subject } of this.#subjectRows(engine, taskKey, scope)) uses.set(subject, (uses.get(subject) ?? 0) + 1)
    return [...uses].sort(([a, m], [b, n]) => n - m || compareOrdinal(a, b)).slice(0, limit).map(([subject]) => subject)
  }

  nodesBySubject(engine: string, taskKey: string, scope: string | undefined, subject: string, limit: number): number[] {
    if (!isUsableSubject(subject) || !(limit > 0)) return []
    const wanted = normalizeSubject(subject)
    return this.#subjectRows(engine, taskKey, scope).filter((row) => row.subject === wanted).map((row) => row.nodeId).sort((a, b) => b - a).slice(0, limit)
  }

  #subjectRows(engine: string, taskKey: string, scope: string | undefined): { nodeId: number; subject: string }[] {
    return [...this.subjectSets(engine)].flatMap(({ nodeId, subjects }) => {
      const record = this.#within(engine, nodeId)?.record
      return record?.taskKey === taskKey && (scope === undefined || record.scope === scope) ? subjects.map((subject) => ({ nodeId, subject })) : []
    })
  }

  list(engine: string, taskKey: string, { ids, scope, content, occurrence, metadata = {}, rechecked }: Which): GraphNode[] {
    const among = ids && new Set(ids)
    const wanted = Object.entries(metadata)
    return this.#inScope(engine, taskKey, scope)
      .filter(({ record: r }) => (!among || among.has(r.id)) && (content === undefined || r.content === content) && (occurrence === undefined || r.occurrence === occurrence) && (!rechecked || r.recheck !== undefined)
        && wanted.every(([key, value]) => r.metadata !== undefined && Object.hasOwn(r.metadata, key) && (value === true || r.metadata[key] === value)))
      .sort((a, b) => a.record.id - b.record.id)
      .map((row) => this.#node(row))
  }

  edges(engine: string, ids: readonly number[], kinds?: readonly string[]): StoredLink[] {
    const found = new Set([...new Set(ids)].flatMap((id) => [...this.edgesFrom(id), ...this.#in.get(id)?.values() ?? []]))
    return [...found].filter((edge) => this.#within(engine, edge.from) && this.#within(engine, edge.to) && (!kinds || kinds.includes(edge.kind))).sort(byEnds).map((edge) => this.#link(engine, edge))
  }

  replacedBy(engine: string, ids: readonly number[]): GraphNode[] {
    const by = new Set(ids)
    return [...this.#rows.values()].filter(({ record }) => record.engine === engine && record.supersededBy !== undefined && by.has(record.supersededBy)).sort((a, b) => a.record.id - b.record.id).map((row) => this.#node(row))
  }

  subjectsOf(engine: string, nodeId: number): string[] {
    return [...this.#subjects.get(nodeId)?.get(engine) ?? []]
  }

  notes(engine: string, taskKey: string, prefix: string): { name: string; value: string }[] {
    return this.notesOf(engine).filter((note) => note.taskKey === taskKey && note.name.startsWith(prefix)).map(({ name, value }) => ({ name, value: value! })).sort((a, b) => compareOrdinal(a.name, b.name))
  }

  #link(engine: string, { position, ordinal, chars, at, ...edge }: Edge): StoredLink {
    const head = this.totals(engine)
    return { ...edge, age: head.position - position, ages: { ordinal: head.ordinal - ordinal, volume: head.chars - chars, elapsedDays: (head.at - at) / day } }
  }

  /** Weights are given as they are: the curve belongs to the engine. */
  #node({ record: r, state: s }: Row): GraphNode {
    const { position, ordinal, chars, at } = this.totals(r.engine)
    const edges = [...this.edgesFrom(r.id)].filter((edge) => edge.connects)
    const isLinked = edges.length > 0
    const node: GraphNode = {
      id: r.id, engine: r.engine, taskKey: r.taskKey, scope: r.scope, headline: r.headline, content: r.content, grade: r.grade, createdAt: new Date(r.createdAt), recallCount: s.recallCount, stability: s.stability, difficulty: s.difficulty,
      age: position - s.position, ages: { ordinal: ordinal - s.ordinal, volume: chars - s.chars, elapsedDays: (at - s.at) / day }, relevance: 0, matched: undefined, degree: edges.length,
      strength: edges.reduce((sum, edge) => sum + edge.weight, 0), strengthAge: isLinked ? position - most(edges.map((edge) => edge.position)) : 0,
      strengthAges: isLinked ? { ordinal: ordinal - most(edges.map((edge) => edge.ordinal)), volume: chars - most(edges.map((edge) => edge.chars)), elapsedDays: (at - most(edges.map((edge) => edge.at))) / day } : { ordinal: 0, volume: 0, elapsedDays: 0 },
      signals: s.signals, provenanceRetrievability: s.provenanceRetrievability, provenanceSalience: s.provenanceSalience, revision: r.revision,
    }
    if (r.metadata) node.metadata = r.metadata
    if (r.validFrom !== undefined) node.validFrom = new Date(r.validFrom)
    if (r.validTo !== undefined) node.validTo = new Date(r.validTo)
    if (r.supersededBy !== undefined) node.supersededBy = r.supersededBy
    if (r.supersededAt !== undefined) node.supersededAt = new Date(r.supersededAt)
    if (r.endedReason !== undefined) node.endedReason = r.endedReason
    if (r.recheck !== undefined) node.recheck = r.recheck
    if (r.confirmedAt !== undefined) node.confirmedAt = new Date(r.confirmedAt)
    if (r.occurrence !== undefined) node.occurrence = r.occurrence
    return node
  }
}

/** The marks as far behind where the engine stands as the ages say. */
const marksBehind = (head: Totals, { age, ages }: { age: number; ages: AgeSample }): Totals => ({
  position: anchorPosition(head.position, age), ordinal: anchorWhole(head.ordinal, ages.ordinal), chars: anchorWhole(head.chars, ages.volume), at: anchorTime(new Date(head.at), ages.elapsedDays).getTime(),
})

function refreshed({ record, state }: Row, write: GraphNodeWrite, totals: Totals): Row {
  const signals = ownSignals(write.signals)
  const says = Object.keys(signals).length > 0
  // what ended stays ended, whatever is said again
  const isOver = record.endedReason !== undefined
  const next: EntryRecord = {
    ...record,
    grade: write.gradeStated ?? true ? write.grade : record.grade,
    headline: write.headlineStated ?? true ? write.headline : record.headline,
    metadata: write.keepStoredMetadata || Object.keys(write.metadata ?? {}).length === 0 ? record.metadata : ownMetadata(write.metadata),
    validFrom: isOver ? record.validFrom : (time(write.validFrom) ?? record.validFrom ?? time(write.validFromIfUnset)),
    validTo: isOver ? record.validTo : (time(write.validTo) ?? record.validTo),
    recheck: write.recheck ?? record.recheck,
  }
  return {
    record: revised(record, next),
    state: {
      ...state, ...totals,
      signals: says ? signals : state.signals,
      provenanceSalience: says ? write.provenanceSalience ?? 0 : state.provenanceSalience,
      // a use moves the difficulty too, so only signals that name one take its place
      difficulty: Object.hasOwn(write.signals ?? {}, 'difficulty') ? difficultyOf(write.signals!) : state.difficulty,
    },
  }
}

// ——— the store over it ———

/** A store none of whose methods answers with a promise. */
export type AtOnce<S> = { [K in keyof S]-?: NonNullable<S[K]> extends (...args: infer A) => infer R ? (...args: A) => Exclude<R, Promise<unknown>> : S[K] }
type Extras = 'seedWithCues' | 'tidy'
export type EntryStoreAtOnce = Omit<AtOnce<EntryStore>, 'transaction' | Extras> & Partial<Pick<AtOnce<EntryStore>, Extras>> & { transaction<T>(work: () => T): T }

/**
 * How a change has to reach the disk, for a store that has one.
 * - `lines`: what the journal alone holds.
 * - `entries`: entries that are new or say something else, and their state.
 * - `succession`: one such entry, and those it takes the place of.
 * - `ends`: entries that another took the place of, and nothing else.
 * - `record`: an end, a confirmation or a reopening, which only the file of the entry holds.
 * - `end`, `confirmation`: the same with a receipt.
 */
export type Route = 'lines' | 'entries' | 'succession' | 'ends' | 'record' | 'end' | 'confirmation' | 'removal' | 'reviews' | 'reserve'

export interface Keeper {
  /** The graph, read from the disk if it wasn't yet. */
  graph(): GraphState
  /** Write a planned change and apply it, or do neither. */
  commit(change: GraphChange, engine: string, route: Route): void
  transaction<T>(work: () => T, batch?: boolean): T
  close(): void
}

export function entryStore({ graph, commit, transaction, close }: Keeper): EntryStoreAtOnce {
  const remove = (engine: string, ids: number[]): number[] => {
    commit(graph().planRemove(ids), engine, 'removal')
    return ids
  }
  const recordReviews = (engine: string, reviews: readonly ReviewWrite[], cap: number): void => commit(graph().planReviews(engine, reviews, cap), engine, 'reviews')
  const store: EntryStoreAtOnce = {
    upsert(write) {
      const change = graph().planUpsert(write)
      commit(change, write.engine, 'entries')
      return change.rows[0]!.after.record.id
    },
    seed: (engine, taskKey, scope, query, limit, cancel) => {
      cancel?.signal?.throwIfAborted()
      return graph().seed(engine, taskKey, scope, query, limit)
    },
    neighbours: (engine, taskKey, request) => graph().neighbours(engine, taskKey, request),
    get: (engine, id) => graph().get(engine, id),
    preceding(engine, taskKey, request) {
      checkPreceding(request)
      return graph().preceding(engine, taskKey, request)
    },
    removeEdges(engine, taskKey, scope, kinds) {
      const change = graph().planRemoveEdges(engine, taskKey, scope, kinds)
      commit(change, engine, 'lines')
      return change.removedEdges.length
    },
    touch: (engine, touches) => commit(graph().planTouch(engine, touches), engine, 'lines'),
    linkMany: (engine, edges) => commit(graph().planLink(engine, edges), engine, 'lines'),
    writeBack(engine, { touches, edges, reviews, reviewLogCap }) {
      commit(graph().planLink(engine, edges, graph().planTouch(engine, touches)), engine, 'lines')
      // last, so that a log that can't be written costs nothing else
      recordReviews(engine, reviews, reviewLogCap)
    },
    prune: (engine, taskKey, scope, maxAgeOverStability, olderThan, unset) => remove(engine, graph().pruneIds(engine, taskKey, scope, maxAgeOverStability, olderThan, unset)).length,
    delete: (engine, ids) => remove(engine, graph().deleteIds(engine, ids)).length,
    forget: (engine, taskKey, scope) => commit(graph().planForget(engine, taskKey, scope), engine, 'removal'),
    recordReviews,
    reviews: (engine) => graph().reviews(engine),
    recordSubjects: (engine, nodeId, subjects) => commit(graph().planSubjects(engine, nodeId, subjects), engine, 'lines'),
    nodesBySubject: (engine, taskKey, scope, subject, limit) => graph().nodesBySubject(engine, taskKey, scope, subject, limit),
    knownSubjects: (engine, taskKey, scope, limit) => graph().knownSubjects(engine, taskKey, scope, limit),
    count: (engine, taskKey, scope) => graph().count(engine, taskKey, scope),
    supersede(engine, supersessions) {
      const { change, written } = graph().planSupersede(engine, supersessions)
      commit(change, engine, 'ends')
      return written
    },
    end(engine, end) {
      const { change, result } = graph().planEnd(engine, end)
      commit(change, engine, 'record')
      return result
    },
    confirm(engine, confirm) {
      const { change, result } = graph().planConfirm(engine, confirm)
      commit(change, engine, 'record')
      return result
    },
    due: (engine, taskKey, scope, notConfirmedSince, now, limit) => graph().due(engine, taskKey, scope, notConfirmedSince, now, limit),
    linksAmong: (engine, taskKey, ids, kinds) => graph().linksAmong(engine, taskKey, ids, kinds),
    receipt: (engine, taskKey, key, now) => graph().liveReceipt(engine, taskKey, key, now),
    upsertKeyed(write, key) {
      const { change, result } = graph().planUpsertKeyed(write, key)
      commit(change, write.engine, 'entries')
      return result
    },
    linkKeyed(engine, from, to, kind, weight, key) {
      const { change, result } = graph().planLinkKeyed(engine, { from, to, kind, weight }, key)
      commit(change, engine, 'lines')
      return result
    },
    confirmKeyed(engine, confirm, key) {
      const { change, result } = graph().planConfirmKeyed(engine, confirm, key)
      commit(change, engine, 'confirmation')
      return result
    },
    endKeyed(engine, end, key) {
      const { change, result } = graph().planEndKeyed(engine, end, key)
      commit(change, engine, 'end')
      return result
    },
    supersedeWith(successor, predecessors, reason, at, key) {
      const { change, result } = graph().planSupersedeWith(successor, predecessors, reason, at, key)
      commit(change, successor.engine, 'succession')
      return result
    },
    find: (engine, taskKey, scope, content, occurrence) => graph().find(engine, taskKey, scope, content, occurrence),
    deleteIfUnchanged: (engine, judged) => remove(engine, graph().unchangedIds(engine, judged)),
    exportTask: (engine, taskKey, scope) => graph().export(engine, taskKey, scope),
    importNodes(engine, taskKey, nodes) {
      const { change, results } = graph().planImportNodes(engine, taskKey, nodes)
      commit(change, engine, 'entries')
      return results
    },
    importLinks(engine, links) {
      const change = graph().planImportLinks(engine, links)
      commit(change, engine, 'lines')
      return change.edges.length
    },
    list: (engine, taskKey, which) => graph().list(engine, taskKey, which),
    edges: (engine, ids, kinds) => graph().edges(engine, ids, kinds),
    replacedBy: (engine, ids) => graph().replacedBy(engine, ids),
    restate: (engine, id, fields) => commit(graph().planRestate(engine, id, fields), engine, 'entries'),
    unlink: (engine, links) => commit(graph().planUnlink(engine, links), engine, 'lines'),
    reopen: (engine, id) => commit(graph().planReopen(engine, id), engine, 'record'),
    subjectsOf: (engine, nodeId) => graph().subjectsOf(engine, nodeId),
    numbered(least = 0) {
      if (least > graph().highest) commit({ ...newChange(), reserved: least }, '', 'reserve')
      return graph().highest
    },
    note: (engine, taskKey, name, value) => commit(graph().planNote(engine, taskKey, name, value), engine, 'lines'),
    notes: (engine, taskKey, prefix) => graph().notes(engine, taskKey, prefix),
    transaction,
    atomic: (work, cancel) => transaction(() => {
      cancel?.signal?.throwIfAborted()
      runNow(work(store))
      cancel?.signal?.throwIfAborted()
    }, true),
    close,
  }
  return store
}
