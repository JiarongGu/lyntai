// A lens groups policies for one way of reading the same entries.

import type { DerivedAs } from '../types.ts'
import type { Channel } from './channels.ts'
import { usualRanking, type FusionOptions, type Ranking } from './ranking.ts'
import { everything, type Traversal } from './traversal.ts'

/**
 * Override selected reading policies by name. Omitted settings inherit the memory defaults. A lens can only
 * reduce learning.
 */
export interface Lens {
  channels?: (channel: Channel) => boolean
  ranking?: Ranking
  traversal?: Traversal
  /** How to display derived matches. Defaults to `'itself'`. */
  derived?: DerivedAs
  /** How far recall follows ties. Defaults to `sizes.hops` (2). */
  recallHops?: number
  /** Maximum normal expansion distance. Defaults to `sizes.hops` (2). */
  expandHops?: number
  learns?: Partial<Learning>
}

/** Control which reads refresh entries and strengthen connections. */
export interface Learning {
  /** Refresh eligible recall results. Defaults to true. */
  recall: boolean
  /** Refresh the target of a chosen expansion. Defaults to true. */
  expand: boolean
  /** Maximum results to refresh per recall. Defaults to `Infinity`. */
  most: number
  /** Link this many leading results to each other. Defaults to 5. */
  together: number
  /** Weight added each time a pair is returned together. Defaults to 1. */
  weight: number
  /** Strengthen an existing tie when the reader follows it via `expand` or `walk.choose`. Defaults to false. */
  walked: boolean
}

/**
 * Search without learning or normal tie traversal. Rank by match and substitute originals for derived results.
 * Try another query to search further. Pass fusion options to change the ranking, for example
 * `{ relevance: { words: 2 } }` to count words twice as much as meaning.
 */
export const lookup = (options?: FusionOptions): Lens => ({
  channels: ({ name }) => name !== 'subjects', ranking: usualRanking({ fresh: 0, near: 0, ...options }), derived: 'sources', recallHops: 0, expandHops: 0, learns: { recall: false, expand: false },
})

/**
 * Start from a few matches. Use `walk` or `expand` to follow ties including writing order. Only chosen opens can
 * refresh entries.
 */
export const wander = (): Lens => ({ channels: ({ name }) => name !== 'subjects', traversal: everything(), recallHops: 0, learns: { recall: false, expand: true } })
