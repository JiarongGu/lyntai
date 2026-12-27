// Rank candidates from all active channels.

import type { MemoryEntry } from '../types.ts'

/** A candidate available to a ranking before verification and page limits. */
export interface Candidate {
  entry: MemoryEntry
  /** One-based rank in each channel that ordered this entry. Ties and subjects alone give no channel rank. */
  places: Record<string, number>
  /** Raw values per channel. Semantic similarity uses 0 to 1. Custom channels can use other scales. */
  measures: Record<string, number>
  /** Match signal assigned when the candidate entered the pool. */
  relevance: number
  /** Retention from 0 to 1. */
  retrievability: number
  /** Distance from an initial match, in ties. */
  hop: number
  salience: number
  /** Number of ties. */
  degree: number
  /** Direct source IDs for a derived entry. */
  madeOf: number[]
}

/**
 * Return the candidate objects in the desired order. You can drop weak matches. Authoritative entries have
 * separate slots and can still appear.
 */
export type Ranking = (found: Candidate[], asked: { limit: number }) => Candidate[]

export interface FusionOptions {
  /** Rank offset. Larger values favor agreement between signals. Defaults to 60. */
  k?: number
  /** Weight for each channel rank. Defaults to 1. Use 0 to disable. */
  relevance?: number
  /** Retention weight. Defaults to 1. */
  fresh?: number
  /** Weight for fewer hops. Defaults to 1. */
  near?: number
  /** Novelty weight. Defaults to 0 because enabling it hurt measured retrieval. */
  salience?: number
  /** Weight for fewer ties. Defaults to 0 because it hurt measured retrieval. */
  few?: number
  /**
   * Drop scores below this fraction of the best, from 0 up to but excluding 1. Defaults to 0. With 40 distinct
   * single-channel places and k = 60, a floor below 0.61 drops none.
   */
  floor?: number
}

/** Combine signals by reciprocal rank. Each votes by position so different raw scales can be combined. */
export function fusion({ k = 60, relevance = 1, fresh = 1, near = 1, salience = 0, few = 0, floor = 0 }: FusionOptions = {}): Ranking {
  if ([relevance, fresh, near, salience, few].some((weight) => !(weight >= 0)) || !(k > 0)) throw new RangeError('what a signal counts for is a number from 0 up, and k is above 0')
  isShare(floor)
  return (found) => {
    const by = (weight: number, value: (c: Candidate) => number) => {
      const places = weight > 0 ? placesOf(found.map(value)) : undefined
      return (i: number) => (places ? weight / (k + places[i]!) : 0)
    }
    const matched = found.some((c) => Object.keys(c.places).length > 0)
    const [match, freshness, nearness, unusual, unconnected] = [by(matched ? 0 : relevance, (c) => -c.relevance), by(fresh, (c) => -c.retrievability), by(near, (c) => c.hop), by(salience, (c) => -c.salience), by(few, (c) => c.degree)]
    const votes = (c: Candidate) => Object.values(c.places).reduce((sum, place) => sum + relevance / (k + place), 0)
    return inOrder(found, (c, i) => votes(c) + match(i) + freshness(i) + nearness(i) + unusual(i) + unconnected(i), floor)
  }
}

/** Multiply match quality, retention and distance factors. Defaults to `hop: 0.5`, `salience: 0`, `floor: 0.02`. */
export function product({ hop = 0.5, salience = 0, floor = 0.02 } = {}): Ranking {
  isShare(floor)
  return (found) => inOrder(found, (c) => c.relevance * c.retrievability * (1 + salience * Math.log(Math.max(c.salience, 1))) * hop ** c.hop, floor)
}

/**
 * Combine two rankings by position. Missing candidates rank last. Defaults to `k: 60`, `weights: [1, 1]`, `floor:
 * 0`.
 */
export const blend = (one: Ranking, other: Ranking, { k = 60, weights = [1, 1] as [number, number], floor = 0 } = {}): Ranking => (found, asked) => {
  const scores = [one, other].map((ranking, i) => {
    const order = ranking(found, asked), places = new Map(order.map((c, at) => [c, at + 1]))
    return (c: Candidate) => weights[i]! / (k + (places.get(c) ?? order.length + 1))
  })
  return inOrder(found, (c) => scores[0]!(c) + scores[1]!(c), floor)
}

/** Move a directly matched derived entry ahead of its sources when both occur in the ranking. */
export const derivedFirst = (ranking: Ranking): Ranking => (found, asked) => {
  const ranked = ranking(found, asked), before = new Map<number, Candidate[]>()
  for (const c of ranked) if (Object.keys(c.places).length > 0) for (const id of c.madeOf) before.set(id, [...(before.get(id) ?? []), c])
  return before.size === 0 ? ranked : [...new Set(ranked.flatMap((c) => [...(before.get(c.entry.id) ?? []), c]))]
}

/** Default ranking for ordinary recall. Wraps `fusion(options)` in `derivedFirst`. */
export const usualRanking = (options?: FusionOptions): Ranking => derivedFirst(fusion(options))

/** By a score, the highest first; of two alike the one written later. What comes to less than `floor` of the best is left out. */
function inOrder(found: Candidate[], score: (c: Candidate, i: number) => number, floor: number): Candidate[] {
  const scored = found.map((c, i) => ({ c, score: score(c, i) })), least = floor * scored.reduce((most, s) => Math.max(most, s.score), 0)
  return scored.filter((s) => s.score >= least).sort((a, b) => b.score - a.score || b.c.entry.id - a.c.entry.id).map(({ c }) => c)
}

function isShare(floor: number): void {
  if (!(floor >= 0 && floor < 1)) throw new RangeError('floor is a share of the best: from 0, and below 1')
}

/** The place of each value, the lowest first. Equal values share a place, and the ones it would have filled stay empty. */
export function placesOf(values: number[]): number[] {
  const first = new Map<number, number>()
  for (const [i, value] of [...values].sort((a, b) => a - b).entries()) if (!first.has(value)) first.set(value, i + 1)
  return values.map((value) => first.get(value)!)
}
