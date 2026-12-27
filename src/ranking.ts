// Reciprocal rank fusion: each signal votes by the place it gives a candidate, never by its raw number, so no signal can
// drown another because of the scale it happens to have.

import type { Ranking, RankingOptions } from './types.ts'

/** How much a place counts more than the next: hardly, so that what several signals agree on comes before what one of them alone puts first. */
const flat = 60
/**
 * The same between what the words and what the meaning find, where the first of either is to stay in front. With 60, what both had somewhere in the middle came
 * before it. Measured with two models over 2,001 questions in English and 230 in Chinese; the README has the numbers.
 */
const steep = 5

/** The names for how much words and meaning count. Whoever says one of them wants the rule. */
const rules: Record<string, RankingOptions> = {
  even: { words: 1, meaning: 1, by: 'rule' },
  words: { words: 2, meaning: 1, by: 'rule' },
  meaning: { words: 1, meaning: 2, by: 'rule' },
  model: { by: 'model' },
}

/** What was said of the ranking, by the memory and then by a recall, whose word goes before; all in numbers, and refused where it makes no sense. */
export function rankingOf(...said: (Ranking | undefined)[]): RankingOptions {
  const all: RankingOptions = {}
  for (const one of said) {
    const options = typeof one === 'function' ? { by: one } : typeof one === 'string' ? rules[one] : one ?? {}
    if (!options) throw new RangeError(`there is no ranking '${one}'`)
    Object.assign(all, Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined)))
  }
  const { by = 'rule', wanderFrom = 'best', verdict = 'first' } = all
  for (const name of ['words', 'meaning', 'fresh', 'near', 'k'] as const) if (all[name] !== undefined) measured(`ranking.${name}`, all[name])
  for (const name of ['nearest', 'shown', 'passageLength'] as const) {
    if (all[name] !== undefined && !(Number.isInteger(all[name]) && all[name] > 0)) throw new RangeError(`ranking.${name} is ${all[name]}, which is not how many`)
  }
  if (typeof by !== 'function' && by !== 'rule' && by !== 'model') throw new RangeError(`ranking.by is '${by}', which is neither 'rule' nor 'model' nor a function`)
  if (wanderFrom !== 'best' && wanderFrom !== 'fresh') throw new RangeError(`ranking.wanderFrom is '${wanderFrom}', which is neither 'best' nor 'fresh'`)
  if (verdict !== 'first' && verdict !== 'vote' && verdict !== 'only') throw new RangeError(`ranking.verdict is '${verdict}', which is neither 'first' nor 'vote' nor 'only'`)
  return all
}

/** A number the application gave, which has to be one to be of any use. */
export function measured(name: string, value: number, most = Number.MAX_VALUE): number {
  if (!(value >= 0 && value <= most)) throw new RangeError(`${name} gave ${value}, which is no number from 0 up`)
  return value
}

/** What each signal counts for. */
export interface Votes {
  words: number
  meaning: number
  fresh: number
  near: number
  /** Whoever else is asked, where that is a vote. */
  verdict: number
  k: number
}
/** One each, unless the application says otherwise. `several` is whether anything but its words says of an entry how well it answers. */
export const votesOf = ({ words = 1, meaning = 1, fresh = 1, near = 1, k }: RankingOptions, several: boolean): Votes => ({ words, meaning, fresh, near, verdict: 1, k: k ?? (several ? steep : flat) })

export interface Place {
  by: 'words' | 'meaning' | 'ties' | 'verdict'
  at: number
}

export interface Candidate {
  id: number
  relevance: number
  retrievability: number
  hop: number
  /** Its place in each channel that matched it; none when a tie brought it. */
  places: Place[]
}

/** Best first. `ages` is whether being fresh, and being close to what matched, count too; `weight` multiplies what all of it comes to. */
export function rank<T extends Candidate>(candidates: T[], ages: boolean, votes: Votes, weight: (candidate: T) => number): T[] {
  const matched = candidates.some((c) => c.places.length > 0)
  const relevance = placesOf(candidates.map((c) => -c.relevance))
  const fresh = placesOf(candidates.map((c) => -c.retrievability))
  const near = placesOf(candidates.map((c) => c.hop))
  const vote = (place: number) => 1 / (flat + place)
  // however steep, the first place by words counts what the first place of any signal does
  const scale = (votes.k + 1) / (flat + 1)
  const found = ({ by, at }: Place) => (by === 'ties' ? vote(at) : (votes[by] * scale) / (votes.k + at))
  return candidates
    .map((candidate, i) => {
      const matches = matched ? candidate.places.reduce((sum, place) => sum + found(place), 0) : vote(relevance[i]!)
      return { candidate, score: (ages ? matches + votes.fresh * vote(fresh[i]!) + votes.near * vote(near[i]!) : matches) * weight(candidate) }
    })
    .sort((a, b) => b.score - a.score || b.candidate.id - a.candidate.id)
    .map((scored) => scored.candidate)
}

/**
 * How many of `most` places go to authoritative entries: all they need, but never the half that others found can fill, nor the
 * only one when none of them was found itself.
 */
export const placesReserved = (authoritative: number, others: number, most: number, found = true): number =>
  Math.min(authoritative, most - Math.min(others, Math.max(Math.floor(most / 2), found ? 0 : 1)))

/** Reads further for as long as entries that are not `wanted` fill the places of those that are, until there are `enough` of these: as many as were read at first when left out. */
export function widened<T>(window: number, read: (few: number) => T[], wanted: (one: T) => boolean, enough = window): T[] {
  for (let few = window; ; few *= 4) {
    const found = read(few)
    if (found.length < few || found.filter(wanted).length >= enough) return found
  }
}

/** The place of each value, the lowest first. Equal values share a place, and the ones it would have filled stay empty. */
export function placesOf(values: number[]): number[] {
  const first = new Map<number, number>()
  for (const [i, value] of [...values].sort((a, b) => a - b).entries()) if (!first.has(value)) first.set(value, i + 1)
  return values.map((value) => first.get(value)!)
}
