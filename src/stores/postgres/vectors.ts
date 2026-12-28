import { ArgumentError } from '../../core/errors.ts'
import { compareOrdinal, scrub } from '../../core/keys.ts'
import type { VectorStore } from '../../core/stores.ts'
import { inTransaction } from './client.ts'
import type { Database, PostgresClient, Promised } from './client.ts'
import { lockSchema } from './migrations.ts'

export type PostgresVectors = Promised<Omit<VectorStore, 'close'>>

/** The form pgvector reads. `String` would lose the sign of a -0. */
const literal = (vector: Float32Array): string => `[${Array.from(vector, (x) => (Object.is(x, -0) ? '-0' : String(x))).join(',')}]`

/** The table is made here rather than by a migration, so that only an application with vectors needs pgvector. Vectors of any length fit into it. */
export const makeVectorTable = (client: PostgresClient): Promise<void> => inTransaction(client, async (within) => {
  // two processes that make an extension at the same time get in each other's way
  await lockSchema(within)
  await within.run('CREATE EXTENSION IF NOT EXISTS vector')
  await within.run(`CREATE TABLE IF NOT EXISTS lyntai_vector (
    collection TEXT NOT NULL,
    vec_id     TEXT NOT NULL,
    embedding  vector NOT NULL,
    payload    TEXT NOT NULL,
    PRIMARY KEY (collection, vec_id)
  )`)
})

export function postgresVectors(db: Database): PostgresVectors {
  return {
    async upsert(collection, id, vector, payload) {
      if (vector.length === 0) throw new ArgumentError('A vector must have at least one component: an empty one is refused.')
      if (!vector.every((x) => Number.isFinite(x))) throw new ArgumentError('A vector component must be finite: NaN and infinity are refused.')
      await db.run(`INSERT INTO lyntai_vector (collection, vec_id, embedding, payload) VALUES (@collection, @vectorId, @embedding::vector, @payload)
        ON CONFLICT (collection, vec_id) DO UPDATE SET embedding = @embedding::vector, payload = @payload`, { collection: scrub(collection), vectorId: scrub(id), embedding: literal(vector), payload: scrub(payload) })
    },

    async search(collection, query, k, { ids, excludeIds } = {}) {
      if (!(k > 0) || ids?.length === 0) return []
      // pgvector refuses the whole search over one vector of another length, and gives NaN for one of zeros. Here both score 0. A
      // collection can hold vectors of two models while it is embedded anew.
      const rows = await db.all(`SELECT vec_id, payload,
          CASE WHEN vector_dims(embedding) = vector_dims(q.v) AND vector_norm(embedding) > 0 AND vector_norm(q.v) > 0 THEN (1 - (embedding <=> q.v))::float8 ELSE 0 END AS score
        FROM lyntai_vector, (SELECT @embedding::vector AS v) q
        WHERE collection = @collection${ids ? ' AND vec_id = ANY(@vectorIds)' : ''}${excludeIds ? ' AND vec_id <> ALL(@excludedIds)' : ''}
        ORDER BY score DESC, vec_id COLLATE "C" LIMIT @limit`, {
        collection: scrub(collection), embedding: literal(query), limit: Math.min(k, Number.MAX_SAFE_INTEGER), vectorIds: ids?.map((id) => scrub(id)), excludedIds: excludeIds?.map((id) => scrub(id)),
      })
      return rows.map((row) => ({ id: row.vec_id as string, payload: row.payload as string, score: Number(row.score) }))
    },

    delete: async (collection, id) => void await db.run('DELETE FROM lyntai_vector WHERE collection = @collection AND vec_id = @vectorId', { collection: scrub(collection), vectorId: scrub(id) }),
    removeCollection: async (collection) => void await db.run('DELETE FROM lyntai_vector WHERE collection = @collection', { collection: scrub(collection) }),

    // compared by byte, and not with LIKE, for which a % in the prefix would be a pattern
    listCollections: async (prefix) =>
      (await db.all('SELECT DISTINCT collection FROM lyntai_vector WHERE left(collection, length(@prefix)) COLLATE "C" = @prefix', { prefix: scrub(prefix) })).map((row) => row.collection as string),

    idsIn: async (collection) => (await db.all('SELECT vec_id FROM lyntai_vector WHERE collection = @collection', { collection: scrub(collection) })).map((row) => row.vec_id as string),

    async get(collection, ids) {
      if (ids.length === 0) return []
      // as text, pgvector writes every component with as many digits as it takes to read the same number back
      const rows = await db.all('SELECT vec_id, embedding::text AS embedding, payload FROM lyntai_vector WHERE collection = @collection AND vec_id = ANY(@vectorIds)', { collection: scrub(collection), vectorIds: ids.map((id) => scrub(id)) })
      return rows.map((row) => ({ id: row.vec_id as string, vector: Float32Array.from(JSON.parse(row.embedding as string) as number[]), payload: row.payload as string })).sort((a, b) => compareOrdinal(a.id, b.id))
    },
  }
}
