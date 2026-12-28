// Keep the maintenance operations for older files private to the store adapters.
import { cancellable, wordCalls, curatedCalls, vectorCalls } from './cancel.ts'
import { memoryVectors as vectors, spacedVectors as spaced } from '../core/vectors.ts'
import { memoryGraph as memory, memoryCurated as curated, memoryWords as words } from './memory.ts'
import { fileGraph as files, fileCurated as catalogFiles, fileWords as wordFiles, type FileOptions } from './files/index.ts'
import { sqliteStores as sqlite, type SqliteOptions, type SqliteStores as Stores } from './sqlite/index.ts'
import type { DatabaseSync } from 'node:sqlite'
import { asGraph, type PublicGraph } from './public-graph.ts'

export const memoryWords: typeof words = (...args) => cancellable(words(...args), wordCalls)
export const memoryCurated: typeof curated = (...args) => cancellable(curated(...args), curatedCalls)
export const memoryVectors: typeof vectors = () => cancellable(vectors(), vectorCalls)
export const spacedVectors: typeof spaced = (...args) => cancellable(spaced(...args), vectorCalls)
export const fileWords: typeof wordFiles = (...args) => cancellable(wordFiles(...args), wordCalls)
export const fileCurated: typeof catalogFiles = (...args) => cancellable(catalogFiles(...args), curatedCalls)

export type LocalGraph = PublicGraph<Stores['graph']>
export type SqliteStores = Omit<Stores, 'graph'> & { graph: LocalGraph }

export function memoryGraph(options: { now?: () => Date } = {}): LocalGraph {
  return asGraph(memory(options))
}

/** Keep a folder open for a single writer. Release it with `close()` before editing the files. */
export function fileGraph(folder: string, options: FileOptions = {}): LocalGraph {
  return asGraph(files(folder, options))
}

/** Open the four stores on one connection. Close the group when finished. */
export function sqliteStores(at: string | DatabaseSync, options: SqliteOptions = {}): SqliteStores {
  const stores = sqlite(at, options)
  return {
    ...stores, graph: asGraph(stores.graph), words: cancellable(stores.words, wordCalls),
    curated: cancellable(stores.curated, curatedCalls), vectors: cancellable(stores.vectors, vectorCalls),
  }
}
