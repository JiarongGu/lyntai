// What goes into an engine and what comes out of it.

/**
 * Associative entries can fade. Authoritative entries never fade and always include their full text when
 * returned.
 */
export type Grade = 'associative' | 'authoritative'

/** What took part in a write or a recall. */
export type Source = 'lexical' | 'semantic' | 'curated' | 'graph' | 'similarity' | 'annotation'
const sources: Source[] = ['lexical', 'semantic', 'curated', 'graph', 'similarity', 'annotation']

/** Each source once, in a fixed order. */
export const ranOf = (...ran: (Source | false | undefined)[]): Source[] => sources.filter((source) => ran.includes(source))

/** An entry of an engine. An ID means an entry only in the engine that wrote it. */
export interface MemoryRef {
  engine: string
  id: string
}

export const isSameRef = (a: MemoryRef, b: MemoryRef): boolean => a.engine === b.engine && a.id === b.id
/** A key for maps and sets, since two refs of one entry are different objects. */
export const refKey = ({ engine, id }: MemoryRef): string => `${engine}\u001f${id}`

export type Metadata = Readonly<Record<string, string>>

/** Numbers noted of an entry as it was written, such as its salience. */
export type Signals = Readonly<Record<string, number>>

/** Select entries valid now, valid at a given instant or from the entire history. */
export type Reading = 'current' | 'history' | Date

/** An entry this write links to, stated by its writer. */
export interface DeclaredLink {
  to: MemoryRef
  /** Relationship from the write to the target. `''` for an untyped one. */
  kind: string
  /** Create a reverse link too. Defaults to false. */
  symmetric?: boolean
}

export interface MemoryWrite {
  taskKey: string
  scope: string
  content: string
  /** Display text. Defaults to a short opening excerpt, or the content of an authoritative entry. */
  headline?: string
  /** Leave out to keep the stored grade, or associative for a new entry. */
  grade?: Grade
  /** Replaces the stored metadata. Leave out to keep it. */
  metadata?: Metadata
  /** First valid instant, inclusive. */
  validFrom?: Date
  /** First invalid instant, exclusive. */
  validTo?: Date
  /** Entries this one takes the place of. They remain readable as history. */
  supersedes?: readonly MemoryRef[]
  /** Current entries this one contradicts. Both stay. */
  disputes?: readonly MemoryRef[]
  /** Current entries this one adds to. Both stay. */
  amends?: readonly MemoryRef[]
  links?: readonly DeclaredLink[]
  /** How your application can check the entry again. At most 2,000 characters. */
  recheck?: string
  /** A key for this call, 1 to 200 characters. Repeating the call with it returns the receipt and writes nothing. */
  operationKey?: string
  /** Use `grade` for a new entry only. */
  keepStoredGrade?: boolean
  /** Use `metadata` for a new entry only. */
  keepStoredMetadata?: boolean
  /** Tells entries in the same words apart, 1 to 200 characters. Such as the ID of the message. */
  occurrence?: string
}

/** Return headlines, matching passages or full content. */
export type Detail = 'headline' | 'full' | 'matching'

export interface MemoryQuery {
  taskKey: string
  scope?: string
  query?: string
  limit?: number
  /** Skip results that exceed this many characters. The first and all authoritative results can exceed it. */
  charBudget?: number
  /** Name of a configured ranking. */
  ranking?: string
  /** Defaults to `'headline'`. */
  detail?: Detail
  /** Include what became of every candidate. Defaults to false. */
  explain?: boolean
  /** Defaults to `'current'`. */
  validity?: Reading
  /** `'lookup'`, `'wander'` or a lens of your own. */
  lens?: string
  /** Longest matching passage for `detail: 'matching'`. Defaults to 400 characters. */
  spanChars?: number
}

/** The passage of an entry that answers the query. */
export interface Span {
  text: string
  /** Zero-based offset in the content. */
  start: number
  contentLength: number
}

export interface Validity {
  /** First valid instant, inclusive. */
  from?: Date
  /** Stated end, exclusive. */
  to?: Date
  /** When another entry took its place. */
  supersededAt?: Date
  supersededBy?: MemoryRef
  endedReason?: string
}

/** Whichever of the stated end and the replacement came first. */
export const endOf = ({ to, supersededAt: at }: Validity): Date | undefined => (to && at ? (to < at ? to : at) : (to ?? at))

export function isValidAt(validity: Validity, at: Date): boolean {
  const end = endOf(validity)
  return (!validity.from || validity.from <= at) && (!end || at < end)
}

export const admits = (reading: Reading, validity: Validity | undefined, now: Date): boolean =>
  reading === 'history' || !validity || isValidAt(validity, reading === 'current' ? now : reading)

/** An entry with a reason, or one that ended by the time another began, holds no longer whatever is said again. */
export function hasEndedBy(validity: Validity, start: Date): boolean {
  const end = endOf(validity)
  return validity.endedReason !== undefined || (end !== undefined && end <= start)
}

/** The path to a result that was reached over links. */
export interface Reach {
  /** Number of links from the starting entry. */
  steps: number
  origin: MemoryRef
  /** The entry before this one on the path. */
  from: MemoryRef
  kind: string
  weight: number
}

export type Relation = 'disputes' | 'amends'

export interface ItemRelation {
  relation: Relation
  other: MemoryRef
  /** Whether this item states it of the other one. */
  assertedByThis: boolean
}

export interface EarlierEntry {
  reference: MemoryRef
  headline: string
  content?: string
  at?: Date
  reason?: string
  revision?: string
}

export interface MemoryItem {
  /** Immediate predecessors when the graph was opened with includePredecessors. */
  earlier?: EarlierEntry[]
  reference: MemoryRef
  headline: string
  /** Full text for `detail: 'full'`, authoritative items and the entry opened by `expand`. */
  content?: string
  grade: Grade
  /** Match signal of the channel that found it. 0 for one that was only reached. */
  relevance: number
  /** Current retention, from 0 to 1. */
  retrievability: number
  /** Number of links that help keep it. */
  degree: number
  metadata?: Metadata
  /** Weighted coverage of query words from 0 to 1. Rare words count more. */
  score?: number
  span?: Span
  validity?: Validity
  /** Version for conditional changes. */
  revision?: string
  relations?: ItemRelation[]
  recheck?: string
  confirmedAt?: Date
  occurrence?: string
  reach?: Reach
}

export const limits = { recheckChars: 2000, operationKeyChars: 200, occurrenceChars: 200, spanChars: 400 } as const

export interface MemoryRecall {
  items: MemoryItem[]
  ran: Source[]
  /** Whether any item answers the query. Absent if no judge answered. */
  answered?: boolean
  /** With `explain`, every candidate in order. */
  candidates?: RecallCandidate[]
}

export const emptyRecall = (): MemoryRecall => ({ items: [], ran: [] })

/** Where a channel placed an entry. */
export interface SeedRank {
  source: string
  /** Starts at 1. Entries that a channel finds equally good share a rank. */
  rank: number
  /** The channel's own value. */
  relevance?: number
}

export const rankIn = (ranks: readonly SeedRank[] | null | undefined, source: string): number | undefined => ranks?.find((r) => r.source === source)?.rank

/**
 * `floored` was dropped by the ranking, `cut-by-limit` missed the page, `filtered-by-verifier` was judged not to answer,
 * `cut-by-budget` exceeded the character budget and `outside-validity` doesn't hold at the time asked about.
 */
export type CandidateOutcome = 'returned' | 'floored' | 'cut-by-limit' | 'filtered-by-verifier' | 'cut-by-budget' | 'outside-validity'

export interface RecallCandidate {
  reference: MemoryRef
  outcome: CandidateOutcome
  ranks: SeedRank[]
  hop: number
  /** The ranking's score. Comparable within one recall only. */
  score?: number
  /** Starts at 1. */
  position?: number
  /** Whether the judge says it answers. Absent if it wasn't shown to one. */
  verified?: boolean
}

export type OperationKind = 'remember' | 'relate' | 'confirm' | 'end' | 'supersede'
export type OperationOutcome = 'created' | 'refreshed' | 'applied'

/** What a call with an operation key did. Repeating the call returns the same receipt. */
export interface Receipt {
  key: string
  kind: OperationKind
  reference?: MemoryRef
  revision?: string
  outcome: OperationOutcome
  at: Date
  expiresAt: Date
  /** This answers a repeated call. Nothing was written. */
  replayed: boolean
}

export interface MemoryWriteResult {
  reference: MemoryRef
  ran: Source[]
  receipt?: Receipt
}

export interface Expansion {
  reference: MemoryRef
  /** Distance to follow links. Defaults to 1. The engine or the lens caps it. */
  hops?: number
  charBudget?: number
  /** Defaults to `'headline'` for the entries around it. */
  detail?: Detail
  validity?: Reading
  /** Return an empty page if the entry belongs to another task. */
  taskKey?: string
  lens?: string
  /** Follow only these link kinds. */
  includedKinds?: readonly string[]
  /** Set false for automatic opens to prevent learning. Defaults to true. */
  chosen?: boolean
  /** The path that led to it. A lens that learns walked links strengthens the last one. */
  via?: Reach
}

export interface Ending {
  /** Nonblank explanation stored with the ended entry. */
  reason: string
  /** Defaults to the start of the successor, or now. */
  at?: Date
  successor?: MemoryRef
  expectedRevision?: string
  operationKey?: string
}

export interface EndResult {
  outcome: 'ended' | 'already-ended' | 'changed'
  revision?: string
  receipt?: Receipt
}

/** Store a successor and end those it replaces as one change, each only at the revision you read. */
export interface Supersession {
  successor: MemoryWrite
  predecessors: readonly { entry: MemoryRef; expectedRevision: string }[]
  reason: string
  operationKey?: string
}

export type PredecessorOutcome = 'ended' | 'unmoved' | 'changed' | 'refused' | 'missing'

export interface SupersessionResult {
  /** False if a predecessor stood in the way. Then nothing was written. */
  applied: boolean
  successor?: MemoryRef
  revision?: string
  predecessors: { entry: MemoryRef; outcome: PredecessorOutcome; revision?: string }[]
  ran: Source[]
  receipt?: Receipt
}

export interface ConfirmResult {
  outcome: 'stamped' | 'unchanged' | 'ended' | 'already-ended' | 'changed'
  revision?: string
  receipt?: Receipt
}

export interface Confirmation {
  /** A failed check ends the entry, with `note` as the reason. */
  outcome: 'held' | 'failed'
  at?: Date
  note?: string
  expectedRevision?: string
  operationKey?: string
}

export interface UpdateCandidate {
  item: MemoryItem
  byWords: boolean
  byMeaning: boolean
}

export interface ReindexResult {
  indexed: number
  failed: number
  /** Members of a composite that hold no vectors. */
  skipped: string[]
  /** Entries that an interrupted run had already moved. */
  resumed: number
}

export interface ExportResult {
  exported: number
  links: number
  /** Members of a composite that can't be carried. */
  skipped: string[]
}

export interface ImportResult {
  imported: number
  alreadyPresent: number
  links: number
  /** Links to entries that aren't in the file. */
  linksDropped: number
}

export interface GraphCounts {
  entries: number
  authoritative: number
  links: number
  subjects: number
  /** Entries below the retention threshold. */
  buried?: number
}

/** Which reads refresh what they return. */
export interface Learning {
  /** Refresh what a recall returns. */
  recall: boolean
  /** Refresh an entry that was opened. */
  expand: boolean
  /** Link this many leading results to one another. Defaults to 0. */
  together: number
  /** Weight added each time a pair is returned together. Defaults to 1. */
  weight: number
  /** Strengthen the last link of the path an entry was opened over. Defaults to false. */
  walked: boolean
}

/** Whether an entry holds now, held once or is yet to begin. */
export type Standing = 'current' | 'ended' | 'not-yet-valid'

export interface ViewItem {
  item: MemoryItem
  sourceTask: string
  standing: Standing
}

export interface ViewRecall {
  items: ViewItem[]
  ran: Source[]
}
