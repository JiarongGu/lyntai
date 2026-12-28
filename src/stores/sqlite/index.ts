// All stores of the memory in one SQLite file, which the .NET library can open too.

import type { DatabaseSync } from 'node:sqlite'
import { evictionOf } from '../../core/eviction.ts'
import { warn } from '../../core/models.ts'
import type { Log } from '../../core/models.ts'
import { onlyKnown, requireCount } from '../../core/options.ts'
import type { CuratedStore, Eviction, VectorStore, WordStore } from '../../core/stores.ts'
import type { AtOnce, EntryStoreAtOnce } from '../graph-state.ts'
import { sqliteCurated } from './curated.ts'
import { openDatabase, type SqliteFeature } from './database.ts'
import { sqliteGraph } from './graph.ts'
import { codeOf, codes, sqlOf } from './sql.ts'
import type { Sql } from './sql.ts'
import { sqliteVectors } from './vectors.ts'
import { sqliteWords } from './words.ts'

export { importDatabase } from './import.ts'
export type { ImportedDatabase } from './import.ts'

export type { SqliteFeature } from './database.ts'

export interface SqliteOptions {
  /** Select the .NET migration groups and their stores. Defaults to all three. */
  features?: readonly SqliteFeature[]
  /** Set false when the application manages its schema. */
  migrate?: boolean
  /** Defaults to the time of the system. */
  now?: () => Date
  /** Receives what a store went on without. Defaults to a process warning. */
  log?: Log
  /** How much of a scope the word store keeps. Defaults to the 500 newest texts. */
  eviction?: Eviction
  /** What a recall of the word store returns at most if it states no limit. Defaults to 20. */
  recallLimit?: number
  /** Write nothing. Also what `mode=ro` in a `file:` URI says. A connection of your own has to be read-only itself. Defaults to false. */
  readOnly?: boolean
}

export interface SqliteStores {
  graph: EntryStoreAtOnce
  words: AtOnce<WordStore>
  curated: AtOnce<CuratedStore>
  vectors: AtOnce<VectorStore>
  /**
   * Rebuild the file, so that nothing is left of what was deleted, and empty its log. Needs room for a copy of the file. Returns
   * false if another connection is in the way. Then try again later. Throws if the rows of a table of your own could get other
   * numbers by it.
   */
  scrub(): boolean
  /** Close the connection, unless it is your own. No store can be used afterwards. Closing one store closes all. */
  close(): void
}

/**
 * Open the stores of a file, which is made if it isn't there. `at` is a path, a `file:` URI, `':memory:'` or a connection of your
 * own, whose file can hold other tables too. All methods answer at once, on the calling thread.
 *
 * A file of the .NET library can be opened if it is up to date or holds nothing. An older one with data is refused, as that
 * library does. Carry it over with `importDatabase`, or read it as it is with `readOnly`. Read-only, a file that isn't up to date
 * is read through a copy in memory, which doesn't follow what others write to it afterwards.
 */
export function sqliteStores(at: string | DatabaseSync, options: SqliteOptions = {}): SqliteStores {
  onlyKnown('sqliteStores', options, ['now', 'log', 'eviction', 'recallLimit', 'readOnly', 'features', 'migrate'])
  const { now = () => new Date(), log = warn, recallLimit = 20, readOnly } = options
  const rules = evictionOf(options.eviction)
  requireCount(recallLimit, 0, 'sqliteStores', 'recallLimit', 'a recall returns whole texts')
  const { database, isOurs } = openDatabase(at, { readOnly, features: options.features, migrate: options.migrate })
  const sql = sqlOf(database)
  const close = (): void => { if (isOurs && database.isOpen) database.close() }
  return {
    graph: { ...sqliteGraph(sql, { now, log }), close },
    words: { ...sqliteWords(sql, { now, log, rules, recallLimit }), close },
    curated: { ...sqliteCurated(sql, { now, log }), close },
    vectors: { ...sqliteVectors(sql), close },
    scrub: () => scrub(sql, isOurs),
    close,
  }
}

/** Up to this many bytes a file is rebuilt by way of memory. For a larger one SQLite puts the copy into the temporary folder of the system. */
const rebuiltInMemory = 100 * 2 ** 20

function scrub({ database, get, run }: Sql, isOurs: boolean): boolean {
  const loose = get<{ name: string }>(`SELECT name FROM pragma_table_list t WHERE schema = 'main' AND type = 'table' AND wr = 0 AND name NOT LIKE 'lyntai\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
    AND (NOT EXISTS (SELECT 1 FROM pragma_table_info(t.name) WHERE pk > 0) OR EXISTS (SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk')) LIMIT 1`)
  if (loose) throw new Error(`The rows of table '${loose.name}' have no INTEGER PRIMARY KEY and may get other numbers when the file is rebuilt. If nothing goes by these, run VACUUM yourself.`)
  try {
    // an index holds the words of what was deleted until its parts are merged
    for (const index of ['lyntai_memory_node_fts', 'lyntai_memory_fts', 'lyntai_curated_fts']) if (get('SELECT 1 FROM sqlite_master WHERE name = @index', { index })) run(`INSERT INTO ${index}(${index}) VALUES ('optimize')`)
    const { bytes } = get<{ bytes: number }>('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size')!
    // this drops the temporary tables of a connection, so it is only for one of ours
    if (isOurs) database.exec(`PRAGMA temp_store = ${bytes > rebuiltInMemory ? 'FILE' : 'MEMORY'}`)
    database.exec('VACUUM')
    return get<{ busy: number }>('PRAGMA wal_checkpoint(TRUNCATE)')!.busy === 0
  } catch (error) {
    if (codeOf(error) === codes.busy || codeOf(error) === codes.locked) return false
    throw error
  }
}
