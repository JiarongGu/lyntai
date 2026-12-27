// What makes one order of all that a recall found.

import type { MemoryEntry } from '../types.ts'

export interface Candidate {
  entry: MemoryEntry
  /** Its place in each channel that has an opinion of it, 1 the best; none where a tie or a subject brought it. */
  places: Record<string, number>
  /** What each of these channels made of it in a measure of its own, 0 to 1: of `meaning`, how near it is. */
  measures: Record<string, number>
  /** 0 to 1, by the best of these channels in its own measure. */
  relevance: number
  /** 0 to 1: how well it is still remembered. */
  retrievability: number
  /** How many ties away it was found. */
  hop: number
  salience: number
  /** How many ties it has. */
  degree: number
  /** What a derived entry was made of. */
  madeOf: number[]
}

/** Puts what was found in order, the best first. It may drop what it holds too weak. What is authoritative has its places all the same. */
export type Ranking = (found: Candidate[], asked: { limit: number }) => Candidate[]

export interface FusionOptions {
  /** How much a place counts beside the next. The larger, the more what several signals agree on comes before what one of them alone puts first. */
  k?: number
  /** What each signal counts for: that a channel found it, once for every one that did; how fresh it is; how near by its ties. 0 has no say. */
  relevance?: number
  fresh?: number
  near?: number
  /** How unusual it was when it was written, and how few ties it has. 0 when left out: both made it worse where it was measured. */
  salience?: number
  few?: number
  /** Drops what comes to less than this share of the best, 0 to 1. Places lie close together, so of forty nothing is dropped by less than 0.61: none is when left out. */
  floor?: number
}

/**
 * Reciprocal rank fusion: each signal votes by the place it gives a candidate, never by its raw number, so none can drown another because of the scale it
 * happens to have.
 */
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

/** Multiplies the signals in place of having them vote, and drops what comes to less than `floor` of the best. A strong match counts for more so, and a weak one is gone. */
export function product({ hop = 0.5, salience = 0, floor = 0.02 } = {}): Ranking {
  isShare(floor)
  return (found) => inOrder(found, (c) => c.relevance * c.retrievability * (1 + salience * Math.log(Math.max(c.salience, 1))) * hop ** c.hop, floor)
}

/** Two rankings as one, by the place each gives a candidate. One that either drops comes last there; and one below `floor`, a share of the best, is dropped by both. */
export const blend = (one: Ranking, other: Ranking, { k = 60, weights = [1, 1] as [number, number], floor = 0 } = {}): Ranking => (found, asked) => {
  const scores = [one, other].map((ranking, i) => {
    const order = ranking(found, asked), places = new Map(order.map((c, at) => [c, at + 1]))
    return (c: Candidate) => weights[i]! / (k + (places.get(c) ?? order.length + 1))
  })
  return inOrder(found, (c) => scores[0]!(c) + scores[1]!(c), floor)
}

/** Puts what was derived from others before the first of these, where it was found itself. Read so, what dreams made of a memory answered best. */
export const derivedFirst = (ranking: Ranking): Ranking => (found, asked) => {
  const ranked = ranking(found, asked), before = new Map<number, Candidate[]>()
  for (const c of ranked) if (Object.keys(c.places).length > 0) for (const id of c.madeOf) before.set(id, [...(before.get(id) ?? []), c])
  return before.size === 0 ? ranked : [...new Set(ranked.flatMap((c) => [...(before.get(c.entry.id) ?? []), c]))]
}

/** What a memory ranks by when it is told nothing else. */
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
