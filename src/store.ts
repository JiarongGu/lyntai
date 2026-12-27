// What the memory asks of whoever keeps it. It knows of no file and no SQL: `sqlite/store.ts` is the one that comes with the package, and anything that
// answers at once can stand in its place.

import type { MemoryEntry, MemorySource, MemoryTie } from './types.ts'

/** A tie as it is kept. */
export interface Tie extends MemoryTie {
  /** Where the memory stood when it was last made. */
  position: number
  /** Whether it counts among the ties that keep an entry remembered. */
  connects: boolean
  /** Of a tie to what an entry came from: how that stood then. */
  seen?: string
}

/** An entry, with what tells how well it is remembered. */
export interface Node extends MemoryEntry {
  /** Where the memory stood when it was last used: how far it has moved on since then is the age. */
  position: number
  /** The age at which it is half forgotten, before anything else is counted in. */
  stability: number
  difficulty: number
  /** 1 for an ordinary entry; more for one unlike everything around it. */
  salience: number
  /** How many ties it has, what they weigh together, and where the memory stood when the last of them was made. */
  degree: number
  strength: number
  tiedAt: number
  /** What was stated of it as such, and not only put into the metadata: by this one happening is told from another. */
  said: Pick<MemoryEntry, 'by' | 'at' | 'source' | 'story'>
  /** The two ends its validity is made of: the one that was stated or decided, and that at which another took its place; and whether the reason came with that other, and goes with it, or is of an end of its own. */
  ends: { stated?: Date; replaced?: Date; reasonCame?: true }
  /** When it was last written, or something said of it. */
  restated: Date
}

/** What makes two writes one entry, as long as they speak of the same time. What was derived is never one with what somebody said, whatever the words. */
export type Identity = Pick<MemoryEntry, 'taskKey' | 'scope' | 'content' | 'occurrence' | 'kind' | 'derived'>

/** What is stated of an entry: what is left out stays as it is. */
export type Stated = Partial<Pick<MemoryEntry, 'headline' | 'grade' | 'metadata' | 'days' | 'by' | 'at' | 'source' | 'story' | 'note' | 'recheck'>> & { validFrom?: Date; validTo?: Date }

export interface NewNode extends Identity, Stated {
  headline: string
  apart?: true
  position: number
  stability: number
  /** As every new entry has them when left out. */
  difficulty?: number
  salience?: number
  /** When it is written, and when it was last, where that is not the same. */
  now: Date
  restated?: Date
  /** The number it had elsewhere. It is given that again where no entry has ever had it: history and notes may still name one that is gone, and are never to mean another by it. */
  id?: number
}

/** Whose entries: those that no kind was named for are the ones that are not kept apart. */
export interface Among {
  taskKey: string
  scope?: string
  kind?: string
}

/** What is stated here is so of an entry; `rechecked` that it has a `recheck`. */
export interface Which {
  taskKey: string
  ids?: number[]
  scope?: string
  content?: string
  kind?: string
  occurrence?: string
  story?: string
  source?: string
  metadata?: Record<string, string>
  rechecked?: boolean
}

export interface Hit {
  id: number
  /** The higher the better. Only for comparing what one question found. */
  score: number
}

export interface Neighbour {
  id: number
  from: number
  kind: string
  weight: number
  /** Where the memory stood when the tie was last made. */
  position: number
  note?: string
}

export interface NewTie {
  from: number
  to: number
  kind: string
  position: number
  weight?: number
  /** Whether it counts among the ties that keep an entry remembered. When left out it does, unless it was made before and does not. */
  connects?: boolean
  /** Whether making it again adds to its weight. False when left out. */
  adds?: boolean
  /** Whether nobody stated it, but a program saw it. False where somebody does, which makes it theirs from then on, with what they say of it. Left out, it stays whose it is. */
  derived?: boolean
  note?: string
  /** Of a tie to what an entry came from: how that stood then. */
  seen?: string
}

/** Something an entry came from, and how that stood when the entry was written. */
export interface Source {
  node: Node
  seen?: string
}

export interface MemoryStore {
  /** Runs `work` over one state of the memory, whatever another process does meanwhile. */
  reading<T>(work: () => T): T
  /** Runs `work` whole or not at all. */
  transaction<T>(work: () => T): T
  /** The same for what can be done without: gives nothing where the store is closed, or somebody else keeps it for longer than `wait` milliseconds. */
  attempt<T>(work: () => T, wait?: number): T | undefined
  close(): void
  /** Wipes what may be left of what was deleted. False where that could not be done now. */
  scrub(): boolean

  /** Where the memory stands, and when it last moved. */
  position(): { at: number; moved?: Date }
  moveTo(at: number, now: Date): void

  /** The highest number an entry here has ever had. None that comes later gets one up to `least` either: they were given where a task comes from, and it may name one that is gone. */
  numbered(least?: number): number
  insert(node: NewNode): number
  /** Writes what is stated of an entry that is there. With `used` it is written again, and fresh; without, only more is said of it. `identity` where it is another happening now. */
  state(id: number, stated: Stated, how: { now: Date; used?: number; identity?: Identity }): void
  /** These entries, in the order they were written. */
  get(ids: Iterable<number>): Node[]
  /** The entries in these words, the one last begun first. */
  inWords(identity: Identity): Node[]
  /** All entries of a task for which this is so, in the order they were written; those kept apart as well. */
  list(which: Which): Node[]

  /** What holds words of a text, in its own words or in another wording it is found by: the best of what is authoritative and of all else, so many of each. */
  search(text: string, among: Among, limit: number): Hit[]
  /** What was used last. */
  latest(among: Among, limit: number): Hit[]
  authoritative(among: Among, limit: number): number[]
  /** What is nearest to a vector of this model, by its own words or another wording. */
  nearest(vector: Float32Array, model: string, among: Among, limit: number): Hit[]

  tie(tie: NewTie): void
  untie(from: number, to: number, kinds: string[]): void
  /** What these are tied to in their task, one tie of each kind to each, the strongest first. With `saidOnly` neither by a tie nor to an entry that is derived. */
  neighbours(ids: number[], taskKey: string, reads: { kinds?: string[]; without?: string[]; perKind: number; total: number; saidOnly?: boolean }): Neighbour[]
  /** The ties these have, to and from. */
  ties(ids: Iterable<number>, kinds?: string[]): Tie[]
  /** The entry written before this one that is no kind of its own: in the same scope, or anywhere in the task with the same value under a metadata key. */
  before(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number | undefined
  /** What each came from. */
  sources(ids: number[]): Map<number, Source[]>
  /** What was derived from these, or came from one of them by a tie that is. */
  derivedFrom(ids: number[]): number[]
  /** What each took the place of, and what that had taken the place of, the latest first. */
  earlier(ids: number[]): Map<number, Node[]>

  touch(id: number, position: number, held?: { stability: number; difficulty: number }): void
  /** Says that one has taken its place, and why; without a reason the one it has stays. */
  supersede(id: number, by: number, at: Date, reason?: string): void
  /** False when it had been ended before, which then stands. */
  end(id: number, reason: string, at: Date): boolean
  /** Takes back that it was ended or replaced, with the reason. */
  reopen(id: number): void
  confirm(id: number, at: Date): void
  /** Deletes these entries of a task, or all of it, and why they had taken the place of others; what one that was derived had taken the place of holds again. Says how many went. */
  remove(taskKey: string, ids?: number[]): number
  /** What may have faded: neither history, nor authoritative, nor kept apart, nor what another entry came from. By how many of its stabilities it is old, or by when it was last written. */
  fading(taskKey: string, scope: string | undefined, by: { position: number; past: number; before?: Date }): number[]
  counts(taskKey: string, scope: string | undefined): { links: number; subjects: number }
  origins(taskKey: string, scope: string | undefined, now: Date): MemorySource[]

  keepVector(id: number, model: string, vector: Float32Array, salience?: number): void
  vectorOf(id: number, model: string): Float32Array | undefined
  /** The next words without a vector of this model, those of other wordings among them. */
  unembedded(model: string, which: { taskKey?: string; scope?: string }, after: number, limit: number): { id: number; content: string }[]
  keepSubjects(id: number, subjects: string[]): void
  subjectsOf(id: number): string[]
  /** The subjects in use, the most used first. */
  subjects(among: Among, limit: number): string[]
  /** The entries about a subject, the newest first. */
  about(subject: string, among: Among, limit: number): number[]
  /** Replaces the other wordings an entry is found by. Gives those that are new, which want a vector. */
  keepWordings(id: number, wordings: string[], now: Date): { id: number; content: string }[]
  wordings(ids: number[]): Map<number, string[]>

  /** Whether the entries of a kind are kept apart, by what was arranged or by those that are there. */
  isApart(kind: string | undefined): boolean
  arrange(kind: string, apart: boolean): void
  /** What something built on the memory keeps beside it, by name. */
  note(taskKey: string, name: string, value: string | undefined): void
  notes(taskKey: string, prefix: string): { name: string; value: string }[]
}
