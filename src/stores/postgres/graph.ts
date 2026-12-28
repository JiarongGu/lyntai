import { readBits } from '../../core/provenance.ts'
import { run } from '../../core/graph/steps.ts'
import { anchorPosition, anchorTime, anchorWhole } from '../../core/anchor.ts'
import { ArgumentError, ArgumentRangeError } from '../../core/errors.ts'
import { finiteDifficulty, finiteStability, finiteWeight, touchedStability, unsetStability } from '../../core/finite.ts'
import { compareOrdinal, contentKey, metadataFromJson, metadataToJson } from '../../core/keys.ts'
import { crossesTrimBoundary } from '../../core/pacing.ts'
import type { Grade } from '../../core/records.ts'
import { relevanceAt } from '../../core/relevance.ts'
import { difficultyOf, salienceOf, signalsFromJson, signalsToJson } from '../../core/signals.ts'
import { checkPreceding } from '../../core/store.ts'
import type { AgeSample, EntryStore, GraphConfirm, GraphConfirmResult, StoredEdgeWrite, GraphEnd, GraphEndResult, StoredLink, GraphNode, GraphNodeWrite, GraphTouch, Review, ReviewWrite } from '../../core/store.ts'
import { extractTerms, hasShortSpacelessTerms, isBlank, likeClause } from '../../core/text/search-terms.ts'
import { canonicalSubjects, isUsableSubject, normalizeSubject } from '../../core/text/subject.ts'
import { isUnchanged } from '../../core/unchanged.ts'
import { identityOf } from '../identity.ts'
import { numberOrNone, present, textOrNone, timeOf, timeOrNone } from './client.ts'
import type { Database, Promised, Row, Sql, Values } from './client.ts'
import * as statements from './graph-sql.ts'
import { keyed, readReceipt, refusalOf, stateOf, supersedeWith } from './receipts.ts'

/** Everything but `transaction`, which needs a store that answers at once. */
export type PostgresGraph = Promised<Omit<EntryStore, 'transaction' | 'close' | 'seedWithCues' | 'tidy'>>

/** Where an engine stands. Ages are counted from here. */
interface Totals {
  position: number
  ordinal: number
  chars: number
  encodedAt: Date
}

const day = 86_400_000
// as the .NET library numbers them
const grades: Record<Grade, number> = { associative: 1, authoritative: 2 }
const { authoritative } = grades

const daysBetween = (from: Date, to: Date): number => (to.getTime() - from.getTime()) / day
/** A count that may be `Infinity`, for all of them. */
const countOf = (count: number): number => Math.min(count, Number.MAX_SAFE_INTEGER)

/** `now` defaults to the time of the system. */
export function postgresGraph(db: Database, now: () => Date): PostgresGraph {
  /** Reviews written by each engine since the process started, for the pace of trimming. */
  const reviewCounts = new Map<string, number>()

  async function totalsOf(engine: string, sql: Sql = db): Promise<Totals> {
    const [row] = await sql.all(statements.totals, { engine })
    return row ? totalsFrom(row) : { position: 0, ordinal: 0, chars: 0, encodedAt: new Date(0) }
  }

  /** The entries that a statement finds, with their ages. */
  async function nodesOf(sql: string, values: Values & { engine: string }): Promise<GraphNode[]> {
    const totals = await totalsOf(values.engine)
    return (await db.all(sql, { ...values, ...totals })).map((row) => nodeOf(row, totals))
  }

  async function upsertIn(sql: Sql, write: GraphNodeWrite): Promise<{ id: number; revision: number; isNew: boolean }> {
    const { engine, taskKey, scope, headline, content, metadata, signals = {}, gradeStated = true, headlineStated = true, keepStoredMetadata = false } = write
    if (typeof engine !== 'string') throw new ArgumentError('A write names the engine it is for.')
    const at = now()
    // moved on first, which holds the row, so that writes of one engine take turns
    const [moved] = await sql.all(statements.advancePosition, { engine, advance: Number.isFinite(write.advance) ? Math.max(0, write.advance) : 0, contentLength: content.length, now: at })
    const [row] = await sql.all(statements.upsertNode, {
      engine, taskKey, scope, headline, content, hash: identityOf(write), grade: grades[write.grade], metadata: metadataToJson(metadata),
      // NULL for none, which keeps those of a stored entry
      signals: signalsToJson(signals), salience: salienceOf(signals), difficulty: difficultyOf(signals), hasDifficulty: Object.hasOwn(signals, 'difficulty'),
      ...totalsFrom(moved!), now: at, stability: finiteStability(write.initialStability), gradeStated, headlineStated, keepMetadata: keepStoredMetadata,
      provenanceRetrievability: write.provenanceRetrievability ?? 0, provenanceSalience: write.provenanceSalience ?? 0,
      validFrom: write.validFrom, validFromIfUnset: write.validFromIfUnset, validTo: write.validTo, recheck: write.recheck, occurrence: write.occurrence,
    })
    return { id: Number(row!.id), revision: Number(row!.revision), isNew: Number(row!.created) === 1 }
  }

  async function endIn(sql: Sql, engine: string, { id, reason, at, by, expectedRevision }: GraphEnd): Promise<GraphEndResult> {
    const [landed] = await sql.all(statements.endNode, { id, engine, reason, by, at, expected: expectedRevision })
    return landed ? { outcome: 'ended', revision: Number(landed.revision) } : refusalOf(sql, engine, id, expectedRevision, by)
  }

  async function confirmIn(sql: Sql, engine: string, { id, at, expectedRevision }: GraphConfirm): Promise<GraphConfirmResult> {
    const [landed] = await sql.all(statements.confirmNode, { id, engine, at, expected: expectedRevision })
    if (landed) return { outcome: 'stamped', revision: Number(landed.revision) }
    const state = await stateOf(sql, engine, id)
    if (!state) return { outcome: 'missing' }
    const revision = Number(state.revision)
    if (expectedRevision !== undefined && expectedRevision !== revision) return { outcome: 'changed', revision }
    return { outcome: state.ended_reason === null ? 'unchanged' : 'ended', revision }
  }

  // Rows are written in one order, whatever order the caller has them in: a transaction holds each until it commits, so two of them that
  // took the same rows in opposite orders would wait for each other. Equal ones stay in their order.

  async function writeTouches(sql: Sql, engine: string, touches: readonly GraphTouch[], totals: Totals): Promise<void> {
    for (const { id, stability, provenanceRetrievability = 0, difficulty } of touches.toSorted((a, b) => a.id - b.id)) {
      await sql.run(statements.touchNode, { id, engine, stability: touchedStability(stability), difficulty: finiteDifficulty(difficulty), provenanceRetrievability, ...totals })
    }
  }

  async function writeLinks(sql: Sql, edges: readonly StoredEdgeWrite[], totals: Totals): Promise<void> {
    const directed = edges.filter((edge) => edge.from !== edge.to)
      .flatMap(({ from, to, kind = '', ...edge }) => [{ ...edge, from, to, kind }, ...(edge.symmetric ? [{ ...edge, from: to, to: from, kind }] : [])])
      .sort((a, b) => a.from - b.from || a.to - b.to || compareOrdinal(a.kind, b.kind))
    for (const { from, to, kind, weight, connects = true, accumulate = true, note, seen, derived } of directed) {
      await sql.run(statements.strengthenEdge, { from, to, kind, weight: finiteWeight(weight), accumulate: Number(accumulate), connects: connects === null ? null : Number(connects), note, seen, derived, ...totals })
    }
  }

  async function recordReviews(engine: string, reviews: readonly ReviewWrite[], cap: number): Promise<void> {
    if (reviews.length === 0) return
    const at = now()
    await db.transaction(async (within) => {
      for (const review of reviews) {
        await within.run(statements.insertReview, {
          engine, now: at, nodeId: review.nodeId, batchId: review.batchId, preAge: review.preAge, preStability: finiteStability(review.preStability), preDifficulty: finiteDifficulty(review.preDifficulty),
          preStrength: review.preStrength, preStrengthAge: review.preStrengthAge, reviewGrade: review.reviewGrade, postStability: finiteStability(review.postStability), postDifficulty: finiteDifficulty(review.postDifficulty),
          provenanceRetrievability: review.provenanceRetrievability ?? 0, verified: review.verified,
        })
      }
    })
    const kept = Math.max(0, cap)
    const before = reviewCounts.get(engine) ?? 0
    reviewCounts.set(engine, before + reviews.length)
    if (crossesTrimBoundary(before, reviews.length, kept)) await db.run(statements.trimReviews, { engine, cap: countOf(kept) })
  }

  return {
    atomic: (work, cancel) => db.transaction(async within => {
      cancel?.signal?.throwIfAborted()
      // Nested store calls join this transaction. A lost race must abort the whole batch.
      const joined = { ...within, rollback: async (): Promise<void> => { throw new Error('Concurrent graph change. Retry the batch.') } }
      await run(work(postgresGraph({ ...joined, transaction: step => step(joined) }, now)))
      cancel?.signal?.throwIfAborted()
    }, 'BEGIN ISOLATION LEVEL SERIALIZABLE'),
    upsert: async (write) => (await db.transaction((within) => upsertIn(within, write))).id,

    async seed(engine, taskKey, scope, query, limit, cancel) {
      cancel?.signal?.throwIfAborted()
      if (!(limit > 0)) return []
      const totals = await totalsOf(engine)
      const values = { engine, taskKey, scope, limit: countOf(limit), authoritative, ...totals }
      const found = async (sql: string, terms: Record<string, string> = {}): Promise<GraphNode[]> => {
        const rows = await db.all(sql, { ...terms, ...values })
        return rows.map((row, i) => {
          const matched = row.matched === undefined || Number(row.matched) === 1
          return { ...nodeOf(row, totals), relevance: relevanceAt(i, rows.length, matched), matched }
        })
      }
      if (isBlank(query)) return found(statements.seedRecent)
      const byTerms = (includeShortTerms: boolean): Promise<GraphNode[]> => {
        const clause = likeClause(query, ['n.content', 'n.headline'], { op: 'ILIKE', includeShortTerms })
        return found(statements.seedMatching(clause), clause.parameters)
      }
      // Two passes. No index serves the terms of two characters, which most Chinese words have, so these are searched for only if
      // the others matched nothing. A query that has only such terms takes them at once: the first pass would search for all of its
      // text, and an entry with that phrase would hide those with one of the words.
      const hits = await byTerms(extractTerms(query).length === 0)
      return hits.some((node) => node.matched) || !hasShortSpacelessTerms(query) ? hits : byTerms(true)
    },

    async neighbours(engine, taskKey, { ids, limitPerKind, includedKinds, excludedKinds, maxNeighbours = Infinity }) {
      if (ids.length === 0 || !(limitPerKind > 0) || !(maxNeighbours > 0) || includedKinds?.length === 0) return []
      const totals = await totalsOf(engine)
      const hasExcluded = excludedKinds !== undefined && excludedKinds.length > 0
      const rows = await db.all(statements.neighbours(includedKinds !== undefined, hasExcluded), {
        ids, engine, taskKey, kinds: includedKinds, excluded: excludedKinds, limitPerKind: countOf(limitPerKind), max: countOf(maxNeighbours), ...totals,
      })
      return rows.map((row) => present({
        node: nodeOf(row, totals), from: Number(row.edge_from), kind: row.edge_kind as string, weight: Number(row.edge_weight), age: Number(row.edge_age),
        ages: { ordinal: Number(row.edge_ordinal_age), volume: Number(row.edge_volume_age), elapsedDays: daysBetween(timeOf(row.edge_strengthened_at), totals.encodedAt) }, note: textOrNone(row.edge_note),
      }))
    },

    get: async (engine, id) => (await nodesOf(statements.nodeById, { engine, id }))[0],

    async preceding(engine, taskKey, request) {
      checkPreceding(request)
      const { beforeId, scope, metadataKey, metadataValue } = request
      return (await nodesOf(statements.preceding(scope !== undefined, metadataKey !== undefined), { engine, taskKey, beforeId: countOf(beforeId), scope, key: metadataKey, value: metadataValue }))[0]
    },

    removeEdges: async (engine, taskKey, scope, kinds) => (kinds.length === 0 ? 0 : db.run(statements.removeEdges, { engine, taskKey, scope, kinds })),

    async touch(engine, touches) {
      if (touches.length === 0) return
      const totals = await totalsOf(engine)
      await db.transaction((within) => writeTouches(within, engine, touches, totals))
    },

    async linkMany(engine, edges) {
      if (edges.length === 0) return
      // one look at the position for all of them, since one event strengthened them
      const totals = await totalsOf(engine)
      await db.transaction((within) => writeLinks(within, edges, totals))
    },

    async writeBack(engine, { touches, edges, reviews, reviewLogCap }) {
      if (touches.length > 0 || edges.length > 0) {
        const totals = await totalsOf(engine)
        await db.transaction(async (within) => {
          await writeTouches(within, engine, touches, totals)
          await writeLinks(within, edges, totals)
        })
      }
      // last and by itself, so that a log that can't be written costs nothing else
      await recordReviews(engine, reviews, reviewLogCap)
    },

    async prune(engine, taskKey, scope, maxAgeOverStability, olderThan, unset) {
      const createdBefore = olderThan === undefined ? undefined : new Date(now().getTime() - olderThan)
      const { position } = await totalsOf(engine)
      return db.run(statements.pruneNodes, { engine, taskKey, scope, cut: maxAgeOverStability, unset: unsetStability(unset), createdBefore, position, authoritative })
    },

    delete: async (engine, ids) => (ids.length === 0 ? 0 : db.run(statements.deleteNodes, { engine, ids })),

    forget: (engine, taskKey, scope) => db.transaction(async (within) => {
      await within.run(statements.forgetNodes, { engine, taskKey, scope })
      if (scope === undefined) await within.run(statements.forgetNotes, { engine, taskKey })
    }),

    recordReviews,
    reviews: async (engine) => (await db.all(statements.reviews, { engine })).map(reviewOf),

    async recordSubjects(engine, nodeId, subjects) {
      const handles = canonicalSubjects(subjects)
      await db.transaction(async (within) => {
        await within.all(statements.lockSubjects, { engine, nodeId })
        await within.run(statements.deleteSubjects, { engine, nodeId })
        for (const subject of handles) await within.run(statements.insertSubject, { engine, nodeId, subject })
      })
    },

    nodesBySubject: async (engine, taskKey, scope, subject, limit) =>
      (isUsableSubject(subject) && limit > 0 ? (await db.all(statements.nodesBySubject, { engine, taskKey, scope, subject: normalizeSubject(subject), limit: countOf(limit) })).map((row) => Number(row.node_id)) : []),
    knownSubjects: async (engine, taskKey, scope, limit) =>
      (limit > 0 ? (await db.all(statements.knownSubjects, { engine, taskKey, scope, limit: countOf(limit) })).map((row) => row.subject as string) : []),

    async count(engine, taskKey, scope) {
      const [row] = await db.all(statements.counts, { engine, taskKey, scope, authoritative })
      const { entries, authoritative: exact, links, subjects } = row!
      return { entries: Number(entries), authoritative: Number(exact), links: Number(links), subjects: Number(subjects) }
    },

    supersede: async (engine, supersessions) => (supersessions.length === 0 ? 0 : db.transaction(async (within) => {
      let written = 0
      for (const { superseded, by, at } of supersessions) written += await within.run(statements.supersedeNode, { id: superseded, engine, by, at })
      return written
    })),

    end: (engine, end) => db.transaction((within) => endIn(within, engine, end)),
    confirm: (engine, confirm) => db.transaction((within) => confirmIn(within, engine, confirm)),
    due: async (engine, taskKey, scope, notConfirmedSince, at, limit) => (limit > 0 ? nodesOf(statements.due, { engine, taskKey, scope, since: notConfirmedSince, now: at, limit: countOf(limit) }) : []),
    linksAmong: async (engine, taskKey, ids, kinds) =>
      (ids.length === 0 || kinds.length === 0 ? [] : (await db.all(statements.linksAmong, { engine, taskKey, ids, kinds })).map((row) => ({ from: Number(row.from_id), to: Number(row.to_id), kind: row.kind as string }))),

    receipt: (engine, taskKey, key, at) => readReceipt(db, engine, taskKey, key, at),

    upsertKeyed: (write, key) => keyed(db, write.engine, key, (held) => held.nodeId, async (sql) => {
      const { id, revision, isNew } = await upsertIn(sql, write)
      return { value: id, landed: { nodeId: id, revision, outcome: isNew ? 'created' : 'refreshed' } }
    }),

    linkKeyed: (engine, from, to, kind, weight, key) => keyed(db, engine, key, () => true, async (sql) => {
      if (from === to) return { value: false }
      const totals = await totalsOf(engine, sql)
      if (await sql.run(statements.strengthenEdgeWithinEngine, { engine, from, to, kind, weight: finiteWeight(weight), accumulate: 1, connects: 1, ...totals }) === 0) return { value: false }
      const [row] = await sql.all(statements.nodeRevision, { id: from, engine })
      return { value: true, landed: { nodeId: from, revision: Number(row!.revision), outcome: 'applied' } }
    }),

    confirmKeyed: (engine, confirm, key) => keyed<GraphConfirmResult>(db, engine, key, ({ revision }) => ({ outcome: 'unchanged', revision }), async (sql) => {
      const value = await confirmIn(sql, engine, confirm)
      return value.outcome === 'stamped' ? { value, landed: { nodeId: confirm.id, revision: value.revision!, outcome: 'applied' } } : { value }
    }),

    endKeyed: (engine, end, key) => keyed<GraphEndResult>(db, engine, key, ({ revision }) => ({ outcome: 'already-ended', revision }), async (sql) => {
      const value = await endIn(sql, engine, end)
      return value.outcome === 'ended' ? { value, landed: { nodeId: end.id, revision: value.revision!, outcome: 'applied' } } : { value }
    }),

    supersedeWith: (successor, predecessors, reason, at, key) => supersedeWith(db, successor, predecessors, reason, at, key, (sql) => upsertIn(sql, successor)),

    find: async (engine, taskKey, scope, content, occurrence) => (await nodesOf(statements.nodeByIdentity, { engine, taskKey, scope, hash: identityOf(present({ content, occurrence })) }))[0],

    async deleteIfUnchanged(engine, judged) {
      if (judged.length === 0) return []
      const candidates = new Map<number, GraphNode>()
      for (const node of judged) if (!candidates.has(node.id)) candidates.set(node.id, node)
      return db.transaction(async (within) => {
        try {
          for (const lock of statements.locksForDeleting) await within.all(lock, { engine, ids: [...candidates.keys()] })
        } catch (error) {
          if ((error as { code?: unknown }).code !== lockNotAvailable) throw error
          // somebody writes to one of them just now, so all are kept until the next time
          await within.rollback()
          return []
        }
        const totals = await totalsOf(engine, within)
        const ids: number[] = []
        for (const node of candidates.values()) {
          const [row] = await within.all(statements.nodeById, { id: node.id, engine, ...totals })
          if (row && isUnchanged(node, nodeOf(row, totals))) ids.push(node.id)
        }
        if (ids.length > 0) await within.run(statements.deleteNodes, { engine, ids })
        return ids
      })
    },

    // one snapshot for all three reads
    exportTask: (engine, taskKey, scope) => db.transaction(async (within) => {
      const totals = await totalsOf(engine, within)
      const values = { engine, taskKey, scope, ...totals }
      const nodes = (await within.all(statements.nodesOfTask, values)).map((row) => nodeOf(row, totals))
      const links = (await within.all(statements.linksOfTask, values)).map((row) => linkOf(row, totals))
      const subjects = Map.groupBy(await within.all(statements.subjectsOfTask, values), (row) => Number(row.node_id))
      return { nodes, links, subjects: new Map(Array.from(subjects, ([id, rows]) => [id, rows.map((row) => row.subject as string)])) }
    }, 'BEGIN ISOLATION LEVEL REPEATABLE READ'),

    async importNodes(engine, taskKey, nodes) {
      if (typeof engine !== 'string') throw new ArgumentError('An import names the engine it is for.')
      if (nodes.length === 0) return []
      const at = now()
      return db.transaction(async (within) => {
        await within.run(statements.ensurePosition, { engine, now: at })
        const head = await totalsOf(engine, within)
        const results: { id: number; inserted: boolean }[] = []
        for (const node of nodes) {
          const { scope, headline, content, grade, createdAt, recallCount, signals, provenanceRetrievability, provenanceSalience, validFrom, validTo, supersededAt, endedReason, recheck, confirmedAt, occurrence } = node
          const hash = identityOf(node)
          const { encodedAt: encoded, ...marks } = marksBehind(head, node)
          const [inserted] = await within.all(statements.importNode, {
            engine, taskKey, scope, headline, content, hash, grade: grades[grade], metadata: metadataToJson(node.metadata), signals: signalsToJson(signals), salience: salienceOf(signals), createdAt, recallCount,
            stability: finiteStability(node.stability), difficulty: finiteDifficulty(node.difficulty), ...marks, at: encoded, provenanceRetrievability, provenanceSalience, validFrom, validTo, supersededAt, endedReason, recheck, confirmedAt, occurrence,
          })
          const [row] = inserted ? [inserted] : await within.all(statements.nodeIdByIdentity, { engine, taskKey, scope, hash })
          const id = Number(row!.id)
          if (inserted) for (const subject of canonicalSubjects(node.subjects)) await within.run(statements.insertSubject, { engine, nodeId: id, subject })
          results.push({ id, inserted: inserted !== undefined })
        }
        return results
      })
    },

    importLinks: async (engine, links) => (links.length === 0 ? 0 : db.transaction(async (within) => {
      const head = await totalsOf(engine, within)
      let written = 0
      for (const link of links) {
        const { from, to, kind, weight, connects, note, seen, derived } = link
        if (from === to) continue
        const { encodedAt: at, ...marks } = marksBehind(head, link)
        written += await within.run(statements.importEdge, { engine, from, to, kind, weight: finiteWeight(weight), connects: Number(connects), ...marks, at, note, seen, derived })
      }
      return written
    })),

    // ——— what only `EntryStore` has ———

    async list(engine, taskKey, { ids, scope, content, occurrence, metadata = {}, rechecked = false }) {
      const wanted = Object.entries(metadata)
      return nodesOf(statements.listNodes({ hasIds: ids !== undefined, hasScope: scope !== undefined, hasContent: content !== undefined, hasOccurrence: occurrence !== undefined, isRechecked: rechecked, metadata: wanted.map(([, value]) => ({ hasValue: value !== true })) }), {
        engine, taskKey, ids, scope, occurrence, hash: content === undefined ? undefined : contentKey(content),
        ...Object.fromEntries(wanted.flatMap(([key, value], i) => [[`key${i}`, key], [`value${i}`, value === true ? undefined : value]])),
      })
    },

    async edges(engine, ids, kinds) {
      if (ids.length === 0) return []
      const totals = await totalsOf(engine)
      return (await db.all(statements.linksOf(kinds !== undefined), { engine, ids, kinds, ...totals })).map((row) => linkOf(row, totals))
    },

    replacedBy: async (engine, ids) => (ids.length === 0 ? [] : nodesOf(statements.replacedNodes, { engine, ids })),

    restate: (engine, id, { headline, grade, metadata, occurrence, signals, provenanceSalience, endedReason }) => db.transaction(async (within) => {
      const [held] = await within.all(statements.nodeForRestating, { id, engine })
      if (!held) return
      const { task_key: taskKey, scope, content } = held as { task_key: string; scope: string; content: string }
      const next = { content, metadata: metadata === undefined ? metadataFromJson(held.metadata as string | null) : metadata ?? undefined, occurrence: occurrence ?? textOrNone(held.occurrence) }
      const hash = identityOf(present(next))
      const [owner] = await within.all(statements.nodeIdByIdentity, { engine, taskKey, scope, hash })
      if (owner && Number(owner.id) !== id) throw new ArgumentRangeError(`Entry ${id} would be the same as entry ${Number(owner.id)} then; nothing was written.`)
      await within.run(statements.restateNode, {
        id, headline, grade: grade && grades[grade], metadata: metadata === undefined ? held.metadata as string | null : metadataToJson(next.metadata), occurrence: next.occurrence, hash, reasonStated: endedReason !== undefined, endedReason: endedReason ?? undefined,
        signalsStated: signals !== undefined, signals: signalsToJson(signals), salience: salienceOf(signals ?? {}), hasDifficulty: signals !== undefined && Object.hasOwn(signals, 'difficulty'), difficulty: difficultyOf(signals ?? {}), provenanceSalience,
      })
    }),

    unlink: async (engine, links) => {
      const ordered = links.toSorted((a, b) => a.from - b.from || a.to - b.to || compareOrdinal(a.kind, b.kind))
      if (ordered.length > 0) await db.transaction(async (within) => { for (const { from, to, kind } of ordered) await within.run(statements.removeEdge, { engine, from, to, kind }) })
    },

    reopen: async (engine, id) => void await db.run(statements.reopenNode, { engine, id }),
    subjectsOf: async (engine, nodeId) => (await db.all(statements.subjectsOfNode, { engine, nodeId })).map((row) => row.subject as string),

    async numbered(least = 0) {
      const highest = async (sql: Sql): Promise<number> => Number((await sql.all(statements.highestId))[0]!.highest)
      const held = await highest(db)
      if (least <= held) return held
      return db.transaction(async (within) => {
        await within.run(statements.lockNodes)
        const latest = await highest(within)
        if (least > latest) await within.all(statements.reserveIds, { least })
        return Math.max(least, latest)
      })
    },

    note: async (engine, taskKey, name, value) => void await (value === undefined ? db.run(statements.deleteNote, { engine, taskKey, name }) : db.run(statements.writeNote, { engine, taskKey, name, value })),
    notes: async (engine, taskKey, prefix) => (await db.all(statements.notes, { engine, taskKey, prefix })).map((row) => ({ name: row.name as string, value: row.value as string })),
  }
}

/** SQLSTATE of a lock that NOWAIT didn't get. */
const lockNotAvailable = '55P03'

// ——— rows ———

const totalsFrom = (row: Row): Totals => ({ position: Number(row.position), ordinal: Number(row.ordinal), chars: Number(row.chars), encodedAt: timeOf(row.encoded_at) })

/** The marks as far behind where the engine stands as the ages say. */
const marksBehind = (head: Totals, { age, ages }: { age: number; ages: AgeSample }): Totals => ({
  position: anchorPosition(head.position, age), ordinal: anchorWhole(head.ordinal, ages.ordinal), chars: anchorWhole(head.chars, ages.volume), encodedAt: anchorTime(head.encodedAt, ages.elapsedDays),
})

function nodeOf(row: Row, { encodedAt }: Totals): GraphNode {
  const linkedAt = timeOrNone(row.strengthened_at)
  const node = present<GraphNode>({
    id: Number(row.id), engine: row.engine as string, taskKey: row.task_key as string, scope: row.scope as string, headline: row.headline as string, content: row.content as string,
    grade: Number(row.grade) === authoritative ? 'authoritative' : 'associative', createdAt: timeOf(row.created_at), recallCount: Number(row.recall_count), stability: Number(row.stability), difficulty: Number(row.difficulty),
    age: Number(row.age), ages: { ordinal: Number(row.ordinal_age), volume: Number(row.volume_age), elapsedDays: daysBetween(timeOf(row.encoding_at), encodedAt) }, relevance: 0,
    degree: Number(row.degree), metadata: metadataFromJson(row.metadata as string | null), strength: Number(row.strength), strengthAge: Number(row.strength_age),
    strengthAges: { ordinal: Number(row.strength_ordinal_age), volume: Number(row.strength_volume_age), elapsedDays: linkedAt ? daysBetween(linkedAt, encodedAt) : 0 },
    signals: signalsFromJson(row.signals as string | null), provenanceRetrievability: readBits(String(row.provenance_retrievability)), provenanceSalience: readBits(String(row.provenance_salience)),
    validFrom: timeOrNone(row.valid_from), validTo: timeOrNone(row.valid_to), supersededBy: numberOrNone(row.superseded_by), supersededAt: timeOrNone(row.superseded_at), endedReason: textOrNone(row.ended_reason),
    recheck: textOrNone(row.recheck), confirmedAt: timeOrNone(row.confirmed_at), occurrence: textOrNone(row.occurrence), revision: Number(row.revision),
  })
  node.matched = undefined
  return node
}

const linkOf = (row: Row, { encodedAt }: Totals): StoredLink => present<StoredLink>({
  from: Number(row.from_id), to: Number(row.to_id), kind: row.kind as string, weight: Number(row.weight), age: Number(row.age),
  ages: { ordinal: Number(row.ordinal_age), volume: Number(row.volume_age), elapsedDays: daysBetween(timeOf(row.strengthened_at), encodedAt) },
  connects: Number(row.connects) !== 0, note: textOrNone(row.note), seen: textOrNone(row.seen), derived: Number(row.derived) === 1 ? true : undefined,
})

const reviewOf = (row: Row): Review => present<Review>({
  id: Number(row.id), engine: row.engine as string, nodeId: Number(row.node_id), batchId: row.batch_id as string, createdAt: timeOf(row.created_at), preAge: Number(row.pre_age), preStability: Number(row.pre_stability),
  preDifficulty: Number(row.pre_difficulty), preStrength: Number(row.pre_strength), preStrengthAge: Number(row.pre_strength_age), reviewGrade: numberOrNone(row.grade), postStability: Number(row.post_stability),
  postDifficulty: Number(row.post_difficulty), provenanceRetrievability: readBits(String(row.provenance_retrievability)), verified: row.verified === null ? undefined : Number(row.verified) === 1,
})
