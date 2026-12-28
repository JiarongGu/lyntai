import { evicted, evictionOf } from '../../core/eviction.ts'
import type { EvictionRules } from '../../core/eviction.ts'
import { scrub, scrubQuery } from '../../core/keys.ts'
import type { Log } from '../../core/models.ts'
import type { Eviction, LogEntry, WordStore } from '../../core/stores.ts'
import { extractTerms, hasShortSpacelessTerms, isBlank, likeClause } from '../../core/text/search-terms.ts'
import { milliseconds, present, timeOf, timeOrNone } from './client.ts'
import type { Database, Promised, Row } from './client.ts'

export type PostgresWords = Promised<Omit<WordStore, 'close'>>

const columns = `e.id, e.task_key, e.scope, e.content, ${milliseconds('e.created_at')} AS created_at`
const liveInTask = 'lyntai_memory_entry e WHERE e.task_key = @taskKey AND (@scope IS NULL OR e.scope = @scope) AND (e.expires_at IS NULL OR e.expires_at > @now)'
// with the table, since `created_at` alone would be the milliseconds of the row
const latest = 'e.created_at DESC, e.id DESC LIMIT @limit'
const entryOf = (row: Row): LogEntry => ({ id: Number(row.id), taskKey: row.task_key as string, scope: row.scope as string, content: row.content as string, createdAt: timeOf(row.created_at) })

/** What a recall without a limit returns at most. */
const recallLimit = 20

/**
 * Deletes what is beyond the cap in one statement: what expired first, then the oldest or the one not used for longest. That is the
 * start of the reverse order, so a scope within its cap reads nothing here. The text that was just written never goes.
 */
function deleteBeyondCap(mode: EvictionRules['mode']): string {
  const used = mode === 'least-used' ? 'COALESCE(last_accessed_at, created_at)' : 'created_at'
  const inScope = 'task_key = @taskKey AND scope = @scope'
  return `WITH excess AS (
      SELECT CASE WHEN COUNT(*) > @cap THEN COUNT(*) - @cap ELSE 0 END AS n FROM lyntai_memory_entry WHERE ${inScope})
    DELETE FROM lyntai_memory_entry WHERE id IN (
      SELECT id FROM (
        SELECT id, tier, rec FROM (
          SELECT id, 0 AS tier, ${used} AS rec FROM lyntai_memory_entry
          WHERE ${inScope} AND expires_at IS NOT NULL AND expires_at <= @now AND id <> @writtenId
          ORDER BY rec, id LIMIT (SELECT n FROM excess)) AS expired
        UNION ALL
        SELECT id, tier, rec FROM (
          SELECT id, 1 AS tier, ${used} AS rec FROM lyntai_memory_entry
          WHERE ${inScope} AND (expires_at IS NULL OR expires_at > @now) AND id <> @writtenId
          ORDER BY rec, id LIMIT (SELECT n FROM excess)) AS live) AS worst
      ORDER BY tier, rec, id LIMIT (SELECT n FROM excess))`
}

export function postgresWords(db: Database, eviction: Eviction | undefined, now: () => Date, log: Log): PostgresWords {
  const rules = evictionOf(eviction)

  async function evict(taskKey: string, scope: string, writtenId: number, at: Date): Promise<void> {
    if (rules.maxCharsPerScope === Infinity) {
      if (rules.hasSizeBound) await db.run(deleteBeyondCap(rules.mode), { taskKey, scope, cap: rules.maxEntriesPerScope, now: at, writtenId })
      return
    }
    const rows = (await db.all(`SELECT id, ${milliseconds('created_at')} AS created_at, ${milliseconds('COALESCE(last_accessed_at, created_at)')} AS last_accessed_at, ${milliseconds('expires_at')} AS expires_at, LENGTH(content) AS length
      FROM lyntai_memory_entry WHERE task_key = @taskKey AND scope = @scope`, { taskKey, scope }))
      .map((row) => present({ id: Number(row.id), createdAt: timeOf(row.created_at), lastAccessedAt: timeOf(row.last_accessed_at), expiresAt: timeOrNone(row.expires_at), length: Number(row.length) }))
    const ids = evicted(rules, rows, at, writtenId)
    if (ids.length > 0) await db.run('DELETE FROM lyntai_memory_entry WHERE id = ANY(@ids)', { ids })
  }

  /** A failure to note the use leaves the recall as it is. */
  async function noteUse(hits: readonly LogEntry[], at: Date): Promise<void> {
    try {
      await db.run('UPDATE lyntai_memory_entry SET last_accessed_at = @now WHERE id = ANY(@ids)', { now: at, ids: hits.map((hit) => hit.id) })
    } catch (error) {
      log({ level: 'warning', message: `the last use of ${hits.length} texts was not noted; the recall is complete`, error })
    }
  }

  async function search(taskKey: string, scope: string | undefined, query: string | undefined, limit: number, at: Date): Promise<LogEntry[]> {
    const values = { taskKey, scope, now: at, limit: Math.min(limit, Number.MAX_SAFE_INTEGER) }
    if (isBlank(query)) return (await db.all(`SELECT ${columns} FROM ${liveInTask} ORDER BY ${latest}`, values)).map(entryOf)
    // two passes for the same reasons as in the graph
    const matching = async (includeShortTerms: boolean): Promise<LogEntry[]> => {
      const { predicate, matchCount, parameters } = likeClause(query, 'e.content', { op: 'ILIKE', includeShortTerms })
      return (await db.all(`SELECT ${columns} FROM ${liveInTask} AND ${predicate} ORDER BY ${matchCount} DESC, ${latest}`, { ...parameters, ...values })).map(entryOf)
    }
    const hits = await matching(extractTerms(query).length === 0)
    return hits.length === 0 && hasShortSpacelessTerms(query) ? matching(true) : hits
  }

  return {
    async remember(task, inScope, text, ttl = rules.defaultTtl) {
      const [taskKey, scope, content] = [scrub(task), scrub(inScope), scrub(text)]
      const at = now()
      const [row] = await db.all(`INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at, last_accessed_at, expires_at)
        VALUES (@taskKey, @scope, @content, @now, @now, @expiresAt)
        ON CONFLICT (task_key, scope, md5(content)) DO UPDATE SET created_at = @now, last_accessed_at = @now, expires_at = @expiresAt
        RETURNING id`, { taskKey, scope, content, now: at, expiresAt: ttl === undefined ? undefined : new Date(at.getTime() + ttl) })
      await evict(taskKey, scope, Number(row!.id), at)
    },

    async recall(taskKey, inScope, asked, limit = recallLimit) {
      if (!(limit > 0)) return []
      const query = scrubQuery(asked)
      const at = now()
      try {
        const hits = await search(scrub(taskKey), scrub(inScope), query, limit, at)
        if (rules.tracksAccess && !isBlank(query) && hits.length > 0) await noteUse(hits, at)
        return hits
      } catch (error) {
        log({ level: 'warning', message: `the recall for task '${taskKey}' failed and returns nothing`, error })
        return []
      }
    },

    forget: async (taskKey, scope) => void await db.run('DELETE FROM lyntai_memory_entry WHERE task_key = @taskKey AND (@scope IS NULL OR scope = @scope)', { taskKey: scrub(taskKey), scope: scrub(scope) }),

    async prune(taskKey, olderThan) {
      const at = now()
      return db.run(`DELETE FROM lyntai_memory_entry WHERE (@taskKey IS NULL OR task_key = @taskKey)
          AND ((expires_at IS NOT NULL AND expires_at <= @now) OR (@createdBefore IS NOT NULL AND created_at < @createdBefore))`,
      { taskKey: scrub(taskKey), now: at, createdBefore: olderThan === undefined ? undefined : new Date(at.getTime() - olderThan) })
    },
  }
}
