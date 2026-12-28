// Finding entries, opening one, and what a memory learns of either.

import { randomUUID } from 'node:crypto'
import { ArgumentError } from '../errors.ts'
import type { Awaitable, Cancel } from '../models.ts'
import { requireCount } from '../options.ts'
import { rankingCandidate, type Candidate, type Ranked, type Ranking, type SeedSource, type Verification } from '../policies/contracts.ts'
import { competitionRanks } from '../policies/ranking.ts'
import { admits, refKey, type CandidateOutcome, type Expansion, type ItemRelation, type Learning, type MemoryItem, type MemoryQuery, type MemoryRecall, type MemoryWrite, type Reach, type RecallCandidate, type SeedRank, limits } from '../records.ts'
import { matchedIn, validityOf, type GraphEdgeWrite, type GraphNeighbour, type GraphNode, type GraphTouch, type ReviewWrite } from '../store.ts'
import { cutToBudget } from '../text/budget.ts'
import { matcherOf } from '../text/matcher.ts'
import { applyVerdict, askVerdict } from '../verdicts.ts'
import { bounded, contentOf, idIn, present, revisionOf, statesEnd, type GraphCore, type LensedRead } from './core.ts'
import { isThisWrite } from './writing.ts'

/**
 * What whoever reads an engine from inside this package can ask of a read beyond the query. An entry that isn't admitted is
 * treated like one that doesn't hold at that time: it takes no place, more is read in its stead, and links lead on through it.
 */
export interface Extra {
  /** Called with entries before `admits` is asked about any of them, to look up at once what that takes. */
  load?(nodes: readonly GraphNode[]): Awaitable<void>
  admits?(node: GraphNode): boolean
  /** Whether links lead on through an entry. Through any of them if left out. */
  leadsOn?(node: GraphNode): boolean
  /** Which channels to read, whatever the lens says. */
  seeds?(source: SeedSource): boolean
  /** Rank in another way, given the ranking that was chosen. */
  ranked?(ranking: Ranking): Ranking
  /** Most candidates to ask a channel for, in place of the engine's option: a filter can leave out far more than has ended. */
  widest?: number
  /** Entries to tell in the place of some of these, by the ID of the one they stand in for. They take over how it was found. */
  standIns?(nodes: readonly GraphNode[]): Awaitable<ReadonlyMap<number, readonly GraphNode[]>>
}

/** A recall with the stored entries beside it, one for each item. */
export interface Read {
  recall: MemoryRecall
  nodes: GraphNode[]
  /** Everything that was looked at, for whoever explains it. */
  gathered: GraphNode[]
}

interface Gathered {
  node: GraphNode
  hop: number
  ranks: SeedRank[]
  /** Its value in a channel that puts what it finds before everything else. */
  pin?: number
  reach?: Reach
}

/** Thrown by a filter of the caller's, which must not read as a memory that holds nothing. */
class Broken extends Error {}

function guarded({ admits: wanted }: Extra): (node: GraphNode) => boolean {
  const known = new Map<number, boolean>()
  return (node) => {
    let answer = known.get(node.id)
    if (answer === undefined) {
      try { answer = !wanted || wanted(node) } catch (error) { throw new Broken('a filter failed', { cause: error }) }
      known.set(node.id, answer)
    }
    return answer
  }
}

// ——— recall ———

function checkReading(value: unknown): void {
  if (value !== 'current' && value !== 'history' && !(value instanceof Date && Number.isFinite(value.getTime()))) {
    throw new ArgumentError('Choose one validity reading, either current, history or a valid Date.')
  }
}

export async function recall(core: GraphCore, query: MemoryQuery, { learns = true, extra = {} }: { learns?: boolean; extra?: Extra } = {}, cancel?: Cancel): Promise<Read> {
  cancel?.signal?.throwIfAborted()
  const { options } = core, read = core.lensed(query.lens, query.ranking, extra.seeds), ranking = extra.ranked ? extra.ranked(read.ranking) : read.ranking, { validity = 'current', explain = false } = query
  checkReading(validity)
  const nothing = (candidates: RecallCandidate[] = [], gathered: GraphNode[] = []): Read => ({ recall: { items: [], ran: [], ...(explain && { candidates }) }, nodes: [], gathered })
  const limit = query.limit ?? options.defaultLimit
  requireCount(query.spanChars ?? limits.spanChars, 1, 'MemoryQuery', 'spanChars', 'a passage of no characters shows nothing.')
  if (!(limit > 0)) return nothing()
  const now = core.now(), holds = guarded(extra), isAdmitted = (node: GraphNode) => admits(validity, validityOf(node), now) && holds(node)

  let gathered: Gathered[], found: Gathered[]
  try {
    gathered = await gather(core, query, read, limit, isAdmitted, extra, cancel)
    if (extra.standIns) gathered = await stoodIn(core, gathered, extra.standIns)
    found = gathered.filter(({ node }) => isAdmitted(node))
  } catch (error) {
    if (error instanceof Broken) throw error.cause
    core.goOn('graph recall failed; returning nothing', error, cancel)
    return nothing()
  }
  const all = gathered.map(({ node }) => node), isFound = new Set(found)
  const outside = explain ? gathered.filter((one) => !isFound.has(one)).map(({ node, ranks, hop }): RecallCandidate => ({ reference: core.refOf(node.id), outcome: 'outside-validity', ranks, hop })) : []
  const candidates = found.map(({ node, hop, ranks }) => rankingCandidate(node, core.retrievability(node), hop, ranks))
  const ranked = pinFirst(ranking(candidates, { limit, engine: core.name }), new Map(found.flatMap(({ node, pin }) => (pin === undefined ? [] : [[node.id, pin]]))))
  if (ranked.length === 0 && candidates.length === 0) return nothing(outside, all)

  const { reserved, others } = reserveAuthoritative(candidates, ranked, Math.min(limit, options.authoritativeReserve ?? limit))
  const shown = others.slice(0, Math.max(limit, options.verificationDepth ?? limit * 4)), verdict = await askVerdict(core.verify, query.query ?? '', shown, core.log, core.name, cancel)
  cancel?.signal?.throwIfAborted()
  const order = applyVerdict(others, verdict, options.verdictCombination), page = Math.max(0, limit - reserved.length), relevant = new Set(verdict.relevantIds)
  let placed = [...order.slice(0, page), ...reserved], kept = placed
  if (verdict.judged && options.verificationFilters) {
    const endorsed = order.filter((r) => r.candidate.node.grade === 'authoritative' || relevant.has(String(idOf(r)))).slice(0, page), onPage = new Set(placed.map(idOf))
    kept = [...endorsed, ...reserved]
    placed = [...order.slice(0, page), ...endorsed.filter((r) => !onPage.has(idOf(r))), ...reserved]
  }

  let result: MemoryRecall = { items: [], ran: [] }, nodes: GraphNode[] = []
  if (placed.length > 0) {
    const reach = new Map(found.map((one) => [one.node.id, one.reach])), items = itemsOf(core, kept, query, candidates, reach), told = new Set(items.map((item) => item.reference.id))
    nodes = kept.filter((r) => told.has(String(idOf(r)))).map((r) => r.candidate.node)
    result = { items: await withRelations(core, query.taskKey, items, cancel), ran: core.readSources, ...(verdict.judged && { answered: items.some((item) => relevant.has(item.reference.id)) }) }
    if (learns) {
      const cut = new Set(kept.map(idOf).filter((id) => !told.has(String(id))))
      await learnFromRecall(core, placed.filter((r) => !cut.has(idOf(r))).map((r) => r.candidate.node), verdict, read.learning, cancel)
    }
  }
  if (explain) result.candidates = [...explained(core, { candidates, ranked, order: [...placed, ...order.slice(page)], placed, kept, items: result.items, shown, verdict }), ...outside]
  return { recall: result, nodes, gathered: all }
}

/** One reverse lookup for the delivered page. Earlier entries take no part in ranking or learning. */
export async function withPredecessors(core: GraphCore, { recall, nodes }: Read, cancel?: Cancel): Promise<MemoryRecall> {
  if (!nodes.length) return recall
  const targets = new Map(nodes.map(node => [node.id, node.taskKey]))
  const earlier = await core.store.replacedBy!(core.name, [...targets.keys()], cancel)
  cancel?.signal?.throwIfAborted()
  const bySuccessor = Map.groupBy(earlier.filter(node => node.engine === core.name && targets.get(node.supersededBy!) === node.taskKey), node => node.supersededBy)
  return { ...recall, items: recall.items.map(item => {
    const before = bySuccessor.get(Number(item.reference.id))
    return before ? { ...item, earlier: before.map(node => present({
      reference: core.refOf(node.id), headline: node.headline, content: item.content === undefined ? undefined : node.content,
      at: node.supersededAt, reason: node.endedReason, revision: revisionOf(node),
    })) } : item
  }) }
}

const idOf = ({ candidate }: Ranked): number => candidate.node.id

/** What a pinning channel matched comes first, by how well it did there. */
const pinFirst = (ranked: Ranked[], pins: ReadonlyMap<number, number>): Ranked[] =>
  pins.size === 0 ? ranked : [...ranked.filter((r) => pins.has(idOf(r))).sort((a, b) => pins.get(idOf(b))! - pins.get(idOf(a))!), ...ranked.filter((r) => !pins.has(idOf(r)))]

/** Authoritative entries have places kept for them, also those that a ranking left out. */
function reserveAuthoritative(candidates: readonly Candidate[], ranked: readonly Ranked[], most: number): { reserved: Ranked[]; others: Ranked[] } {
  const position = new Map<number, number>()
  for (const r of ranked) if (!position.has(idOf(r))) position.set(idOf(r), position.size)
  const at = (r: Ranked) => position.get(idOf(r)) ?? Infinity
  const authoritative = candidates.filter((c) => c.node.grade === 'authoritative').map((candidate) => { const place = position.get(candidate.node.id); return place === undefined ? { candidate, score: 0 } : ranked[place]! })
  const reserved = authoritative.sort((a, b) => (at(a) === at(b) ? 0 : at(a) - at(b))).slice(0, most), ids = new Set(reserved.map(idOf))
  return { reserved, others: ranked.filter((r) => !ids.has(idOf(r))) }
}

function itemsOf(core: GraphCore, ranked: readonly Ranked[], { query, detail = 'headline', charBudget, spanChars = limits.spanChars }: MemoryQuery, candidates: readonly Candidate[], reach: ReadonlyMap<number, Reach | undefined>): MemoryItem[] {
  const matcher = matcherOf(query, candidates.map(({ node }) => node))
  const items = ranked.map(({ candidate: { node, retrievability } }) => core.itemOf(node, {
    content: contentOf(node, detail === 'full'), relevance: node.relevance, retrievability, score: matcher?.score(node.headline, node.content), span: detail === 'matching' ? matcher?.span(node.content, spanChars) : undefined, reach: reach.get(node.id),
  }))
  return charBudget === undefined ? items : cutToBudget(items, charBudget)
}

/** Which of the items dispute or amend one another. */
async function withRelations(core: GraphCore, taskKey: string, items: MemoryItem[], cancel?: Cancel): Promise<MemoryItem[]> {
  const { name, store } = core
  if (!store.linksAmong || items.length < 2) return items
  try {
    const links = await store.linksAmong(name, taskKey, items.map((item) => Number(item.reference.id)), ['disputes', 'amends'])
    if (links.length === 0) return items
    return items.map((item) => {
      const mine = Number(item.reference.id)
      const relations = links.filter((l) => l.from === mine || l.to === mine)
        .map(({ from, to, kind }): ItemRelation => ({ relation: kind === 'disputes' ? 'disputes' : 'amends', other: core.refOf(from === mine ? to : from), assertedByThis: from === mine }))
      return relations.length === 0 ? item : { ...item, relations }
    })
  } catch (error) {
    core.goOn('reading relations failed; the page is returned without them', error, cancel)
    return items
  }
}

function explained(core: GraphCore, { candidates, ranked, order, placed, kept, items, shown, verdict }: {
  candidates: readonly Candidate[]; ranked: readonly Ranked[]; order: readonly Ranked[]; placed: readonly Ranked[]; kept: readonly Ranked[]; items: readonly MemoryItem[]; shown: readonly Ranked[]; verdict: Verification
}): RecallCandidate[] {
  const scores = new Map(ranked.map((r) => [idOf(r), r.score])), positions = new Map<number, number>()
  for (const r of order) if (!positions.has(idOf(r))) positions.set(idOf(r), positions.size + 1)
  const [onPage, keptIds, judged] = [placed, kept, shown].map((some) => new Set(some.map(idOf))) as [Set<number>, Set<number>, Set<number>], returned = new Set(items.map((item) => Number(item.reference.id))), endorsed = new Set(verdict.relevantIds)
  const outcomeOf = (id: number): CandidateOutcome => (returned.has(id) ? 'returned' : keptIds.has(id) ? 'cut-by-budget' : onPage.has(id) ? 'filtered-by-verifier' : positions.has(id) ? 'cut-by-limit' : 'floored')
  const place = (id: number) => positions.get(id) ?? Infinity
  return candidates.map(({ node: { id }, ranks, hop }) => {
    const score = scores.get(id), position = positions.get(id)
    return { id, told: { reference: core.refOf(id), outcome: outcomeOf(id), ranks, hop, ...(score !== undefined && { score }), ...(position !== undefined && { position }), ...(verdict.judged && judged.has(id) && { verified: endorsed.has(String(id)) }) } }
  }).sort((a, b) => (place(a.id) === place(b.id) ? 0 : place(a.id) - place(b.id))).map(({ told }) => told)
}

// ——— gathering ———

/** How much further each reading goes when entries that don't hold took the places of those that do. */
const growth = 4

async function gather(core: GraphCore, query: MemoryQuery, read: LensedRead, limit: number, isAdmitted: (node: GraphNode) => boolean, extra: Extra, cancel?: Cancel): Promise<Gathered[]> {
  const wanted = bounded(limit * core.options.candidateMultiplier)
  for (let window = wanted; ;) {
    const { gathered, isCutShort } = await gatherWindow(core, query, read, window, wanted, isAdmitted, extra, cancel), next = Math.min(extra.widest ?? core.options.widenedCandidateLimit, bounded(window * growth))
    if (!isCutShort || next <= window) return gathered
    window = next
  }
}

async function gatherWindow(core: GraphCore, query: MemoryQuery, read: LensedRead, window: number, wanted: number, isAdmitted: (node: GraphNode) => boolean, { load, leadsOn }: Extra, cancel?: Cancel): Promise<{ gathered: Gathered[]; isCutShort: boolean }> {
  const { name: engine, store, options: { vectorProviderId } } = core
  const request = { engine, store, query, limit: window, ...(vectorProviderId && { vectorProviderId }) }, found = new Map<number, Gathered>()
  let isCutShort = false
  for (const source of read.seeds) {
    cancel?.signal?.throwIfAborted()
    const produced = await source.seed(request, cancel), here = new Set<number>(), eligible: GraphNode[] = []
    let admittedHere = 0
    await load?.(produced)
    for (const node of produced) {
      if (here.has(node.id)) continue
      here.add(node.id)
      if (!found.has(node.id)) found.set(node.id, { node, hop: 0, ranks: [] })
      if (!isAdmitted(node)) continue
      admittedHere++
      if (matchedIn(node)) eligible.push(node)
    }
    if (produced.length >= window && admittedHere < here.size && admittedHere < wanted) isCutShort = true
    if (source.pins) for (const node of eligible) { const one = found.get(node.id)!; one.pin = Math.max(one.pin ?? node.relevance, node.relevance) }
    for (const [i, rank] of ranksIn(eligible).entries()) if (rank > 0) found.get(eligible[i]!.id)!.ranks.push({ source: source.name, rank, relevance: eligible[i]!.relevance })
  }
  let frontier = [...found.values()].filter(({ node }) => leadsOn?.(node) ?? true).map(({ node }) => node.id)
  const origin = new Map(frontier.map((id) => [id, id]))
  for (let hop = 1; hop <= read.recallHops && frontier.length > 0; hop++) {
    cancel?.signal?.throwIfAborted()
    const neighbours = await store.neighbours(engine, query.taskKey, read.traversal.request(frontier, wanted))
    await load?.(neighbours.map(({ node }) => node))
    frontier = []
    for (const neighbour of core.walked(neighbours, read.traversal)) {
      const { id } = neighbour.node
      if (found.has(id) || leadsOn?.(neighbour.node) === false) continue
      origin.set(id, origin.get(neighbour.from)!)
      found.set(id, { node: neighbour.node, hop, ranks: [], reach: reachOf(core, neighbour, hop, origin.get(id)!) })
      frontier.push(id)
    }
  }
  return { gathered: [...found.values()], isCutShort }
}

/** The places of a channel's matches. A channel that finds all of them alike has no opinion of their order, and gives none. */
function ranksIn(eligible: readonly GraphNode[]): number[] {
  if (eligible.length <= 1) return eligible.map(() => 1)
  const values = eligible.map((node) => node.relevance)
  return values.every((value) => Object.is(value, values[0])) ? values.map(() => 0) : competitionRanks(values, false)
}

const reachOf = (core: GraphCore, { from, kind, weight }: GraphNeighbour, steps: number, origin: number): Reach => ({ steps, origin: core.refOf(origin), from: core.refOf(from), kind, weight })

/** Tells others in the place of some. One that several stand in for, or that was found itself, is told once, by the best way there was to it. */
async function stoodIn(core: GraphCore, found: Gathered[], standIns: NonNullable<Extra['standIns']>): Promise<Gathered[]> {
  const instead = await standIns(found.map(({ node }) => node))
  if (instead.size === 0) return found
  const told = new Map<number, Gathered>()
  for (const one of found) {
    for (const other of instead.get(one.node.id) ?? [one.node]) {
      const isItself = other.id === one.node.id, held = told.get(other.id), { relevance } = one.node
      const next: Gathered = isItself ? one : {
        ...one, node: { ...other, relevance, matched: matchedIn(one.node) },
        reach: { steps: (one.reach?.steps ?? 0) + 1, origin: one.reach?.origin ?? core.refOf(one.node.id), from: core.refOf(one.node.id), kind: 'comes-from', weight: 1 },
      }
      told.set(other.id, held ? together(held, next, isItself) : next)
    }
  }
  return [...told.values()]
}

function together(held: Gathered, next: Gathered, isItself: boolean): Gathered {
  const nearer = next.hop < held.hop || (next.hop === held.hop && isItself) ? next : held, ranks = new Map(held.ranks.map((rank) => [rank.source, rank]))
  for (const rank of next.ranks) { const best = ranks.get(rank.source); if (!best || rank.rank < best.rank) ranks.set(rank.source, rank) }
  const pins = [held.pin, next.pin].filter((pin) => pin !== undefined)
  return { ...nearer, node: { ...nearer.node, relevance: Math.max(held.node.relevance, next.node.relevance) }, ranks: [...ranks.values()], ...(pins.length > 0 && { pin: Math.max(...pins) }) }
}

// ——— opening ———

export async function expand(core: GraphCore, expansion: Expansion, { learns = true, extra = {} }: { learns?: boolean; extra?: Extra } = {}, cancel?: Cancel): Promise<Read> {
  const { reference, taskKey, hops = 1, charBudget = core.options.expandCharBudget, detail = 'headline', validity = 'current', includedKinds, chosen = true, via } = expansion, { name, store, options } = core
  cancel?.signal?.throwIfAborted()
  checkReading(validity)
  const read = core.lensed(expansion.lens, undefined), isLearning = learns && chosen, now = core.now(), holds = guarded(extra), id = core.owns(reference) ? idIn(reference.id) : undefined
  const node = id === undefined ? undefined : await store.get(name, id)
  if (!node || (taskKey !== undefined && node.taskKey !== taskKey)) return { recall: { items: [], ran: [] }, nodes: [], gathered: [] }
  const walked: { neighbour: GraphNeighbour; steps: number }[] = [], seen = new Set([node.id]), depth = Math.min(Math.max(hops, 0), read.expandHops)
  let frontier = [node.id], isOpened: boolean
  try {
    await extra.load?.([node])
    isOpened = holds(node)
    for (let steps = 1; steps <= depth && frontier.length > 0; steps++) {
      const { excludedKinds, ...request } = read.traversal.request(frontier, bounded(options.defaultLimit))
      const next = await store.neighbours(name, node.taskKey, includedKinds ? { ...request, includedKinds } : { ...request, ...(excludedKinds && { excludedKinds }) })
      await extra.load?.(next.map((neighbour) => neighbour.node))
      frontier = []
      for (const neighbour of core.walked(next, includedKinds ? undefined : read.traversal)) {
        const other = neighbour.node
        if (seen.has(other.id) || extra.leadsOn?.(other) === false) continue
        seen.add(other.id)
        if (options.expansionRetrievabilityFloor > 0 && core.retrievability(other) < options.expansionRetrievabilityFloor) continue
        if (admits(validity, validityOf(other), now) && holds(other)) walked.push({ neighbour, steps })
        frontier.push(other.id)
      }
    }
  } catch (error) {
    throw error instanceof Broken ? error.cause : error
  }
  if (isLearning) {
    await reinforce(core, [node], 'expand', read.learning, cancel)
    if (read.learning.walked && via) await strengthenWalked(core, via, node, cancel)
  }
  const items = [
    ...(isOpened ? [core.opened(node)] : []),
    ...walked.map(({ neighbour, steps }) => core.itemOf(neighbour.node, { content: contentOf(neighbour.node, detail === 'full'), relevance: neighbour.node.relevance, reach: reachOf(core, neighbour, steps, node.id) })),
  ]
  const told = charBudget === undefined ? items : cutToBudget(items, charBudget), ids = new Set(told.map((item) => refKey(item.reference))), all = [...(isOpened ? [node] : []), ...walked.map(({ neighbour }) => neighbour.node)]
  return { recall: { items: told, ran: core.readSources }, nodes: all.filter((one) => ids.has(refKey(core.refOf(one.id)))), gathered: all }
}

/** Only a link that is there is strengthened. */
async function strengthenWalked(core: GraphCore, via: Reach, node: GraphNode, cancel?: Cancel): Promise<void> {
  const { name, store } = core, from = core.owns(via.from) ? idIn(via.from.id) : undefined
  if (from === undefined) return
  try {
    const walked = await store.neighbours(name, node.taskKey, { ids: [from], limitPerKind: bounded(Infinity), includedKinds: [via.kind] })
    if (walked.some((neighbour) => neighbour.node.id === node.id)) await store.linkMany(name, [{ from, to: node.id, kind: via.kind, weight: 1, connects: null }])
  } catch (error) {
    core.goOn('strengthening the walked edge failed; the expansion stands', error, cancel)
  }
}

// ——— learning ———

/** What a judge passed over is noted, and not refreshed. */
function learnFromRecall(core: GraphCore, returned: readonly GraphNode[], verdict: Verification, learning: Learning, cancel?: Cancel): Promise<void> {
  const relevant = new Set(verdict.relevantIds), isEndorsed = (node: GraphNode) => relevant.has(String(node.id))
  return reinforce(core, verdict.judged ? returned.filter(isEndorsed) : returned, 'recall', learning, cancel, { logged: returned, ...(verdict.judged && { verified: isEndorsed }) })
}

async function reinforce(core: GraphCore, nodes: readonly GraphNode[], act: 'recall' | 'expand', learning: Learning, cancel?: Cancel, { logged, verified }: { logged?: readonly GraphNode[]; verified?: (node: GraphNode) => boolean } = {}): Promise<void> {
  if (!learning[act]) return
  const { name, store, options, forgetting } = core, { recallReinforceCap = Infinity, reinforcement, logReviews, reviewLogCap } = options, { provenance } = forgetting
  try {
    const isAssociative = (node: GraphNode) => node.grade !== 'authoritative', used = nodes.filter((node) => isAssociative(node) && !statesEnd(node)).slice(0, act === 'recall' ? recallReinforceCap : Infinity)
    const isUsed = new Set(used.map((node) => node.id)), batchId = randomUUID(), touches: GraphTouch[] = [], reviews: ReviewWrite[] = []
    for (const node of (logged ?? used).filter(isAssociative)) {
      const before = core.stateOf(node), after = forgetting.reinforce(before), reviewGrade = forgetting.derivedGrade(before)
      if (isUsed.has(node.id)) {
        touches.push(reinforcement.stabilityGrowth
          ? { id: node.id, stability: after.stability, provenanceRetrievability: provenance, difficulty: after.difficulty }
          : { id: node.id, stability: node.stability, provenanceRetrievability: node.provenanceRetrievability, difficulty: node.difficulty })
      }
      reviews.push({
        nodeId: node.id, batchId, preAge: before.age, preStability: before.stability, preDifficulty: before.difficulty, preStrength: before.strength, preStrengthAge: before.strengthAge, ...(reviewGrade !== undefined && { reviewGrade }),
        postStability: after.stability, postDifficulty: after.difficulty, provenanceRetrievability: provenance, ...(verified && { verified: verified(node) }),
      })
    }
    const top = nodes.filter((node) => !statesEnd(node)).slice(0, learning.together), edges = top.flatMap((a, i) => top.slice(i + 1).map((b): GraphEdgeWrite => ({ from: a.id, to: b.id, kind: 'recalled-with', weight: learning.weight, symmetric: true })))
    const work = { touches: reinforcement.ageReset ? touches : [], edges, reviews: logReviews ? reviews : [], reviewLogCap: bounded(reviewLogCap) }
    if (work.touches.length > 0 || work.edges.length > 0 || work.reviews.length > 0) await store.writeBack(name, work)
  } catch (error) {
    core.goOn('graph write-back failed; returning hits, learning partly or wholly unrecorded', error, cancel)
  }
}

// ——— what a write may replace ———

export interface Update {
  node: GraphNode
  score: number
  byWords: boolean
  byMeaning: boolean
}

/** Current entries of the same scope that a write may be about, those of a like meaning first. */
export async function findUpdates(core: GraphCore, write: MemoryWrite, limit = 10, extra: Pick<Extra, 'admits'> = {}, cancel?: Cancel): Promise<Update[]> {
  cancel?.signal?.throwIfAborted()
  if (!(limit > 0)) return []
  const { name, store, options, vectors } = core, { taskKey, scope, content } = write, now = core.now(), found = new Map<number, Update>(), window = bounded(Math.max(limit * 5, 20))
  const isEligible = (node: GraphNode) => node.scope === scope && !isThisWrite(node, write) && admits('current', validityOf(node), now) && (extra.admits?.(node) ?? true)
  for (const node of await store.seed(name, taskKey, scope, content, window)) if (node.matched !== false && isEligible(node) && !found.has(node.id)) found.set(node.id, { node, score: node.relevance, byWords: true, byMeaning: false })
  for (const match of (await vectors.search(write, window, cancel))?.near ?? []) {
    const id = match.score < options.minSimilarity ? undefined : idIn(match.id), already = id === undefined ? undefined : found.get(id)
    if (id === undefined) continue
    const node = already ? already.node : await store.get(name, id)
    if (already) found.set(id, { ...already, byMeaning: true, score: Math.max(already.score, match.score) })
    else if (node?.taskKey === taskKey && isEligible(node)) found.set(id, { node, score: match.score, byWords: false, byMeaning: true })
  }
  return [...found.values()].sort((a, b) => Number(b.byMeaning) - Number(a.byMeaning) || b.score - a.score || b.node.id - a.node.id).slice(0, limit)
}
