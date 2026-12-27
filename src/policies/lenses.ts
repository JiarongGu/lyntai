// One memory, read in several ways. A lens says which channels a reading uses, how it ranks, which ties it follows and how far, and what it leaves behind.

import type { DerivedAs } from '../types.ts'
import type { Channel } from './channels.ts'
import { fusion, derivedFirst, type Ranking } from './ranking.ts'
import { everything, type Traversal } from './traversal.ts'

/** What it leaves out is as the memory itself has it. */
export interface Lens {
  channels?: (channel: Channel) => boolean
  ranking?: Ranking
  traversal?: Traversal
  /** What a recall tells where it finds something that was derived. The entry `itself` when left out. */
  derived?: DerivedAs
  /** How many ties away a recall itself goes, and an expansion may go. */
  recallHops?: number
  expandHops?: number
  learns?: Partial<Learning>
}

/** What reading does to the memory. */
export interface Learning {
  /** Whether what a recall returns, and what an expansion opens, is remembered better for having been used. */
  recall: boolean
  expand: boolean
  /** How many of what a recall returned are, the first ones: what comes last is hardly more than a guess. */
  most: number
  /** How many of what a recall returned are tied to one another for having been found together. */
  together: number
  /** What such a tie weighs, and how much heavier it is each time. */
  weight: number
  /** Whether opening an entry that you chose makes the tie weigh more that led there: of a walk what you `choose`, else what you say in `via`. */
  walked: boolean
}

/**
 * The library: what matches, as much of it as you ask for, in the order of the match. Nothing else comes with it, and nothing changes by it. Find nothing, and try another word. It hands out
 * the words themselves: what a dream wrote says where they are, and is told only where they are gone.
 */
export const lookup = (): Lens => ({
  channels: ({ name }) => name !== 'subjects', ranking: derivedFirst(fusion({ fresh: 0, near: 0 })), derived: 'sources', recallHops: 0, expandHops: 0, learns: { recall: false, expand: false },
})

/**
 * For what nobody thought of looking for: it comes upon a few things, and goes on from there by whatever ties them to others. The order of writing is one of these ties, and what
 * a dream saw in two entries another. Each comes as a line, with the way that led to it, to be opened by whoever finds it interesting. It need not lead anywhere, and where it strays that
 * is no fault.
 */
export const wander = (): Lens => ({ channels: ({ name }) => name !== 'subjects', traversal: everything(), recallHops: 0, learns: { recall: false, expand: true } })
