import type { EvictionRules } from '../core/eviction.ts'

/** Delete entries over a scope's count cap in one statement. Set excludeWritten when binding a writtenId. */
export function capEvictSql(mode: EvictionRules['mode'], excludeWritten = false): string {
  const skip = excludeWritten ? ' AND id <> @writtenId' : ''
  const recency = mode === 'least-used' ? 'COALESCE(last_accessed_at, created_at)' : 'created_at'
  return `WITH excess AS (
    SELECT CASE WHEN COUNT(*) > @cap THEN COUNT(*) - @cap ELSE 0 END AS n
    FROM lyntai_memory_entry WHERE task_key = @taskKey AND scope = @scope)
DELETE FROM lyntai_memory_entry
WHERE id IN (
    SELECT id FROM (
        SELECT id, tier, rec FROM (
            SELECT id, 0 AS tier, ${recency} AS rec FROM lyntai_memory_entry
            WHERE task_key = @taskKey AND scope = @scope AND expires_at IS NOT NULL AND expires_at <= @now${skip}
            ORDER BY rec, id LIMIT (SELECT n FROM excess)) AS expired
        UNION ALL
        SELECT id, tier, rec FROM (
            SELECT id, 1 AS tier, ${recency} AS rec FROM lyntai_memory_entry
            WHERE task_key = @taskKey AND scope = @scope AND (expires_at IS NULL OR expires_at > @now)${skip}
            ORDER BY rec, id LIMIT (SELECT n FROM excess)) AS live) AS worst
    ORDER BY tier, rec, id LIMIT (SELECT n FROM excess))`
}
