import { propagateStop } from '../models.ts'
import { isBlank } from '../text/search-terms.ts'
// A graph engine put together: its parts, checked against one another, and what reading and writing both need of them.

import { selectEmbedder } from '../embedding.ts'
import { ArgumentError, ArgumentRangeError } from '../errors.ts'
import { minimumStability } from '../finite.ts'
import { warn, type Cancel, type Log } from '../models.ts'
import { resolveAges } from '../policies/aging.ts'
import {
  decayState, isReservedKind, linkKinds, type Annotate, type DecayState, type Forgetting, type Lens, type Linking, type Ranking, type Salience, type SalienceComposition, type SeedKind, type SeedSource, type Traversal, type Verify,
} from '../policies/contracts.ts'
import { dsr } from '../policies/forgetting.ts'
import { lookupLens, wanderLens } from '../policies/lenses.ts'
import { defaultLinking } from '../policies/linking.ts'
import { rankFusion } from '../policies/ranking.ts'
import { isModulated, modulated } from '../policies/retention.ts'
import { isNeutral, maximalSalience, structuralSalience } from '../policies/salience.ts'
import { lexicalSeeds, subjectSeeds } from '../policies/seeds.ts'
import { defaultTraversal } from '../policies/traversal.ts'
import { checkProvenance } from '../provenance.ts'
import { ranOf, type Grade, type Learning, type MemoryItem, type MemoryRef, type Source } from '../records.ts'
import { forSignal, validityOf, type GraphNeighbour, type GraphNode, type GraphStore } from '../store.ts'
import { checkParts, resolveOptions, type GraphOptions, type GraphParts, type ResolvedOptions } from './options.ts'
import { VectorProjection } from './projection.ts'

/** The most that is asked of a store at once: all there is. */
export const everything = 2 ** 31 - 1
/** A number of entries that a store can take, whatever the caller named. */
export const bounded = (count: number): number => Math.min(count, everything)

/** The ID of an entry as a number, or `undefined` for one that no graph engine gave. */
export const idIn = (text: string): number | undefined => {
  const id = /^\s*[+-]?\d+\s*$/.test(text) ? Number(text) : NaN
  return Number.isSafeInteger(id) ? id : undefined
}

/** Without the fields that are undefined. */
export const present = <T extends object>(record: T): T => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined)) as T

/** An entry that says when or why it ends takes no part in learning, and `prune` leaves it. */
export const statesEnd = (node: GraphNode): boolean => node.supersededAt !== undefined || node.validTo !== undefined || node.endedReason !== undefined

/** One at a time, in the order they came. */
export class Lock {
  #last: Promise<unknown> = Promise.resolve()

  hold<T>(work: () => Promise<T>, cancel?: Cancel): Promise<T> {
    const { signal } = cancel ?? {}
    // A cancelled waiter must leave the queue intact until the previous writer releases it.
    const waiting = Promise.withResolvers<T>()
    const stop = () => waiting.reject(signal!.reason)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
    this.#last = this.#last.then(async () => {
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) return
      try { waiting.resolve(await work()) } catch (error) { waiting.reject(error) }
    })
    return waiting.promise
  }
}

/** How a read goes, once its lens is known. */
export interface LensedRead {
  seeds: readonly SeedSource[]
  ranking: Ranking
  traversal: Traversal
  recallHops: number
  expandHops: number
  learning: Learning
}

/** Kinds that are written in another way than by a linking policy. */
const writtenOtherwise = new Set<string>([linkKinds.untyped, linkKinds.recalledWith, linkKinds.disputes, linkKinds.amends])
const namesOf = (map: ReadonlyMap<string, unknown>): string => [...map.keys()].join(', ')

export class GraphCore {
  readonly name: string
  readonly store: GraphStore
  /** Finish cleanup for committed deletions even when the caller has stopped. */
  readonly cleanup: GraphStore

  forCall(cancel?: Cancel): GraphCore {
    if (!cancel?.signal) return this
    return Object.create(this, { store: { value: forSignal(this.store, cancel) } })
  }
  readonly options: ResolvedOptions
  readonly log: Log
  readonly now: () => Date
  readonly forgetting: Forgetting
  readonly ages: ReturnType<typeof resolveAges>
  readonly vectors: VectorProjection
  readonly salience: readonly Salience[]
  readonly salienceComposition: SalienceComposition
  readonly linking: readonly Linking[]
  readonly annotate: Annotate | undefined
  readonly verify: Verify | undefined
  /** Deleting an entry and indexing one wait for each other, or a vector could outlive its entry. */
  readonly removals = new Lock()
  private readonly ranking: Ranking
  private readonly rankings: ReadonlyMap<string, Ranking>
  private readonly seeds: readonly SeedSource[]
  private readonly traversal: Traversal
  private readonly lenses: ReadonlyMap<string, Lens>

  constructor(name: string, store: GraphStore, options?: GraphOptions, parts: GraphParts = {}) {
    checkParts(parts)
    this.name = name
    if (!store) throw new ArgumentError(`Graph engine '${name}' needs a GraphStore.`)
    this.store = this.cleanup = store
    this.options = resolveOptions(options)
    this.log = parts.log ?? warn
    this.now = parts.now ?? (() => new Date())
    this.forgetting = forgettingOf(parts)
    this.ages = resolveAges(parts.aging, parts.ageComposition)
    this.vectors = new VectorProjection(name, selectEmbedder(parts.embedder, this.options.vectorProviderId, this.log, parts.routing), parts.vectors, this.log)
    this.salience = salienceIn(parts.salience)
    this.salienceComposition = parts.salienceComposition ?? maximalSalience
    this.ranking = parts.ranking ?? rankFusion()
    this.rankings = new Map(Object.entries(parts.rankings ?? {}))
    this.seeds = seedsIn(parts.seeds)
    this.traversal = parts.traversal ?? defaultTraversal()
    this.lenses = lensesIn(parts.lenses)
    this.linking = linkingIn(parts.linking, name)
    this.annotate = parts.annotate
    this.verify = parts.verify
  }

  // ——— what it is made of ———

  /** What took part in a read. */
  get readSources(): Source[] {
    return ranOf('graph', this.vectors.enriches && 'similarity', this.annotate !== undefined && 'annotation')
  }

  mightSeed(kind: SeedKind): boolean {
    return this.seeds.some((source) => (source.kind ?? 'custom') === kind || (source.kind ?? 'custom') === 'custom')
  }

  /** Whether links of this kind are written by the engine itself, so that nobody else may state one. */
  reserves(kind: string | undefined): boolean {
    return isReservedKind(kind) || (kind !== undefined && this.linking.some((policy) => policy.kinds.includes(kind)))
  }

  /** `seeds` takes the place of what the lens says of the channels. */
  lensed(lens: string | undefined, ranking: string | undefined, seeds?: (source: SeedSource) => boolean): LensedRead {
    const chosen = this.lens(lens), isRead = seeds ?? chosen?.seeds
    return {
      seeds: isRead ? this.seeds.filter(isRead) : this.seeds,
      ranking: ranking !== undefined ? this.rankingNamed(ranking) : this.rankingOf(chosen),
      traversal: chosen?.traversal ?? this.traversal,
      recallHops: chosen?.recallHops ?? this.options.hops,
      expandHops: chosen?.expandHops ?? this.options.hops,
      learning: this.learningOf(chosen),
    }
  }

  private lens(name: string | undefined): Lens | undefined {
    if (name === undefined) return undefined
    if (isBlank(name)) throw new ArgumentError(`A lens name on memory engine '${this.name}' may not be empty or blank; leave it out for the engine's own read.`)
    const lens = this.lenses.get(name)
    if (!lens) throw new ArgumentRangeError(`No lens named '${name}' is registered on memory engine '${this.name}'. Registered: ${namesOf(this.lenses)}.`)
    return lens
  }

  private rankingNamed(name: string): Ranking {
    const ranking = this.rankings.get(name)
    if (!ranking) throw new ArgumentRangeError(`No ranking policy named '${name}' is registered on memory engine '${this.name}'. Registered: ${this.rankings.size === 0 ? '(none)' : namesOf(this.rankings)}.`)
    return ranking
  }

  private rankingOf(lens: Lens | undefined): Ranking {
    // a ranking that is registered under the name of the lookup lens takes the place of its own
    const named = lens === lookupLens ? 'lookup' : lens?.ranking, ranking = named === 'lookup' && !this.rankings.has(named) ? lookupLens.ranking : named
    if (typeof ranking === 'function') return ranking
    return ranking === undefined ? this.ranking : this.rankingNamed(ranking)
  }

  private learningOf(lens: Lens | undefined): Learning {
    const { reinforceOn, coRecallCap } = this.options, own: Learning = { ...reinforceOn, together: coRecallCap, weight: 1, walked: false }
    if (!lens?.learning) return own
    const stated: Learning = { recall: false, expand: false, together: 0, weight: 1, walked: false, ...present(lens.learning) }
    // a lens of the package learns no more than the engine is told to, one of somebody's own learns what it says
    return lens === lookupLens || lens === wanderLens
      ? { ...stated, recall: stated.recall && own.recall, expand: stated.expand && own.expand, together: Math.min(stated.together, own.together) }
      : stated
  }

  // ——— entries ———

  refOf(id: number): MemoryRef {
    return { engine: this.name, id: String(id) }
  }

  owns(reference: MemoryRef): boolean {
    return reference.engine === this.name
  }

  stateOf(node: GraphNode): DecayState {
    const { recallCount, stability, difficulty, strength, signals } = node
    return decayState(this.ages.compose(node.ages, node.age), recallCount, stability, { difficulty, strength, strengthAge: this.ages.compose(node.strengthAges, node.strengthAge), signals })
  }

  /** How well an entry is still remembered, from 0 to 1. */
  retrievability(node: GraphNode): number {
    return node.grade === 'authoritative' ? 1 : this.forgetting.retrievability(this.stateOf(node))
  }

  storedStability(encoding: number): number {
    return Math.max(this.forgetting.initialStability * ordinary(encoding), minimumStability)
  }

  /** An entry as it is told. `more` takes the place of what the entry has by itself. */
  itemOf(node: GraphNode, more: Partial<MemoryItem> & Pick<MemoryItem, 'relevance'>): MemoryItem {
    return present({
      reference: this.refOf(node.id), headline: node.headline, content: undefined, grade: node.grade, retrievability: this.retrievability(node), degree: node.degree, metadata: node.metadata,
      validity: validityOf(node), revision: revisionOf(node), recheck: node.recheck, confirmedAt: node.confirmedAt, occurrence: node.occurrence, ...more,
    })
  }

  /** An entry that was asked for by itself. */
  opened(node: GraphNode): MemoryItem {
    return this.itemOf(node, { relevance: 1, content: node.content })
  }

  /** What was reached, by what a way of following links makes of each, the heaviest first. */
  walked(reached: readonly GraphNeighbour[], traversal: Traversal | undefined): GraphNeighbour[] {
    const weighed = reached.map((neighbour) => {
      const decayedWeight = this.effectiveWeight(neighbour)
      return { neighbour, weight: traversal ? traversal.weigh({ from: neighbour.from, to: neighbour.node.id, kind: neighbour.kind, weight: neighbour.weight, decayedWeight }) : decayedWeight }
    })
    return weighed.filter(({ weight }) => !traversal || weight > 0).sort((a, b) => b.weight - a.weight || b.neighbour.node.id - a.neighbour.node.id).map(({ neighbour }) => neighbour)
  }

  private effectiveWeight({ weight, ages, age: accumulated }: GraphNeighbour): number {
    const { edgeHalfLife } = this.options, age = this.ages.compose(ages, accumulated)
    return age <= 0 || edgeHalfLife <= 0 ? weight : weight * 2 ** (-age / edgeHalfLife)
  }

  /** Goes on without a part that failed, unless the caller stopped the call. */
  goOn(what: string, error: unknown, cancel?: Cancel): void {
    propagateStop(error, cancel)
    this.log({ level: 'warning', message: `${this.name}: ${what}`, error })
  }
}

export const revisionOf = ({ revision }: GraphNode): string | undefined => (revision === undefined ? undefined : String(revision))
/** Full text only where it was asked for, or must not be shortened. */
export const contentOf = (node: GraphNode, isFull: boolean): string | undefined => (node.grade === 'authoritative' || isFull ? node.content : undefined)
export const ordinary = (component: number): number => (Number.isFinite(component) ? Math.max(0, component) : 1)
export const grades: readonly Grade[] = ['associative', 'authoritative']

// ——— the parts ———

function forgettingOf({ forgetting = dsr(), retention = [], retentionComposition }: GraphParts): Forgetting {
  const isPlain = retention.length === 0 && !retentionComposition
  if (!isPlain && isModulated(forgetting)) {
    throw new ArgumentError('`forgetting` is already modulated and `retention` was also supplied, which would apply retention TWICE and multiply stability twice over. Pass the inner curve with the policies, or the modulated curve alone.')
  }
  const whole = isPlain ? forgetting : modulated(forgetting, retention, retentionComposition)
  checkProvenance([whole.provenance], () => 'the forgetting curve')
  return whole
}

function salienceIn(given: readonly Salience[] = []): readonly Salience[] {
  if (given.length === 0) return [structuralSalience()]
  if (given.length > 1 && given.some(isNeutral)) throw new ArgumentError('neutralSalience turns salience OFF and cannot be combined with other policies. Pass it alone, or leave it out.')
  // two that come of the same code are of one sort, and may share a bit
  const sortOf = (policy: Salience) => given.findIndex((other) => other.signals.toString() === policy.signals.toString() && other.constructor === policy.constructor)
  checkProvenance(given.map((policy) => policy.provenance), (i) => `salience policy ${sortOf(given[i]!) + 1}`)
  return [...given]
}

function seedsIn(given: readonly SeedSource[] = []): readonly SeedSource[] {
  if (given.length === 0) return [lexicalSeeds(), subjectSeeds()]
  const names = given.map((source) => source.name), twice = names.find((name, i) => names.indexOf(name) !== i)
  if (twice !== undefined) {
    throw new ArgumentError(`${names.filter((name) => name === twice).length} seed sources are named '${twice}'; a name identifies one retrieval channel. Rank fusion sums a term per matched source, so two under one name would count the same evidence twice.`)
  }
  return [...given]
}

function lensesIn(given: Readonly<Record<string, Lens>> = {}): ReadonlyMap<string, Lens> {
  const all = new Map<string, Lens>([['lookup', lookupLens], ['wander', wanderLens]])
  for (const [name, lens] of Object.entries(given)) {
    if (isBlank(name)) throw new ArgumentError('A lens has a name that isn\'t blank.')
    if (!lens) throw new ArgumentError(`Lens '${name}' is missing.`)
    all.set(name, lens)
  }
  return all
}

function linkingIn(given: readonly Linking[] | undefined, engine: string): readonly Linking[] {
  const all = [...given ?? defaultLinking()], owners = new Set<string>()
  for (const policy of all) {
    if (!policy) throw new ArgumentError(`Memory engine '${engine}' was given a linking policy that is missing.`)
    for (const kind of policy.kinds) {
      if (writtenOtherwise.has(kind)) {
        throw new ArgumentError(`A linking policy of memory engine '${engine}' claims kind '${kind}', which is written another way (an untyped app link, a recall's recalled-together edge, a relation); re-linking it would remove edges no policy writes again.`)
      }
      if (owners.has(kind)) {
        throw new ArgumentError(`Memory engine '${engine}' has two linking policies writing edges of kind '${kind}'. Each kind has one writer, so a replaced policy is the only one writing it; choose one of the two.`)
      }
      owners.add(kind)
    }
  }
  return all
}
