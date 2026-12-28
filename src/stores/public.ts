// Keep the maintenance operations for older files private to the store adapters.
import { cancellable, wordCalls, curatedCalls, vectorCalls } from './cancel.ts'
import { memoryVectors as vectors, spacedVectors as spaced } from '../core/vectors.ts'
import { memoryGraph as memory, memoryCurated as curated, memoryWords as words } from './memory.ts'
import { fileGraph as files, fileCurated as catalogFiles, fileWords as wordFiles, type FileOptions } from './files/index.ts'
import { sqliteStores as sqlite, type SqliteOptions, type SqliteFeature, type SqliteStores as Stores } from './sqlite/index.ts'
import type { DatabaseSync } from 'node:sqlite'
import { asGraph, type PublicGraph } from './public-graph.ts'

export { words as memoryWords, curated as memoryCurated, vectors as memoryVectors }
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

type SelectedStores<F extends SqliteFeature> = Pick<SqliteStores, 'close' | 'scrub' |
  (F extends 'Memory' ? 'graph' | 'words' : F extends 'Governance' ? 'vectors' : 'curated')>

/** Open the requested stores on one connection. Close the group when finished. */
export function sqliteStores<const F extends SqliteFeature>(at: string | DatabaseSync, options: SqliteOptions & { features: readonly F[] }): SelectedStores<F>
export function sqliteStores(at: string | DatabaseSync, options?: SqliteOptions): SqliteStores
export function sqliteStores(at: string | DatabaseSync, options: SqliteOptions = {}): Partial<SqliteStores> {
  const stores = sqlite(at, options)
  const has = (feature: SqliteFeature) => options.features?.includes(feature) ?? true
  return {
    close: stores.close, scrub: stores.scrub,
    ...(has('Memory') && { graph: asGraph(stores.graph), words: cancellable(stores.words, wordCalls) }),
    ...(has('CuratedMemory') && { curated: cancellable(stores.curated, curatedCalls) }),
    ...(has('Governance') && { vectors: cancellable(stores.vectors, vectorCalls) }),
  }
}
