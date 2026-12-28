// Vectors in SQLite. A search compares the query with every vector of a collection, on the calling thread. That is good for some
// tens of thousands of them.

import { InvalidDataError } from '../../core/errors.ts'
import { compareOrdinal, scrub } from '../../core/keys.ts'
import type { VectorStore } from '../../core/stores.ts'
import { compareMatches, requireVector } from '../../core/vectors.ts'
import type { AtOnce } from '../graph-state.ts'
import { blobOf, textOf, vectorIn, vectorOf } from './blob.ts'
import { listed } from './sql.ts'
import type { Sql } from './sql.ts'

export function sqliteVectors({ all, each, run }: Sql): Omit<AtOnce<VectorStore>, 'close'> {
  return {
    upsert(collection, id, vector, payload) {
      requireVector(vector)
      run(`INSERT INTO lyntai_vector (collection, vec_id, vector, vector_blob, payload) VALUES (@collection, @id, @vector, @blob, @payload)
        ON CONFLICT (collection, vec_id) DO UPDATE SET vector = @vector, vector_blob = @blob, payload = @payload`, { collection: scrub(collection), id: scrub(id), vector: textOf(vector), blob: blobOf(vector), payload: scrub(payload) })
    },

    search(collection, query, k, { ids, excludeIds } = {}) {
      if (!(k > 0) || ids?.length === 0) return []
      const values = { collection: scrub(collection), ids: ids && listed(ids.map((id) => scrub(id))), excluded: excludeIds && listed(excludeIds.map((id) => scrub(id))) }
      const cosine = cosineTo(query)
      // the payloads are read afterwards, for the best alone. A text that is no vector comes last, as a vector of another length does
      const scored: { id: string; payload: string; score: number }[] = []
      for (const { id, blob, text } of each<{ id: string; blob: Uint8Array | null; text: string | null }>(`SELECT vec_id AS id, vector_blob AS blob, CASE WHEN vector_blob IS NULL THEN vector END AS text FROM lyntai_vector
        WHERE collection = @collection${ids ? ' AND vec_id IN (SELECT value FROM json_each(@ids))' : ''}${excludeIds ? ' AND vec_id NOT IN (SELECT value FROM json_each(@excluded))' : ''}`, values)) {
        scored.push({ id, payload: '', score: cosine(blob ? vectorOf(blob) : vectorIn(text ?? '')) })
      }
      const best = scored.sort(compareMatches).slice(0, k)
      const payloads = new Map(all<{ id: string; payload: string }>('SELECT vec_id AS id, payload FROM lyntai_vector WHERE collection = @collection AND vec_id IN (SELECT value FROM json_each(@ids))', { ...values, ids: listed(best.map((match) => match.id)) })
        .map(({ id, payload }) => [id, payload]))
      return best.map((match) => ({ ...match, payload: payloads.get(match.id) ?? '' }))
    },

    delete(collection, id) {
      run('DELETE FROM lyntai_vector WHERE collection = @collection AND vec_id = @id', { collection: scrub(collection), id: scrub(id) })
    },

    removeCollection(collection) {
      run('DELETE FROM lyntai_vector WHERE collection = @collection', { collection: scrub(collection) })
    },

    // never by LIKE, which takes no notice of the case and would read a prefix as a pattern
    listCollections: (prefix) => all<{ collection: string }>('SELECT DISTINCT collection FROM lyntai_vector WHERE substr(collection, 1, length(@prefix)) = @prefix ORDER BY collection', { prefix: scrub(prefix) }).map((row) => row.collection),

    idsIn: (collection) => all<{ id: string }>('SELECT vec_id AS id FROM lyntai_vector WHERE collection = @collection', { collection: scrub(collection) }).map((row) => row.id),

    get(collection, ids) {
      if (ids.length === 0) return []
      return all<{ id: string; blob: Uint8Array | null; text: string; payload: string }>('SELECT vec_id AS id, vector_blob AS blob, vector AS text, payload FROM lyntai_vector WHERE collection = @collection AND vec_id IN (SELECT value FROM json_each(@ids))',
        { collection: scrub(collection), ids: listed(new Set(ids.map((id) => scrub(id)))) }).map(({ id, blob, text, payload }) => {
        const vector = (blob && vectorOf(blob)) ?? vectorIn(text)
        if (!vector) throw new InvalidDataError(`The vector of '${id}' can't be read.`)
        return { id, vector, payload }
      }).sort((a, b) => compareOrdinal(a.id, b.id))
    },
  }
}

/** `cosine` of the core with the same sums in the same order, but in one pass and with that of the query made once: a search runs it over every vector. */
function cosineTo(query: Float32Array): (vector: Float32Array | undefined) => number {
  const { length } = query
  let squared = 0
  for (let i = 0; i < length; i++) squared += query[i]! * query[i]!
  return (vector) => {
    if (vector?.length !== length) return 0
    let dot = 0
    let other = 0
    for (let i = 0; i < length; i++) {
      const component = vector[i]!
      dot += query[i]! * component
      other += component * component
    }
    return squared === 0 || other === 0 ? 0 : dot / (Math.sqrt(squared) * Math.sqrt(other))
  }
}
