// Rules and facts that somebody wrote down, in SQLite. The metadata is one JSON text, and beside it a row for each pair to filter by.

import { metadataFromJson, metadataToJson, scrub, scrubMetadata, scrubQuery } from '../../core/keys.ts'
import type { Log } from '../../core/models.ts'
import type { Metadata } from '../../core/records.ts'
import type { CuratedEntry, CuratedFilter, CuratedStore } from '../../core/stores.ts'
import { ftsQuery, isBlank } from '../../core/text/search-terms.ts'
import type { AtOnce } from '../graph-state.ts'
import { atMost, codeOf, foldedClause, listed, timeOf } from './sql.ts'
import type { Sql, Values } from './sql.ts'

interface EntryRow {
  id: number
  kind: string
  content: string
  enabled: number
  createdAt: string
  updatedAt: string
  taskKey: string | null
  scope: string | null
  metadata: string | null
  revision: number
}

const columns = 'm.id, m.kind, m.content, m.enabled, m.created_at AS createdAt, m.updated_at AS updatedAt, m.task AS taskKey, m.scope, m.metadata, m.revision'

function entryOf({ createdAt, updatedAt, enabled, taskKey, scope, metadata, ...row }: EntryRow): CuratedEntry {
  const noted = metadataFromJson(metadata)
  return { ...row, enabled: enabled !== 0, createdAt: timeOf(createdAt), updatedAt: timeOf(updatedAt), ...(taskKey !== null && { taskKey }), ...(scope !== null && { scope }), ...(noted && { metadata: noted }) }
}

/** The task or scope after an update: `''` clears it. */
const rescoped = (stated: string | undefined, held: string | null): string | null => (stated === undefined ? held : stated === '' ? null : stated)

/** Whether another entry says the same. `IS` finds one without a task too, where `=` wouldn't. */
const isSame = 'kind = @kind AND content = @content AND task IS @taskKey AND scope IS @scope'

export function sqliteCurated({ all, get, run, whole }: Sql, { now, log }: { now: () => Date; log: Log }): Omit<AtOnce<CuratedStore>, 'close'> {
  function noteWithin(id: number, metadata: Metadata | undefined): void {
    for (const [key, value] of Object.entries(metadata ?? {})) run('INSERT INTO lyntai_curated_meta (memory_id, key, value) VALUES (@id, @key, @value)', { id, key, value })
  }

  /** The conditions of a filter and what they compare with. */
  function filtered({ kind, enabledOnly = false, taskKey, scope, limit = Infinity, metadata }: CuratedFilter): { where: string; values: Values } {
    const pairs = Object.entries(scrubMetadata(metadata) ?? {})
    return {
      where: `(@kind IS NULL OR m.kind = @kind) AND (@taskKey IS NULL OR m.task = @taskKey) AND (@scope IS NULL OR m.scope = @scope) AND (NOT @enabledOnly OR m.enabled = 1)${
        pairs.map((_, i) => ` AND EXISTS (SELECT 1 FROM lyntai_curated_meta p WHERE p.memory_id = m.id AND p.key = @key${i} AND p.value = @value${i})`).join('')}`,
      values: { kind: scrub(kind), taskKey: scrub(taskKey), scope: scrub(scope), enabledOnly, limit: atMost(limit), ...Object.fromEntries(pairs.flatMap(([key, value], i) => [[`key${i}`, key], [`value${i}`, value]])) },
    }
  }

  function matching(query: string | undefined, filter: CuratedFilter): CuratedEntry[] {
    const { where, values } = filtered(filter)
    const match = ftsQuery(query)
    if (match !== undefined) {
      try {
        const hits = all<EntryRow>(`SELECT ${columns} FROM lyntai_curated_fts JOIN lyntai_curated_memory m ON m.id = lyntai_curated_fts.rowid
          WHERE lyntai_curated_fts MATCH @match AND ${where} ORDER BY bm25(lyntai_curated_fts), m.id DESC LIMIT @limit`, { ...values, match })
        if (hits.length > 0) return hits.map(entryOf)
      } catch (error) {
        if (codeOf(error) === undefined) throw error
        log({ level: 'warning', message: 'the full-text search of the curated entries failed; they are searched one by one', error })
      }
    }
    const { predicate, matchCount, parameters } = foldedClause(query, 'm.content')
    return all<EntryRow>(`SELECT ${columns} FROM lyntai_curated_memory m WHERE ${predicate} AND ${where} ORDER BY ${matchCount} DESC, m.created_at DESC, m.id DESC LIMIT @limit`, { ...values, ...parameters }).map(entryOf)
  }

  const byId = (id: number): EntryRow | undefined => get<EntryRow>(`SELECT ${columns} FROM lyntai_curated_memory m WHERE m.id = @id`, { id })

  return {
    add: (write) => whole(() => {
      const says = { kind: scrub(write.kind), content: scrub(write.content), taskKey: scrub(write.taskKey), scope: scrub(write.scope) }
      const held = write.dedup ? get<{ id: number }>(`SELECT id FROM lyntai_curated_memory WHERE ${isSame} ORDER BY id LIMIT 1`, says) : undefined
      if (held) return held.id
      const metadata = scrubMetadata(write.metadata)
      const { id } = get<{ id: number }>(`INSERT INTO lyntai_curated_memory (kind, content, enabled, created_at, updated_at, task, scope, metadata)
        VALUES (@kind, @content, @enabled, @now, @now, @taskKey, @scope, @metadata) RETURNING id`, { ...says, enabled: write.enabled ?? true, now: now(), metadata: metadataToJson(metadata) })!
      noteWithin(id, metadata)
      return id
    }),

    update: (id, change, expectedRevision) => whole(() => {
      const held = byId(id)
      if (!held) return 'not-found'
      if (expectedRevision !== undefined && expectedRevision !== held.revision) return 'stale'
      const says = { kind: scrub(change.kind) ?? held.kind, content: scrub(change.content) ?? held.content, taskKey: rescoped(scrub(change.taskKey), held.taskKey), scope: rescoped(scrub(change.scope), held.scope) }
      // only where it would say something else now: two that said the same from the start can still be changed
      const moves = says.kind !== held.kind || says.content !== held.content || says.taskKey !== held.taskKey || says.scope !== held.scope
      if (moves && get(`SELECT id FROM lyntai_curated_memory WHERE id <> @id AND ${isSame} LIMIT 1`, { id, ...says })) return 'refused'
      const metadata = scrubMetadata(change.metadata)
      run(`UPDATE lyntai_curated_memory SET content = @content, enabled = COALESCE(@enabled, enabled), kind = @kind, task = @taskKey, scope = @scope,${metadata ? ' metadata = @metadata,' : ''} updated_at = @now, revision = revision + 1 WHERE id = @id`,
        { id, ...says, enabled: change.enabled, metadata: metadataToJson(metadata), now: now() })
      if (metadata) {
        run('DELETE FROM lyntai_curated_meta WHERE memory_id = @id', { id })
        noteWithin(id, metadata)
      }
      return 'updated'
    }),

    remove: (id) => run('DELETE FROM lyntai_curated_memory WHERE id = @id', { id }) > 0,

    get(id) {
      const row = byId(id)
      return row && entryOf(row)
    },

    list(filter = {}) {
      if (filter.limit !== undefined && !(filter.limit > 0)) return []
      const { where, values } = filtered(filter)
      return all<EntryRow>(`SELECT ${columns} FROM lyntai_curated_memory m WHERE ${where} ORDER BY m.kind, m.created_at, m.id LIMIT @limit`, values).map(entryOf)
    },

    search(query, filter = {}) {
      if (isBlank(query) || (filter.limit !== undefined && !(filter.limit > 0))) return []
      try {
        return matching(scrubQuery(query), filter)
      } catch (error) {
        log({ level: 'warning', message: 'the search of the curated entries failed and returns nothing', error })
        return []
      }
    },

    forComposition: (taskKey, scopes, enabledOnly = true) => all<EntryRow>(`SELECT ${columns} FROM lyntai_curated_memory m WHERE (NOT @enabledOnly OR m.enabled = 1) AND (m.task IS NULL OR m.task = @taskKey)${
      scopes.length === 0 ? '' : " AND (m.scope IS NULL OR m.scope = '' OR m.scope IN (SELECT value FROM json_each(@scopes)))"} ORDER BY m.kind, m.created_at, m.id`,
    { taskKey: scrub(taskKey), enabledOnly, scopes: listed(scopes.map((scope) => scrub(scope))) }).map(entryOf),
  }
}
