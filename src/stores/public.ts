// Keep the maintenance operations for older files private to the store adapters.
import { memoryGraph as memory } from './memory.ts'
import { fileGraph as files, type FileOptions } from './files/index.ts'
import { sqliteStores as sqlite, type SqliteOptions, type SqliteStores as Stores } from './sqlite/index.ts'
import type { DatabaseSync } from 'node:sqlite'
import { asGraph, type PublicGraph } from './public-graph.ts'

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
  return { ...stores, graph: asGraph(stores.graph) }
}
