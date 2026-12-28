// The statements of the graph store. Those that begin with one entry check its engine as `(engine = @engine) IS TRUE`, which no index
// serves: as a plain comparison, the server may begin with the engine instead and read every entry of it.

import type { LikeClause } from '../../core/text/search-terms.ts'
import { minimumStability } from '../../core/finite.ts'
import { milliseconds } from './client.ts'

const ofTask = 'n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)'
const connections = 'FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1'

/** An entry with its ages, as far as the engine has moved on by `@position`, `@ordinal` and `@chars` since each mark. */
const nodeColumns = `n.id, n.engine, n.task_key, n.scope, n.headline, n.content, n.grade, ${milliseconds('n.created_at')} AS created_at, n.recall_count,
  n.stability, n.difficulty, n.metadata, n.signals::text AS signals,
  @position - n.last_recalled_position AS age, @ordinal - n.encoding_ordinal AS ordinal_age, @chars - n.encoding_chars AS volume_age, ${milliseconds('n.encoding_at')} AS encoding_at,
  n.provenance_retrievability, n.provenance_salience, ${milliseconds('n.valid_from')} AS valid_from, ${milliseconds('n.valid_to')} AS valid_to,
  n.superseded_by, ${milliseconds('n.superseded_at')} AS superseded_at, n.ended_reason, n.revision, n.recheck, ${milliseconds('n.confirmed_at')} AS confirmed_at, n.occurrence,
  (SELECT COUNT(*) ${connections}) AS degree,
  (SELECT COALESCE(SUM(e.weight), 0) ${connections}) AS strength,
  (SELECT COALESCE(@position - MAX(e.strengthened_position), 0) ${connections}) AS strength_age,
  (SELECT COALESCE(@ordinal - MAX(e.strengthened_ordinal), 0) ${connections}) AS strength_ordinal_age,
  (SELECT COALESCE(@chars - MAX(e.strengthened_chars), 0) ${connections}) AS strength_volume_age,
  (SELECT ${milliseconds('MAX(e.strengthened_at)')} ${connections}) AS strengthened_at`

/**
 * Whether the entry with this ID belongs to the engine and the task. The server can answer this only by the entry's own key. For a
 * join it may begin with the task, of which it expects one entry before it has statistics, and read all of them.
 */
const isInTask = (id: string, andScope = ''): string => `(SELECT o.engine = @engine AND o.task_key = @taskKey${andScope} FROM lyntai_memory_node o WHERE o.id = ${id})`

// ——— where an engine stands ———

export const totals = `SELECT position, ordinal, chars, ${milliseconds('encoded_at')} AS encoded_at FROM lyntai_memory_position WHERE engine = @engine`

export const advancePosition = `INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at)
  VALUES (@engine, @advance, 1, @contentLength, @now)
  ON CONFLICT (engine) DO UPDATE SET
    position = lyntai_memory_position.position + @advance,
    ordinal = lyntai_memory_position.ordinal + 1,
    chars = lyntai_memory_position.chars + @contentLength,
    encoded_at = @now
  RETURNING position, ordinal, chars, ${milliseconds('encoded_at')} AS encoded_at`

export const ensurePosition = `INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at)
  VALUES (@engine, 0, 0, 0, @now) ON CONFLICT (engine) DO NOTHING`

// ——— writing entries ———

/** A row that was updated has this transaction as its `xmax`, which tells a new entry from a refreshed one: a refresh may move no revision. */
export const upsertNode = `INSERT INTO lyntai_memory_node
    (engine, task_key, scope, headline, content, content_hash, grade, metadata, signals, salience,
     created_at, last_recalled_position, recall_count, stability, difficulty,
     encoding_ordinal, encoding_chars, encoding_at,
     provenance_retrievability, provenance_salience, valid_from, valid_to, recheck, occurrence)
  VALUES (@engine, @taskKey, @scope, @headline, @content, @hash, @grade, @metadata, @signals, @salience,
          @now, @position, 0, @stability, @difficulty, @ordinal, @chars, @now,
          @provenanceRetrievability, @provenanceSalience, COALESCE(@validFrom, @validFromIfUnset), @validTo, @recheck, @occurrence)
  ON CONFLICT (engine, task_key, scope, content_hash) DO UPDATE SET
    last_recalled_position = @position,
    headline = CASE WHEN @headlineStated THEN @headline ELSE lyntai_memory_node.headline END,
    grade = CASE WHEN @gradeStated THEN @grade ELSE lyntai_memory_node.grade END,
    signals = COALESCE(@signals, lyntai_memory_node.signals),
    metadata = CASE WHEN @keepMetadata THEN lyntai_memory_node.metadata ELSE COALESCE(@metadata, lyntai_memory_node.metadata) END,
    salience = CASE WHEN @signals IS NULL THEN lyntai_memory_node.salience ELSE @salience END,
    difficulty = CASE WHEN @hasDifficulty THEN @difficulty ELSE lyntai_memory_node.difficulty END,
    provenance_salience = CASE WHEN @signals IS NULL THEN lyntai_memory_node.provenance_salience ELSE @provenanceSalience END,
    valid_from = CASE WHEN lyntai_memory_node.ended_reason IS NULL
                      THEN COALESCE(@validFrom, lyntai_memory_node.valid_from, @validFromIfUnset) ELSE lyntai_memory_node.valid_from END,
    valid_to = CASE WHEN lyntai_memory_node.ended_reason IS NULL
                    THEN COALESCE(@validTo, lyntai_memory_node.valid_to) ELSE lyntai_memory_node.valid_to END,
    revision = lyntai_memory_node.revision + CASE WHEN
           (@headlineStated AND @headline IS DISTINCT FROM lyntai_memory_node.headline)
        OR (@gradeStated AND @grade IS DISTINCT FROM lyntai_memory_node.grade)
        OR (NOT @keepMetadata AND @metadata IS NOT NULL AND @metadata IS DISTINCT FROM lyntai_memory_node.metadata)
        OR (lyntai_memory_node.ended_reason IS NULL AND (
               COALESCE(@validFrom, lyntai_memory_node.valid_from, @validFromIfUnset) IS DISTINCT FROM lyntai_memory_node.valid_from
            OR COALESCE(@validTo, lyntai_memory_node.valid_to) IS DISTINCT FROM lyntai_memory_node.valid_to))
        OR (@recheck IS NOT NULL AND @recheck IS DISTINCT FROM lyntai_memory_node.recheck)
        THEN 1 ELSE 0 END,
    recheck = COALESCE(@recheck, lyntai_memory_node.recheck),
    encoding_ordinal = @ordinal, encoding_chars = @chars, encoding_at = @now
  RETURNING id, revision, (xmax = 0)::integer AS created`

export const importNode = `INSERT INTO lyntai_memory_node
    (engine, task_key, scope, headline, content, content_hash, grade, metadata, signals, salience,
     created_at, last_recalled_position, recall_count, stability, difficulty,
     encoding_ordinal, encoding_chars, encoding_at,
     provenance_retrievability, provenance_salience, valid_from, valid_to, superseded_at, ended_reason, recheck, confirmed_at, occurrence)
  VALUES (@engine, @taskKey, @scope, @headline, @content, @hash, @grade, @metadata, @signals, @salience,
          @createdAt, @position, @recallCount, @stability, @difficulty, @ordinal, @chars, @at,
          @provenanceRetrievability, @provenanceSalience, @validFrom, @validTo, @supersededAt, @endedReason, @recheck, @confirmedAt, @occurrence)
  ON CONFLICT (engine, task_key, scope, content_hash) DO NOTHING
  RETURNING id`

export const nodeIdByIdentity = `SELECT id FROM lyntai_memory_node
  WHERE engine = @engine AND task_key = @taskKey AND scope = @scope AND content_hash = @hash`

/** What a restatement goes by. The row is held, so that nothing written in between is lost. */
export const nodeForRestating = 'SELECT task_key, scope, content, metadata, occurrence FROM lyntai_memory_node WHERE id = @id AND (engine = @engine) IS TRUE FOR UPDATE'

export const restateNode = `UPDATE lyntai_memory_node SET
    headline = COALESCE(@headline, headline), grade = COALESCE(@grade, grade), metadata = @metadata, occurrence = @occurrence, content_hash = @hash,
    ended_reason = CASE WHEN @reasonStated AND (superseded_at IS NOT NULL OR valid_to IS NOT NULL) THEN @endedReason ELSE ended_reason END,
    signals = CASE WHEN @signalsStated THEN @signals ELSE signals END,
    salience = CASE WHEN @signalsStated THEN @salience ELSE salience END,
    difficulty = CASE WHEN @hasDifficulty THEN @difficulty ELSE difficulty END,
    provenance_salience = COALESCE(@provenanceSalience, provenance_salience),
    revision = revision + CASE WHEN COALESCE(@headline, headline) <> headline OR COALESCE(@grade, grade) <> grade
                                 OR @metadata IS DISTINCT FROM metadata OR @occurrence IS DISTINCT FROM occurrence
                                 OR (@reasonStated AND (superseded_at IS NOT NULL OR valid_to IS NOT NULL) AND @endedReason IS DISTINCT FROM ended_reason) THEN 1 ELSE 0 END
  WHERE id = @id`

/** An entry with an end isn't touched: reading history doesn't keep it. */
export const touchNode = `UPDATE lyntai_memory_node
  SET last_recalled_position = @position, stability = COALESCE(@stability, stability), difficulty = @difficulty,
      provenance_retrievability = @provenanceRetrievability, recall_count = recall_count + 1,
      encoding_ordinal = @ordinal, encoding_chars = @chars, encoding_at = @encodedAt
  WHERE id = @id AND (engine = @engine) IS TRUE
    AND superseded_at IS NULL AND valid_to IS NULL AND ended_reason IS NULL`

// ——— ending and confirming ———

/** True unless another entry has the place already. One that was deleted doesn't count. */
const isFree = `(superseded_by IS NULL OR superseded_by = @by
         OR NOT EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by))`

export const supersedeNode = `UPDATE lyntai_memory_node
  SET superseded_by = COALESCE(@by, superseded_by), superseded_at = @at, revision = revision + 1
  WHERE id = @id AND (engine = @engine) IS TRUE AND (@by IS NULL OR ${isFree})`

/** One statement, so that nobody can write between the check of the revision and the end. Returns nothing if there is something in the way: `endState` tells what. */
export const endNode = `UPDATE lyntai_memory_node
  SET ended_reason = @reason,
      valid_to = CASE WHEN @by IS NULL AND (valid_to IS NULL OR valid_to > @at) THEN @at ELSE valid_to END,
      superseded_by = COALESCE(@by, superseded_by),
      superseded_at = CASE WHEN @by IS NULL THEN superseded_at ELSE @at END,
      revision = revision + 1
  WHERE id = @id AND (engine = @engine) IS TRUE AND ended_reason IS NULL
    AND (@expected IS NULL OR revision = @expected) AND (@by IS NULL OR ${isFree})
  RETURNING revision`

/** The end of a predecessor without a reason, which leaves one that it has. */
export const supersedePredecessor = `UPDATE lyntai_memory_node
  SET superseded_by = @by, superseded_at = @at, revision = revision + 1
  WHERE id = @id AND (engine = @engine) IS TRUE AND (@expected IS NULL OR revision = @expected) AND ${isFree}
  RETURNING revision`

export const confirmNode = `UPDATE lyntai_memory_node
  SET confirmed_at = @at, revision = revision + 1
  WHERE id = @id AND (engine = @engine) IS TRUE AND ended_reason IS NULL
    AND (confirmed_at IS NULL OR confirmed_at < @at) AND (@expected IS NULL OR revision = @expected)
  RETURNING revision`

export const endState = `SELECT revision, ended_reason, superseded_by, ${milliseconds('valid_from')} AS valid_from, ${milliseconds('valid_to')} AS valid_to, ${milliseconds('superseded_at')} AS superseded_at,
    EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by)::integer AS successor_lives
  FROM lyntai_memory_node WHERE id = @id AND (engine = @engine) IS TRUE`

/** An end with a reason and no successor had set the end of its validity. One that its writer had stated stays. */
export const reopenNode = `UPDATE lyntai_memory_node
  SET valid_to = CASE WHEN ended_reason IS NOT NULL AND (superseded_at IS NULL OR valid_to <= superseded_at) THEN NULL ELSE valid_to END,
      superseded_by = NULL, superseded_at = NULL, ended_reason = NULL, revision = revision + 1
  WHERE id = @id AND (engine = @engine) IS TRUE AND (superseded_at IS NOT NULL OR ended_reason IS NOT NULL)`

// ——— deleting ———

/** A stability that was never set, or is NaN, which PostgreSQL holds greater than any number, reads as `@unset`. If that is NULL, the entry can't be judged. */
const ageOverStability = `(@position - n.last_recalled_position) / (CASE WHEN n.stability > 0 AND n.stability <> 'NaN'::float8 THEN GREATEST(n.stability, ${minimumStability}) ELSE @unset END)`

export const pruneNodes = `DELETE FROM lyntai_memory_node WHERE id IN (
    SELECT n.id FROM lyntai_memory_node n
    WHERE ${ofTask} AND n.grade <> @authoritative
      AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL
      AND ((@cut IS NOT NULL AND ${ageOverStability} > @cut) OR (@createdBefore IS NOT NULL AND n.created_at < @createdBefore)))`

export const deleteNodes = 'DELETE FROM lyntai_memory_node WHERE (engine = @engine) IS TRUE AND id = ANY(@ids)'
export const forgetNodes = 'DELETE FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND (@scope IS NULL OR scope = @scope)'
export const forgetNotes = 'DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey'

/**
 * Every row that a delete reads or takes with it. NOWAIT, so that a conditional delete never waits for a writer and never is part of
 * a deadlock: writers lock in no order that it could follow.
 */
export const locksForDeleting = [
  'SELECT 1 FROM lyntai_memory_position WHERE engine = @engine FOR SHARE NOWAIT',
  'SELECT 1 FROM lyntai_memory_node WHERE (engine = @engine) IS TRUE AND id = ANY(@ids) FOR UPDATE NOWAIT',
  'SELECT 1 FROM lyntai_memory_edge WHERE from_id = ANY(@ids) OR to_id = ANY(@ids) FOR UPDATE NOWAIT',
  'SELECT 1 FROM lyntai_memory_subject WHERE node_id = ANY(@ids) FOR UPDATE NOWAIT',
  'SELECT 1 FROM lyntai_memory_receipt WHERE node_id = ANY(@ids) FOR UPDATE NOWAIT',
  'SELECT 1 FROM lyntai_memory_node_meta WHERE node_id = ANY(@ids) FOR UPDATE NOWAIT',
]

// ——— reading entries ———

const nodes = `SELECT ${nodeColumns} FROM lyntai_memory_node n`

export const nodeById = `${nodes} WHERE n.id = @id AND (n.engine = @engine) IS TRUE`
export const nodeByIdentity = `${nodes} WHERE n.engine = @engine AND n.task_key = @taskKey AND n.scope = @scope AND n.content_hash = @hash`
export const nodesOfTask = `${nodes} WHERE ${ofTask} ORDER BY n.id`

// what is authoritative comes first, so that a limit doesn't cut the exact fact that was used longest ago
export const seedRecent = `${nodes} WHERE ${ofTask}
  ORDER BY (n.grade = @authoritative) DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`

export const seedMatching = ({ predicate, matchCount }: LikeClause): string => `SELECT ${nodeColumns}, ${predicate}::integer AS matched
  FROM lyntai_memory_node n WHERE ${ofTask} AND (n.grade = @authoritative OR ${predicate})
  ORDER BY (n.grade = @authoritative) DESC, ${matchCount} DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`

export const due = `${nodes} WHERE ${ofTask} AND n.recheck IS NOT NULL
    AND (n.confirmed_at IS NULL OR n.confirmed_at < @since)
    AND n.ended_reason IS NULL
    AND (n.valid_to IS NULL OR n.valid_to > @now)
    AND (n.superseded_at IS NULL OR n.superseded_at > @now)
    AND (n.valid_from IS NULL OR n.valid_from <= @now)
  ORDER BY (n.confirmed_at IS NOT NULL), n.confirmed_at, n.id LIMIT @limit`

/**
 * The entry before another one. By scope or task it is the row just below in the order of an index, if that is still one of theirs:
 * asked for the highest ID among them, the server may walk back through the newer entries of every task. By metadata, the index has the
 * engine and the task too, and a scope is checked for each entry.
 */
export function preceding(hasScope: boolean, byMetadata: boolean): string {
  const andScope = hasScope ? ' AND o.scope = @scope' : ''
  const below = hasScope
    ? `(x.engine, x.task_key, x.scope, x.id) < (@engine, @taskKey, @scope, @beforeId) ORDER BY x.engine DESC, x.task_key DESC, x.scope DESC, x.id DESC`
    : `(x.engine || '', x.task_key, x.id) < (@engine, @taskKey, @beforeId) ORDER BY x.engine || '' DESC, x.task_key DESC, x.id DESC`
  const pick = byMetadata
    ? `SELECT m.node_id FROM lyntai_memory_node_meta m
        WHERE m.engine = @engine AND m.task_key = @taskKey AND m.key = @key AND left(m.value, 256) = left(@value, 256)
          AND m.value = @value AND m.node_id < @beforeId AND ${isInTask('m.node_id', andScope)}
        ORDER BY m.node_id DESC LIMIT 1`
    : `SELECT CASE WHEN ${isInTask('p.id', andScope)} THEN p.id END FROM (SELECT x.id FROM lyntai_memory_node x WHERE ${below} LIMIT 1) p`
  return `${nodes} WHERE n.id = (${pick})`
}

/** Entries by exact filters. With IDs these are where the server begins. An entry whose metadata holds a NUL isn't found by it: the index can't have it. */
export function listNodes({ hasIds, hasScope, hasContent, hasOccurrence, isRechecked, metadata }: { hasIds: boolean; hasScope: boolean; hasContent: boolean; hasOccurrence: boolean; isRechecked: boolean; metadata: { hasValue: boolean }[] }): string {
  const conditions = [
    ...(hasIds ? ['n.id = ANY(@ids)', '(n.engine = @engine) IS TRUE', '(n.task_key = @taskKey) IS TRUE'] : ['n.engine = @engine', 'n.task_key = @taskKey']),
    ...(hasScope ? [hasIds ? '(n.scope = @scope) IS TRUE' : 'n.scope = @scope'] : []),
    // the hash of the words comes first in every identity, and is faster to compare than they are
    ...(hasContent ? ['left(n.content_hash, 64) = @hash'] : []),
    ...(hasOccurrence ? ['n.occurrence = @occurrence'] : []),
    ...(isRechecked ? ['n.recheck IS NOT NULL'] : []),
    ...metadata.map(({ hasValue }, i) => `n.id IN (SELECT m.node_id FROM lyntai_memory_node_meta m WHERE m.engine = @engine AND m.task_key = @taskKey AND m.key = @key${i}${hasValue ? ` AND left(m.value, 256) = left(@value${i}, 256) AND m.value = @value${i}` : ''})`),
  ]
  return `${nodes} WHERE ${conditions.join(' AND ')} ORDER BY n.id`
}

export const replacedNodes = `${nodes} WHERE n.superseded_by = ANY(@ids) AND (n.engine = @engine) IS TRUE ORDER BY n.id`

// ——— links ———

/**
 * Strengthen a link, or make it. A repeat adds the weight times `@accumulate`, which is 1 or 0. Where `@connects`, `@note`, `@seen` or
 * `@derived` is NULL, a stored link keeps what it has. An entry that was deleted in between writes nothing, instead of failing the batch.
 */
const strengthen = (andEngine: string): string => `INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position,
    strengthened_ordinal, strengthened_chars, strengthened_at, connects, note, seen, derived)
  SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @encodedAt, COALESCE(@connects, 1), @note, @seen, @derived
  WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from${andEngine})
    AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to${andEngine})
  ON CONFLICT (from_id, to_id, kind) DO UPDATE SET
    weight = lyntai_memory_edge.weight + @weight * @accumulate,
    strengthened_position = @position, strengthened_ordinal = @ordinal, strengthened_chars = @chars, strengthened_at = @encodedAt,
    connects = COALESCE(@connects, lyntai_memory_edge.connects), note = COALESCE(@note, lyntai_memory_edge.note),
    seen = COALESCE(@seen, lyntai_memory_edge.seen), derived = COALESCE(@derived, lyntai_memory_edge.derived)`

export const strengthenEdge = strengthen('')
/** For a link with a key: its receipt must not be for a link that wasn't written. */
export const strengthenEdgeWithinEngine = strengthen(' AND (engine = @engine) IS TRUE')

export const importEdge = `INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position,
    strengthened_ordinal, strengthened_chars, strengthened_at, connects, note, seen, derived)
  SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @at, @connects, @note, @seen, @derived
  WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from AND (engine = @engine) IS TRUE)
    AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to AND (engine = @engine) IS TRUE)
  ON CONFLICT (from_id, to_id, kind) DO NOTHING`

export const removeEdges = `DELETE FROM lyntai_memory_edge WHERE kind = ANY(@kinds)
  AND from_id IN (SELECT n.id FROM lyntai_memory_node n WHERE ${ofTask})`

export const removeEdge = `DELETE FROM lyntai_memory_edge e WHERE e.from_id = @from AND e.to_id = @to AND e.kind = @kind
  AND (SELECT o.engine = @engine FROM lyntai_memory_node o WHERE o.id = e.from_id)`

/**
 * The heaviest link of each kind to each entry, and of these the first of each kind. The links are read first, and then which of the
 * entries they reach are the task's, by their IDs alone: every IS TRUE keeps the server from beginning with the task. An entry of
 * another task is left out before the links are counted, so it takes no place.
 */
export const neighbours = (hasKinds: boolean, hasExcluded: boolean): string => `WITH reached AS MATERIALIZED (
    SELECT e.from_id, e.to_id, e.kind, e.weight, e.strengthened_position, e.strengthened_ordinal, e.strengthened_chars, e.strengthened_at, e.note
    FROM lyntai_memory_edge e
    WHERE e.from_id = ANY(@ids) AND e.to_id <> ALL(@ids)${hasKinds ? ' AND e.kind = ANY(@kinds)' : ''}${hasExcluded ? ' AND e.kind <> ALL(@excluded)' : ''}),
  ours AS (
    SELECT o.id FROM lyntai_memory_node o
    WHERE o.id = ANY(ARRAY(SELECT to_id FROM reached)) AND (o.engine = @engine) IS TRUE AND (o.task_key = @taskKey) IS TRUE)
  SELECT ${nodeColumns}, x.from_id AS edge_from, x.kind AS edge_kind, x.weight AS edge_weight, x.note AS edge_note,
    @position - x.strengthened_position AS edge_age, @ordinal - x.strengthened_ordinal AS edge_ordinal_age,
    @chars - x.strengthened_chars AS edge_volume_age, ${milliseconds('x.strengthened_at')} AS edge_strengthened_at
  FROM (SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.kind ORDER BY p.weight DESC, p.to_id DESC) AS kind_rank
        FROM (SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.to_id, r.kind ORDER BY r.weight DESC, r.from_id DESC) AS pair_rank
              FROM reached r WHERE (r.to_id IN (SELECT id FROM ours)) IS TRUE) p
        WHERE p.pair_rank = 1) x
  JOIN lyntai_memory_node n ON n.id = x.to_id
  WHERE x.kind_rank <= @limitPerKind
  ORDER BY x.weight DESC, n.id DESC, x.kind COLLATE "C" LIMIT @max`

export const linksAmong = `SELECT e.from_id, e.to_id, e.kind FROM lyntai_memory_edge e
  WHERE e.from_id = ANY(@ids) AND e.to_id = ANY(@ids) AND e.kind = ANY(@kinds) AND ${isInTask('e.from_id')} AND ${isInTask('e.to_id')}
  ORDER BY e.from_id, e.to_id, e.kind`

const linkColumns = `e.from_id, e.to_id, e.kind, e.weight, @position - e.strengthened_position AS age, @ordinal - e.strengthened_ordinal AS ordinal_age,
  @chars - e.strengthened_chars AS volume_age, ${milliseconds('e.strengthened_at')} AS strengthened_at, e.connects, e.note, e.seen, e.derived::integer AS derived`

export const linksOfTask = `SELECT ${linkColumns} FROM lyntai_memory_edge e
  JOIN lyntai_memory_node n ON n.id = e.from_id JOIN lyntai_memory_node t ON t.id = e.to_id
  WHERE ${ofTask} AND t.engine = @engine AND t.task_key = @taskKey
  ORDER BY e.from_id, e.to_id, e.kind`

export const linksOf = (hasKinds: boolean): string => {
  const isInEngine = (id: string): string => `(SELECT o.engine = @engine FROM lyntai_memory_node o WHERE o.id = ${id})`
  return `SELECT ${linkColumns} FROM lyntai_memory_edge e
    WHERE (e.from_id = ANY(@ids) OR e.to_id = ANY(@ids))${hasKinds ? ' AND e.kind = ANY(@kinds)' : ''} AND ${isInEngine('e.from_id')} AND ${isInEngine('e.to_id')}
    ORDER BY e.from_id, e.to_id, e.kind COLLATE "C"`
}

// ——— subjects ———

/** One writer for an entry at a time: a second one wouldn't see, and so not delete, what the first hasn't committed yet. */
export const lockSubjects = "SELECT pg_advisory_xact_lock(hashtext('lyntai_subjects:' || @engine || ':' || @nodeId))"
export const deleteSubjects = 'DELETE FROM lyntai_memory_subject WHERE (engine = @engine) IS TRUE AND node_id = @nodeId'
export const insertSubject = `INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
  SELECT @engine, n.id, n.task_key, n.scope, @subject FROM lyntai_memory_node n WHERE n.id = @nodeId AND (n.engine = @engine) IS TRUE
  ON CONFLICT (engine, node_id, subject) DO NOTHING`

const subjectsInTask = 's.engine = @engine AND s.task_key = @taskKey AND (@scope IS NULL OR s.scope = @scope)'
export const subjectsOfTask = `SELECT s.node_id, s.subject FROM lyntai_memory_subject s WHERE ${subjectsInTask} ORDER BY s.node_id, s.subject`
export const subjectsOfNode = 'SELECT s.subject FROM lyntai_memory_subject s WHERE (s.engine = @engine) IS TRUE AND s.node_id = @nodeId ORDER BY s.subject COLLATE "C"'
export const knownSubjects = `SELECT s.subject FROM lyntai_memory_subject s WHERE ${subjectsInTask} GROUP BY s.subject ORDER BY COUNT(*) DESC, s.subject COLLATE "C" LIMIT @limit`
/** `+ 0`, so that no index has this order: for a common subject the server would walk one back through the rows of every task. */
export const nodesBySubject = `SELECT s.node_id FROM lyntai_memory_subject s WHERE ${subjectsInTask} AND s.subject = @subject ORDER BY s.node_id + 0 DESC LIMIT @limit`

// ——— counts, reviews and the rest ———

export const counts = `SELECT
  (SELECT COUNT(*) FROM lyntai_memory_node n WHERE ${ofTask}) AS entries,
  (SELECT COUNT(*) FROM lyntai_memory_node n WHERE ${ofTask} AND n.grade = @authoritative) AS authoritative,
  (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE ${ofTask}) AS links,
  (SELECT COUNT(DISTINCT s.subject) FROM lyntai_memory_subject s WHERE ${subjectsInTask}) AS subjects`

export const insertReview = `INSERT INTO lyntai_memory_review
    (engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength,
     pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified)
  VALUES (@engine, @nodeId, @batchId, @now, @preAge, @preStability, @preDifficulty, @preStrength,
          @preStrengthAge, @reviewGrade, @postStability, @postDifficulty, @provenanceRetrievability, @verified)`

export const reviews = `SELECT id, engine, node_id, batch_id, ${milliseconds('created_at')} AS created_at, pre_age, pre_stability, pre_difficulty, pre_strength,
    pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified::integer AS verified
  FROM lyntai_memory_review WHERE engine = @engine ORDER BY id`

export const trimReviews = `DELETE FROM lyntai_memory_review WHERE engine = @engine AND id <= (
  SELECT id FROM lyntai_memory_review WHERE engine = @engine ORDER BY id DESC LIMIT 1 OFFSET @cap)`

/** 0 for a sequence that gave nothing out yet, whose `last_value` is the first it will give. */
export const highestId = 'SELECT CASE WHEN is_called THEN last_value ELSE 0 END AS highest FROM lyntai_memory_node_id_seq'
/** No entry can be inserted while this is held, so the sequence can't have moved on when it is set. */
export const lockNodes = 'LOCK TABLE lyntai_memory_node IN SHARE ROW EXCLUSIVE MODE'
export const reserveIds = "SELECT setval('lyntai_memory_node_id_seq', @least)"

export const writeNote = `INSERT INTO lyntai_memory_note (engine, task_key, name, value) VALUES (@engine, @taskKey, @name, @value)
  ON CONFLICT (engine, task_key, name) DO UPDATE SET value = excluded.value`
export const deleteNote = 'DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND name = @name'
export const notes = `SELECT name, value FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND left(name, length(@prefix)) = @prefix ORDER BY name COLLATE "C"`

// ——— receipts ———

export const purgeReceipts = 'DELETE FROM lyntai_memory_receipt WHERE engine = @engine AND expires_at <= @now'
export const receiptByKey = `SELECT kind, fingerprint, node_id, revision, outcome, ${milliseconds('created_at')} AS created_at, ${milliseconds('expires_at')} AS expires_at
  FROM lyntai_memory_receipt WHERE engine = @engine AND task_key = @taskKey AND op_key = @key AND expires_at > @now`
export const insertReceipt = `INSERT INTO lyntai_memory_receipt
    (engine, task_key, op_key, kind, fingerprint, node_id, revision, outcome, created_at, expires_at)
  VALUES (@engine, @taskKey, @key, @operation, @fingerprint, @nodeId, @revision, @outcome, @at, @expiresAt)
  ON CONFLICT (engine, task_key, op_key) DO NOTHING`
export const nodeRevision = 'SELECT revision FROM lyntai_memory_node WHERE id = @id AND (engine = @engine) IS TRUE'
