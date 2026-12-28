// Public write, query and result types. Configurable policies live in policies/.

/**
 * Associative entries can fade. Authoritative entries never fade and always include their full text when
 * returned.
 */
export type Grade = 'associative' | 'authoritative'

/** Input for `remember`. Supply at least `taskKey`, `scope` and `content`. */
export interface MemoryWrite {
  /** The task that owns this entry. Links and replacements stay within the task. */
  taskKey: string
  /** A group within the task, such as a conversation or topic. */
  scope: string
  /**
   * Original, nonblank text. Repeating the same entry during an overlapping validity period refreshes it. A new
   * period can create a new ID.
   */
  content: string
  /**
   * Stable event ID, such as a message ID. Without one, `by`, `at` or `story` triggers an event identity that also
   * includes `source`.
   */
  occurrence?: string
  /** Application-defined category such as `'promise'`. Identical text in a different kind gets its own ID. */
  kind?: string
  /** Speaker or author. */
  by?: string
  /** When the event happened. Use `validFrom` to set when a fact became true. */
  at?: Date
  /** Reference to the original message, file or document. Store line or page numbers in `metadata`. */
  source?: string
  /** Story name for chronological retrieval with `retrace`. */
  story?: string
  /** Comment returned with the entry. Search ignores this field. */
  note?: string
  /** Source entry IDs. Use these for evidence, context or the event that prompted a reaction. */
  from?: number[]
  /**
   * Mark generated content. Requires `from`. Current recall hides stale derivations. Forgetting a source deletes
   * dependent entries. Lookup normally returns the originals.
   */
  derived?: true
  /** Additional search phrases. Replaces the list. Pass `[]` to clear it. */
  foundBy?: string[]
  /** Review instruction for your application. Use `due` to list entries and `confirm` to record a review. */
  recheck?: string
  /** Display text. Defaults to a short opening excerpt or the full content for a new authoritative entry. */
  headline?: string
  /** Retention and display policy. Defaults to `'associative'` unless an enabled annotator grades a new entry. */
  grade?: Grade
  /** Application data. Replaces all prior application metadata. Pass `{}` to clear it. */
  metadata?: Record<string, string>
  /**
   * Bookkeeping for the code that writes this entry, for example JSON with the IDs it refers to. Search ignores it.
   * A read with `where` leaves it out, since it can name entries that the filter hides.
   */
  internal?: string
  /**
   * Defaults applied only on insertion. Explicit top-level values take precedence. Use this to avoid overwriting
   * prior annotations on a repeat write.
   */
  ifNew?: Pick<MemoryWrite, 'grade' | 'metadata' | 'headline' | 'note' | 'recheck'>
  /** First valid instant, inclusive. A new replacement normally starts at a usable event time or the current time. */
  validFrom?: Date
  /** First invalid instant, exclusive. */
  validTo?: Date
  /** IDs this entry replaces. Predecessors remain readable with `validity: 'history'`. */
  supersedes?: number[]
  /**
   * Why this entry replaces those in `supersedes`. Readers see it in `earlier`. Search ignores it. Omission
   * preserves an existing reason.
   */
  reason?: string
  /** Explicit links to entries in this task. Links don't end entries. */
  links?: MemoryLink[]
}

/** Fields that `amend` can change by ID. Only `taskKey` is required. Omitted fields stay unchanged. */
export type Amendment = Pick<MemoryWrite, 'taskKey' | 'by' | 'at' | 'source' | 'story' | 'note' | 'foundBy' | 'headline' | 'grade' | 'metadata'>

/** An explicit relationship to another entry in the same task. */
export interface MemoryLink {
  to: number
  /** Relationship from this entry to the target, for example `'disputes'` or `'amends'`. */
  kind: string
  /** Create a reverse link too. Defaults to false. */
  symmetric?: boolean
  /** Mark an inferred link. A later explicit link of the same kind takes precedence. */
  derived?: true
  /** Optional explanation shown with the link. */
  note?: string
}

/** A one-way incoming link from another result. */
export interface MemoryLinkedBy {
  from: number
  kind: string
  note?: string
}

/** Entry ID and results of optional post-commit model work. */
export interface WriteResult {
  id: number
  /** Whether this write stored a vector for the entry. Run `reindex` with an embedder to fill gaps. */
  embedded: boolean
  /** Whether this write saved an annotation, even one with no subjects. Repeat the write to retry. */
  annotated: boolean
}

/**
 * `'itself'` returns derived matches. `'sources'` substitutes their originals when available in this scope and
 * kind. Hidden originals suppress the derived text. `'nothing'` excludes derived matches and traversal paths.
 */
export type DerivedAs = 'itself' | 'sources' | 'nothing'

/** Select entries valid now, valid at a given instant or from the entire history. */
export type Reading = 'current' | 'history' | Date

/** Return headlines, matching passages when available, or full content. */
export type Detail = 'headline' | 'matching' | 'full'

/**
 * Synchronous display filter. Traversal can still pass through a hidden entry. The results name no hidden entry, so
 * filter the returned array yourself if you only want to select and still need every reference.
 */
export type Where = (entry: MemoryEntry) => boolean

/** Search options for `recall` and the initial step of `walk`. */
export interface MemoryQuery {
  taskKey: string
  /** Limit initial matches to one scope. Defaults to the entire task. Following ties can cross scopes. */
  scope?: string
  /** Search terms. Omit or leave blank to start from recent activity. */
  query?: string
  /** Restrict results to one kind, including isolated entries. Defaults the lens to `'lookup'`. */
  kind?: string
  where?: Where
  /** Maximum page size. Defaults to `sizes.page` (10). `Infinity` removes the page limit. */
  limit?: number
  /** Text to include. Defaults to `'headline'`. Open a result with `expand` to read it in full. */
  detail?: Detail
  /** Maximum matching passage length. Defaults to `sizes.passage` (400 characters). */
  passageLength?: number
  /**
   * Skip results that exceed this text budget. The first and all authoritative results can exceed it. Unlimited by
   * default.
   */
  charBudget?: number
  /** Defaults to `'current'`. Supply a Date for a historical snapshot or `'history'` for all periods. */
  validity?: Reading
  /**
   * `'lookup'` ranks matches without learning. `'wander'` makes `recall` return only the matches a walk starts from.
   * Pass the query to `walk` to follow their ties. With no lens or kind, recall also follows ties and learns from
   * results.
   */
  lens?: string
  /** Names of configured search channels. Overrides the lens filter. `['words']` skips query embedding. */
  channels?: string[]
  /** Name from `MemoryOptions.rankings`. Overrides the lens and memory rankings for this call. */
  ranking?: string
  /**
   * Override how this recall handles generated entries. Defaults to `'sources'` for lookup and `'itself'` for
   * ordinary recall.
   */
  derived?: DerivedAs
  /** Include candidate ranks, measures and outcomes. Defaults to false. */
  explain?: boolean
}

/** Options for opening a single entry and following its ties. */
export interface ExpandOptions {
  /** Distance to follow ties. Defaults to 1. The lens or `sizes.hops` (2) caps normal traversal. */
  hops?: number
  /** Neighbor detail. Defaults to `'headline'`. The target always includes full content. */
  detail?: 'headline' | 'full'
  /** Defaults to `sizes.expand` (unlimited). */
  charBudget?: number
  validity?: Reading
  where?: Where
  lens?: string
  /** Follow only the listed tie kinds. */
  kinds?: string[]
  /** Return an empty page if the ID belongs to another task. */
  taskKey?: string
  /** Set false for automatic opens to prevent learning. Defaults to true. */
  chosen?: boolean
  /** Pass the result's `reach` to strengthen the last tie when `learning.walked` is enabled. */
  via?: Reach
}

/** Full stored entry passed to filters and available through `Changes.entry`. */
export interface MemoryEntry {
  id: number
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: Grade
  kind?: string
  metadata?: Record<string, string>
  /** Bookkeeping of the code that wrote the entry. Absent on every result of a read with `where`. */
  internal?: string
  occurrence?: string
  /** Time of first insertion, independent of the event time. */
  written: Date
  /** Local dates in `YYYY-MM-DD` format from events and their sources, sorted and deduplicated. */
  days: string[]
  by?: string
  at?: Date
  source?: string
  story?: string
  note?: string
  derived?: true
  /** Isolated kind. Normal recall skips it unless the query names this kind. */
  apart?: true
  recheck?: string
  /** Last review time recorded by `confirm`. */
  confirmed?: Date
  validity?: Validity
  /** Version for conditional writes. Compare it inside `change` after waiting. Reads alone don't advance it. */
  revision: number
}

/** Validity interval and replacement history. Missing bounds are open. */
export interface Validity {
  /** First valid instant, inclusive. */
  from?: Date
  /** First instant when this entry is no longer valid. */
  end?: Date
  /** ID of the replacement. Absent on a result whose replacement `where` hides. */
  supersededBy?: number
  /** Reason recorded on the ended or replaced entry, if supplied. */
  endedReason?: string
}

/**
 * Path to a result reached by following ties or substituting an original. A path can lead through entries that
 * `where` hides. It doesn't name them.
 */
export interface Reach {
  /** Number of ties from the starting entry. */
  steps: number
  /** Starting entry ID. Absent when `where` hides that entry. */
  origin?: number
  /** Previous entry ID on the path. Absent when `where` hides that entry. */
  from?: number
  kind: string
  weight: number
  /** Explanation attached to the last tie, if any. Absent when `where` hides the previous entry. */
  note?: string
}

export interface Passage {
  text: string
  /** Zero-based offset in the full content. */
  start: number
  /** Full text length in UTF-16 code units. */
  contentLength: number
}

/** A result with display text, match signals, history and references. */
export interface MemoryItem extends Omit<MemoryEntry, 'content'> {
  /** Full text for `detail: 'full'`, authoritative items and the entry opened by `expand`. */
  content?: string
  /** Matching excerpt for `detail: 'matching'`. A match outside the content can have no passage. */
  passage?: Passage
  /** Weighted coverage of query words from 0 to 1. Rare words count more. This excludes semantic similarity. */
  score?: number
  /**
   * Match signal from a channel. Results reached only by ties or subjects start at 0. Substituted originals can
   * inherit a derived match's value.
   */
  relevance: number
  /** Current retention, from 0 to 1. Authoritative entries have 1. */
  retrievability: number
  /** Number of ties. */
  degree: number
  /** Direct source IDs, without those that `where` hides. */
  from?: number[]
  /**
   * Source IDs whose validity, attribution, day, story or note changed. An empty array means that only sources
   * hidden by `where` changed.
   */
  changed?: number[]
  /** Replaced entries, starting with direct predecessors. SQLite follows up to 100 levels. */
  earlier?: Earlier[]
  /** Additional search phrases, included with full text when present. */
  foundBy?: string[]
  /** Outgoing links to other items on the page. */
  links?: MemoryLink[]
  /** Incoming links from other results. Reciprocal links appear in `links`. */
  linkedBy?: MemoryLinkedBy[]
  reach?: Reach
}

/** One earlier version of a result. */
export interface Earlier {
  id: number
  headline: string
  /** Earlier text, included when the result itself has full content. */
  content?: string
  /** Event time, falling back to the first write time. */
  at: Date
  end: Date
  /** Why this version ended. Absent if no reason was recorded. */
  reason?: string
}

/** A result page. Only `recall` provides search diagnostics. */
export interface MemoryRecall {
  items: MemoryItem[]
  /**
   * Active channels for a recall. A missing `meaning` channel indicates that semantic search was unavailable or
   * skipped.
   */
  channels?: string[]
  /** Whether the judge selected any candidates. Absent without a verdict. */
  answered?: boolean
  /** Diagnostics for the candidate pool when `explain` is true. */
  candidates?: RecallCandidate[]
}

export interface RecallCandidate {
  id: number
  headline: string
  /** Rank within each channel that ordered this result, starting at 1. */
  places: Record<string, number>
  /** Channel-specific values. `meaning` is similarity from 0 to 1. Calibrate cutoffs with your embedder. */
  measures: Record<string, number>
  hop: number
  /**
   * `cut` missed the page limit. `budget` exceeded the text budget. `unanswering` failed verification in only mode.
   * `sources` indicates substitution. `outside` covers ineligible entries. `dropped` means the ranking omitted it.
   */
  outcome: 'returned' | 'cut' | 'budget' | 'unanswering' | 'sources' | 'outside' | 'dropped'
  /** Whether the judge selected this candidate. Absent if the judge didn't evaluate it. */
  verified?: boolean
}

export interface WalkOptions {
  /** Number of new items to open per step. Defaults to 3. */
  seedsPerStep?: number
  /** Expansion distance per item. Defaults to 1. */
  hops?: number
  /** Maximum distinct items. Defaults to twice the initial result count. */
  maxItems?: number
  /**
   * Choose the next items to open. Explicit choices can refresh entries. Defaults to automatic expansion of the
   * first new items.
   */
  choose?: (step: WalkStep) => Iterable<MemoryItem>
}

export interface WalkStep {
  /** Step number starting at 1 for the initial recall. */
  number: number
  /** All items collected so far. */
  items: MemoryItem[]
  /** Items added in this step. */
  newItems: MemoryItem[]
  /** Count of headlines upgraded to full content in this step. */
  opened: number
}

/** Exact filters for `entries`. All supplied conditions must match. */
export interface EntriesQuery {
  taskKey: string
  ids?: number[]
  scope?: string
  /** Match the original text exactly. */
  content?: string
  kind?: string
  /** Match the stored event ID, including on ended entries. */
  occurrence?: string
  /** Match this story name, or any entry that names a story with `true`. */
  story?: string | true
  source?: string
  /** Require every supplied key and value to match. */
  metadata?: Record<string, string>
  where?: Where
  /** Defaults to `'history'`, including ended and future entries. */
  validity?: Reading
}

export interface AroundOptions {
  /** Number of visible entries before the target. Defaults to 3. */
  before?: number
  /** Number of visible entries after the target. Defaults to 3. */
  after?: number
  /** Only visible entries count toward the requested context. */
  where?: Where
  /** Return an empty array if the target belongs to another task. */
  taskKey?: string
}

export interface DueQuery {
  taskKey: string
  scope?: string
  /** Skip entries confirmed at or after this date. Omit to include all review times. */
  since?: Date
  where?: Where
  /** Maximum items to return. Defaults to all. */
  limit?: number
}

/** A directed connection between entries, explicit or automatic. */
export interface MemoryTie {
  from: number
  to: number
  kind: string
  weight: number
  note?: string
  /** True for a generated tie that no writer has claimed. */
  derived?: true
}

/** A text that finds an entry: its content or one of its `foundBy` phrases. */
export interface MemoryText {
  /** Entry ID, the same for all texts of one entry. */
  id: number
  text: string
  /** Stored vector. Absent if the text was never embedded. */
  vector?: Float32Array
  /** Model that made the vector. Only compare vectors of the same model. */
  model?: string
}

export interface MemorySource {
  scope: string
  /** Source reference, absent for entries without one. */
  source?: string
  entries: number
  /** Latest event time in this group, falling back to insertion time. */
  latest: Date
}

/** A possible predecessor for the proposed write. Inspect it before replacing anything. */
export interface UpdateCandidate {
  item: MemoryItem
  byWords: boolean
  byMeaning: boolean
}

export interface MemoryCounts {
  entries: number
  authoritative: number
  /** Number below the retention threshold. Some are protected from pruning. */
  faded: number
  links: number
  subjects: number
}

/** Vector provider used for semantic search and similarity links. */
export interface Embedder {
  /** Vector model identifier. Change this when the vector space changes, then run `reindex`. */
  model: string
  /**
   * Return one finite, nonempty vector per text in input order. The role distinguishes stored documents from
   * queries.
   */
  embed: (texts: string[], role: 'document' | 'query') => Promise<ArrayLike<number>[]>
}

/** Send both messages to your model and return its reply as a string. */
export type Ask = (prompt: { system: string; user: string }) => Promise<string>

/**
 * Provider-independent tool definition and local handler. Only send the name, description and schema to the
 * model.
 */
export interface Tool {
  name: string
  /** Instructions for the model. */
  description: string
  /** JSON Schema for the arguments object. */
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  /**
   * Accept an object or its JSON text. Return text for the model. Invalid arguments typically produce JSON with an
   * `error` field.
   */
  run(given: unknown): Promise<string>
}
