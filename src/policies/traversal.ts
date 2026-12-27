// Traversal controls which ties to follow and in what order.

import type { MemoryEntry } from '../types.ts'
import { halved } from './forgetting.ts'
import { orderKinds } from './linking.ts'

export interface Traversal {
  /** Select tie kinds and per-kind and total limits for a traversal step. */
  reads(limit: number): { kinds?: string[]; without?: string[]; perKind: number; total: number }
  /** Compute traversal priority. Higher weights go first. A nonpositive result skips this tie. */
  weigh(tie: { from: number; to: number; kind: string; weight: number; age: number }): number
  /** Decide whether to visit a neighbor based on its entry and retention. Defaults to allowing all. */
  follows?(to: MemoryEntry, retrievability: number): boolean
}

export interface ByKindOptions {
  /** Multiplier for unnamed kinds. Defaults to 1. Use 0 to follow only named kinds. */
  others?: number
  /** Age at which the tie loses half its weight. Defaults to 100. */
  halfLife?: number
  /**
   * Use one combined limit across tie kinds. Defaults to false for `byKind` and `everything`, true for
   * `associations`.
   */
  together?: boolean
  /** Minimum destination retention from 0 to 1. Defaults to 0. Raising it can hide useful older entries. */
  remembered?: number
}

/** Multiply each tie's weight by its kind's weight and apply age decay. */
export function byKind(weights: Record<string, number> = {}, { others = 1, halfLife = 100, together = false, remembered = 0 }: ByKindOptions = {}): Traversal {
  if (!(remembered >= 0 && remembered <= 1)) throw new RangeError('how well an entry has to be remembered lies between 0 and 1')
  const named = Object.entries(weights), [followed, left] = [true, false].map((is) => named.filter(([, weight]) => weight > 0 === is).map(([kind]) => kind)) as [string[], string[]]
  return {
    reads: (limit) => ({ ...(others > 0 ? { without: left } : { kinds: followed }), perKind: limit, total: together ? limit : limit * 8 }),
    weigh: ({ kind, weight, age }) => (weights[kind] ?? others) * halved(weight, age, halfLife),
    ...(remembered > 0 ? { follows: (_: MemoryEntry, retrievability: number) => retrievability >= remembered } : {}),
  }
}

const not = (...kinds: string[]) => Object.fromEntries(kinds.map((kind) => [kind, 0]))

/** Default traversal for ordinary recall. Skip writing order, which connects almost every entry. */
export const associations = (options: ByKindOptions = {}): Traversal => byKind(not(...orderKinds), { together: true, ...options })

/** Default traversal for wander. Follow all kinds except similarity, which tends to revisit the same matches. */
export const everything = (options: ByKindOptions = {}): Traversal => byKind(not('resembles'), options)
