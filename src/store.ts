// Storage contracts for the core. The SQLite implementation lives in sqlite/store.ts.

import type { MemoryEntry, MemorySource, MemoryText, MemoryTie } from './types.ts'

/** A stored tie with retention and source tracking information. */
export interface Tie extends MemoryTie {
  /** Memory position when this tie was last strengthened. */
  position: number
  /** Whether the tie helps retain its endpoints. */
  connects: boolean
  /** Snapshot of a source's state when the relationship was recorded. */
  seen?: string
}

/** An entry with its storage and retention state. */
export interface Node extends MemoryEntry {
  /** Position at the last refresh. Subtract it from the current position to get age. */
  position: number
  /** Base age at which retention falls to one half. */
  stability: number
  difficulty: number
  /** Novelty multiplier. Defaults to 1 for an ordinary entry. */
  salience: number
  /** Number of ties. */
  degree: number
  /** Combined weight of ties that help retention. */
  strength: number
  /** Position of the last contributing tie. */
  tiedAt: number
  /** Explicit attribution used to distinguish events independently of application metadata. */
  said: Pick<MemoryEntry, 'by' | 'at' | 'source' | 'story'>
  /** Explicit and replacement end times. `reasonCame` marks a reason supplied with the replacement. */
  ends: { stated?: Date; replaced?: Date; reasonCame?: true }
  /** Time of the last write or amendment. */
  restated: Date
}

/**
 * Fields used to identify repeat writes during overlapping validity intervals. Derived and stated entries are
 * distinct.
 */
export type Identity = Pick<MemoryEntry, 'taskKey' | 'scope' | 'content' | 'occurrence' | 'kind' | 'derived'>

/** Mutable entry fields. Omitted fields keep their values. */
export type Stated = Partial<Pick<MemoryEntry, 'headline' | 'grade' | 'metadata' | 'days' | 'by' | 'at' | 'source' | 'story' | 'note' | 'recheck' | 'internal'>> & { validFrom?: Date; validTo?: Date }

export interface NewNode extends Identity, Stated {
  headline: string
  apart?: true
  position: number
  stability: number
  /** Initial difficulty. Omit to use the store default. */
  difficulty?: number
  salience?: number
  /** Initial insertion time. */
  now: Date
  restated?: Date
  /** Requested import ID. Never reuse an ID assigned before, even after deletion. */
  id?: number
}

/** Task, optional scope and optional kind for a search. Omit kind to exclude isolated entries. */
export interface Among {
  taskKey: string
  scope?: string
  kind?: string
}

/** Exact filters for listing entries. `rechecked` selects those with a review instruction. */
export interface Which {
  taskKey: string
  ids?: number[]
  scope?: string
  content?: string
  kind?: string
  occurrence?: string
  /** A story name, or `true` for any. */
  story?: string | true
  source?: string
  metadata?: Record<string, string>
  rechecked?: boolean
}

export interface Hit {
  id: number
  /** Higher scores are better within a single search. */
  score: number
}

export interface Neighbour {
  id: number
  from: number
  kind: string
  weight: number
  /** Position at the last strengthening of the tie. */
  position: number
  note?: string
}

export interface NewTie {
  from: number
  to: number
  kind: string
  position: number
  weight?: number
  /** Whether the tie helps retain its endpoints. Defaults to true for a new tie. */
  connects?: boolean
  /** Add weight to an existing tie. Defaults to false. */
  adds?: boolean
  /** True for an inferred tie. False makes the tie explicit. Omit to preserve ownership. */
  derived?: boolean
  note?: string
  /** Source state at the time the relationship was recorded. */
  seen?: string
}

/** A source entry with its recorded state at derivation time. */
export interface Source {
  node: Node
  seen?: string
}

/** Synchronous storage contract for a memory engine. `SqliteStore` is the built-in implementation. */
export interface MemoryStore {
  /** Run the callback against one consistent snapshot. */
  reading<T>(work: () => T): T
  /** Commit all callback changes or roll them back together. */
  transaction<T>(work: () => T): T
  /**
   * Attempt a transaction for optional work. Return `undefined` when unavailable or blocked beyond the wait in
   * milliseconds.
   */
  attempt<T>(work: () => T, wait?: number): T | undefined
  close(): void
  /** Remove residual deleted data. Return false if the operation needs a retry. */
  scrub(): boolean

  /** Current memory position and time of the last advance. */
  position(): { at: number; moved?: Date }
  moveTo(at: number, now: Date): void

  /** Return the highest assigned ID. Optionally reserve all IDs through `least` to protect imported references. */
  numbered(least?: number): number
  insert(node: NewNode): number
  /** Apply supplied fields. Set `used` to refresh the entry and `identity` to change its event identity. */
  state(id: number, stated: Stated, how: { now: Date; used?: number; identity?: Identity }): void
  /** Read the requested entries in insertion order. */
  get(ids: Iterable<number>): Node[]
  /** Find entries with the same identity, most recent insertion first. */
  inWords(identity: Identity): Node[]
  /** List matching entries in insertion order, including isolated kinds. */
  list(which: Which): Node[]

  /** Search text and alternate wordings. Return the best hits up to the limit for each grade. */
  search(text: string, among: Among, limit: number): Hit[]
  /** Find recently used entries. */
  latest(among: Among, limit: number): Hit[]
  authoritative(among: Among, limit: number): number[]
  /** Find the closest text or alternate wording vectors for the same model. */
  nearest(vector: Float32Array, model: string, among: Among, limit: number): Hit[]

  tie(tie: NewTie): void
  untie(from: number, to: number, kinds: string[]): void
  /** Find neighbors in this task, strongest ties first. `saidOnly` skips derived ties and destinations. */
  neighbours(ids: number[], taskKey: string, reads: { kinds?: string[]; without?: string[]; perKind: number; total: number; saidOnly?: boolean }): Neighbour[]
  /** Read incoming and outgoing ties. */
  ties(ids: Iterable<number>, kinds?: string[]): Tie[]
  /** Find the previous ordinary entry in the scope or with a matching metadata value. */
  before(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number | undefined
  /** Group direct sources by entry ID. */
  sources(ids: number[]): Map<number, Source[]>
  /** Return direct dependents recorded by a derived entry or source tie. */
  derivedFrom(ids: number[]): number[]
  /** Group previous versions by successor, direct predecessors first. */
  earlier(ids: number[]): Map<number, Node[]>

  touch(id: number, position: number, held?: { stability: number; difficulty: number }): void
  /**
   * Record a successor and end time. The successor is `undefined` if an import doesn't hold it. Omit the reason to
   * preserve the existing one.
   */
  supersede(id: number, by: number | undefined, at: Date, reason?: string): void
  /** Record an explicit end. Return false if an end reason was already recorded. */
  end(id: number, reason: string, at: Date): boolean
  /** Clear the explicit end or replacement and its reason. */
  reopen(id: number): void
  confirm(id: number, at: Date): void
  /**
   * Delete selected entries or the whole task and return the count. Clear associated replacement reasons and
   * release predecessors of deleted derivations.
   */
  remove(taskKey: string, ids?: number[]): number
  /** Find pruning candidates by age or last write. Exclude protected entries, history and sources. */
  fading(taskKey: string, scope: string | undefined, by: { position: number; past: number; before?: Date }): number[]
  counts(taskKey: string, scope: string | undefined): { links: number; subjects: number }
  /** Group the originals that hold at this time by scope and source, newest group first. */
  origins(taskKey: string, scope: string | undefined, now: Date): MemorySource[]

  keepVector(id: number, model: string, vector: Float32Array, salience?: number): void
  vectorOf(id: number, model: string): Float32Array | undefined
  /** Find the next batch of texts missing vectors for this model, including alternate wordings. */
  unembedded(model: string, which: { taskKey?: string; scope?: string }, after: number, limit: number): { id: number; content: string }[]
  keepSubjects(id: number, subjects: string[]): void
  subjectsOf(id: number): string[]
  /** List subject names in descending order of use. */
  subjects(among: Among, limit: number): string[]
  /** Find recent entries about a subject, newest first. */
  about(subject: string, among: Among, limit: number): number[]
  /** Replace alternate wordings. Return new texts that need vectors. */
  keepWordings(id: number, wordings: string[], now: Date): { id: number; content: string }[]
  wordings(ids: number[]): Map<number, string[]>
  /** Read each entry's content, then its alternate wordings, with any stored vector. Keep the order of the IDs. */
  texts(ids: number[]): MemoryText[]

  /** Check whether this kind is isolated in the store. */
  isApart(kind: string | undefined): boolean
  arrange(kind: string, apart: boolean): void
  /** Set a named task note or delete it with `undefined`. */
  note(taskKey: string, name: string, value: string | undefined): void
  notes(taskKey: string, prefix: string): { name: string; value: string }[]
}
