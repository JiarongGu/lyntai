// How far a walk goes from what it started with. The first page is judged by whether it answers, and what comes after it by how
// much of it is new, so a walk isn't charged for leaving the question.

import { ArgumentError, ArgumentRangeError } from '../../src/core/errors.ts'

/** Entries are positions in the space that the walk is measured in. */
export interface Walk {
  /** The same in every run, so that two runs can be compared by it. */
  question: string
  firstPage: readonly number[]
  /** What each later step brought. */
  steps: readonly (readonly number[])[]
  /** How many entries came over links of each kind. */
  along?: Readonly<Record<string, number>>
}

export interface WalkReading {
  question: string
  /** Absent if nothing answers the question. */
  firstPageHit?: boolean
  /** Entries beyond the first page. What is said of them below is absent if there are none. */
  reached: number
  meanCosine?: number
  /** Mean of all entries, which is what one taken at random would have. */
  storeCosine: number
  /** Share of them that a search by likeness alone finds too. */
  nearOverlap?: number
  /** Sources met for the first time, by step. A walk that fills up in fewer steps has more, so nothing is judged by it. */
  groundPerStep: number
  groundPerEntry?: number
  hubShare?: number
  /** The first page and each step. */
  path?: readonly (readonly number[])[]
  along?: Readonly<Record<string, number>>
}

/** How much nearer to the question the walk stayed than an entry taken at random. */
export const cosineLift = ({ meanCosine, storeCosine }: WalkReading): number | undefined => (meanCosine === undefined ? undefined : meanCosine - storeCosine)

export interface WalkSpace {
  /** For how many others an entry is among the nearest. */
  occurrences: readonly number[]
  /** Entries that are near to unusually many. Told by the vectors and not by the links, which are what may be under test. */
  hubs: ReadonlySet<number>
  measure(walk: Walk, question: ArrayLike<number>, answers: ReadonlySet<number> | undefined, nearest: number): WalkReading
}

/** `ground` names the source of each entry. */
export function walkSpace(vectors: readonly ArrayLike<number>[], ground: readonly string[], { hubNeighbours = 10, hubFraction = 0.1 } = {}): WalkSpace {
  if (vectors.length !== ground.length) throw new ArgumentError(`${vectors.length} vector(s) for ${ground.length} entries`)
  if (hubNeighbours < 1) throw new ArgumentRangeError(`hubNeighbours must be at least 1 (was ${hubNeighbours})`)
  if (!(hubFraction > 0 && hubFraction <= 1)) throw new ArgumentRangeError(`hubFraction must be above 0 and at most 1 (was ${hubFraction})`)
  if (new Set(vectors.map((vector) => vector.length)).size > 1) throw new ArgumentError('The vectors differ in length, so they are not of one model')
  const units = vectors.map(unit), occurrences = units.map(() => 0)
  for (const [i, one] of units.entries()) for (const near of nearestOf(units.map((other) => dot(one, other)), hubNeighbours, i)) occurrences[near]!++
  // more than the mean as well: a space without hubs has none, however its ties are broken
  const hubs = new Set([...occurrences.keys()].filter((i) => occurrences[i]! > hubNeighbours).sort((a, b) => occurrences[b]! - occurrences[a]! || a - b).slice(0, Math.ceil(hubFraction * units.length)))

  return {
    occurrences, hubs,
    measure({ question, firstPage, steps, along }, vector, answers, nearest) {
      if (nearest < 1) throw new ArgumentRangeError(`nearest must be at least 1 (was ${nearest})`)
      const asked = unit(vector), cosines = units.map((one) => dot(asked, one)), known = new Set(firstPage.map((i) => ground[i]!))
      const reached = [...new Set(steps.flat())].filter((i) => !firstPage.includes(i)), fresh = new Set(reached.map((i) => ground[i]!).filter((source) => !known.has(source))).size
      const near = new Set(nearestOf(cosines, nearest)), mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
      return {
        question, reached: reached.length, storeCosine: cosines.length === 0 ? 0 : mean(cosines), groundPerStep: steps.length === 0 ? 0 : fresh / steps.length, path: [firstPage, ...steps],
        ...(answers && answers.size > 0 && { firstPageHit: firstPage.some((i) => answers.has(i)) }), ...(along && { along }),
        ...(reached.length > 0 && { meanCosine: mean(reached.map((i) => cosines[i]!)), nearOverlap: mean(reached.map((i) => Number(near.has(i)))), groundPerEntry: fresh / reached.length, hubShare: mean(reached.map((i) => Number(hubs.has(i)))) }),
      }
    },
  }
}

const nearestOf = (cosines: readonly number[], count: number, but?: number): number[] => [...cosines.keys()].filter((i) => i !== but).sort((a, b) => cosines[b]! - cosines[a]! || a - b).slice(0, count)

function unit(vector: ArrayLike<number>): Float32Array {
  const values = Float32Array.from(vector), norm = Math.sqrt(values.reduce((sum, value) => sum + value * value, 0))
  return norm > 0 ? values.map((value) => value / norm) : values
}

function dot(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) throw new ArgumentError(`A vector of ${a.length} against one of ${b.length}`)
  return a.reduce((sum, value, i) => sum + Math.fround(value * b[i]!), 0)
}
