import type { RoutingOptions } from '../providers.ts'
import { ArgumentRangeError } from '../errors.ts'
import type { Embedder, Log } from '../models.ts'
import { onlyKnown, ranges, requireCount, requireNumber } from '../options.ts'
import type { AgeComposition, Aging, Annotate, Forgetting, Lens, Linking, Ranking, Retention, RetentionComposition, Salience, SalienceComposition, SeedSource, Traversal, Verify } from '../policies/contracts.ts'
import type { VectorStore } from '../stores.ts'

/** Numbers and switches of a graph engine. */
export interface GraphOptions {
  /** Add immediate predecessor headlines, replacement times and reasons to graph reads. */
  includePredecessors?: boolean
  /** Use only this provider for writes, queries and reindexing. A blank or absent ID allows fallback in order. */
  vectorProviderId?: string
  /** How far a recall follows links, and the most an expansion can. Defaults to 2. 0 turns it off. */
  hops?: number
  /** Characters an expansion returns unless it says otherwise. Unlimited by default. 0 keeps the opened entry alone. */
  expandCharBudget?: number
  /** Retention from 0 to 1 below which `prune` deletes and `count` calls an entry buried. Defaults to 0.05. */
  minRetrievability?: number
  /** Longest headline made of the content. Defaults to 120 characters. */
  headlineChars?: number
  /** Longest content that is taken. Unlimited by default. */
  maxContentChars?: number
  /** Link this many leading results of a recall to one another. Defaults to 5, at most 100. 0 turns it off. */
  coRecallCap?: number
  /** Most places of a page that go to authoritative entries. Defaults to the whole page. */
  authoritativeReserve?: number
  /** Recent entries an annotator is shown. Defaults to 8. */
  annotationContext?: number
  /** Known subjects an annotator is shown. Defaults to 24. */
  annotationKnownSubjects?: number
  /** Don't annotate an entry whose embedding failed, so that both can be made up for by writing it again. Defaults to false. */
  skipAnnotationWithoutVector?: boolean
  /** Candidates a channel is asked for, for each place of the page. Defaults to 4. */
  candidateMultiplier?: number
  /** Most candidates a channel is asked for when ended entries take up the places. Defaults to 1,000. 0 turns widening off. */
  widenedCandidateLimit?: number
  /** Results of a recall that names no limit. Defaults to 10. */
  defaultLimit?: number
  /** Nearest entries a write is compared with. Defaults to 5. 0 turns embedding of writes off. */
  similarityK?: number
  /** Similarity from which `findUpdates` names an entry. Defaults to 0.6. */
  minSimilarity?: number
  /** Similarity from which an entry counts as similar for salience. Defaults to 0.6. */
  similarCountFloor?: number
  /** Age at which a link has half its weight. Defaults to 100. 0 or less turns it off. */
  edgeHalfLife?: number
  /** Retention from 0 to 1 below which an expansion leaves a neighbor out. Defaults to 0. */
  expansionRetrievabilityFloor?: number
  /** Note every use, to fit a retention curve. Defaults to true. */
  logReviews?: boolean
  /** What a use does to an entry. Both by default. Growth needs the reset, for a store writes both in one step. */
  reinforcement?: { ageReset: boolean; stabilityGrowth: boolean }
  /** Which reads count as a use. Both by default. */
  reinforceOn?: { recall: boolean; expand: boolean }
  /** Most entries one recall refreshes. Unlimited by default. */
  recallReinforceCap?: number
  /** Return only what the judge says answers, and authoritative entries. Defaults to false. */
  verificationFilters?: boolean
  /** `partition` puts what answers first, `fuse` lets the verdict count as much as the ranking. Defaults to `'partition'`. */
  verdictCombination?: 'partition' | 'fuse'
  /** Candidates the judge is shown. Defaults to 4 for each place of the page. */
  verificationDepth?: number
  /** Uses that are kept noted. Defaults to 10,000. */
  reviewLogCap?: number
  /** Texts per embedding call of `reindex` and `import`. Defaults to 32. */
  reindexBatchSize?: number
  /** Milliseconds for which a receipt answers a repeated call. Defaults to 30 days. */
  receiptRetention?: number
}

/** The parts of a graph engine. What is left out is the package's default. */
export interface GraphParts {
  /** Defaults to `dsr()`. */
  forgetting?: Forgetting
  /** What makes an entry last longer beside its use. None by default. */
  retention?: readonly Retention[]
  retentionComposition?: RetentionComposition
  /** Defaults to `burstDampened()`. At most one that accumulates. */
  aging?: readonly Aging[]
  ageComposition?: AgeComposition
  /** Defaults to `structuralSalience()`. */
  salience?: readonly Salience[]
  salienceComposition?: SalienceComposition
  /** Defaults to `rankFusion()`. */
  ranking?: Ranking
  /** Rankings that a query or a lens can name. */
  rankings?: Readonly<Record<string, Ranking>>
  annotate?: Annotate
  verify?: Verify
  /** Defaults to `lexicalSeeds()` and `subjectSeeds()`. */
  seeds?: readonly SeedSource[]
  /** Defaults to `defaultTraversal()`. */
  traversal?: Traversal
  /** Defaults to `defaultLinking()`. An empty array links nothing by itself. */
  linking?: readonly Linking[]
  /** Lenses beside `lookup` and `wander`, or in their place. */
  lenses?: Readonly<Record<string, Lens>>
  /** With `vectors`, compares every write with what is there. Add `semanticSeeds` to `seeds` to search by meaning. */
  embedder?: Embedder | readonly Embedder[]
  routing?: RoutingOptions
  vectors?: VectorStore
  now?: () => Date
  log?: Log
}

type Unset = 'expandCharBudget' | 'maxContentChars' | 'authoritativeReserve' | 'recallReinforceCap' | 'verificationDepth' | 'vectorProviderId'
export type ResolvedOptions = Required<Omit<GraphOptions, Unset>> & Pick<GraphOptions, Unset>

const optionNames: Record<keyof GraphOptions, true> = {
  includePredecessors: true,
  vectorProviderId: true,
  hops: true, expandCharBudget: true, minRetrievability: true, headlineChars: true, maxContentChars: true, coRecallCap: true, authoritativeReserve: true, annotationContext: true, annotationKnownSubjects: true,
  skipAnnotationWithoutVector: true, candidateMultiplier: true, widenedCandidateLimit: true, defaultLimit: true, similarityK: true, minSimilarity: true, similarCountFloor: true, edgeHalfLife: true, expansionRetrievabilityFloor: true,
  logReviews: true, reinforcement: true, reinforceOn: true, recallReinforceCap: true, verificationFilters: true, verdictCombination: true, verificationDepth: true, reviewLogCap: true, reindexBatchSize: true, receiptRetention: true,
}
const partNames: Record<keyof GraphParts, true> = {
  forgetting: true, retention: true, retentionComposition: true, aging: true, ageComposition: true, salience: true, salienceComposition: true, ranking: true, rankings: true, annotate: true, verify: true, seeds: true,
  traversal: true, linking: true, lenses: true, embedder: true, routing: true, vectors: true, now: true, log: true,
}

const owner = 'GraphOptions', zeroIsOff = 'zero already means none, so a negative count can only be a mistake.', mostTogether = 100
const disables = 'a NaN or an infinity here does not exaggerate the knob, it silently disables every comparison that reads it — an edge weight or a floor that compares false against everything, with nothing reported.'

export function resolveOptions(given: GraphOptions = {}): ResolvedOptions {
  onlyKnown(owner, given, Object.keys(optionNames))
  // an option that is there and undefined is one that isn't there
  const o = Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) as GraphOptions
  const options: ResolvedOptions = {
    includePredecessors: false,
    hops: 2, minRetrievability: 0.05, headlineChars: 120, coRecallCap: 5, annotationContext: 8, annotationKnownSubjects: 24, skipAnnotationWithoutVector: false, candidateMultiplier: 4, widenedCandidateLimit: 1000,
    defaultLimit: 10, similarityK: 5, minSimilarity: 0.6, similarCountFloor: 0.6, edgeHalfLife: 100, expansionRetrievabilityFloor: 0, logReviews: true, reinforcement: { ageReset: true, stabilityGrowth: true },
    reinforceOn: { recall: true, expand: true }, verificationFilters: false, verdictCombination: 'partition', reviewLogCap: 10_000, reindexBatchSize: 32, receiptRetention: 30 * 86_400_000, ...o,
  }
  if (typeof options.includePredecessors !== 'boolean') throw new ArgumentRangeError('includePredecessors must be a boolean.')
  const count = (name: keyof ResolvedOptions, least: number, why: string) => { if (options[name] !== undefined) requireCount(options[name] as number, least, owner, name, why) }
  const number = (name: keyof ResolvedOptions, range: Parameters<typeof requireNumber>[1], why: string) => void requireNumber(options[name] as number, range, owner, name, why)
  for (const name of ['hops', 'coRecallCap', 'authoritativeReserve', 'annotationContext', 'annotationKnownSubjects', 'widenedCandidateLimit', 'similarityK', 'recallReinforceCap', 'reviewLogCap'] as const) count(name, 0, zeroIsOff)
  count('expandCharBudget', 0, 'zero already keeps the expanded entry alone, so a negative budget can only be a mistake.')
  count('headlineChars', 1, 'a headline of no characters leaves the index nothing to show.')
  count('maxContentChars', 1, 'an entry of no characters holds nothing; leave it out for no bound.')
  count('candidateMultiplier', 1, 'fewer candidates than the items asked for leaves the ranking nothing to choose between.')
  count('defaultLimit', 1, 'a recall whose default returns nothing is no recall; pass `limit` per query to ask for less.')
  count('verificationDepth', 0, 'a negative depth shows a judge nothing; any value below the recall\'s limit is raised to it.')
  count('reindexBatchSize', 1, 'a batch of no entries would re-embed nothing.')
  number('minRetrievability', ranges.finite, disables)
  number('minSimilarity', ranges.finite, disables)
  number('similarCountFloor', ranges.finite, disables)
  number('edgeHalfLife', ranges.finite, disables)
  number('expansionRetrievabilityFloor', ranges.closed(0, 1), 'retrievability is a probability in [0,1], so a floor outside it either admits everything or nothing regardless of what the forgetting curve says')
  if (options.coRecallCap > mostTogether) throw new ArgumentRangeError(`${owner}.coRecallCap must be at most ${mostTogether} — every pair of the returned entries is an edge, so the count grows with the square.`)
  const { reinforcement, reinforceOn, verdictCombination, receiptRetention } = options
  onlyKnown(`${owner}.reinforcement`, reinforcement, ['ageReset', 'stabilityGrowth'])
  onlyKnown(`${owner}.reinforceOn`, reinforceOn, ['recall', 'expand'])
  if (reinforcement.stabilityGrowth && !reinforcement.ageReset) {
    throw new ArgumentRangeError(`${owner}.reinforcement cannot request stabilityGrowth without ageReset: the store resets an entry's age as an inseparable part of the same write, so this combination would apply NEITHER effect. Use both, or ageReset alone for the best-measured configuration.`)
  }
  if (verdictCombination !== 'partition' && verdictCombination !== 'fuse') throw new ArgumentRangeError(`${owner}.verdictCombination is 'partition' or 'fuse', and not '${verdictCombination}'`)
  if (!(receiptRetention > 0)) throw new ArgumentRangeError(`${owner}.receiptRetention must be positive: a receipt that expires at once answers nothing.`)
  return options
}

export const checkParts = (parts: GraphParts): void => onlyKnown('GraphParts', parts, Object.keys(partNames))
