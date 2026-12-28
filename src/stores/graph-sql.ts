// Portable SQL from MemoryGraphSql for adapters implementing the relational store contracts.
// The named parameters and column aliases are shared with the .NET readers.
import type { GraphConfirmResult, GraphEndResult } from '../core/store.ts'
import type { LikeClause } from '../core/text/search-terms.ts'
import type { EndStateRow } from './rows.ts'

const strengthenHead = `INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position,
    strengthened_ordinal, strengthened_chars, strengthened_at, connects)
SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @at, COALESCE(@connects, 1)`

const strengthenTail = `ON CONFLICT (from_id, to_id, kind)
    DO UPDATE SET weight = lyntai_memory_edge.weight + @weight * @accumulate,
                  strengthened_position = @position, strengthened_ordinal = @ordinal,
                  strengthened_chars = @chars, strengthened_at = @at,
                  connects = COALESCE(@connects, lyntai_memory_edge.connects)`

export const minimumStability = `0.000001`

export const nodeColumns = `n.id AS Id, n.engine AS Engine, n.task_key AS TaskKey, n.scope AS Scope,
n.headline AS Headline, n.content AS Content, n.grade AS Grade,
n.created_at AS CreatedAt, n.recall_count AS RecallCount,
CAST(n.stability AS DOUBLE PRECISION) AS Stability, n.metadata AS Metadata, n.signals AS Signals,
CAST(n.difficulty AS DOUBLE PRECISION) AS Difficulty,
CAST(@position - n.last_recalled_position AS DOUBLE PRECISION) AS Age,
CAST(@ordinal - n.encoding_ordinal AS DOUBLE PRECISION) AS OrdinalAge,
CAST(@chars - n.encoding_chars AS DOUBLE PRECISION) AS VolumeAge,
n.encoding_at AS EncodingAt,
n.provenance_retrievability AS ProvenanceRetrievability, n.provenance_salience AS ProvenanceSalience,
n.valid_from AS ValidFrom, n.valid_to AS ValidTo,
n.superseded_by AS SupersededBy, n.superseded_at AS SupersededAt,
n.ended_reason AS EndedReason, n.revision AS Revision, n.recheck AS Recheck, n.confirmed_at AS ConfirmedAt,
n.occurrence AS Occurrence,
(SELECT COUNT(*) FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS Degree,
(SELECT CAST(COALESCE(SUM(e.weight), 0) AS DOUBLE PRECISION)
 FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS Strength,
(SELECT CAST(COALESCE(@position - MAX(e.strengthened_position), 0) AS DOUBLE PRECISION)
 FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS StrengthAge,
(SELECT CAST(COALESCE(@ordinal - MAX(e.strengthened_ordinal), 0) AS DOUBLE PRECISION)
 FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS StrengthOrdinalAge,
(SELECT CAST(COALESCE(@chars - MAX(e.strengthened_chars), 0) AS DOUBLE PRECISION)
 FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS StrengthVolumeAge,
(SELECT MAX(e.strengthened_at)
 FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1) AS StrengthenedAt`

export const totals = `SELECT CAST(position AS DOUBLE PRECISION) AS Position, ordinal AS Ordinal, chars AS Chars,
       encoded_at AS EncodedAt
FROM lyntai_memory_position WHERE engine = @engine`

export const advancePosition = `INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at)
VALUES (@engine, @advance, 1, @contentLength, @now)
ON CONFLICT (engine) DO UPDATE SET
    position = lyntai_memory_position.position + @advance,
    ordinal = lyntai_memory_position.ordinal + 1,
    chars = lyntai_memory_position.chars + @contentLength,
    encoded_at = @now
RETURNING CAST(position AS DOUBLE PRECISION) AS Position, ordinal AS Ordinal, chars AS Chars,
          encoded_at AS EncodedAt`

export const nodeById = `SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE n.id = @id AND (n.engine = @engine) IS TRUE`

export const seedRecent = `SELECT ${nodeColumns}
FROM lyntai_memory_node n
WHERE n.engine = @engine AND n.task_key = @taskKey
  AND (@scope IS NULL OR n.scope = @scope)
ORDER BY (n.grade = @authoritative) DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC
LIMIT @limit`

export const touch = `UPDATE lyntai_memory_node
SET last_recalled_position = @position, stability = COALESCE(CAST(@Stability AS DOUBLE PRECISION), stability),
    difficulty = @Difficulty,
    provenance_retrievability = @ProvenanceRetrievability,
    recall_count = recall_count + 1,
    encoding_ordinal = @ordinal, encoding_chars = @chars, encoding_at = @encodedAt
WHERE id = @Id AND (engine = @engine) IS TRUE
  AND superseded_at IS NULL AND valid_to IS NULL AND ended_reason IS NULL`

export const supersede = `UPDATE lyntai_memory_node
SET superseded_by = COALESCE(CAST(@by AS BIGINT), superseded_by), superseded_at = @at, revision = revision + 1
WHERE id = @id AND (engine = @engine) IS TRUE
  AND (CAST(@by AS BIGINT) IS NULL OR superseded_by IS NULL OR superseded_by = CAST(@by AS BIGINT)
       OR NOT EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by))`

export const end = `UPDATE lyntai_memory_node
SET ended_reason = @reason,
    valid_to = CASE WHEN CAST(@by AS BIGINT) IS NULL AND (valid_to IS NULL OR valid_to > @at) THEN @at ELSE valid_to END,
    superseded_by = COALESCE(CAST(@by AS BIGINT), superseded_by),
    superseded_at = CASE WHEN CAST(@by AS BIGINT) IS NULL THEN superseded_at ELSE @at END,
    revision = revision + 1
WHERE id = @id AND (engine = @engine) IS TRUE AND ended_reason IS NULL
  AND (CAST(@expected AS BIGINT) IS NULL OR revision = CAST(@expected AS BIGINT))
  AND (CAST(@by AS BIGINT) IS NULL OR superseded_by IS NULL OR superseded_by = CAST(@by AS BIGINT)
       OR NOT EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by))
RETURNING revision`

export const confirm = `UPDATE lyntai_memory_node
SET confirmed_at = @at, revision = revision + 1
WHERE id = @id AND (engine = @engine) IS TRUE AND ended_reason IS NULL
  AND (confirmed_at IS NULL OR confirmed_at < @at)
  AND (CAST(@expected AS BIGINT) IS NULL OR revision = CAST(@expected AS BIGINT))
RETURNING revision`

export const due = `SELECT ${nodeColumns}
FROM lyntai_memory_node n
WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)
  AND n.recheck IS NOT NULL
  AND (n.confirmed_at IS NULL OR n.confirmed_at < @since)
  AND n.ended_reason IS NULL
  AND (n.valid_to IS NULL OR n.valid_to > @now)
  AND (n.superseded_at IS NULL OR n.superseded_at > @now)
  AND (n.valid_from IS NULL OR n.valid_from <= @now)
ORDER BY (n.confirmed_at IS NOT NULL), n.confirmed_at, n.id
LIMIT @limit`

export const endState = `SELECT revision AS Revision, ended_reason AS EndedReason, superseded_by AS SupersededBy, confirmed_at AS ConfirmedAt,
       CASE WHEN EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by)
            THEN 1 ELSE 0 END AS SuccessorLives
FROM lyntai_memory_node WHERE id = @id AND (engine = @engine) IS TRUE`

export const strengthenEdge = `${strengthenHead}
WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from)
  AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to)
${strengthenTail}`

export const strengthenEdgeWithinEngine = `${strengthenHead}
WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from AND (engine = @engine) IS TRUE)
  AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to AND (engine = @engine) IS TRUE)
${strengthenTail}`

export const forget = `DELETE FROM lyntai_memory_node
WHERE engine = @engine AND task_key = @taskKey AND (@scope IS NULL OR scope = @scope)`

export const counts = `SELECT
    (SELECT COUNT(*) FROM lyntai_memory_node n
     WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)),
    (SELECT COUNT(*) FROM lyntai_memory_node n
     WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)
       AND n.grade = @authoritative),
    (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id
     WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)),
    (SELECT COUNT(DISTINCT s.subject) FROM lyntai_memory_subject s
     WHERE s.engine = @engine AND s.task_key = @taskKey AND (@scope IS NULL OR s.scope = @scope))`

export const ensurePosition = `INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at)
VALUES (@engine, 0, 0, 0, @now)
ON CONFLICT (engine) DO NOTHING`

export const nodeIdByIdentity = `SELECT id FROM lyntai_memory_node
WHERE engine = @engine AND task_key = @taskKey AND scope = @scope AND content_hash = @hash`

export const nodeByIdentity = `SELECT ${nodeColumns}
FROM lyntai_memory_node n
WHERE n.engine = @engine AND n.task_key = @taskKey AND n.scope = @scope AND n.content_hash = @hash`

export const exportNodes = `SELECT ${nodeColumns}
FROM lyntai_memory_node n
WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)
ORDER BY n.id`

export const exportLinks = `SELECT e.from_id AS FromId, e.to_id AS ToId, e.kind AS Kind,
       CAST(e.weight AS DOUBLE PRECISION) AS Weight,
       CAST(@position - e.strengthened_position AS DOUBLE PRECISION) AS Age,
       CAST(@ordinal - e.strengthened_ordinal AS DOUBLE PRECISION) AS OrdinalAge,
       CAST(@chars - e.strengthened_chars AS DOUBLE PRECISION) AS VolumeAge,
       e.strengthened_at AS StrengthenedAt, e.connects AS Connects
FROM lyntai_memory_edge e
JOIN lyntai_memory_node n ON n.id = e.from_id
JOIN lyntai_memory_node t ON t.id = e.to_id
WHERE n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)
  AND t.engine = @engine AND t.task_key = @taskKey
ORDER BY e.from_id, e.to_id, e.kind`

export const exportSubjects = `SELECT s.node_id, s.subject FROM lyntai_memory_subject s
WHERE s.engine = @engine AND s.task_key = @taskKey AND (@scope IS NULL OR s.scope = @scope)
ORDER BY s.node_id, s.subject`

export const importLink = `INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position,
    strengthened_ordinal, strengthened_chars, strengthened_at, connects)
SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @at, @connects
WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from AND (engine = @engine) IS TRUE)
  AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to AND (engine = @engine) IS TRUE)
ON CONFLICT (from_id, to_id, kind) DO NOTHING`

export const insertReview = `INSERT INTO lyntai_memory_review
    (engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength,
     pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability,
     verified)
VALUES (@engine, @NodeId, @batchId, @now, @PreAge, @PreStability, @PreDifficulty, @PreStrength,
        @PreStrengthAge, @ReviewGrade, @PostStability, @PostDifficulty, @ProvenanceRetrievability,
        @Verified)`

export const reviews = `SELECT id AS Id, engine AS Engine, node_id AS NodeId, batch_id AS BatchId, created_at AS CreatedAt,
       CAST(pre_age AS DOUBLE PRECISION) AS PreAge,
       CAST(pre_stability AS DOUBLE PRECISION) AS PreStability,
       CAST(pre_difficulty AS DOUBLE PRECISION) AS PreDifficulty,
       CAST(pre_strength AS DOUBLE PRECISION) AS PreStrength,
       CAST(pre_strength_age AS DOUBLE PRECISION) AS PreStrengthAge,
       CAST(grade AS DOUBLE PRECISION) AS ReviewGrade,
       CAST(post_stability AS DOUBLE PRECISION) AS PostStability,
       CAST(post_difficulty AS DOUBLE PRECISION) AS PostDifficulty,
       provenance_retrievability AS ProvenanceRetrievability,
       verified AS Verified
FROM lyntai_memory_review WHERE engine = @engine ORDER BY id`

export const trimReviews = `DELETE FROM lyntai_memory_review
WHERE engine = @engine AND id <= (
    SELECT id FROM lyntai_memory_review WHERE engine = @engine
    ORDER BY id DESC LIMIT 1 OFFSET @cap)`

export const deleteSubjects = `DELETE FROM lyntai_memory_subject WHERE (engine = @engine) IS TRUE AND node_id = @nodeId`

export const insertSubject = `INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
SELECT @engine, n.id, n.task_key, n.scope, @subject
FROM lyntai_memory_node n WHERE n.id = @nodeId AND (n.engine = @engine) IS TRUE
ON CONFLICT (engine, node_id, subject) DO NOTHING`

export const minimumStabilityValue = Number(minimumStability)

/** Supply the expressions produced by likeClause. Bind its parameters with the other query values. */
export const seedMatching = (kw: LikeClause): string => `SELECT ${nodeColumns},
       ${kw.predicate} AS Matched
FROM lyntai_memory_node n
WHERE n.engine = @engine AND n.task_key = @taskKey
  AND (@scope IS NULL OR n.scope = @scope)
  AND (n.grade = @authoritative OR ${kw.predicate})
ORDER BY (n.grade = @authoritative) DESC, ${kw.matchCount} DESC,
         n.salience DESC, n.last_recalled_position DESC, n.id DESC
LIMIT @limit`

/** The expression is trusted SQL supplied by the adapter for its dialect. */
export const prune = (ageOverStability: string): string => `DELETE FROM lyntai_memory_node WHERE id IN (
    SELECT n.id FROM lyntai_memory_node n
    WHERE n.engine = @engine AND n.task_key = @taskKey
      AND (@scope IS NULL OR n.scope = @scope)
      AND n.grade <> @authoritative
      AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL
      AND ( (@cut IS NOT NULL AND ${ageOverStability} > @cut)
            OR (@createdBefore IS NOT NULL AND n.created_at < @createdBefore) ))`

/** Classify a confirmation that updated no row. A stale revision takes priority over the end state. */
export function classifyConfirm(state?: EndStateRow, expected?: number): GraphConfirmResult {
  if (!state) return { outcome: 'missing' }
  const { revision, endedReason } = state
  if (expected !== undefined && expected !== revision) return { outcome: 'changed', revision }
  return { outcome: endedReason == null ? 'unchanged' : 'ended', revision }
}

/** Classify an end that updated no row, including a conflicting live successor. */
export function classify(state?: EndStateRow, expected?: number, by?: number): GraphEndResult {
  if (!state) return { outcome: 'missing' }
  const { revision, endedReason, supersededBy, successorLives } = state
  if (expected !== undefined && expected !== revision) return { outcome: 'changed', revision }
  if (by !== undefined && supersededBy != null && by !== supersededBy && successorLives === 1) return { outcome: 'refused', revision }
  return { outcome: endedReason == null ? 'changed' : 'already-ended', revision }
}
