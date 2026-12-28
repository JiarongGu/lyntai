// What a graph engine asks of whoever keeps its data. Only the first part is required: an engine finds out by looking whether
// a store has the rest, and refuses what would be lost without it.

import type { Provenance } from './provenance.ts'
import { ArgumentError } from './errors.ts'
import type { Awaitable, Cancel } from './models.ts'
import type { Grade, Metadata, OperationKind, OperationOutcome, Signals, Validity } from './records.ts'

/** How far the memory has moved on by each measure since an entry or a link was last used. */
export interface AgeSample {
  /** Writes. */
  ordinal: number
  /** Characters written. */
  volume: number
  elapsedDays: number
}

export interface GraphNode {
  id: number
  engine: string
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: Grade
  createdAt: Date
  recallCount: number
  /** 0 for one whose stability was never set. */
  stability: number
  /** From 1 to 10. */
  difficulty: number
  /** Age by the position the engine moved on with each write. */
  age: number
  ages: AgeSample
  /** Match signal, from 0 to 1. Only on what `seed` returns. */
  relevance: number
  /** Whether the query matched. False for an authoritative entry that `seed` returns in any case, explicitly undefined where nothing was asked. An omitted field defaults to true. */
  matched?: boolean
  /** Number of links that help keep it. */
  degree: number
  metadata?: Metadata
  /** Combined weight of these links, and the age of the latest. */
  strength: number
  strengthAge: number
  strengthAges: AgeSample
  signals: Signals
  /** Which policies computed its stability and its signals. See `packProvenance`. */
  provenanceRetrievability: Provenance
  provenanceSalience: Provenance
  validFrom?: Date
  validTo?: Date
  supersededBy?: number
  supersededAt?: Date
  endedReason?: string
  recheck?: string
  confirmedAt?: Date
  occurrence?: string
  /** Moves on whenever a field of the entry changes, and not when it is used. */
  revision?: number
}

export const validityOf = ({ engine, validFrom, validTo, supersededAt, supersededBy, endedReason }: GraphNode): Validity | undefined =>
  !validFrom && !validTo && !supersededAt && supersededBy === undefined && endedReason === undefined ? undefined : {
    ...(validFrom && { from: validFrom }), ...(validTo && { to: validTo }), ...(supersededAt && { supersededAt }),
    ...(supersededBy !== undefined && { supersededBy: { engine, id: String(supersededBy) } }), ...(endedReason !== undefined && { endedReason }),
  }

export interface GraphEdgeWrite {
  from: number
  to: number
  /** Defaults to `''`, an untyped link. */
  kind?: string
  /** Defaults to 1. */
  weight?: number
  /** Write the reverse link too. Defaults to false. */
  symmetric?: boolean
  /** Whether the link helps keep its entries. Defaults to true. `null` keeps what a stored link has. */
  connects?: boolean | null
  /** Add to the weight of a stored link. Defaults to true. */
  accumulate?: boolean
}

export interface GraphNodeWrite {
  engine: string
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: Grade
  initialStability: number
  /** How far this write moves the engine's position. */
  advance: number
  metadata?: Metadata
  signals?: Signals
  provenanceRetrievability?: Provenance
  provenanceSalience?: Provenance
  /** Whether a stored entry takes the grade. Defaults to true. */
  gradeStated?: boolean
  /** Whether a stored entry takes the headline. Defaults to true. */
  headlineStated?: boolean
  validFrom?: Date
  validTo?: Date
  /** Start for an entry that has none. */
  validFromIfUnset?: Date
  recheck?: string
  occurrence?: string
  /** Use the metadata for a new entry only. */
  keepStoredMetadata?: boolean
}

export interface GraphTouch {
  id: number
  stability: number
  provenanceRetrievability?: Provenance
  /** Defaults to 5. */
  difficulty?: number
}

export interface GraphNeighbour {
  node: GraphNode
  from: number
  kind: string
  weight: number
  age: number
  ages: AgeSample
}

/** One use of an entry, for fitting a retention curve. */
export interface ReviewWrite {
  nodeId: number
  /** The same for all that one read used. */
  batchId: string
  preAge: number
  preStability: number
  preDifficulty: number
  preStrength: number
  preStrengthAge: number
  reviewGrade?: number
  postStability: number
  postDifficulty: number
  provenanceRetrievability?: Provenance
  /** What a judge said of it. Absent if none answered. */
  verified?: boolean
}

export interface Review extends ReviewWrite {
  id: number
  engine: string
  createdAt: Date
  provenanceRetrievability: Provenance
}

export interface GraphWriteBack {
  touches: readonly GraphTouch[]
  edges: readonly GraphEdgeWrite[]
  reviews: readonly ReviewWrite[]
  reviewLogCap: number
}

export interface NeighbourRequest {
  ids: readonly number[]
  limitPerKind: number
  includedKinds?: readonly string[]
  excludedKinds?: readonly string[]
  /** Most neighbors of all kinds together. */
  maxNeighbours?: number
}

export interface PrecedingRequest {
  beforeId: number
  scope?: string
  /** Only entries with this metadata value. State both or neither. */
  metadataKey?: string
  metadataValue?: string
}

export function checkPreceding({ metadataKey, metadataValue }: PrecedingRequest): void {
  if ((metadataKey === undefined) !== (metadataValue === undefined)) throw new ArgumentError(`A preceding request names a metadata ${metadataKey === undefined ? 'value without a key' : 'key without a value'}; state both, or neither.`)
}

export interface GraphSupersession {
  superseded: number
  /** Leave out to record when it ended without naming what took its place. */
  by?: number
  at: Date
}

export interface GraphEnd {
  id: number
  reason: string
  at: Date
  by?: number
  expectedRevision?: number
}
export interface GraphEndResult {
  /** `refused` if another entry had already taken its place. */
  outcome: 'ended' | 'already-ended' | 'changed' | 'refused' | 'missing'
  revision?: number
}

export interface GraphConfirm {
  id: number
  at: Date
  expectedRevision?: number
}
export interface GraphConfirmResult {
  outcome: 'stamped' | 'unchanged' | 'changed' | 'ended' | 'missing'
  revision?: number
}

export interface OperationKey {
  key: string
  taskKey: string
  kind: OperationKind
  /** Tells whether a repeated call says the same. */
  fingerprint: string
  at: Date
  expiresAt: Date
}

export interface GraphReceipt extends OperationKey {
  nodeId: number
  revision: number
  outcome: OperationOutcome
}

export interface Keyed<T> {
  value: T
  /** The key had already answered, and nothing was written. */
  replayed: boolean
  /** Absent if the call wrote nothing. */
  receipt?: GraphReceipt
}

export interface GraphPredecessor {
  id: number
  expectedRevision?: number
}
export interface GraphPredecessorResult {
  id: number
  standing: 'ended' | 'unmoved' | 'changed' | 'refused' | 'missing'
  revision?: number
}
export interface GraphSupersedeResult {
  applied: boolean
  successorId?: number
  successorRevision?: number
  predecessors: GraphPredecessorResult[]
  replayed: boolean
  receipt?: GraphReceipt
}

export interface TypedLink {
  from: number
  to: number
  kind: string
}

export interface GraphLink extends TypedLink {
  weight: number
  age: number
  ages: AgeSample
  connects: boolean
}

export interface GraphExport {
  nodes: GraphNode[]
  links: GraphLink[]
  subjects: Map<number, string[]>
}

export interface GraphNodeImport {
  scope: string
  headline: string
  content: string
  grade: Grade
  createdAt: Date
  recallCount: number
  stability: number
  difficulty: number
  signals: Signals
  provenanceRetrievability: Provenance
  provenanceSalience: Provenance
  metadata?: Metadata
  subjects: readonly string[]
  age: number
  ages: AgeSample
  validFrom?: Date
  validTo?: Date
  supersededAt?: Date
  endedReason?: string
  recheck?: string
  confirmedAt?: Date
  occurrence?: string
}

/** Exact filters for `list`. All that are given have to match. */
export interface Which {
  ids?: readonly number[]
  scope?: string
  content?: string
  occurrence?: string
  /** Every key with its value, or with any value for `true`. */
  metadata?: Readonly<Record<string, string | true>>
  /** Only entries with a `recheck`. */
  rechecked?: boolean
}

/** Fields that `restate` can change. Leave out to keep one, `null` clears it. */
export interface Restated {
  headline?: string
  grade?: Grade
  metadata?: Metadata | null
  occurrence?: string
  signals?: Signals
  provenanceSalience?: Provenance
  /** Why it ended, for one that has ended. `null` leaves it ended without a reason. */
  endedReason?: string | null
}

/**
 * Keeps the data of graph engines. A method can answer at once or with a promise. Every method is one step: either all of it is
 * written or nothing.
 */
export interface GraphStore {
  /** Execute graph steps on the same connection, rolling back on any throw. */
  atomic?(work: (within: GraphStore) => Generator<unknown, void, unknown>, cancel?: Cancel): Awaitable<void>
  /** Immediate predecessors of these entries, in ID order. */
  replacedBy?(engine: string, ids: readonly number[], cancel?: Cancel): Awaitable<GraphNode[]>
  /** Insert an entry or refresh the one with the same task, scope, content and occurrence. Moves the engine's position. */
  upsert(write: GraphNodeWrite, cancel?: Cancel): Awaitable<number>
  /** Find by words, best first, with authoritative entries in any case. Without a query, the most recently used. */
  seed(engine: string, taskKey: string, scope: string | undefined, query: string | undefined, limit: number, cancel?: Cancel): Awaitable<GraphNode[]>
  /** Strongest first. */
  neighbours(engine: string, taskKey: string, request: NeighbourRequest, cancel?: Cancel): Awaitable<GraphNeighbour[]>
  get(engine: string, id: number, cancel?: Cancel): Awaitable<GraphNode | undefined>
  preceding(engine: string, taskKey: string, request: PrecedingRequest, cancel?: Cancel): Awaitable<GraphNode | undefined>
  removeEdges(engine: string, taskKey: string, scope: string | undefined, kinds: readonly string[], cancel?: Cancel): Awaitable<number>
  /** Refresh entries that haven't ended. */
  touch(engine: string, touches: readonly GraphTouch[], cancel?: Cancel): Awaitable<void>
  /** Write one edge, optionally in both directions. */
  link?(engine: string, from: number, to: number, kind: string | undefined, weight: number, symmetric: boolean, cancel?: Cancel): Awaitable<void>
  linkMany(engine: string, edges: readonly GraphEdgeWrite[], cancel?: Cancel): Awaitable<void>
  writeBack(engine: string, work: GraphWriteBack, cancel?: Cancel): Awaitable<void>
  /** Delete entries past this age in units of their stability, or created more than `olderThan` milliseconds ago. `unset` is the stability of one that has none. */
  prune(engine: string, taskKey: string, scope: string | undefined, maxAgeOverStability: number | undefined, olderThan: number | undefined, unset?: number, cancel?: Cancel): Awaitable<number>
  delete(engine: string, ids: readonly number[], cancel?: Cancel): Awaitable<number>
  forget(engine: string, taskKey: string, scope: string | undefined, cancel?: Cancel): Awaitable<void>
  recordReviews(engine: string, reviews: readonly ReviewWrite[], cap: number, cancel?: Cancel): Awaitable<void>
  reviews(engine: string, cancel?: Cancel): Awaitable<Review[]>
  /** Replace the subjects of an entry. */
  recordSubjects(engine: string, nodeId: number, subjects: readonly string[], cancel?: Cancel): Awaitable<void>
  /** Latest first. */
  nodesBySubject(engine: string, taskKey: string, scope: string | undefined, subject: string, limit: number, cancel?: Cancel): Awaitable<number[]>
  /** Most used first. */
  knownSubjects(engine: string, taskKey: string, scope: string | undefined, limit: number, cancel?: Cancel): Awaitable<string[]>

  count?(engine: string, taskKey: string, scope: string | undefined, cancel?: Cancel): Awaitable<GraphCountsKept>
  /** Holds valid time. Returns how many it ended. */
  supersede?(engine: string, supersessions: readonly GraphSupersession[], cancel?: Cancel): Awaitable<number>
  end?(engine: string, end: GraphEnd, cancel?: Cancel): Awaitable<GraphEndResult>
  confirm?(engine: string, confirm: GraphConfirm, cancel?: Cancel): Awaitable<GraphConfirmResult>
  /** Current entries with a `recheck` that weren't confirmed since, never confirmed ones first. */
  due?(engine: string, taskKey: string, scope: string | undefined, notConfirmedSince: Date, now: Date, limit: number, cancel?: Cancel): Awaitable<GraphNode[]>
  linksAmong?(engine: string, taskKey: string, ids: readonly number[], kinds: readonly string[], cancel?: Cancel): Awaitable<TypedLink[]>
  receipt?(engine: string, taskKey: string, key: string, now: Date, cancel?: Cancel): Awaitable<GraphReceipt | undefined>
  upsertKeyed?(write: GraphNodeWrite, key: OperationKey, cancel?: Cancel): Awaitable<Keyed<number>>
  linkKeyed?(engine: string, from: number, to: number, kind: string, weight: number, key: OperationKey, cancel?: Cancel): Awaitable<Keyed<boolean>>
  confirmKeyed?(engine: string, confirm: GraphConfirm, key: OperationKey, cancel?: Cancel): Awaitable<Keyed<GraphConfirmResult>>
  endKeyed?(engine: string, end: GraphEnd, key: OperationKey, cancel?: Cancel): Awaitable<Keyed<GraphEndResult>>
  /** Store the successor and end the predecessors, or write nothing at all. */
  supersedeWith?(successor: GraphNodeWrite, predecessors: readonly GraphPredecessor[], reason: string | undefined, at: Date, key: OperationKey | undefined, cancel?: Cancel): Awaitable<GraphSupersedeResult>
  /** Holds occurrences. */
  find?(engine: string, taskKey: string, scope: string, content: string, occurrence: string | undefined, cancel?: Cancel): Awaitable<GraphNode | undefined>
  /** Delete those that are as they were judged, and return their IDs. */
  deleteIfUnchanged?(engine: string, judged: readonly GraphNode[], cancel?: Cancel): Awaitable<number[]>
  exportTask?(engine: string, taskKey: string, scope: string | undefined, cancel?: Cancel): Awaitable<GraphExport>
  /** Insert entries as they were. One that is there already stays as it is. */
  importNodes?(engine: string, taskKey: string, nodes: readonly GraphNodeImport[], cancel?: Cancel): Awaitable<{ id: number; inserted: boolean }[]>
  importLinks?(engine: string, links: readonly GraphLink[], cancel?: Cancel): Awaitable<number>
  close?(): Awaitable<void>
}

export type GraphCountsKept = { entries: number; authoritative: number; links: number; subjects: number }

type Needed = 'atomic' | 'replacedBy' | 'supersede' | 'end' | 'confirm' | 'due' | 'supersedeWith' | 'find' | 'exportTask' | 'importNodes' | 'importLinks'

// Previous Node files may have additional link columns. Only maintenance code reads them.
interface LegacyColumns { note?: string; seen?: string; derived?: boolean }
export type StoredLink = GraphLink & LegacyColumns
export type StoredNeighbour = GraphNeighbour & Pick<LegacyColumns, 'note'>
export type StoredEdgeWrite = GraphEdgeWrite & LegacyColumns
export type StoredExport = Omit<GraphExport, 'links'> & { links: StoredLink[] }

/** Internal operations for store maintenance and reading previous file formats. */
export interface EntryStore extends Omit<GraphStore, Needed | 'link'>, Required<Pick<GraphStore, Needed>> {
  neighbours(engine: string, taskKey: string, request: NeighbourRequest): Awaitable<StoredNeighbour[]>
  linkMany(engine: string, edges: readonly StoredEdgeWrite[]): Awaitable<void>
  exportTask(engine: string, taskKey: string, scope: string | undefined): Awaitable<StoredExport>
  importLinks(engine: string, links: readonly StoredLink[]): Awaitable<number>
  /** In the order they were first written. */
  list(engine: string, taskKey: string, which: Which): Awaitable<GraphNode[]>
  /** Links from or to these entries, in the order of their IDs. */
  edges(engine: string, ids: readonly number[], kinds?: readonly string[]): Awaitable<StoredLink[]>
  restate(engine: string, id: number, fields: Restated): Awaitable<void>
  unlink(engine: string, links: readonly TypedLink[]): Awaitable<void>
  /** Clear the end of an entry and what took its place. */
  reopen(engine: string, id: number): Awaitable<void>
  subjectsOf(engine: string, nodeId: number): Awaitable<string[]>
  /** The highest ID ever given, after setting aside all up to `least`. */
  numbered(least?: number): Awaitable<number>
  /** Texts kept for a task by name. `undefined` deletes one. */
  note(engine: string, taskKey: string, name: string, value: string | undefined): Awaitable<void>
  notes(engine: string, taskKey: string, prefix: string): Awaitable<{ name: string; value: string }[]>
  /**
   * `seed`, but each entry can also be found by its other wordings. These are entries of the engine `cues`, and the occurrence of
   * each begins with `cue/` and the ID of the entry it is for. An entry comes once, by whatever matches best. Without this the two
   * are searched one after the other.
   */
  seedWithCues?(engine: string, cues: string, taskKey: string, scope: string | undefined, query: string | undefined, limit: number): Awaitable<GraphNode[]>
  /** Drop what an index still holds of the words of deleted entries. */
  tidy?(): Awaitable<void>
  /**
   * Synchronous transaction for local maintenance. Engine batches use `atomic`.
   */
  transaction?<T>(work: () => T): T
}

// Counts include the final cancellation argument. Check these against the interface, including optional parameters.
export type Calls<T> = {
  [K in Exclude<keyof T, 'close'>]-?: NonNullable<T[K]> extends (...args: infer P) => unknown ? Required<P>['length'] : never
}

export const graphCalls = {
  atomic: 2, replacedBy: 3,
  upsert: 2, seed: 6, neighbours: 4, get: 3, preceding: 4, removeEdges: 5,
  touch: 3, link: 7, linkMany: 3, writeBack: 3, prune: 7, delete: 3,
  forget: 4, recordReviews: 4, reviews: 2, recordSubjects: 4, nodesBySubject: 6, knownSubjects: 5,
  count: 4, supersede: 3, end: 3, confirm: 3, due: 7, linksAmong: 5,
  receipt: 5, upsertKeyed: 3, linkKeyed: 7, confirmKeyed: 4, endKeyed: 4, supersedeWith: 6,
  find: 6, deleteIfUnchanged: 3, exportTask: 4, importNodes: 4, importLinks: 3,
} satisfies Calls<GraphStore>

/** Bind a call's signal to every graph step, including steps taken inside a policy or a generator. */
export function forSignal(store: GraphStore, cancel: Cancel): GraphStore {
  const result: GraphStore = Object.create(store)
  for (const [name, count] of Object.entries(graphCalls)) {
    const method = Reflect.get(store, name)
    if (typeof method !== 'function') continue
    Object.defineProperty(result, name, { enumerable: true, value(...args: unknown[]) {
      cancel.signal?.throwIfAborted()
      args[count - 1] ??= cancel
      return Reflect.apply(method, store, args)
    } })
  }
  return result
}

/** Like the optional constructor argument in .NET, omission means true. A read by ID explicitly has no match verdict. */
export const matchedIn = (node: GraphNode): boolean | undefined => Object.hasOwn(node, 'matched') ? node.matched : true
