// The parts of a graph engine that can be exchanged. Each is a plain object or a function, so a part of your own needs no class.

import type { Provenance } from '../provenance.ts'
import type { Cancel } from '../models.ts'
import { onlyKnown } from '../options.ts'
import type { Grade, Learning, MemoryQuery, MemoryWrite, SeedRank, Signals } from '../records.ts'
import type { AgeSample, GraphNeighbour, GraphNode, GraphStore, NeighbourRequest, PrecedingRequest } from '../store.ts'

// ——— how well an entry is still remembered ———

export interface DecayState {
  age: number
  recallCount: number
  /** 0 if it was never set. */
  stability: number
  /** From 1 (easiest) to 10. */
  difficulty: number
  /** Combined weight of the links that help keep the entry. */
  strength: number
  /** Age of the latest of these. */
  strengthAge: number
  signals: Signals
}

type DecayOptions = Partial<Omit<DecayState, 'age' | 'recallCount' | 'stability'>>

/** Build a state for a forgetting policy. Omitted link weights and ages are zero, difficulty is 5 and signals are empty. */
export function decayState(age: number, recallCount: number, stability: number, options: DecayOptions = {}): DecayState {
  onlyKnown('decayState', options, ['strength', 'strengthAge', 'signals', 'difficulty'] satisfies (keyof DecayOptions)[])
  const { strength = 0, strengthAge = 0, signals = {}, difficulty = 5 } = options
  return { age, recallCount, stability, strength, strengthAge, signals, difficulty }
}

export interface Forgetting {
  /** Stability of a new entry. */
  readonly initialStability: number
  /** One bit that tells which curve computed a stability. Bits 0 to 31 are the package's, 32 to 62 yours. */
  readonly provenance: Provenance
  /** Current retention, from 0 to 1. */
  retrievability(state: DecayState): number
  /** The state after a use. */
  reinforce(state: DecayState): DecayState
  /** The age in units of stability up to which `prune` keeps every entry, whatever else holds it. */
  candidateCutoff(minRetrievability: number): number
  /** The grade a use would have, where the curve can tell. */
  derivedGrade(state: DecayState): number | undefined
}

/** Something beside its use that makes an entry last longer. */
export interface Retention {
  readonly name: string
  /** The most it can multiply the stability by. */
  readonly maxStabilityFactor: number
  stabilityFactor(state: DecayState): number
}
/** One factor of several. */
export type RetentionComposition = (factors: readonly number[]) => number

// ——— how the memory ages ———

export interface Tick {
  /** How far a write moves the memory on. */
  position: number
  /** Multiplier for the stability of the new entry. */
  encoding: number
}

export interface Aging {
  /**
   * `derivable` can work out an age at any time from what every entry notes, so it can be exchanged later. `accumulating`
   * depends on what came before, and an engine can hold only one of these.
   */
  readonly kind: 'derivable' | 'accumulating'
  advance(write: MemoryWrite, engine: string): Tick
  age(sample: AgeSample): number
}
export interface AgeComposition {
  advance(ticks: readonly Tick[]): Tick
  age(ages: readonly number[]): number
}

// ——— what is out of the ordinary ———

export interface SalienceContext {
  engine: string
  /** 1 less the similarity of the nearest entry, from 0 to 1. */
  novelty: number
  /** How many entries it was compared with. */
  comparableCount: number
  similarCount: number
}
export interface Salience {
  /** One bit, as for `Forgetting`. */
  readonly provenance: Provenance
  /** Numbers to keep with the entry. `{}` for nothing. */
  signals(write: MemoryWrite, context: SalienceContext): Signals
}
export type SalienceComposition = (signals: readonly Signals[]) => Signals

// ——— where a recall starts ———

export type SeedKind = 'lexical' | 'semantic' | 'subject' | 'custom'

export interface SeedRequest {
  /** Select the same embedding provider as the graph's write path. */
  vectorProviderId?: string
  engine: string
  store: GraphStore
  query: MemoryQuery
  limit: number
}

/** A search channel. */
export interface SeedSource {
  /** Unique in an engine. Rankings and lenses go by it. */
  readonly name: string
  /** Defaults to `'custom'`. */
  readonly kind?: SeedKind
  /** Put what this channel matches before everything else. Defaults to false. */
  readonly pins?: boolean
  seed(request: SeedRequest, cancel?: Cancel): Promise<GraphNode[]>
}

// ——— which links to follow ———

export interface TraversalEdge {
  from: number
  to: number
  kind: string
  weight: number
  /** The weight after the age of the link. */
  decayedWeight: number
}

export interface Traversal {
  /** Which links to read from these entries. */
  request(frontier: readonly number[], limit: number): NeighbourRequest
  /** The heaviest are followed first, and none that weighs 0 or less. */
  weigh(edge: TraversalEdge): number
}

// ——— the order of what was found ———

export interface Candidate {
  node: GraphNode
  retrievability: number
  /** Number of links from a match. */
  hop: number
  ranks: SeedRank[]
}

/** Build a ranking candidate. Leave out ranks when no seed source placed the entry. */
export function rankingCandidate(node: GraphNode, retrievability: number, hop: number, ranks?: SeedRank[] | null): Candidate {
  return { node, retrievability, hop, ranks: ranks ?? [] }
}
export interface Ranked {
  candidate: Candidate
  /** Comparable within one recall only. */
  score: number
}
/** Best first. A candidate that is left out is not returned, unless it is authoritative. */
export type Ranking = (candidates: readonly Candidate[], context: { limit: number; engine: string }) => Ranked[]

// ——— whether it answers ———

export interface VerificationCandidate {
  id: string
  headline: string
  relevance: number
  content?: string
}

/** Build a candidate for a verifier. An omitted score means zero. Keep absent content distinct from an empty text. */
export function verificationCandidate(id: string, headline: string, relevance = 0, content?: string): VerificationCandidate {
  return { id, headline, relevance, ...(content !== undefined && { content }) }
}

export interface Verification {
  relevantIds: readonly string[]
  /** False for no opinion. */
  judged: boolean
  scores?: Readonly<Record<string, number>>
}
export type Verify = (request: { query: string; candidates: readonly VerificationCandidate[] }, cancel?: Cancel) => Promise<Verification>
export const noOpinion: Verification = { relevantIds: [], judged: false }
export const nothingRelevant: Verification = { relevantIds: [], judged: true }

// ——— what an entry is about ———

export interface Annotation {
  subjects: readonly string[]
  /** For a new entry whose writer states none. */
  grade?: Grade
  /** False if the model gave no usable answer. Defaults to true. */
  answered?: boolean
}
export type Annotate = (request: { write: MemoryWrite; recent: readonly string[]; known: readonly string[] }, cancel?: Cancel) => Promise<Annotation>
export const noAnnotation: Annotation = { subjects: [] }

// ——— what is linked by itself ———

export interface VectorMatch {
  id: string
  payload: string
  /** Cosine similarity. */
  score: number
}

export interface NewLink {
  to: number
  kind: string
  /** Write the reverse link too. Defaults to false. */
  symmetric?: boolean
  /** Defaults to 1. */
  weight?: number
  /** Whether it helps keep its entries. Defaults to true. */
  connects?: boolean
  /** The link leads from the other entry to this one. Defaults to false. */
  inbound?: boolean
}

export interface LinkingContext {
  engine: string
  id: number
  write: MemoryWrite
  /** Nearest entries in the same scope, best first. */
  nearest: readonly VectorMatch[]
  subjects: readonly string[]
  reader: LinkingReader
}

export interface LinkingReader {
  preceding(request: PrecedingRequest): Promise<GraphNode | undefined>
  bySubject(subject: string, limit: number): Promise<number[]>
  neighbours(request: NeighbourRequest): Promise<GraphNeighbour[]>
  /** `undefined` if vectors can't be read back. */
  nearest(id: number, k: number): Promise<VectorMatch[] | undefined>
}

export interface Linking {
  /** Link kinds that only this policy writes. */
  readonly kinds: readonly string[]
  links(context: LinkingContext, cancel?: Cancel): Promise<NewLink[]> | NewLink[]
}

// ——— a way of reading ———

/** Overrides for one way of reading the same entries. What is left out is as the engine has it. */
export interface Lens {
  seeds?: (source: SeedSource) => boolean
  /** Name of a configured ranking, or the ranking itself. */
  ranking?: string | Ranking
  traversal?: Traversal
  recallHops?: number
  expandHops?: number
  /** The built-in lenses learn no more than the engine does. One of your own learns what it says. */
  learning?: Partial<Learning>
}

/** Link kinds with a meaning of their own. */
export const linkKinds = {
  resembles: 'resembles', sharesSubject: 'shares-subject', precedes: 'precedes', follows: 'follows', precedesInThread: 'precedes-in-thread', followsInThread: 'follows-in-thread',
  recalledWith: 'recalled-with', disputes: 'disputes', amends: 'amends', untyped: '',
} as const
/** The order of writing. It connects almost everything, and says nothing of what two entries have in common. */
export const orderKinds: readonly string[] = [linkKinds.precedes, linkKinds.follows, linkKinds.precedesInThread, linkKinds.followsInThread]
const reserved = new Set<string>(Object.values(linkKinds).filter((kind) => kind !== ''))
export const isReservedKind = (kind: string | undefined): boolean => kind !== undefined && reserved.has(kind)
