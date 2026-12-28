// The order of what a recall found.

import { matchedIn } from '../store.ts'
import { ArgumentError } from '../errors.ts'
import { onlyKnown, ranges, requireNumber } from '../options.ts'
import { salienceOf } from '../signals.ts'
import type { Candidate, Ranked, Ranking } from './contracts.ts'

// ——— what every ranking does alike ———

/** Lowest first, with NaN before all numbers. A plain difference would leave the order of the rest to chance. */
export function compare(a: number, b: number): number {
  if (a < b) return -1
  if (a > b) return 1
  if (a === b) return 0
  return Number.isNaN(a) ? (Number.isNaN(b) ? 0 : -1) : 1
}

/** What can be placed at all. One value that is no number would otherwise spoil the order of the rest. */
const rankable = (candidates: readonly Candidate[]): Candidate[] => candidates.filter((c) => Number.isFinite(c.node.relevance) && Number.isFinite(c.retrievability))

/** The place of each value from 1. Equal values share the best place among them, and the next one skips the places they took. */
export function competitionRanks(values: readonly number[], ascending: boolean): number[] {
  const order = values.map((_, i) => i).sort((x, y) => (ascending ? compare(values[x]!, values[y]!) : compare(values[y]!, values[x]!)))
  const ranks = new Array<number>(values.length).fill(0)
  let current = 1
  for (const [i, at] of order.entries()) {
    if (i > 0 && compare(values[at]!, values[order[i - 1]!]!) !== 0) current = i + 1
    ranks[at] = current
  }
  return ranks
}

function requireAnyWeight(owner: string, weights: Record<string, number>): void {
  if (Object.values(weights).some((weight) => weight > 0)) return
  throw new ArgumentError(`${owner} must set at least one of ${Object.keys(weights).join(', ')} above zero: with all of them at zero every candidate scores 0, and the order comes from the IDs alone.`)
}

/** Best first, the later entry first of two alike, without what is below this share of the best. */
function finish(scored: Ranked[], relativeFloor: number): Ranked[] {
  // large weights can add up to infinity, and nothing would then reach the floor
  const ranked = scored.filter(({ score }) => Number.isFinite(score)).sort((a, b) => compare(b.score, a.score) || b.candidate.node.id - a.candidate.node.id)
  if (ranked.length === 0) return []
  const floor = ranked[0]!.score * Math.max(0, relativeFloor)
  let kept = ranked.length
  while (kept > 0 && !(ranked[kept - 1]!.score >= floor)) kept--
  return ranked.slice(0, kept)
}

const inverts = 'a negative weight would put the better candidates last.'

// ——— the rankings ———

export interface RankFusionOptions {
  /** Added to every rank. A small one favors what leads by one signal, a large one what is good by all. Above 0. Defaults to 60. */
  k?: number
  /** Weight of the rank in each channel that found the entry, so what several channels find gains more. Defaults to 1. */
  relevanceWeight?: number
  /** Weight of how well the entry is still remembered. Defaults to 1. */
  retrievabilityWeight?: number
  /** Weight of what is out of the ordinary. Defaults to 0, since it made recall worse where it was measured. */
  salienceWeight?: number
  /** Weight of fewer links from a match. Defaults to 1. */
  hopWeight?: number
  /** Weight of fewer links in all. Defaults to 0, since it made recall worse where links come from what was recalled together. */
  diagnosticityWeight?: number
  /** Leave out what scores below this share of the best, from 0 and below 1. The scores lie close together: with 40 candidates and `k` 60 nothing under 0.61 leaves any out. Defaults to 0. */
  relativeFloor?: number
}

/** The default: add up `weight / (k + rank)` over the signals. Ranks compare where the values of different signals don't. */
export function rankFusion(options: RankFusionOptions = {}): Ranking {
  onlyKnown('rankFusion', options, ['k', 'relevanceWeight', 'retrievabilityWeight', 'salienceWeight', 'hopWeight', 'diagnosticityWeight', 'relativeFloor'] satisfies (keyof RankFusionOptions)[])
  const { k = 60, relevanceWeight = 1, retrievabilityWeight = 1, salienceWeight = 0, hopWeight = 1, diagnosticityWeight = 0, relativeFloor = 0 } = options
  const weights = { relevanceWeight, retrievabilityWeight, salienceWeight, hopWeight, diagnosticityWeight }
  requireNumber(k, ranges.positive, 'rankFusion', 'k', 'at zero the first of a signal counts for far more than the rest, and below zero a later rank can score higher.')
  for (const [name, weight] of Object.entries(weights)) requireNumber(weight, ranges.nonNegative, 'rankFusion', name, inverts)
  requireNumber(relativeFloor, ranges.fromInclusive(0, 1), 'rankFusion', 'relativeFloor', 'from 1 up it would keep almost nothing.')
  requireAnyWeight('rankFusion', weights)

  return (candidates) => {
    const found = rankable(candidates)
    if (found.length === 0) return []
    // a signal without a weight isn't ranked
    const by = (weight: number, value: (c: Candidate) => number, ascending: boolean) => {
      const ranks = weight === 0 ? undefined : competitionRanks(found.map(value), ascending)
      return (i: number): number => (ranks ? weight / (k + ranks[i]!) : 0)
    }
    // Asked of all of them at once, or two scales would mix. What was reached over links has no rank of its own beside matches
    // that do. Only where nothing has one, as with candidates from elsewhere, does the relevance itself order them
    const anyRanks = found.some(({ ranks }) => ranks?.length)
    const byRelevance = anyRanks ? undefined : by(relevanceWeight, (c) => c.node.relevance, false)
    const relevance = (c: Candidate, i: number): number => {
      if (byRelevance) return byRelevance(i)
      let sum = 0
      for (const { rank } of c.ranks ?? []) sum += relevanceWeight / (k + rank)
      return sum
    }
    const retrievability = by(retrievabilityWeight, (c) => c.retrievability, false), salience = by(salienceWeight, (c) => salienceOf(c.node.signals), false)
    const hop = by(hopWeight, (c) => c.hop, true), degree = by(diagnosticityWeight, (c) => c.node.degree, true)
    return finish(found.map((candidate, i) => ({ candidate, score: relevance(candidate, i) + retrievability(i) + salience(i) + hop(i) + degree(i) })), relativeFloor)
  }
}

export interface MultiplicativeOptions {
  /** Factor for each link from a match, above 0 up to 1. Defaults to 0.5. */
  hopAttenuation?: number
  /** Leave out what scores below this share of the best, from 0 and below 1. Defaults to 0.02. */
  relativeFloor?: number
  /** How much salience adds, as `1 + salienceRankWeight * ln(salience)`. Defaults to 0. */
  salienceRankWeight?: number
}

/** Multiply relevance, retention and distance. What nothing was asked of counts as relevant. */
export function multiplicative(options: MultiplicativeOptions = {}): Ranking {
  onlyKnown('multiplicative', options, ['hopAttenuation', 'relativeFloor', 'salienceRankWeight'] satisfies (keyof MultiplicativeOptions)[])
  const { hopAttenuation = 0.5, relativeFloor = 0.02, salienceRankWeight = 0 } = options
  requireNumber(hopAttenuation, ranges.toInclusive(0, 1), 'multiplicative', 'hopAttenuation', 'zero would leave out all but the matches, and above 1 what is farther away would come first.')
  requireNumber(relativeFloor, ranges.fromInclusive(0, 1), 'multiplicative', 'relativeFloor', 'from 1 up it would keep almost nothing.')
  requireNumber(salienceRankWeight, ranges.nonNegative, 'multiplicative', 'salienceRankWeight', inverts)
  return (candidates) => finish(rankable(candidates).map((candidate) => {
    const { node, retrievability, hop } = candidate
    const boost = salienceRankWeight <= 0 ? 1 : 1 + salienceRankWeight * Math.log(salienceOf(node.signals))
    return { candidate, score: (matchedIn(node) === undefined ? 1 : node.relevance) * retrievability * boost * hopAttenuation ** hop }
  }), relativeFloor)
}

export interface CompositeRankingOptions {
  /** Added to every rank, as in `rankFusion`. Above 0. Defaults to 60. */
  k?: number
  /** Weight of the first ranking. Defaults to 1. */
  primaryWeight?: number
  /** Weight of the second one. Defaults to 1. */
  secondaryWeight?: number
  /** Leave out what scores below this share of the best, from 0 and below 1. The scores lie close together. Defaults to 0. */
  relativeFloor?: number
}

/** Combine two rankings by the ranks they give. What one of them leaves out comes after all that it ranked. */
export function compositeRanking([primary, secondary]: readonly [primary: Ranking, secondary: Ranking], options: CompositeRankingOptions = {}): Ranking {
  onlyKnown('compositeRanking', options, ['k', 'primaryWeight', 'secondaryWeight', 'relativeFloor'] satisfies (keyof CompositeRankingOptions)[])
  const { k = 60, primaryWeight = 1, secondaryWeight = 1, relativeFloor = 0 } = options, weights = { primaryWeight, secondaryWeight }
  for (const [name, ranking] of Object.entries({ primary, secondary })) if (typeof ranking !== 'function') throw new ArgumentError(`compositeRanking takes two rankings, and the ${name} one is missing.`)
  requireNumber(k, ranges.positive, 'compositeRanking', 'k', 'at zero the first of a ranking counts for far more than the rest, and below zero a later rank can score higher.')
  for (const [name, weight] of Object.entries(weights)) requireNumber(weight, ranges.nonNegative, 'compositeRanking', name, inverts)
  requireNumber(relativeFloor, ranges.fromInclusive(0, 1), 'compositeRanking', 'relativeFloor', 'from 1 up it would keep almost nothing.')
  requireAnyWeight('compositeRanking', weights)

  return (candidates, context) => {
    const found = rankable(candidates)
    if (found.length === 0) return []
    const rankOf = (ranking: Ranking) => {
      const ranked = ranking(found, context), positions = competitionRanks(ranked.map(({ score }) => score), false)
      const ranks = new Map(ranked.map(({ candidate }, i) => [candidate.node.id, positions[i]!]))
      return ({ node }: Candidate): number => ranks.get(node.id) ?? ranked.length + 1
    }
    const first = rankOf(primary), second = rankOf(secondary)
    return finish(found.map((candidate) => ({ candidate, score: primaryWeight / (k + first(candidate)) + secondaryWeight / (k + second(candidate)) })), relativeFloor)
  }
}
