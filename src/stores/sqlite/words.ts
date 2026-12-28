// Texts by task and scope in SQLite, found by their words. A recall that fails is told of and returns nothing.

import { evicted } from '../../core/eviction.ts'
import type { EvictionRules } from '../../core/eviction.ts'
import { scrub, scrubQuery } from '../../core/keys.ts'
import type { Log } from '../../core/models.ts'
import type { LogEntry, WordStore } from '../../core/stores.ts'
import { ftsQuery, isBlank } from '../../core/text/search-terms.ts'
import type { AtOnce } from '../graph-state.ts'
import { atMost, codeOf, foldedClause, listed, shifted, timeOf } from './sql.ts'
import type { Sql, Values } from './sql.ts'

export interface WordOptions {
  now: () => Date
  log: Log
  rules: EvictionRules
  /** What a recall without a limit returns at most. */
  recallLimit: number
}

interface EntryRow {
  id: number
  taskKey: string
  scope: string
  content: string
  createdAt: string
}

const columns = 'm.id, m.task_key AS taskKey, m.scope, m.content, m.created_at AS createdAt'
const isLive = 'm.task_key = @taskKey AND (@scope IS NULL OR m.scope = @scope) AND (m.expires_at IS NULL OR m.expires_at > @now)'

/**
 * Delete what a scope has over its cap in one statement, so that no other write comes in between: what has expired first, then the
 * oldest or the one not read for longest. The text just written never goes.
 */
export function capSql(mode: EvictionRules['mode'], keepsWritten = true): string {
  const used = mode === 'least-used' ? 'COALESCE(last_accessed_at, created_at)' : 'created_at'
  const worst = (tier: number, which: string): string => `SELECT id, tier, used FROM (SELECT id, ${tier} AS tier, ${used} AS used FROM lyntai_memory_entry
    WHERE task_key = @taskKey AND scope = @scope AND ${which}${keepsWritten ? ' AND id <> @writtenId' : ''} ORDER BY used, id LIMIT (SELECT n FROM excess))`
  return `WITH excess AS (SELECT CASE WHEN COUNT(*) > @cap THEN COUNT(*) - @cap ELSE 0 END AS n FROM lyntai_memory_entry WHERE task_key = @taskKey AND scope = @scope)
    DELETE FROM lyntai_memory_entry WHERE id IN (SELECT id FROM (${worst(0, 'expires_at IS NOT NULL AND expires_at <= @now')} UNION ALL ${worst(1, '(expires_at IS NULL OR expires_at > @now)')})
      ORDER BY tier, used, id LIMIT (SELECT n FROM excess))`
}

export function sqliteWords({ all, get, run, whole }: Sql, { now, log, rules, recallLimit }: WordOptions): Omit<AtOnce<WordStore>, 'close'> {
  const found = (statement: string, values: Values): LogEntry[] => all<EntryRow>(statement, values).map((row) => ({ ...row, createdAt: timeOf(row.createdAt) }))

  function matching(query: string | undefined, values: Values): LogEntry[] {
    if (isBlank(query)) return found(`SELECT ${columns} FROM lyntai_memory_entry m WHERE ${isLive} ORDER BY m.created_at DESC, m.id DESC LIMIT @take`, values)
    const match = ftsQuery(query)
    if (match !== undefined) {
      try {
        const hits = found(`SELECT ${columns} FROM lyntai_memory_fts JOIN lyntai_memory_entry m ON m.id = lyntai_memory_fts.rowid
          WHERE lyntai_memory_fts MATCH @match AND ${isLive} ORDER BY bm25(lyntai_memory_fts), m.id DESC LIMIT @take`, { ...values, match })
        if (hits.length > 0) return hits
      } catch (error) {
        if (codeOf(error) === undefined) throw error
        log({ level: 'warning', message: `the full-text search of task ${values.taskKey} failed; the texts are searched one by one`, error })
      }
    }
    const { predicate, matchCount, parameters } = foldedClause(query, 'm.content')
    return found(`SELECT ${columns} FROM lyntai_memory_entry m WHERE ${isLive} AND ${predicate} ORDER BY ${matchCount} DESC, m.created_at DESC, m.id DESC LIMIT @take`, { ...values, ...parameters })
  }

  return {
    remember: (task, inScope, text, ttl = rules.defaultTtl) => whole(() => {
      const [taskKey, scope, content] = [scrub(task), scrub(inScope), scrub(text)]
      const at = now()
      const { id: writtenId } = get<{ id: number }>(`INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at, last_accessed_at, expires_at) VALUES (@taskKey, @scope, @content, @now, @now, @expiresAt)
        ON CONFLICT (task_key, scope, content) DO UPDATE SET created_at = @now, last_accessed_at = @now, expires_at = @expiresAt RETURNING id`, {
        taskKey, scope, content, now: at, expiresAt: ttl === undefined ? undefined : shifted(at, ttl) })!
      if (rules.maxCharsPerScope < Infinity) {
        const rows = all<{ id: number; createdAt: string; lastAccessedAt: string; expiresAt: string | null; length: number }>(`SELECT id, created_at AS createdAt, COALESCE(last_accessed_at, created_at) AS lastAccessedAt, expires_at AS expiresAt,
          LENGTH(content) AS length FROM lyntai_memory_entry WHERE task_key = @taskKey AND scope = @scope`, { taskKey, scope })
        const ids = evicted(rules, rows.map(({ id, createdAt, lastAccessedAt, expiresAt, length }) => ({ id, createdAt: timeOf(createdAt), lastAccessedAt: timeOf(lastAccessedAt), ...(expiresAt !== null && { expiresAt: timeOf(expiresAt) }), length })), at, writtenId)
        if (ids.length > 0) run('DELETE FROM lyntai_memory_entry WHERE id IN (SELECT value FROM json_each(@ids))', { ids: listed(ids) })
      } else if (rules.maxEntriesPerScope < Infinity) run(capSql(rules.mode), { taskKey, scope, cap: Math.floor(rules.maxEntriesPerScope), now: at, writtenId })
    }),

    recall(task, inScope, asked, limit = recallLimit) {
      if (!(limit > 0)) return []
      const [taskKey, scope, query] = [scrub(task), scrub(inScope), scrubQuery(asked)]
      const at = now()
      try {
        const hits = matching(query, { taskKey, scope, take: atMost(limit), now: at })
        // a recall of everything is no use of anything
        if (rules.tracksAccess && !isBlank(query) && hits.length > 0) {
          try {
            run('UPDATE lyntai_memory_entry SET last_accessed_at = @now WHERE id IN (SELECT value FROM json_each(@ids))', { now: at, ids: listed(hits.map((hit) => hit.id)) })
          } catch (error) {
            log({ level: 'warning', message: `that ${hits.length} texts were read could not be noted`, error })
          }
        }
        return hits
      } catch (error) {
        log({ level: 'warning', message: `the recall of task ${taskKey} failed and returns nothing`, error })
        return []
      }
    },

    forget: (task, inScope) => whole(() => {
      const removed = run('DELETE FROM lyntai_memory_entry WHERE task_key = @taskKey AND (@scope IS NULL OR scope = @scope)', { taskKey: scrub(task), scope: scrub(inScope) })
      // the index only marks what was deleted, and holds its words until its parts are merged
      if (removed > 0) run("INSERT INTO lyntai_memory_fts(lyntai_memory_fts) VALUES ('optimize')")
    }),

    prune(task, olderThan) {
      const at = now()
      return run(`DELETE FROM lyntai_memory_entry WHERE (@taskKey IS NULL OR task_key = @taskKey) AND ((expires_at IS NOT NULL AND expires_at <= @now) OR (@cutoff IS NOT NULL AND created_at < @cutoff))`, {
        taskKey: scrub(task), now: at, cutoff: olderThan === undefined ? undefined : shifted(at, -olderThan) })
    },
  }
}
