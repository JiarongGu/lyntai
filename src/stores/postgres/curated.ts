import { metadataFromJson, metadataToJson, scrub, scrubMetadata, scrubQuery } from '../../core/keys.ts'
import type { Log } from '../../core/models.ts'
import type { Metadata } from '../../core/records.ts'
import type { CuratedEntry, CuratedFilter, CuratedStore } from '../../core/stores.ts'
import { extractTerms, hasShortSpacelessTerms, isBlank, likeClause } from '../../core/text/search-terms.ts'
import { milliseconds, present, textOrNone, timeOf } from './client.ts'
import type { Database, Promised, Row, Sql, Values } from './client.ts'

export type PostgresCurated = Promised<Omit<CuratedStore, 'close'>>

const entries = `SELECT c.id, c.kind, c.content, c.enabled::integer AS enabled, ${milliseconds('c.created_at')} AS created_at, ${milliseconds('c.updated_at')} AS updated_at, c.task, c.scope, c.metadata, c.revision FROM lyntai_curated_memory c`
// By byte, as every other store orders them, whatever language the database is set to. With the table, since `created_at` alone would
// be the milliseconds of the row.
const byKind = 'c.kind COLLATE "C", c.created_at, c.id'

const entryOf = (row: Row): CuratedEntry => present({
  id: Number(row.id), kind: row.kind as string, content: row.content as string, enabled: Number(row.enabled) === 1, createdAt: timeOf(row.created_at), updatedAt: timeOf(row.updated_at),
  taskKey: textOrNone(row.task), scope: textOrNone(row.scope), metadata: metadataFromJson(row.metadata as string | null), revision: Number(row.revision),
})

/** The task or scope after an update: `''` clears it. */
const rescoped = (stated: string | undefined, held: string | undefined): string | undefined => (stated === undefined ? held : stated === '' ? undefined : stated)

/** Pairs of metadata have rows of their own, by which they are searched. */
async function writeMetadata(sql: Sql, id: number, metadata: Metadata | undefined): Promise<void> {
  for (const [key, value] of Object.entries(metadata ?? {})) await sql.run('INSERT INTO lyntai_curated_meta (memory_id, key, value) VALUES (@id, @key, @value)', { id, key, value })
}

/** Exact, so an entry that holds everywhere isn't among those of one task. */
function filtered({ kind, enabledOnly = false, taskKey, scope, limit = Infinity, metadata }: CuratedFilter): { conditions: string; values: Values } {
  const pairs = Object.entries(scrubMetadata(metadata) ?? {})
  return {
    // the start of the value is what the index has, and the whole of it decides
    conditions: `(@kind IS NULL OR c.kind = @kind) AND (@taskKey IS NULL OR c.task = @taskKey) AND (@scope IS NULL OR c.scope = @scope) AND (NOT @enabledOnly OR c.enabled)${pairs.map((_, i) =>
      ` AND EXISTS (SELECT 1 FROM lyntai_curated_meta m WHERE m.memory_id = c.id AND m.key = @key${i} AND left(m.value, 256) = left(@value${i}, 256) AND m.value = @value${i})`).join('')}`,
    values: { kind: scrub(kind), enabledOnly, taskKey: scrub(taskKey), scope: scrub(scope), limit: Math.min(limit, Number.MAX_SAFE_INTEGER), ...Object.fromEntries(pairs.flatMap(([key, value], i) => [[`key${i}`, key], [`value${i}`, value]])) },
  }
}

export function postgresCurated(db: Database, now: () => Date, log: Log): PostgresCurated {
  return {
    async add({ kind: ofKind, content: text, enabled = true, taskKey: task, scope: inScope, dedup = false, metadata: bag }) {
      const [kind, content, taskKey, scope, metadata] = [scrub(ofKind), scrub(text), scrub(task), scrub(inScope), scrubMetadata(bag)]
      const at = now()
      return db.transaction(async (within) => {
        if (dedup) {
          const [held] = await within.all(`SELECT id FROM lyntai_curated_memory
            WHERE kind = @kind AND content = @content AND task IS NOT DISTINCT FROM @taskKey AND scope IS NOT DISTINCT FROM @scope ORDER BY id LIMIT 1`, { kind, content, taskKey, scope })
          if (held) return Number(held.id)
        }
        const [row] = await within.all(`INSERT INTO lyntai_curated_memory (kind, content, enabled, created_at, updated_at, task, scope, metadata)
          VALUES (@kind, @content, @enabled, @now, @now, @taskKey, @scope, @metadata) RETURNING id`, { kind, content, enabled, now: at, taskKey, scope, metadata: metadataToJson(metadata) })
        const id = Number(row!.id)
        await writeMetadata(within, id, metadata)
        return id
      })
    },

    update: (id, change, expectedRevision) => db.transaction(async (within) => {
      const at = now()
      const metadata = scrubMetadata(change.metadata)
      // held, since every column is written back below: another writer's change in between would be lost
      const [row] = await within.all(`${entries} WHERE c.id = @id FOR UPDATE`, { id })
      if (!row) return 'not-found'
      const held = entryOf(row)
      if (expectedRevision !== undefined && expectedRevision !== held.revision) return 'stale'
      const says = { kind: scrub(change.kind) ?? held.kind, content: scrub(change.content) ?? held.content, taskKey: rescoped(scrub(change.taskKey), held.taskKey), scope: rescoped(scrub(change.scope), held.scope) }

      // entries that said the same from the start can still be changed
      if (says.kind !== held.kind || says.content !== held.content || says.taskKey !== held.taskKey || says.scope !== held.scope) {
        const [same] = await within.all(`SELECT id FROM lyntai_curated_memory
          WHERE id <> @id AND kind = @kind AND content = @content AND task IS NOT DISTINCT FROM @taskKey AND scope IS NOT DISTINCT FROM @scope LIMIT 1`, { id, ...says })
        if (same) return 'refused'
      }

      await within.run(`UPDATE lyntai_curated_memory SET content = @content, enabled = COALESCE(@enabled, enabled), kind = @kind, task = @taskKey, scope = @scope,
          metadata = CASE WHEN @metadataStated THEN @metadata ELSE metadata END, updated_at = @now, revision = revision + 1
        WHERE id = @id`, { id, ...says, enabled: change.enabled, metadataStated: metadata !== undefined, metadata: metadataToJson(metadata), now: at })
      if (metadata) {
        await within.run('DELETE FROM lyntai_curated_meta WHERE memory_id = @id', { id })
        await writeMetadata(within, id, metadata)
      }
      return 'updated'
    }),

    remove: async (id) => (await db.run('DELETE FROM lyntai_curated_memory WHERE id = @id', { id })) > 0,

    async get(id) {
      const [row] = await db.all(`${entries} WHERE c.id = @id`, { id })
      return row && entryOf(row)
    },

    async list(filter = {}) {
      if (filter.limit !== undefined && !(filter.limit > 0)) return []
      const { conditions, values } = filtered(filter)
      return (await db.all(`${entries} WHERE ${conditions} ORDER BY ${byKind} LIMIT @limit`, values)).map(entryOf)
    },

    async search(asked, filter = {}) {
      if (isBlank(asked) || (filter.limit !== undefined && !(filter.limit > 0))) return []
      const query = scrubQuery(asked)
      const { conditions, values } = filtered(filter)
      // two passes for the same reasons as in the graph
      const matching = async (includeShortTerms: boolean): Promise<CuratedEntry[]> => {
        const { predicate, matchCount, parameters } = likeClause(query, 'c.content', { op: 'ILIKE', includeShortTerms })
        return (await db.all(`${entries} WHERE ${predicate} AND ${conditions} ORDER BY ${matchCount} DESC, c.created_at DESC, c.id DESC LIMIT @limit`, { ...parameters, ...values })).map(entryOf)
      }
      try {
        const hits = await matching(extractTerms(query).length === 0)
        return hits.length === 0 && hasShortSpacelessTerms(query) ? await matching(true) : hits
      } catch (error) {
        log({ level: 'warning', message: 'the search among the curated entries failed and returns nothing', error })
        return []
      }
    },

    async forComposition(taskKey, inScopes, enabledOnly = true) {
      const scopes = inScopes.map((scope) => scrub(scope))
      return (await db.all(`${entries} WHERE (NOT @enabledOnly OR c.enabled) AND (c.task IS NULL OR c.task = @taskKey)${scopes.length === 0 ? '' : " AND (c.scope IS NULL OR c.scope = '' OR c.scope = ANY(@scopes))"}
        ORDER BY ${byKind}`, { taskKey: scrub(taskKey), enabledOnly, scopes })).map(entryOf)
    },
  }
}
