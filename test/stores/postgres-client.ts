// PostgreSQL within this process, as a client of the stores.

import { PGlite } from '@electric-sql/pglite'
import type { PGliteOptions } from '@electric-sql/pglite'
import { auto_explain } from '@electric-sql/pglite/contrib/auto_explain'
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm'
import type { PostgresClient, PostgresConnection } from '../../src/stores/postgres/index.ts'

type Extension = NonNullable<PGliteOptions['extensions']>[string]
export type Query = PostgresConnection['query']

// pgvector comes in a package of its own. Its name isn't written in the import, or the types of a package would be asked for that
// may not be there
const pgvector: string = '@electric-sql/pglite-pgvector'
const vector = await import(pgvector).then((module: { vector: Extension }) => module.vector, () => undefined)
export const hasVectors = vector !== undefined

export const startPostgres = (): Promise<PGlite> => PGlite.create({ extensions: { pg_trgm, auto_explain, ...(vector && { vector }) } })

export interface ClientOptions {
  /** Sees every statement, to look at it or to do something in its place. */
  around?: (query: Query) => Query
  onNotice?: (message: string) => void
}

/**
 * A client over one PGlite, which has a single connection: a statement or a whole transaction waits for the one before it. Two
 * clients of one PGlite must not be used at the same time.
 */
export function clientOf(db: PGlite, { around = (query) => query, onNotice }: ClientOptions = {}): PostgresClient {
  let last = Promise.resolve()
  const turn = async (): Promise<() => void> => {
    const { promise, resolve } = Promise.withResolvers<void>()
    const before = last
    last = promise
    await before
    return resolve
  }
  const query = around(async (text, values) => {
    const { rows, rowCount } = await db.query<Record<string, unknown>>(text, values, { onNotice: ({ message }) => onNotice?.(message ?? '') })
    return { rows, rowCount: rowCount ?? null }
  })
  return {
    async query(text, values) {
      const done = await turn()
      try {
        return await query(text, values)
      } finally {
        done()
      }
    },
    async connect() {
      const release = await turn()
      return { query, release }
    },
  }
}
