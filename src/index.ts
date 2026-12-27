import { Memory, type MemoryOptions } from './memory.ts'
import { SqliteStore } from './sqlite/store.ts'
import type { MemoryStore } from './store.ts'

/**
 * Opens the memory kept in a SQLite file, which may be your application's own, and makes what is missing. A path such as `file:memory.db?mode=ro` opens it for reading alone: then nothing
 * is written, and what would write fails. Or a memory kept by a `MemoryStore` of yours.
 */
export function openMemory(kept: string | MemoryStore, options: MemoryOptions = {}): Memory {
  const store = typeof kept === 'string' ? new SqliteStore(kept, options.engine) : kept
  try {
    return new Memory(store, options)
  } catch (error) {
    store.close()
    throw error
  }
}

export { dayOf, inTime, whenOf } from './entries.ts'
export type { Changes, Ending, Memory, MemoryOptions, Used } from './memory.ts'
export { inPieces } from './pieces.ts'
export * from './policies/index.ts'
export { SqliteStore } from './sqlite/store.ts'
export type { Among, Hit, Identity, MemoryStore, Neighbour, NewNode, NewTie, Node, Source, Stated, Tie, Which } from './store.ts'
export type {
  Amendment, AroundOptions, Ask, DerivedAs, Detail, DueQuery, Earlier, Embedder, EntriesQuery, ExpandOptions, Grade, MemoryCounts, MemoryEntry, MemoryItem, MemoryLink, MemoryLinkedBy, MemoryQuery, MemoryRecall, MemorySource,
  MemoryTie, MemoryWrite, Passage, Reach, Reading, RecallCandidate, Tool, UpdateCandidate, Validity, WalkOptions, WalkStep, Where, WriteResult,
} from './types.ts'
