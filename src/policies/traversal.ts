// Which ties a reading follows from what it found, and which of them first.

import type { MemoryEntry } from '../types.ts'
import { halved } from './forgetting.ts'
import { orderKinds } from './linking.ts'

export interface Traversal {
  /** What to read of the ties at one step: these kinds alone, or all but some; how many of each kind, and in all. `limit` is how many entries are wanted. */
  reads(limit: number): { kinds?: string[]; without?: string[]; perKind: number; total: number }
  /** What a tie weighs: the heaviest is followed first, and one of 0 not at all. `age` is how far the memory has moved on since it was made. */
  weigh(tie: { from: number; to: number; kind: string; weight: number; age: number }): number
  /** Whether to go on to the entry a tie leads to, by all that is known of it and by how well it is still remembered, 0 to 1. To every one when left out. */
  follows?(to: MemoryEntry, retrievability: number): boolean
}

export interface ByKindOptions {
  /** What a kind weighs that is not named: 1 when left out. With 0 the named ones alone are followed. */
  others?: number
  /** After how long a tie that was not made again weighs half. */
  halfLife?: number
  /** Takes the strongest ties of all kinds together, and not so many of each kind. Then the many kinds of one sort can crowd out another. */
  together?: boolean
  /** Goes to no entry that is remembered less well than this, 0 to 1. So what was buried is not brought back by the entry beside it, and some of what is wanted is missed as well: to each when left out. */
  remembered?: number
}

/** Follows each kind of tie by a weight of its own. */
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

/** What a reading without a lens follows: all but the order of writing, which nearly every entry has. */
export const associations = (options: ByKindOptions = {}): Traversal => byKind(not(...orderKinds), { together: true, ...options })

/** What `wander` follows: every tie there is, but for likeness. What is alike is found by looking for it, and leads round in a ring. */
export const everything = (options: ByKindOptions = {}): Traversal => byKind(not('resembles'), options)
