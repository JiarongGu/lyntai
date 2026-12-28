// Stores in PostgreSQL, over the driver that the application has. Works on the tables of the .NET library, which can use the same database.

import { ArgumentError } from '../../core/errors.ts'
import { warn } from '../../core/models.ts'
import type { Log } from '../../core/models.ts'
import { onlyKnown, requireCount } from '../../core/options.ts'
import type { Eviction } from '../../core/stores.ts'
import { databaseOf, once } from './client.ts'
import type { PostgresClient } from './client.ts'
import { postgresCurated } from './curated.ts'
import type { PostgresCurated } from './curated.ts'
import { postgresGraph } from './graph.ts'
import type { PostgresGraph } from './graph.ts'
import { migrate } from './migrations.ts'
import { makeVectorTable, postgresVectors } from './vectors.ts'
import type { PostgresVectors } from './vectors.ts'
import { postgresWords } from './words.ts'
import type { PostgresWords } from './words.ts'

export type { PostgresClient, PostgresConnection, PostgresResult, PostgresValue } from './client.ts'
export type { PostgresCurated, PostgresGraph, PostgresVectors, PostgresWords }

export interface PostgresOptions {
  /** Defaults to the time of the system. */
  now?: () => Date
  /** Receives what a recall went on without. Defaults to a process warning. */
  log?: Log
  /** How much `words` keeps of a scope. Defaults to the 500 newest texts. */
  eviction?: Eviction
  recallLimit?: number
  /**
   * `'automatic'` makes and updates the tables before the first statement. With `'manual'` that is left to `migrate`. The table of
   * the vectors is made on their first use in either case, so that nobody else needs pgvector. Defaults to `'automatic'`.
   */
  schema?: 'automatic' | 'manual'
}

export interface PostgresStores {
  graph: PostgresGraph
  words: PostgresWords
  curated: PostgresCurated
  /** Needs the extension pgvector. Searches compare every vector of a collection. */
  vectors: PostgresVectors
  /** Make the tables, or bring them up to date. Processes that do so at the same time take turns. */
  migrate(): Promise<void>
}

/**
 * Keep memories in a PostgreSQL database, from version 12 on. Tables start with `lyntai_`, so the database can have others. Needs the
 * extension `pg_trgm`, which comes with PostgreSQL, and the right to create it unless it is there.
 */
export function postgresStores(client: PostgresClient, options: PostgresOptions = {}): PostgresStores {
  onlyKnown('postgresStores', options, ['now', 'log', 'eviction', 'schema', 'recallLimit'])
  requireCount(options.recallLimit ?? 20, 0, 'postgresStores', 'recallLimit', 'a recall returns whole texts')
  const { now = () => new Date(), log = warn, eviction, schema = 'automatic' } = options
  if (schema !== 'automatic' && schema !== 'manual') throw new ArgumentError(`postgresStores.schema is 'automatic' or 'manual' (got ${String(schema)})`)
  const migrated = once(() => migrate(client))
  const db = databaseOf(client, schema === 'automatic' ? migrated : async () => {})
  return {
    graph: postgresGraph(db, now),
    words: postgresWords(db, eviction, now, log, options.recallLimit),
    curated: postgresCurated(db, now, log),
    vectors: postgresVectors(databaseOf(client, once(() => makeVectorTable(client)))),
    migrate: () => migrate(client),
  }
}
