// The graph in SQLite, on the tables of the .NET library and with the same statements, so that both find the same in the same order.

import { readBits } from '../../core/provenance.ts'
import { anchorPosition, anchorTime, anchorWhole } from '../../core/anchor.ts'
import { ArgumentError, ArgumentRangeError, KeyConflictError } from '../../core/errors.ts'
import { finiteDifficulty, finiteStability, finiteWeight, minimumStability, touchedStability, unsetStability } from '../../core/finite.ts'
import { contentKey, metadataFromJson, metadataToJson } from '../../core/keys.ts'
import type { Log } from '../../core/models.ts'
import { crossesTrimBoundary } from '../../core/pacing.ts'
import type { Grade, OperationKind, OperationOutcome } from '../../core/records.ts'
import { relevanceAt } from '../../core/relevance.ts'
import { difficultyOf, salienceOf, signalsFromJson, signalsToJson } from '../../core/signals.ts'
import { endOf } from '../../core/records.ts'
import { checkPreceding, validityOf } from '../../core/store.ts'
import type {
  AgeSample, GraphConfirm, GraphConfirmResult, StoredEdgeWrite, GraphEnd, GraphEndResult, StoredLink, GraphNode, GraphNodeWrite, GraphPredecessor, GraphPredecessorResult, GraphReceipt, GraphSupersedeResult, GraphTouch, Keyed,
  OperationKey, ReviewWrite, TypedLink,
} from '../../core/store.ts'
import { ftsQuery, isBlank } from '../../core/text/search-terms.ts'
import { canonicalSubjects, isUsableSubject, normalizeSubject } from '../../core/text/subject.ts'
import { isUnchanged } from '../../core/unchanged.ts'
import type { EntryStoreAtOnce } from '../graph-state.ts'
import { runNow } from '../../core/graph/steps.ts'
import { identityOf } from '../identity.ts'
import { atMost, codeOf, foldedTerms, listed, matchesIn, shifted, timeIn, timeOf } from './sql.ts'
import type { Sql, Values } from './sql.ts'

const grades: Record<Grade, number> = { associative: 1, authoritative: 2 }
const kinds: OperationKind[] = ['remember', 'relate', 'confirm', 'end', 'supersede']
const outcomes: OperationOutcome[] = ['created', 'refreshed', 'applied']
const day = 86_400_000

// ——— rows ———

interface NodeRow {
  id: number
  engine: string
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: number
  createdAt: string
  recallCount: number
  stability: number
  metadata: string | null
  signals: string | null
  difficulty: number
  age: number
  ordinalAge: number
  volumeAge: number
  encodingAt: string
  provenanceRetrievability: string
  provenanceSalience: string
  validFrom: string | null
  validTo: string | null
  supersededBy: number | null
  supersededAt: string | null
  endedReason: string | null
  revision: number
  recheck: string | null
  confirmedAt: string | null
  occurrence: string | null
  degree: number
  strength: number
  strengthAge: number
  strengthOrdinalAge: number
  strengthVolumeAge: number
  strengthenedAt: string | null
}

/** Where an engine stands. An age is how far a mark lies behind it, and no query works with dates. */
interface Totals {
  position: number
  ordinal: number
  chars: number
  encodedAt: string
}

const links = 'FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1'
/** An entry with its ages. Each age of its links is by the latest mark of that measure, not by the marks of one link. */
const nodeColumns = `n.id, n.engine, n.task_key AS taskKey, n.scope, n.headline, n.content, n.grade, n.created_at AS createdAt, n.recall_count AS recallCount,
  CAST(n.stability AS REAL) AS stability, n.metadata, n.signals, CAST(n.difficulty AS REAL) AS difficulty,
  CAST(@position - n.last_recalled_position AS REAL) AS age, CAST(@ordinal - n.encoding_ordinal AS REAL) AS ordinalAge, CAST(@chars - n.encoding_chars AS REAL) AS volumeAge, n.encoding_at AS encodingAt,
  CAST(n.provenance_retrievability AS TEXT) AS provenanceRetrievability, CAST(n.provenance_salience AS TEXT) AS provenanceSalience, n.valid_from AS validFrom, n.valid_to AS validTo, n.superseded_by AS supersededBy, n.superseded_at AS supersededAt,
  n.ended_reason AS endedReason, n.revision, n.recheck, n.confirmed_at AS confirmedAt, n.occurrence,
  (SELECT COUNT(*) ${links}) AS degree,
  (SELECT CAST(COALESCE(SUM(e.weight), 0) AS REAL) ${links}) AS strength,
  (SELECT CAST(COALESCE(@position - MAX(e.strengthened_position), 0) AS REAL) ${links}) AS strengthAge,
  (SELECT CAST(COALESCE(@ordinal - MAX(e.strengthened_ordinal), 0) AS REAL) ${links}) AS strengthOrdinalAge,
  (SELECT CAST(COALESCE(@chars - MAX(e.strengthened_chars), 0) AS REAL) ${links}) AS strengthVolumeAge,
  (SELECT MAX(e.strengthened_at) ${links}) AS strengthenedAt`

const daysBetween = (head: string, mark: string | null): number => (mark === null ? 0 : (timeOf(head).getTime() - timeOf(mark).getTime()) / day)

function nodeOf(row: NodeRow, { encodedAt }: Totals): GraphNode {
  const node: GraphNode = {
    id: row.id, engine: row.engine, taskKey: row.taskKey, scope: row.scope, headline: row.headline, content: row.content, grade: row.grade === grades.authoritative ? 'authoritative' : 'associative',
    createdAt: timeOf(row.createdAt), recallCount: row.recallCount, stability: row.stability, difficulty: row.difficulty, age: row.age, ages: { ordinal: row.ordinalAge, volume: row.volumeAge, elapsedDays: daysBetween(encodedAt, row.encodingAt) },
    relevance: 0, matched: undefined, degree: row.degree, strength: row.strength, strengthAge: row.strengthAge, strengthAges: { ordinal: row.strengthOrdinalAge, volume: row.strengthVolumeAge, elapsedDays: daysBetween(encodedAt, row.strengthenedAt) },
    signals: signalsFromJson(row.signals), provenanceRetrievability: readBits(row.provenanceRetrievability), provenanceSalience: readBits(row.provenanceSalience), revision: row.revision,
  }
  const metadata = metadataFromJson(row.metadata)
  if (metadata) node.metadata = metadata
  if (row.validFrom !== null) node.validFrom = timeOf(row.validFrom)
  if (row.validTo !== null) node.validTo = timeOf(row.validTo)
  if (row.supersededBy !== null) node.supersededBy = row.supersededBy
  if (row.supersededAt !== null) node.supersededAt = timeOf(row.supersededAt)
  if (row.endedReason !== null) node.endedReason = row.endedReason
  if (row.recheck !== null) node.recheck = row.recheck
  if (row.confirmedAt !== null) node.confirmedAt = timeOf(row.confirmedAt)
  if (row.occurrence !== null) node.occurrence = row.occurrence
  return node
}

interface LinkRow {
  from: number
  to: number
  kind: string
  weight: number
  age: number
  ordinalAge: number
  volumeAge: number
  strengthenedAt: string
  connects: number
  note: string | null
  seen: string | null
  derived: number | null
}
const linkColumns = `e.from_id AS "from", e.to_id AS "to", e.kind, CAST(e.weight AS REAL) AS weight, CAST(@position - e.strengthened_position AS REAL) AS age, CAST(@ordinal - e.strengthened_ordinal AS REAL) AS ordinalAge,
  CAST(@chars - e.strengthened_chars AS REAL) AS volumeAge, e.strengthened_at AS strengthenedAt, e.connects, e.note, e.seen, e.derived`

const linkOf = ({ ordinalAge, volumeAge, strengthenedAt, connects, note, seen, derived, ...row }: LinkRow, { encodedAt }: Totals): StoredLink => ({
  ...row, ages: { ordinal: ordinalAge, volume: volumeAge, elapsedDays: daysBetween(encodedAt, strengthenedAt) }, connects: connects !== 0, ...(note !== null && { note }), ...(seen !== null && { seen }), ...(derived === 1 && { derived: true }),
})

// ——— SQL ———

const inTask = 'n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)'
/** The entries of an engine and the wordings by which they are found, and the entry each of them means. */
const inReach = 'w.engine IN (@engine, @cues) AND w.task_key = @taskKey AND (@scope IS NULL OR w.scope = @scope)'
const meant = 'CASE w.engine WHEN @cues THEN CAST(substr(w.occurrence, 5) AS INTEGER) ELSE w.id END'
/** A statement about entries by their IDs. The `+` keeps the index of the engine out of it, which would go through all it has. */
const ofEngine = (alias = ''): string => `+${alias}engine = @engine`
/** Whether the entry that took the place of this one is still there. */
const successorLives = 'EXISTS (SELECT 1 FROM lyntai_memory_node s WHERE s.id = lyntai_memory_node.superseded_by)'
/** Whether `@by` may take the place. */
const isFree = `(superseded_by IS NULL OR superseded_by = @by OR NOT ${successorLives})`

const upsertNode = `INSERT INTO lyntai_memory_node
  (engine, task_key, scope, headline, content, content_hash, grade, metadata, signals, salience, created_at, last_recalled_position, recall_count, stability, difficulty,
   encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, valid_from, valid_to, recheck, occurrence)
VALUES (@engine, @taskKey, @scope, @headline, @content, @hash, @grade, @metadata, @signals, @salience, @now, @position, 0, @stability, @difficulty,
   @ordinal, @chars, @now, @provenanceRetrievability, @provenanceSalience, COALESCE(@validFrom, @validFromIfUnset), @validTo, @recheck, @occurrence)
ON CONFLICT (engine, task_key, scope, content_hash) DO UPDATE SET
  last_recalled_position = @position,
  headline = CASE WHEN @headlineStated THEN @headline ELSE headline END,
  grade = CASE WHEN @gradeStated THEN @grade ELSE grade END,
  signals = COALESCE(@signals, signals),
  metadata = CASE WHEN @keepMetadata THEN metadata ELSE COALESCE(@metadata, metadata) END,
  salience = CASE WHEN @signals IS NULL THEN salience ELSE @salience END,
  -- a use moves the difficulty too, so only signals that name one take its place
  difficulty = CASE WHEN @hasDifficulty THEN @difficulty ELSE difficulty END,
  provenance_salience = CASE WHEN @signals IS NULL THEN provenance_salience ELSE @provenanceSalience END,
  -- what ended with a reason stays ended, whatever is said again
  valid_from = CASE WHEN ended_reason IS NULL THEN COALESCE(@validFrom, valid_from, @validFromIfUnset) ELSE valid_from END,
  valid_to = CASE WHEN ended_reason IS NULL THEN COALESCE(@validTo, valid_to) ELSE valid_to END,
  revision = revision + CASE WHEN (@headlineStated AND @headline IS NOT headline)
      OR (@gradeStated AND @grade IS NOT grade)
      OR (NOT @keepMetadata AND @metadata IS NOT NULL AND @metadata IS NOT metadata)
      OR (ended_reason IS NULL AND (COALESCE(@validFrom, valid_from, @validFromIfUnset) IS NOT valid_from OR COALESCE(@validTo, valid_to) IS NOT valid_to))
      OR (@recheck IS NOT NULL AND @recheck IS NOT recheck)
    THEN 1 ELSE 0 END,
  recheck = COALESCE(@recheck, recheck),
  encoding_ordinal = @ordinal, encoding_chars = @chars, encoding_at = @now
RETURNING id, revision`

const touchNode = `UPDATE lyntai_memory_node SET last_recalled_position = @position, stability = COALESCE(CAST(@stability AS REAL), stability), difficulty = @difficulty, provenance_retrievability = @provenanceRetrievability,
  recall_count = recall_count + 1, encoding_ordinal = @ordinal, encoding_chars = @chars, encoding_at = @encodedAt
WHERE id = @id AND ${ofEngine()} AND superseded_at IS NULL AND valid_to IS NULL AND ended_reason IS NULL`

/** An entry can be deleted between a recall and what the recall writes back. Then nothing is written, and no foreign key fails. */
const strengthenEdge = (within = ''): string => `INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at, connects, note, seen, derived)
SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @encodedAt, COALESCE(@connects, 1), @note, @seen, NULLIF(@derived, 0)
WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from${within}) AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to${within})
ON CONFLICT (from_id, to_id, kind) DO UPDATE SET weight = weight + @weight * @accumulate, strengthened_position = @position, strengthened_ordinal = @ordinal, strengthened_chars = @chars, strengthened_at = @encodedAt,
  connects = COALESCE(@connects, connects), note = COALESCE(@note, note), seen = COALESCE(@seen, seen), derived = NULLIF(COALESCE(@derived, derived), 0)`

const endNode = `UPDATE lyntai_memory_node SET ended_reason = @reason,
  valid_to = CASE WHEN @by IS NULL AND (valid_to IS NULL OR valid_to > @at) THEN @at ELSE valid_to END,
  superseded_by = COALESCE(CAST(@by AS INTEGER), superseded_by), superseded_at = CASE WHEN @by IS NULL THEN superseded_at ELSE @at END, revision = revision + 1
WHERE id = @id AND ${ofEngine()} AND ended_reason IS NULL AND (@expected IS NULL OR revision = @expected) AND (@by IS NULL OR ${isFree})
RETURNING revision`

const supersedeNode = `UPDATE lyntai_memory_node SET superseded_by = @by, superseded_at = @at, revision = revision + 1
WHERE id = @id AND ${ofEngine()} AND (@expected IS NULL OR revision = @expected) AND ${isFree}
RETURNING revision`

interface StateRow {
  revision: number
  endedReason: string | null
  supersededBy: number | null
  validFrom: string | null
  validTo: string | null
  supersededAt: string | null
  successorLives: number
}
const stateOfNode = `SELECT revision, ended_reason AS endedReason, superseded_by AS supersededBy, valid_from AS validFrom, valid_to AS validTo, superseded_at AS supersededAt, ${successorLives} AS successorLives
FROM lyntai_memory_node WHERE id = @id AND ${ofEngine()}`

/** Why an end changed nothing. */
function refusalOf(state: StateRow | undefined, expected: number | undefined, by: number | undefined): GraphEndResult {
  if (!state) return { outcome: 'missing' }
  const { revision } = state
  if (expected !== undefined && expected !== revision) return { outcome: 'changed', revision }
  if (by !== undefined && isTakenByAnother(state, by)) return { outcome: 'refused', revision }
  return { outcome: state.endedReason === null ? 'changed' : 'already-ended', revision }
}
const isTakenByAnother = (state: StateRow, by: number): boolean => state.supersededBy !== null && state.supersededBy !== by && state.successorLives === 1

const insertReview = `INSERT INTO lyntai_memory_review (engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified)
VALUES (@engine, @nodeId, @batchId, @now, @preAge, @preStability, @preDifficulty, @preStrength, @preStrengthAge, @reviewGrade, @postStability, @postDifficulty, @provenanceRetrievability, @verified)`

const insertSubject = `INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
SELECT @engine, n.id, n.task_key, n.scope, @subject FROM lyntai_memory_node n WHERE n.id = @nodeId AND ${ofEngine('n.')} ON CONFLICT (engine, node_id, subject) DO NOTHING`

// ——— the store ———

export interface GraphOptions {
  now: () => Date
  log: Log
}

/** The graph over a connection that `openDatabase` made ready. */
export function sqliteGraph(sql: Sql, { now, log }: GraphOptions): Omit<EntryStoreAtOnce, 'close'> {
  const { all, get, run, whole, reading } = sql
  /** Reviews that each engine wrote since the start, which paces the trimming. The cap needn't be exact. */
  const reviewed = new Map<string, number>()

  // a stored time is written again as it is: the .NET library's have more digits than a `Date` keeps
  const totalsOf = (engine: string): Totals =>
    get<Totals>('SELECT CAST(position AS REAL) AS position, ordinal, chars, encoded_at AS encodedAt FROM lyntai_memory_position WHERE engine = @engine', { engine }) ?? { position: 0, ordinal: 0, chars: 0, encodedAt: '1970-01-01 00:00:00+00:00' }

  function nodes(statement: string, engine: string, values: Values, totals = totalsOf(engine)): GraphNode[] {
    return all<NodeRow>(statement, { engine, ...values, ...totals }).map((row) => nodeOf(row, totals))
  }
  const node = (where: string, engine: string, values: Values, totals?: Totals): GraphNode | undefined => nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE ${where}`, engine, values, totals)[0]
  const byId = (engine: string, id: number, totals?: Totals): GraphNode | undefined => node(`n.id = @id AND ${ofEngine('n.')}`, engine, { id }, totals)

  // ——— finding ———

  /**
   * What a query finds, in its order, with a relevance by the place. The query gives the IDs alone, and the entries are read for the
   * page: SQLite would look at the links of all that match before it cuts them, which takes about twice as long in a large task.
   */
  function found(query: string, { engine, ...values }: Values & { engine: string }, totals: Totals): GraphNode[] {
    // `matched` is there only where the query may not have matched
    const page = all<{ id: number; matched?: number }>(query, { engine, ...values })
    const read = new Map(nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE n.id IN (SELECT value FROM json_each(@ids))`, engine, { ids: listed(page.map((row) => row.id)) }, totals).map((each) => [each.id, each]))
    return page.map(({ id, matched }, i) => {
      const isMatch = matched === undefined ? undefined : matched === 1
      return Object.assign(read.get(id)!, { relevance: relevanceAt(i, page.length, isMatch), matched: isMatch ?? true })
    })
  }

  /** With `cues`, a match in a wording of that engine counts for the entry it is for, and an entry comes once, by its best match. */
  function seed(engine: string, taskKey: string, scope: string | undefined, query: string | undefined, limit: number, cues?: string): GraphNode[] {
    const totals = totalsOf(engine)
    const values = { engine, taskKey, scope, limit: atMost(limit), authoritative: grades.authoritative, cues }
    const match = ftsQuery(query)
    if (match !== undefined) {
      try {
        // of what matched, the better match comes first, and the salience only decides between equal ones
        const hits = found(cues === undefined ? `SELECT n.id FROM lyntai_memory_node_fts f JOIN lyntai_memory_node n ON n.id = f.rowid
          WHERE f.lyntai_memory_node_fts MATCH @match AND ${inTask}
          ORDER BY (n.grade = @authoritative) DESC, bm25(f.lyntai_memory_node_fts), n.salience DESC, n.id DESC LIMIT @limit` : `WITH hit AS MATERIALIZED (SELECT rowid AS id, bm25(lyntai_memory_node_fts) AS score FROM lyntai_memory_node_fts WHERE lyntai_memory_node_fts MATCH @match),
          best AS MATERIALIZED (SELECT ${meant} AS id, MIN(h.score) AS score FROM hit h CROSS JOIN lyntai_memory_node w ON w.id = h.id WHERE ${inReach} GROUP BY 1)
          SELECT n.id FROM best b CROSS JOIN lyntai_memory_node n ON n.id = b.id WHERE n.engine = @engine
          ORDER BY (n.grade = @authoritative) DESC, b.score, n.salience DESC, n.id DESC LIMIT @limit`, { ...values, match }, totals)
        if (hits.length > 0) {
          // a full-text query can't let what is authoritative in and keep the order of the rest, so these are asked for apart
          const exact = found(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} AND n.grade = @authoritative
            ORDER BY n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`, values, totals)
          return merged(hits, exact, limit)
        }
      } catch (error) {
        if (codeOf(error) === undefined) throw error
        log({ level: 'warning', message: `the full-text search of ${engine}/${taskKey} failed; the texts are searched one by one`, error })
      }
    }
    if (isBlank(query)) {
      return found(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask}
        ORDER BY (n.grade = @authoritative) DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`, values, totals)
    }
    const terms = foldedTerms(query)
    if (cues !== undefined) {
      return found(`WITH best AS MATERIALIZED (SELECT ${meant} AS id, MAX(${matchesIn('w.content', 'w.headline')}) AS score FROM lyntai_memory_node w WHERE ${inReach} GROUP BY 1 HAVING score > 0)
        SELECT n.id, b.id IS NOT NULL AS matched FROM lyntai_memory_node n LEFT JOIN best b ON b.id = n.id WHERE ${inTask} AND (n.grade = @authoritative OR b.id IS NOT NULL)
        ORDER BY (n.grade = @authoritative) DESC, COALESCE(b.score, 0) DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`, { ...values, terms }, totals)
    }
    return found(`WITH counted AS MATERIALIZED (SELECT n.id, n.grade, n.salience, n.last_recalled_position, ${matchesIn('n.content', 'n.headline')} AS score FROM lyntai_memory_node n WHERE ${inTask})
      SELECT n.id, n.score > 0 AS matched FROM counted n WHERE n.grade = @authoritative OR n.score > 0
      ORDER BY (n.grade = @authoritative) DESC, n.score DESC, n.salience DESC, n.last_recalled_position DESC, n.id DESC LIMIT @limit`, { ...values, terms }, totals)
  }

  // ——— parts of several calls. Each runs in the transaction of its caller. ———

  function upsertWithin(write: GraphNodeWrite): { id: number; revision: number; isNew: boolean } {
    // SQLite would take an engine without a name
    if (typeof write.engine !== 'string') throw new ArgumentError('A write names the engine it is for.')
    const { engine, taskKey, scope, signals = {} } = write
    const hash = identityOf(write)
    const at = now()
    // moved on first, so that the age of the entry is 0
    const totals = get<Totals>(`INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at) VALUES (@engine, @advance, 1, @length, @now)
      ON CONFLICT (engine) DO UPDATE SET position = position + @advance, ordinal = ordinal + 1, chars = chars + @length, encoded_at = @now
      RETURNING CAST(position AS REAL) AS position, ordinal, chars, encoded_at AS encodedAt`, { engine, advance: Number.isFinite(write.advance) ? Math.max(0, write.advance) : 0, length: write.content.length, now: at })!
    const held = idOf(engine, taskKey, scope, hash)
    const stored = get<{ id: number; revision: number }>(upsertNode, {
      engine, taskKey, scope, hash, headline: write.headline, content: write.content, grade: grades[write.grade], metadata: metadataToJson(write.metadata), signals: signalsToJson(signals), salience: salienceOf(signals),
      difficulty: difficultyOf(signals), hasDifficulty: Object.hasOwn(signals, 'difficulty'), now: at, position: totals.position, ordinal: totals.ordinal, chars: totals.chars,
      gradeStated: write.gradeStated ?? true, headlineStated: write.headlineStated ?? true, keepMetadata: write.keepStoredMetadata ?? false, validFrom: write.validFrom, validTo: write.validTo, validFromIfUnset: write.validFromIfUnset,
      recheck: write.recheck, occurrence: write.occurrence, stability: finiteStability(write.initialStability), provenanceRetrievability: write.provenanceRetrievability ?? 0, provenanceSalience: write.provenanceSalience ?? 0,
    })!
    return { ...stored, isNew: held === undefined }
  }

  const idOf = (engine: string, taskKey: string, scope: string, hash: string): number | undefined =>
    get<{ id: number }>('SELECT id FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND scope = @scope AND content_hash = @hash', { engine, taskKey, scope, hash })?.id

  function touchWithin(engine: string, touches: readonly GraphTouch[], totals: Totals): void {
    for (const { id, stability, provenanceRetrievability = 0, difficulty } of touches) run(touchNode, { ...totals, engine, id, stability: touchedStability(stability), difficulty: finiteDifficulty(difficulty), provenanceRetrievability })
  }

  /** One position for all of them, since one event strengthened them. */
  function linkWithin(edges: readonly StoredEdgeWrite[], totals: Totals): void {
    for (const edge of edges) {
      if (edge.from === edge.to) continue
      strengthen(edge, totals)
      if (edge.symmetric) strengthen({ ...edge, from: edge.to, to: edge.from }, totals)
    }
  }
  function strengthen({ from, to, kind = '', weight, connects = true, accumulate = true, note, seen, derived }: StoredEdgeWrite, totals: Totals, engine?: string): number {
    return run(strengthenEdge(engine === undefined ? '' : ` AND ${ofEngine()}`), { ...totals, engine, from, to, kind, weight: finiteWeight(weight), connects, accumulate, note, seen, derived })
  }

  const stateOf = (engine: string, id: number): StateRow | undefined => get<StateRow>(stateOfNode, { engine, id })

  function endWithin(engine: string, { id, reason, at, by, expectedRevision }: GraphEnd): GraphEndResult {
    const ended = get<{ revision: number }>(endNode, { engine, id, reason, at, by, expected: expectedRevision })
    return ended ? { outcome: 'ended', revision: ended.revision } : refusalOf(stateOf(engine, id), expectedRevision, by)
  }

  function confirmWithin(engine: string, { id, at, expectedRevision }: GraphConfirm): GraphConfirmResult {
    const stamped = get<{ revision: number }>(`UPDATE lyntai_memory_node SET confirmed_at = @at, revision = revision + 1
      WHERE id = @id AND ${ofEngine()} AND ended_reason IS NULL AND (confirmed_at IS NULL OR confirmed_at < @at) AND (@expected IS NULL OR revision = @expected) RETURNING revision`, { engine, id, at, expected: expectedRevision })
    if (stamped) return { outcome: 'stamped', revision: stamped.revision }
    const state = stateOf(engine, id)
    if (!state) return { outcome: 'missing' }
    const { revision } = state
    return { outcome: expectedRevision !== undefined && expectedRevision !== revision ? 'changed' : state.endedReason !== null ? 'ended' : 'unchanged', revision }
  }

  function reviewsWithin(engine: string, reviews: readonly ReviewWrite[], cap: number): void {
    const at = now()
    for (const review of reviews) {
      // node:sqlite silently binds NaN as NULL, which is a valid ungraded review.
      if (Number.isNaN(review.reviewGrade)) throw new RangeError('A review grade cannot be NaN.')
      run(insertReview, {
        engine, now: at, nodeId: review.nodeId, batchId: review.batchId, preAge: review.preAge, preStability: finiteStability(review.preStability), preDifficulty: finiteDifficulty(review.preDifficulty), preStrength: review.preStrength,
        preStrengthAge: review.preStrengthAge, reviewGrade: review.reviewGrade, postStability: finiteStability(review.postStability), postDifficulty: finiteDifficulty(review.postDifficulty),
        provenanceRetrievability: review.provenanceRetrievability ?? 0, verified: review.verified,
      })
    }
    const kept = Math.max(0, cap)
    const before = reviewed.get(engine) ?? 0
    reviewed.set(engine, before + reviews.length)
    if (!crossesTrimBoundary(before, reviews.length, kept)) return
    run('DELETE FROM lyntai_memory_review WHERE engine = @engine AND id <= (SELECT id FROM lyntai_memory_review WHERE engine = @engine ORDER BY id DESC LIMIT 1 OFFSET @kept)', { engine, kept: atMost(kept) })
  }
  const recordReviews = (engine: string, reviews: readonly ReviewWrite[], cap: number): void => { if (reviews.length > 0) reviewsWithin(engine, reviews, cap) }

  function subjectsWithin(engine: string, nodeId: number, subjects: readonly string[]): void {
    for (const subject of canonicalSubjects(subjects)) run(insertSubject, { engine, nodeId, subject })
  }

  const remove = (engine: string, ids: readonly number[]): number => (ids.length === 0 ? 0 : run(`DELETE FROM lyntai_memory_node WHERE ${ofEngine()} AND id IN (SELECT value FROM json_each(@ids))`, { engine, ids: listed(ids) }))

  // ——— receipts ———

  function receipt(engine: string, taskKey: string, key: string, at: Date): GraphReceipt | undefined {
    const row = get<{ kind: number; fingerprint: string; nodeId: number; revision: number; outcome: number; createdAt: string; expiresAt: string }>(`SELECT kind, fingerprint, node_id AS nodeId, revision, outcome, created_at AS createdAt, expires_at AS expiresAt
      FROM lyntai_memory_receipt WHERE engine = @engine AND task_key = @taskKey AND op_key = @key AND expires_at > @now`, { engine, taskKey, key, now: at })
    return row && { key, taskKey, kind: kinds[row.kind]!, fingerprint: row.fingerprint, nodeId: row.nodeId, revision: row.revision, outcome: outcomes[row.outcome]!, at: timeOf(row.createdAt), expiresAt: timeOf(row.expiresAt) }
  }

  /** What the key answered already, if anything. Removes what has expired, so nothing needs a timer. */
  function replayWithin(engine: string, { key, taskKey, kind, fingerprint, at }: OperationKey): GraphReceipt | undefined {
    run('DELETE FROM lyntai_memory_receipt WHERE engine = @engine AND expires_at <= @now', { engine, now: at })
    const held = receipt(engine, taskKey, key, at)
    if (held && (held.kind !== kind || held.fingerprint !== fingerprint)) throw new KeyConflictError(key, taskKey, held.kind)
    return held
  }

  function stampWithin(engine: string, key: OperationKey, nodeId: number, revision: number, outcome: OperationOutcome): GraphReceipt {
    run(`INSERT INTO lyntai_memory_receipt (engine, task_key, op_key, kind, fingerprint, node_id, revision, outcome, created_at, expires_at)
      VALUES (@engine, @taskKey, @key, @kind, @fingerprint, @nodeId, @revision, @outcome, @at, @expiresAt)`, { engine, ...key, kind: kinds.indexOf(key.kind), nodeId, revision, outcome: outcomes.indexOf(outcome) })
    return { ...key, nodeId, revision, outcome }
  }

  /**
   * A call with a key: its effect and the receipt are written together. The file is locked from the first read, so nobody else
   * can answer the key in between. `effect` gives no `landed` if it wrote nothing, and then there is no receipt.
   */
  function keyed<T>(engine: string, key: OperationKey, replay: (held: GraphReceipt) => T, effect: () => { value: T; landed?: { id: number; revision: number; outcome: OperationOutcome } }): Keyed<T> {
    return whole(() => {
      const held = replayWithin(engine, key)
      if (held) return { value: replay(held), replayed: true, receipt: held }
      const { value, landed } = effect()
      return { value, replayed: false, ...(landed && { receipt: stampWithin(engine, key, landed.id, landed.revision, landed.outcome) }) }
    })
  }

  // ——— taking the place of others ———

  function supersedeWith(successor: GraphNodeWrite, predecessors: readonly GraphPredecessor[], reason: string | undefined, at: Date, key: OperationKey | undefined): GraphSupersedeResult {
    const { engine } = successor
    if (predecessors.length === 0 || new Set(predecessors.map((p) => p.id)).size !== predecessors.length) throw new ArgumentError('A supersession names at least one predecessor, and each only once.')
    const result = whole((): GraphSupersedeResult => {
      const held = key && replayWithin(engine, key)
      if (held) {
        return {
          applied: true, successorId: held.nodeId, successorRevision: held.revision, replayed: true, receipt: held,
          predecessors: predecessors.map(({ id }) => {
            const state = stateOf(engine, id)
            return state ? { id, standing: state.supersededBy === held.nodeId ? 'ended' : 'changed', revision: state.revision } : { id, standing: 'missing' }
          }),
        }
      }
      const { id, revision } = upsertWithin(successor)
      const stored = stateOf(engine, id)!
      const start = timeIn(stored.validFrom) ?? at
      const isBy = (end: string | null): boolean => end !== null && timeOf(end) <= start
      // the words may be those of an entry that has ended by then, and such a one takes no place
      const isOver = stored.endedReason !== null || isBy(stored.supersededAt) || isBy(stored.validTo)
      const results = predecessors.map((p) => replaceWithin(engine, id, p, reason, start, isOver))
      if (results.some((r) => r.standing !== 'ended')) return { applied: false, predecessors: results, replayed: false }
      return { applied: true, successorId: id, successorRevision: revision, predecessors: results, replayed: false, ...(key && { receipt: stampWithin(engine, key, id, revision, 'applied') }) }
    }, ({ applied }) => applied)
    // nothing was written then, so those that could have ended are as they were
    return result.applied ? result : { ...result, predecessors: result.predecessors.map((r, i) => (r.standing === 'ended' ? { id: r.id, standing: 'unmoved', revision: predecessors[i]!.expectedRevision ?? r.revision! - 1 } : r)) }
  }

  function replaceWithin(engine: string, by: number, { id, expectedRevision }: GraphPredecessor, reason: string | undefined, start: Date, isOver: boolean): GraphPredecessorResult {
    const state = stateOf(engine, id)
    if (!state) return { id, standing: 'missing' }
    const { revision } = state
    if (id === by || isOver) return { id, standing: 'refused', revision }
    // without a reason, one the entry has already stays
    if ((expectedRevision !== undefined && expectedRevision !== revision) || (reason !== undefined && state.endedReason !== null)) return { id, standing: 'changed', revision }
    if (isTakenByAnother(state, by) || (state.validFrom !== null && start < timeOf(state.validFrom))) return { id, standing: 'refused', revision }
    const ended = get<{ revision: number }>(reason === undefined ? supersedeNode : endNode, { engine, id, reason, by, at: start, expected: expectedRevision })
    return { id, standing: 'ended', revision: ended!.revision }
  }

  return {
    // ——— writing ———
    upsert: (write) => whole(() => upsertWithin(write).id),
    upsertKeyed: (write, key) => keyed(write.engine, key, (held) => held.nodeId, () => {
      const { id, revision, isNew } = upsertWithin(write)
      return { value: id, landed: { id, revision, outcome: isNew ? 'created' : 'refreshed' } }
    }),
    touch: (engine, touches) => { if (touches.length > 0) whole(() => touchWithin(engine, touches, totalsOf(engine))) },
    linkMany: (engine, edges) => { if (edges.length > 0) whole(() => linkWithin(edges, totalsOf(engine))) },
    linkKeyed: (engine, from, to, kind, weight, key) => keyed(engine, key, () => true, () => {
      if (from === to || strengthen({ from, to, kind, weight }, totalsOf(engine), engine) === 0) return { value: false }
      return { value: true, landed: { id: from, revision: stateOf(engine, from)!.revision, outcome: 'applied' } }
    }),
    writeBack(engine, { touches, edges, reviews, reviewLogCap }) {
      if (touches.length > 0 || edges.length > 0) {
        whole(() => {
          const totals = totalsOf(engine)
          touchWithin(engine, touches, totals)
          linkWithin(edges, totals)
        })
      }
      // last and apart, so that a log that can't be written costs nothing else
      recordReviews(engine, reviews, reviewLogCap)
    },
    recordReviews,
    recordSubjects: (engine, nodeId, subjects) => whole(() => {
      run(`DELETE FROM lyntai_memory_subject WHERE ${ofEngine()} AND node_id = @nodeId`, { engine, nodeId })
      subjectsWithin(engine, nodeId, subjects)
    }),

    // ——— reading ———
    seed: (engine, taskKey, scope, query, limit, cancel) => {
      cancel?.signal?.throwIfAborted()
      return limit > 0 ? reading(() => seed(engine, taskKey, scope, query, limit)) : []
    },
    seedWithCues: (engine, cues, taskKey, scope, query, limit) => (limit > 0 ? reading(() => seed(engine, taskKey, scope, query, limit, cues)) : []),
    neighbours(engine, taskKey, { ids, limitPerKind, includedKinds, excludedKinds, maxNeighbours = Infinity }) {
      if (ids.length === 0 || !(limitPerKind > 0) || !(maxNeighbours > 0) || includedKinds?.length === 0) return []
      const totals = totalsOf(engine)
      const only = `${includedKinds ? ' AND e.kind IN (SELECT value FROM json_each(@included))' : ''}${excludedKinds?.length ? ' AND e.kind NOT IN (SELECT value FROM json_each(@excluded))' : ''}`
      // the heaviest link of each kind to each entry, and then the first of each kind. The task is checked within, so that an entry
      // of another takes no place. CROSS JOIN has SQLite begin with the links, where it would go through the whole task
      const rows = all<NodeRow & { linkFrom: number; linkKind: string; linkWeight: number; linkAge: number; linkOrdinalAge: number; linkVolumeAge: number; linkStrengthenedAt: string | null; linkNote: string | null }>(`SELECT ${nodeColumns},
          x.from_id AS linkFrom, x.kind AS linkKind, CAST(x.weight AS REAL) AS linkWeight, CAST(@position - x.strengthened_position AS REAL) AS linkAge, CAST(@ordinal - x.strengthened_ordinal AS REAL) AS linkOrdinalAge,
          CAST(@chars - x.strengthened_chars AS REAL) AS linkVolumeAge, x.strengthened_at AS linkStrengthenedAt, x.note AS linkNote
        FROM (SELECT p.*, ROW_NUMBER() OVER (PARTITION BY p.kind ORDER BY p.weight DESC, p.to_id DESC) AS kind_rank
              FROM (SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.to_id, e.kind ORDER BY e.weight DESC, e.from_id DESC) AS pair_rank
                    FROM lyntai_memory_edge e CROSS JOIN lyntai_memory_node t ON t.id = e.to_id
                    WHERE e.from_id IN (SELECT value FROM json_each(@ids)) AND e.to_id NOT IN (SELECT value FROM json_each(@ids)) AND t.engine = @engine AND t.task_key = @taskKey${only}) p
              WHERE p.pair_rank = 1) x
        JOIN lyntai_memory_node n ON n.id = x.to_id WHERE x.kind_rank <= @limitPerKind ORDER BY x.weight DESC, n.id DESC, x.kind LIMIT @max`, {
        ...totals, engine, taskKey, ids: listed(ids), included: includedKinds && listed(includedKinds), excluded: excludedKinds && listed(excludedKinds), limitPerKind: atMost(limitPerKind), max: atMost(maxNeighbours),
      })
      return rows.map((row) => {
        const ages: AgeSample = { ordinal: row.linkOrdinalAge, volume: row.linkVolumeAge, elapsedDays: daysBetween(totals.encodedAt, row.linkStrengthenedAt) }
        return { node: nodeOf(row, totals), from: row.linkFrom, kind: row.linkKind, weight: row.linkWeight, age: row.linkAge, ages, ...(row.linkNote !== null && { note: row.linkNote }) }
      })
    },
    get: (engine, id) => byId(engine, id),
    find: (engine, taskKey, scope, content, occurrence) => node('n.engine = @engine AND n.task_key = @taskKey AND n.scope = @scope AND n.content_hash = @hash', engine, { taskKey, scope, hash: identityOf({ content, occurrence }) }),
    preceding(engine, taskKey, request) {
      checkPreceding(request)
      const { beforeId, scope, metadataKey: key, metadataValue: value } = request
      const inScope = scope === undefined ? '' : ' AND x.scope = @scope'
      const latest = key === undefined ? `SELECT MAX(x.id) FROM lyntai_memory_node x WHERE x.engine = @engine AND x.task_key = @taskKey AND x.id < @beforeId${inScope}`
        : `SELECT MAX(m.node_id) FROM lyntai_memory_node_meta m JOIN lyntai_memory_node x ON x.id = m.node_id WHERE m.key = @key AND m.value = @value AND m.node_id < @beforeId AND x.engine = @engine AND x.task_key = @taskKey${inScope}`
      return node(`n.id = (${latest})`, engine, { taskKey, beforeId, scope, key, value })
    },
    due: (engine, taskKey, scope, notConfirmedSince, at, limit) => (limit > 0 ? nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE ${inTask} AND n.recheck IS NOT NULL AND (n.confirmed_at IS NULL OR n.confirmed_at < @since) AND n.ended_reason IS NULL
        AND (n.valid_to IS NULL OR n.valid_to > @now) AND (n.superseded_at IS NULL OR n.superseded_at > @now) AND (n.valid_from IS NULL OR n.valid_from <= @now)
      ORDER BY (n.confirmed_at IS NOT NULL), n.confirmed_at, n.id LIMIT @limit`, engine, { taskKey, scope, since: notConfirmedSince, now: at, limit: atMost(limit) }) : []),
    // without the `+` SQLite looks up every pair of a long list, instead of the links that there are
    linksAmong: (engine, taskKey, ids, among) => (ids.length === 0 || among.length === 0 ? [] : all<TypedLink>(`SELECT e.from_id AS "from", e.to_id AS "to", e.kind FROM lyntai_memory_edge e
        CROSS JOIN lyntai_memory_node a ON a.id = e.from_id CROSS JOIN lyntai_memory_node b ON b.id = e.to_id
      WHERE e.from_id IN (SELECT value FROM json_each(@ids)) AND +e.to_id IN (SELECT value FROM json_each(@ids)) AND +e.kind IN (SELECT value FROM json_each(@kinds))
        AND a.engine = @engine AND a.task_key = @taskKey AND b.engine = @engine AND b.task_key = @taskKey ORDER BY 1, 2, 3`, { engine, taskKey, ids: listed(ids), kinds: listed(among) }).map((row) => ({ ...row }))),
    reviews: (engine) => all<ReviewRow>(`SELECT id, engine, node_id AS nodeId, batch_id AS batchId, created_at AS createdAt, CAST(pre_age AS REAL) AS preAge, CAST(pre_stability AS REAL) AS preStability, CAST(pre_difficulty AS REAL) AS preDifficulty,
        CAST(pre_strength AS REAL) AS preStrength, CAST(pre_strength_age AS REAL) AS preStrengthAge, CAST(grade AS REAL) AS reviewGrade, CAST(post_stability AS REAL) AS postStability, CAST(post_difficulty AS REAL) AS postDifficulty,
        CAST(provenance_retrievability AS TEXT) AS provenanceRetrievability, verified FROM lyntai_memory_review WHERE engine = @engine ORDER BY id`, { engine })
      .map(({ createdAt, reviewGrade, verified, ...row }) => ({ ...row, provenanceRetrievability: readBits(row.provenanceRetrievability), createdAt: timeOf(createdAt), ...(reviewGrade !== null && { reviewGrade }), ...(verified !== null && { verified: verified !== 0 }) })),
    nodesBySubject: (engine, taskKey, scope, subject, limit) => (!isUsableSubject(subject) || !(limit > 0) ? [] : all<{ id: number }>(`SELECT s.node_id AS id FROM lyntai_memory_subject s JOIN lyntai_memory_node n ON n.id = s.node_id
      WHERE s.engine = @engine AND s.subject = @subject AND s.task_key = @taskKey AND (@scope IS NULL OR s.scope = @scope) ORDER BY s.node_id DESC LIMIT @limit`, { engine, taskKey, scope, subject: normalizeSubject(subject), limit: atMost(limit) }).map((row) => row.id)),
    // the most used first: a name that several entries share already is the one worth using again
    knownSubjects: (engine, taskKey, scope, limit) => (limit > 0 ? all<{ subject: string }>(`SELECT subject FROM lyntai_memory_subject WHERE engine = @engine AND task_key = @taskKey AND (@scope IS NULL OR scope = @scope)
      GROUP BY subject ORDER BY COUNT(*) DESC, subject LIMIT @limit`, { engine, taskKey, scope, limit: atMost(limit) }).map((row) => row.subject) : []),
    subjectsOf: (engine, nodeId) => all<{ subject: string }>('SELECT subject FROM lyntai_memory_subject WHERE engine = @engine AND node_id = @nodeId ORDER BY rowid', { engine, nodeId }).map((row) => row.subject),
    count: (engine, taskKey, scope) => {
      const row = get<{ entries: number; authoritative: number; links: number; subjects: number }>(`SELECT (SELECT COUNT(*) FROM lyntai_memory_node n WHERE ${inTask}) AS entries,
        (SELECT COUNT(*) FROM lyntai_memory_node n WHERE ${inTask} AND n.grade = @authoritative) AS authoritative,
        (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE ${inTask}) AS links,
        (SELECT COUNT(DISTINCT n.subject) FROM lyntai_memory_subject n WHERE ${inTask}) AS subjects`, { engine, taskKey, scope, authoritative: grades.authoritative })!
      return { ...row }
    },
    list(engine, taskKey, { ids, scope, content, occurrence, metadata = {}, rechecked }) {
      const wanted = Object.entries(metadata)
      const noted = wanted.map(([, value], i) => ` AND n.id IN (SELECT node_id FROM lyntai_memory_node_meta WHERE key = @key${i}${value === true ? '' : ` AND value = @value${i}`})`)
      const among = `${ids ? 'n.id IN (SELECT value FROM json_each(@ids)) AND +' : ''}n.engine = @engine AND n.task_key = @taskKey`
      return nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE ${among}${scope === undefined ? '' : ' AND n.scope = @scope'}${content === undefined ? '' : " AND n.content_hash >= @hash AND n.content_hash < @hash || '~' AND n.content = @content"}${occurrence === undefined ? '' : ' AND n.occurrence = @occurrence'}${rechecked ? ' AND n.recheck IS NOT NULL' : ''}${noted.join('')}
        ORDER BY n.id`, engine, { taskKey, ids: ids && listed(ids), scope, content, hash: content === undefined ? undefined : contentKey(content), occurrence, ...Object.fromEntries(wanted.flatMap(([key, value], i) => [[`key${i}`, key], [`value${i}`, value]])) })
    },
    edges(engine, ids, among) {
      const totals = totalsOf(engine)
      const by = (end: string): string => `SELECT ${linkColumns} FROM lyntai_memory_edge e CROSS JOIN lyntai_memory_node a ON a.id = e.from_id CROSS JOIN lyntai_memory_node b ON b.id = e.to_id
        WHERE e.${end} IN (SELECT value FROM json_each(@ids)) AND a.engine = @engine AND b.engine = @engine${among ? ' AND e.kind IN (SELECT value FROM json_each(@kinds))' : ''}`
      return all<LinkRow>(`${by('from_id')} UNION ${by('to_id')} ORDER BY 1, 2, 3`, { ...totals, engine, ids: listed(ids), kinds: among && listed(among) }).map((row) => linkOf(row, totals))
    },
    replacedBy: (engine, ids) => nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE n.superseded_by IN (SELECT value FROM json_each(@ids)) AND n.engine = @engine ORDER BY n.id`, engine, { ids: listed(ids) }),

    // ——— removing ———
    removeEdges: (engine, taskKey, scope, among) => (among.length === 0 ? 0 : run(`DELETE FROM lyntai_memory_edge WHERE kind IN (SELECT value FROM json_each(@kinds)) AND from_id IN (SELECT n.id FROM lyntai_memory_node n WHERE ${inTask})`, { engine, taskKey, scope, kinds: listed(among) })),
    unlink: (engine, among) => whole(() => {
      for (const { from, to, kind } of among) run(`DELETE FROM lyntai_memory_edge WHERE from_id = @from AND to_id = @to AND kind = @kind AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from AND ${ofEngine()})`, { engine, from, to, kind })
    }),
    prune: (engine, taskKey, scope, maxAgeOverStability, olderThan, unset) => whole(() => run(`DELETE FROM lyntai_memory_node WHERE id IN (SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} AND n.grade <> @authoritative
        AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL
        AND ((@cut IS NOT NULL AND (@position - n.last_recalled_position) / (CASE WHEN n.stability > 0 THEN MAX(n.stability, @minimum) ELSE @unset END) > @cut) OR (@createdBefore IS NOT NULL AND n.created_at < @createdBefore)))`, {
      engine, taskKey, scope, authoritative: grades.authoritative, position: totalsOf(engine).position, minimum: minimumStability, cut: maxAgeOverStability, unset: unsetStability(unset),
      createdBefore: olderThan === undefined ? undefined : shifted(now(), -olderThan),
    })),
    delete: remove,
    deleteIfUnchanged: (engine, judged) => whole(() => {
      const totals = totalsOf(engine)
      const first = new Map<number, GraphNode>()
      for (const each of judged) if (!first.has(each.id)) first.set(each.id, each)
      const ids = [...first.values()].filter((each) => { const held = byId(engine, each.id, totals); return held && isUnchanged(each, held) }).map((each) => each.id)
      remove(engine, ids)
      return ids
    }),
    forget: (engine, taskKey, scope) => whole(() => {
      const removed = run('DELETE FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND (@scope IS NULL OR scope = @scope)', { engine, taskKey, scope })
      // the notes of a task go with the whole of it
      if (scope === undefined) run('DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey', { engine, taskKey })
      // the index only marks what was deleted, and holds its words until its parts are merged
      if (removed > 0) run("INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts) VALUES ('optimize')")
    }),

    // ——— ending ———
    supersede: (engine, supersessions) => whole(() => supersessions.reduce((written, { superseded: id, by, at }) => written + run(`UPDATE lyntai_memory_node SET superseded_by = COALESCE(CAST(@by AS INTEGER), superseded_by), superseded_at = @at, revision = revision + 1
      WHERE id = @id AND ${ofEngine()} AND (@by IS NULL OR ${isFree})`, { engine, id, by, at }), 0)),
    supersedeWith,
    end: (engine, end) => whole(() => endWithin(engine, end)),
    endKeyed: (engine, end, key) => keyed<GraphEndResult>(engine, key, (held) => ({ outcome: 'already-ended', revision: held.revision }), () => {
      const value = endWithin(engine, end)
      return { value, ...(value.outcome === 'ended' && { landed: { id: end.id, revision: value.revision!, outcome: 'applied' } }) }
    }),
    confirm: (engine, confirm) => whole(() => confirmWithin(engine, confirm)),
    confirmKeyed: (engine, confirm, key) => keyed<GraphConfirmResult>(engine, key, (held) => ({ outcome: 'unchanged', revision: held.revision }), () => {
      const value = confirmWithin(engine, confirm)
      return { value, ...(value.outcome === 'stamped' && { landed: { id: confirm.id, revision: value.revision!, outcome: 'applied' } }) }
    }),
    receipt,
    reopen: (engine, id) => {
      // An end with a reason and no successor set the end of the validity. One that its writer had stated stays
      run(`UPDATE lyntai_memory_node SET superseded_by = NULL, superseded_at = NULL, ended_reason = NULL, revision = revision + 1,
        valid_to = CASE WHEN ended_reason IS NOT NULL AND (superseded_at IS NULL OR valid_to <= superseded_at) THEN NULL ELSE valid_to END
        WHERE id = @id AND ${ofEngine()} AND (superseded_at IS NOT NULL OR ended_reason IS NOT NULL)`, { engine, id })
    },

    // ——— correcting ———
    restate: (engine, id, { headline, grade, metadata, occurrence, signals, provenanceSalience, endedReason }) => whole(() => {
      const held = byId(engine, id)
      if (!held) return
      const next = { content: held.content, occurrence: occurrence ?? held.occurrence, metadata: metadata === undefined ? held.metadata : (metadata ?? undefined) }
      const hash = identityOf(next)
      // earlier versions of the package could keep the same words twice, once for each time they held, and the older one has a key of its own
      const isOther = hash !== identityOf(held)
      const owner = isOther ? idOf(engine, held.taskKey, held.scope, hash) : undefined
      if (owner !== undefined && owner !== id) throw new ArgumentRangeError(`Entry ${id} would be the same as entry ${owner} then. Nothing was written.`)
      run(`UPDATE lyntai_memory_node SET headline = @headline, grade = @grade, metadata = CASE WHEN @hasMetadata THEN @metadata ELSE metadata END, occurrence = @occurrence, content_hash = COALESCE(@hash, content_hash), ended_reason = @endedReason,
        revision = revision + (@headline IS NOT headline OR @grade IS NOT grade OR (@hasMetadata AND @metadata IS NOT metadata) OR @occurrence IS NOT occurrence OR @endedReason IS NOT ended_reason),
        signals = CASE WHEN @hasSignals THEN @signals ELSE signals END, salience = CASE WHEN @hasSignals THEN @salience ELSE salience END, difficulty = COALESCE(@difficulty, difficulty), provenance_salience = COALESCE(@provenanceSalience, provenance_salience)
        WHERE id = @id`, {
        id, headline: headline ?? held.headline, grade: grades[grade ?? held.grade], hasMetadata: metadata !== undefined, metadata: metadataToJson(metadata ?? undefined), occurrence: next.occurrence, hash: isOther ? hash : undefined,
        endedReason: endedReason === undefined || !endOf(validityOf(held) ?? {}) ? held.endedReason : endedReason,
        hasSignals: signals !== undefined, signals: signalsToJson(signals), salience: salienceOf(signals ?? {}), difficulty: signals && Object.hasOwn(signals, 'difficulty') ? difficultyOf(signals) : undefined, provenanceSalience,
      })
    }),

    // ——— carrying ———
    exportTask: (engine, taskKey, scope) => reading(() => {
      const totals = totalsOf(engine)
      const values = { ...totals, engine, taskKey, scope }
      const subjects = Map.groupBy(all<{ id: number; subject: string }>(`SELECT n.node_id AS id, n.subject FROM lyntai_memory_subject n WHERE ${inTask} ORDER BY n.node_id, n.subject`, values), (row) => row.id)
      return {
        nodes: nodes(`SELECT ${nodeColumns} FROM lyntai_memory_node n WHERE ${inTask} ORDER BY n.id`, engine, values, totals),
        links: all<LinkRow>(`SELECT ${linkColumns} FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id JOIN lyntai_memory_node t ON t.id = e.to_id
          WHERE ${inTask} AND t.engine = @engine AND t.task_key = @taskKey ORDER BY e.from_id, e.to_id, e.kind`, values).map((row) => linkOf(row, totals)),
        subjects: new Map([...subjects].map(([id, rows]) => [id, rows.map((row) => row.subject)])),
      }
    }),
    importNodes: (engine, taskKey, imported) => (imported.length === 0 ? [] : whole(() => {
      // each entry keeps its distance to where the engine stands, and the import moves nothing on
      run('INSERT INTO lyntai_memory_position (engine, position, ordinal, chars, encoded_at) VALUES (@engine, 0, 0, 0, @now) ON CONFLICT (engine) DO NOTHING', { engine, now: now() })
      const head = totalsOf(engine)
      return imported.map((each) => {
        const hash = identityOf(each)
        const added = get<{ id: number }>(`INSERT INTO lyntai_memory_node
            (engine, task_key, scope, headline, content, content_hash, grade, metadata, signals, salience, created_at, last_recalled_position, recall_count, stability, difficulty, encoding_ordinal, encoding_chars, encoding_at,
             provenance_retrievability, provenance_salience, valid_from, valid_to, superseded_at, ended_reason, recheck, confirmed_at, occurrence)
          VALUES (@engine, @taskKey, @scope, @headline, @content, @hash, @grade, @metadata, @signals, @salience, @createdAt, @position, @recallCount, @stability, @difficulty, @ordinal, @chars, @at,
             @provenanceRetrievability, @provenanceSalience, @validFrom, @validTo, @supersededAt, @endedReason, @recheck, @confirmedAt, @occurrence)
          ON CONFLICT (engine, task_key, scope, content_hash) DO NOTHING RETURNING id`, {
          engine, taskKey, scope: each.scope, headline: each.headline, content: each.content, hash, grade: grades[each.grade], metadata: metadataToJson(each.metadata), signals: signalsToJson(each.signals), salience: salienceOf(each.signals), createdAt: each.createdAt,
          ...marksBehind(head, each), recallCount: each.recallCount, stability: finiteStability(each.stability), difficulty: finiteDifficulty(each.difficulty), provenanceRetrievability: each.provenanceRetrievability, provenanceSalience: each.provenanceSalience,
          validFrom: each.validFrom, validTo: each.validTo, supersededAt: each.supersededAt, endedReason: each.endedReason, recheck: each.recheck, confirmedAt: each.confirmedAt, occurrence: each.occurrence,
        })
        if (!added) return { id: idOf(engine, taskKey, each.scope, hash)!, inserted: false }
        subjectsWithin(engine, added.id, each.subjects)
        return { id: added.id, inserted: true }
      })
    })),
    importLinks: (engine, imported) => (imported.length === 0 ? 0 : whole(() => {
      const head = totalsOf(engine)
      return imported.filter((link) => link.from !== link.to).reduce((written, link) => written + run(`INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at, connects, note, seen, derived)
        SELECT @from, @to, @kind, @weight, @position, @ordinal, @chars, @at, @connects, @note, @seen, NULLIF(@derived, 0)
        WHERE EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @from AND ${ofEngine()}) AND EXISTS (SELECT 1 FROM lyntai_memory_node WHERE id = @to AND ${ofEngine()})
        ON CONFLICT (from_id, to_id, kind) DO NOTHING`, { engine, from: link.from, to: link.to, kind: link.kind ?? '', weight: finiteWeight(link.weight), ...marksBehind(head, link), connects: link.connects ?? true, note: link.note, seen: link.seen, derived: link.derived }), 0)
    })),
    numbered(least = 0) {
      const held = (): number | undefined => get<{ seq: number }>("SELECT seq FROM main.sqlite_sequence WHERE name = 'lyntai_memory_node'")?.seq
      if (least <= (held() ?? 0)) return held() ?? 0
      return whole(() => {
        const highest = held()
        // that table has no types, and a number would be kept as one with a fraction
        if (highest === undefined) run("INSERT INTO main.sqlite_sequence (name, seq) VALUES ('lyntai_memory_node', CAST(@least AS INTEGER))", { least })
        else if (highest < least) run("UPDATE main.sqlite_sequence SET seq = CAST(@least AS INTEGER) WHERE name = 'lyntai_memory_node'", { least })
        return Math.max(highest ?? 0, least)
      })
    },

    // ——— notes ———
    note(engine, taskKey, name, value) {
      if (value === undefined) run('DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND name = @name', { engine, taskKey, name })
      else run('INSERT OR REPLACE INTO lyntai_memory_note (engine, task_key, name, value) VALUES (@engine, @taskKey, @name, @value)', { engine, taskKey, name, value })
    },
    // never by LIKE, which takes no notice of the case and would read a prefix as a pattern
    notes: (engine, taskKey, prefix) => all<{ name: string; value: string }>('SELECT name, value FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND substr(name, 1, length(@prefix)) = @prefix ORDER BY name', { engine, taskKey, prefix }).map((row) => ({ ...row })),

    tidy: () => void run("INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts) VALUES ('optimize')"),

    transaction: (work) => whole(work),
    atomic: (work, cancel) => whole(() => {
      cancel?.signal?.throwIfAborted()
      runNow(work(sqliteGraph(sql, { now, log })))
      cancel?.signal?.throwIfAborted()
    }),
  }
}

interface ReviewRow {
  id: number
  engine: string
  nodeId: number
  batchId: string
  createdAt: string
  preAge: number
  preStability: number
  preDifficulty: number
  preStrength: number
  preStrengthAge: number
  reviewGrade: number | null
  postStability: number
  postDifficulty: number
  provenanceRetrievability: string
  verified: number | null
}

/**
 * What matched the query together with what is authoritative, each once. The latter has a place kept for it, since the matches
 * alone can fill the page: first those that matched, then the other authoritative ones, then the rest. The relevance is worked out
 * anew over the matches of the page, or an entry that matched nothing would be told as the best of its own list.
 */
function merged(matches: readonly GraphNode[], exact: readonly GraphNode[], limit: number): GraphNode[] {
  const matched = new Set(matches.map((node) => node.id))
  const isExact = (node: GraphNode): boolean => node.grade === 'authoritative'
  const page = [...matches.filter(isExact), ...exact.filter((node) => !matched.has(node.id)), ...matches.filter((node) => !isExact(node))].slice(0, limit)
  const count = page.filter((node) => matched.has(node.id)).length
  let rank = 0
  return page.map((node) => (matched.has(node.id) ? { ...node, relevance: relevanceAt(rank++, count), matched: true } : { ...node, relevance: 0, matched: false }))
}

/** The marks as far behind where the engine stands as the ages say. */
const marksBehind = ({ position, ordinal, chars, encodedAt }: Totals, { age, ages }: { age: number; ages: AgeSample }): Values => ({
  position: anchorPosition(position, age), ordinal: anchorWhole(ordinal, ages.ordinal), chars: anchorWhole(chars, ages.volume), at: ages.elapsedDays === 0 ? encodedAt : anchorTime(timeOf(encodedAt), ages.elapsedDays),
})
