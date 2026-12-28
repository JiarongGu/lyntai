// What the engines that go by words, by meaning and by rules keep their data in.

import type { Awaitable, Cancel } from './models.ts'
import type { Metadata } from './records.ts'
import type { VectorMatch } from './policies/contracts.ts'

export type { VectorMatch }

export interface VectorEntry {
  id: string
  vector: Float32Array
  payload: string
}

/** Leave out to search everything. */
export interface VectorFilter {
  ids?: readonly string[]
  excludeIds?: readonly string[]
}

/** Vectors in named collections, each of one length. */
export interface VectorStore {
  upsert(collection: string, id: string, vector: Float32Array, payload: string, cancel?: Cancel): Awaitable<void>
  /** Nearest by cosine similarity, best first. */
  search(collection: string, query: Float32Array, k: number, filter?: VectorFilter, cancel?: Cancel): Awaitable<VectorMatch[]>
  delete(collection: string, id: string, cancel?: Cancel): Awaitable<void>
  removeCollection(collection: string, cancel?: Cancel): Awaitable<void>
  /** Names that start with this. */
  listCollections?(prefix: string, cancel?: Cancel): Awaitable<string[]>
  /** Read vectors back. */
  get?(collection: string, ids: readonly string[], cancel?: Cancel): Awaitable<VectorEntry[]>
  /** The IDs in a collection, for whoever looks for what is missing. */
  idsIn?(collection: string, cancel?: Cancel): Awaitable<string[]>
  close?(): Awaitable<void>
}

export interface LogEntry {
  id: number
  taskKey: string
  scope: string
  content: string
  createdAt: Date
}

/** Texts by task and scope, found by their words. Holds the same text once per scope. */
export interface WordStore {
  /** `ttl` in milliseconds. */
  remember(taskKey: string, scope: string, content: string, ttl?: number, cancel?: Cancel): Awaitable<void>
  recall(taskKey: string, scope?: string, query?: string, limit?: number, cancel?: Cancel): Awaitable<LogEntry[]>
  forget(taskKey: string, scope?: string, cancel?: Cancel): Awaitable<void>
  /** Delete expired texts, and those older than `olderThan` milliseconds. Of all tasks without `taskKey`. */
  prune(taskKey?: string, olderThan?: number, cancel?: Cancel): Awaitable<number>
  close?(): Awaitable<void>
}

/** A rule or a fact that somebody wrote down, which can be switched off. */
export interface CuratedEntry {
  id: number
  kind: string
  content: string
  enabled: boolean
  createdAt: Date
  updatedAt: Date
  /** Absent for one that holds in every task. */
  taskKey?: string
  /** Absent for one that holds in every scope. */
  scope?: string
  metadata?: Metadata
  /** Moves on with every change. */
  revision: number
}

export interface CuratedWrite {
  kind: string
  content: string
  /** Defaults to true. */
  enabled?: boolean
  taskKey?: string
  scope?: string
  /** Return the entry that says the same instead of adding another. Defaults to false. */
  dedup?: boolean
  metadata?: Metadata
}

/** What to change. `''` as task or scope clears it. */
export interface CuratedChange {
  content?: string
  enabled?: boolean
  kind?: string
  taskKey?: string
  scope?: string
  metadata?: Metadata
}

export interface CuratedFilter {
  kind?: string
  enabledOnly?: boolean
  taskKey?: string
  scope?: string
  limit?: number
  /** Every key with its value. */
  metadata?: Metadata
}

export interface CuratedStore {
  add(write: CuratedWrite, cancel?: Cancel): Awaitable<number>
  /** `stale` if the revision isn't the one expected, `refused` if the change would make it say the same as another. */
  update(id: number, change: CuratedChange, expectedRevision?: number, cancel?: Cancel): Awaitable<'updated' | 'not-found' | 'stale' | 'refused'>
  remove(id: number, cancel?: Cancel): Awaitable<boolean>
  get(id: number, cancel?: Cancel): Awaitable<CuratedEntry | undefined>
  list(filter?: CuratedFilter, cancel?: Cancel): Awaitable<CuratedEntry[]>
  search(query: string, filter?: CuratedFilter, cancel?: Cancel): Awaitable<CuratedEntry[]>
  /** What holds in a task and these scopes, with what holds everywhere. */
  forComposition(taskKey: string, scopes: readonly string[], enabledOnly?: boolean, cancel?: Cancel): Awaitable<CuratedEntry[]>
  close?(): Awaitable<void>
}

/** How much of a scope a word store keeps. */
export interface Eviction {
  /** Defaults to 500. `Infinity` for no bound. */
  maxEntriesPerScope?: number
  /** Which go first: the oldest, or the ones not read for longest. Defaults to `'oldest'`. */
  mode?: 'oldest' | 'least-used'
  /** Milliseconds after which a text expires. Unset by default. */
  defaultTtl?: number
  /** Unset by default. */
  maxCharsPerScope?: number
}

/** A missing change keeps the current task or scope. An empty string clears it. */
export const rescope = (change?: string | null, current?: string | null): string | undefined =>
  change == null ? current ?? undefined : change || undefined
