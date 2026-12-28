// The two ways of reading that every engine has.

import { linkKinds } from './contracts.ts'
import type { Lens, SeedSource } from './contracts.ts'
import { rankFusion } from './ranking.ts'
import { kindWeighted } from './traversal.ts'

const byWordsOrMeaning = ({ kind }: SeedSource): boolean => kind === 'lexical' || kind === 'semantic'

/** `'lookup'`: what matches best, by the ranks in the channels alone. It follows no links and learns nothing. */
export const lookupLens: Lens = {
  seeds: byWordsOrMeaning,
  // neither how faded an entry is nor how far away moves the page
  ranking: rankFusion({ retrievabilityWeight: 0, hopWeight: 0 }),
  recallHops: 0,
  expandHops: 0,
  learning: { recall: false, expand: false, together: 0, weight: 1, walked: false },
}

/** `'wander'`: a recall finds where to start, and `expand` goes on from there over all links but those by similarity. */
export const wanderLens: Lens = {
  seeds: byWordsOrMeaning,
  traversal: kindWeighted({ [linkKinds.resembles]: 0 }),
  recallHops: 0,
  learning: { recall: false, expand: true, together: 0, weight: 1, walked: false },
}
