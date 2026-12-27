// Reciprocal rank fusion: each signal votes by the place it gives a candidate, never by its raw number, so no signal can
// drown another because of the scale it happens to have.

/** How much a place counts more than the next: hardly, so that what several signals agree on comes before what one of them alone puts first. */
const flat = 60
/**
 * The same between what the words and what the meaning find, where the first of either is to stay in front. With 60, what both had somewhere in the middle came
 * before it. Measured with two models over 2,001 questions in English and 230 in Chinese; the README has the numbers.
 */
const steep = 5

/** What each signal counts for. */
export interface Votes {
  words: number
  meaning: number
  fresh: number
  near: number
  k: number
}
/** One each, unless the application says otherwise. `both` is whether an entry can be found by meaning as well as by its words. */
export const votesOf = ({ words = 1, meaning = 1, fresh = 1, near = 1, k }: Partial<Votes>, both: boolean): Votes => ({ words, meaning, fresh, near, k: k ?? (both ? steep : flat) })

export interface Place {
  by: 'words' | 'meaning' | 'ties'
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

/** The place of each value, the lowest first. Equal values share a place, and the ones it would have filled stay empty. */
export function placesOf(values: number[]): number[] {
  const first = new Map<number, number>()
  for (const [i, value] of [...values].sort((a, b) => a - b).entries()) if (!first.has(value)) first.set(value, i + 1)
  return values.map((value) => first.get(value)!)
}
