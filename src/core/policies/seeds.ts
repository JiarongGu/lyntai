import { propagateStop } from '../models.ts'
import type { RoutingOptions } from '../providers.ts'
// The channels a recall starts from. One that fails is told of and finds nothing, so the others still answer.

import { selectEmbedder } from '../embedding.ts'
import { ArgumentError } from '../errors.ts'
import { vectorCollection, vectorPrefix } from '../keys.ts'
import { warn } from '../models.ts'
import type { Cancel, Embedder, Log } from '../models.ts'
import { onlyKnown, requireCount } from '../options.ts'
import type { GraphNode } from '../store.ts'
import type { VectorStore } from '../stores.ts'
import { extractIdentifiers, findIdentifier } from '../text/identifiers.ts'
import { isBlank } from '../text/search-terms.ts'
import { matchesSubject, normalizeSubject } from '../text/subject.ts'
import { compareMatches } from '../vectors.ts'
import type { SeedRequest, SeedSource, VectorMatch } from './contracts.ts'
import { numberIn } from './linking.ts'
import { compare } from './ranking.ts'
import { bounded } from './traversal.ts'

/** The channel by words. It also returns authoritative entries that don't match, and the most recently used ones where nothing is asked. */
export const lexicalSeeds = (): SeedSource => ({
  name: 'lexical',
  kind: 'lexical',
  async seed({ store, engine, query: { taskKey, scope, query }, limit }, cancel) {
    cancel?.signal?.throwIfAborted()
    return store.seed(engine, taskKey, scope, query, limit, cancel)
  },
})

// ——— by subject ———

export interface SubjectSeedOptions {
  /** Entries to read for each subject that the query names, latest first. 0 turns the channel off. Defaults to 5. */
  k?: number
  /** Subjects of the task to look for in the query, most used first. A rarer one can't be found. 0 turns the channel off. Defaults to 256. */
  scan?: number
  /** Defaults to a process warning. */
  log?: Log
}

/** The channel by subject: finds what is about something the query names, though it shares no other word. */
export function subjectSeeds(options: SubjectSeedOptions = {}): SeedSource {
  onlyKnown('subjectSeeds', options, ['k', 'scan', 'log'] satisfies (keyof SubjectSeedOptions)[])
  const { k = 5, scan = 256, log = warn } = options
  requireCount(k, 0, 'subjectSeeds', 'k', 'zero already turns the channel off.')
  requireCount(scan, 0, 'subjectSeeds', 'scan', 'zero already turns the channel off.')
  return {
    name: 'subject',
    kind: 'subject',
    async seed({ store, engine, query: { taskKey, scope, query }, limit }, cancel) {
      if (k <= 0 || scan <= 0 || limit <= 0 || isBlank(query)) return []
      try {
        cancel?.signal?.throwIfAborted()
        const ids = new Set<number>()
        for (const subject of await store.knownSubjects(engine, taskKey, scope, bounded(scan), cancel)) {
          if (!matchesSubject(query, subject)) continue
          cancel?.signal?.throwIfAborted()
          for (const id of await store.nodesBySubject(engine, taskKey, scope, normalizeSubject(subject), bounded(k), cancel)) ids.add(id)
        }
        const found: GraphNode[] = []
        for (const id of ids) {
          if (found.length >= limit) break
          cancel?.signal?.throwIfAborted()
          const node = await store.get(engine, id, cancel)
          if (node) found.push(node)
        }
        return found
      } catch (error) {
        propagateStop(error, cancel)
        log({ level: 'warning', message: `subject seeding failed for ${engine}; returning no subject candidates`, error })
        return []
      }
    },
  }
}

// ——— by meaning ———

export interface SemanticSeedOptions {
  embedder: Embedder | readonly Embedder[]
  routing?: RoutingOptions
  /** The same ones the engine writes to. */
  vectors: VectorStore
  /** Nearest entries to search for in each scope, and the most to return. Defaults to 20. */
  k?: number
  /**
   * Rank an entry that is close to everything lower, by its mean similarity to this many neighbors (CSLS). Reads the vector of
   * every candidate and searches around it, so `vectors` needs `get`. Unset by default: it moved little where it was measured.
   */
  hubCorrection?: number
  /** Defaults to a process warning. */
  log?: Log
}

/** The channel by meaning. A query without a scope searches all scopes of the task, where `vectors` has `listCollections`. */
export function semanticSeeds(options: SemanticSeedOptions): SeedSource {
  onlyKnown('semanticSeeds', options, ['embedder', 'vectors', 'k', 'hubCorrection', 'log', 'routing'] satisfies (keyof SemanticSeedOptions)[])
  const { embedder, vectors, k = 20, hubCorrection, log = warn } = options
  if (!vectors || !selectEmbedder(embedder, undefined, log, options.routing)) throw new ArgumentError('semanticSeeds requires both an embedder and vectors.')
  requireCount(k, 1, 'semanticSeeds', 'k', 'to search for nothing, leave the channel out.')
  if (hubCorrection !== undefined) {
    requireCount(hubCorrection, 1, 'semanticSeeds', 'hubCorrection', 'no neighbors measure nothing. Leave it out for no correction.')
    if (!vectors.get) throw new ArgumentError('semanticSeeds.hubCorrection reads the stored vector of each candidate, and these vectors have no `get`.')
  }

  // each search has the full width whatever the limit is, or asking for less would find less
  const search = async (vector: Float32Array, { engine, query: { taskKey, scope } }: SeedRequest, cancel?: Cancel): Promise<VectorMatch[]> => {
    if (scope !== undefined) return vectors.search(vectorCollection(engine, taskKey, scope), vector, bounded(k))
    const near: VectorMatch[] = []
    for (const collection of await vectors.listCollections?.(vectorPrefix(engine, taskKey)) ?? []) {
      cancel?.signal?.throwIfAborted()
      for (const match of await vectors.search(collection, vector, bounded(k))) near.push(match)
    }
    return near
  }

  // 2 * cos(q, x) - r(x) - r(q), where r is the mean similarity to what is nearest: to the query, and to the candidate in its scope
  const corrected = async (found: readonly GraphNode[], near: readonly VectorMatch[], neighbours: number, { engine, limit }: SeedRequest, cancel?: Cancel): Promise<GraphNode[]> => {
    const aroundQuery = meanOfBest(near.map(({ score }) => score), neighbours), scored: { node: GraphNode; score: number }[] = []
    for (const [collection, nodes] of Map.groupBy(found, (node) => vectorCollection(engine, node.taskKey, node.scope))) {
      cancel?.signal?.throwIfAborted()
      const stored = new Map((await vectors.get!(collection, nodes.map(({ id }) => String(id)))).map((entry) => [entry.id, entry.vector]))
      for (const node of nodes) {
        cancel?.signal?.throwIfAborted()
        const self = String(node.id), vector = stored.get(self)
        const around = vector ? meanOfBest((await vectors.search(collection, vector, bounded(neighbours + 1))).filter(({ id }) => id !== self).map(({ score }) => score), neighbours) : 0
        scored.push({ node, score: 2 * node.relevance - around - aroundQuery })
      }
    }
    return scored.sort((a, b) => compare(b.score, a.score) || a.node.id - b.node.id).slice(0, Math.min(k, limit)).map(({ node, score }) => ({ ...node, relevance: share((score + 2) / 4) }))
  }

  return {
    name: 'semantic',
    kind: 'semantic',
    async seed(request, cancel) {
      const { store, engine, query: { taskKey, scope, query }, limit } = request
      if (limit <= 0 || isBlank(query)) return []
      const found: GraphNode[] = []
      let near: VectorMatch[]
      try {
        const selected = selectEmbedder(embedder, request.vectorProviderId, log, options.routing)
        if (!selected || selected.available === false) throw new Error('No embedding provider is available.')
        near = await search(await embedQuery(selected, query!, cancel), request, cancel)
        // with a correction all of them compete, since one that comes first by similarity may end up below the limit
        const most = hubCorrection === undefined ? Math.min(k, limit) : k, seen = new Set<number>()
        for (const { id: text, score } of near.toSorted(compareMatches)) {
          if (found.length >= most) break
          const id = numberIn(text)
          if (id === undefined || seen.has(id)) continue
          seen.add(id)
          cancel?.signal?.throwIfAborted()
          // a vector can outlive its entry, or name one of another task
          const node = await store.get(engine, id, cancel)
          if (node && node.taskKey === taskKey && (scope === undefined || node.scope === scope)) found.push({ ...node, relevance: share(score), matched: true })
        }
      } catch (error) {
        propagateStop(error, cancel)
        log({ level: 'warning', message: `semantic seeding failed for ${engine}; returning no semantic candidates`, error })
        return []
      }
      if (hubCorrection === undefined) return found
      try {
        return await corrected(found, near, hubCorrection, request, cancel)
      } catch (error) {
        propagateStop(error, cancel)
        log({ level: 'warning', message: `hub correction failed for ${engine}; ranking its semantic candidates by similarity`, error })
        return found.slice(0, Math.min(k, limit))
      }
    },
  }
}

async function embedQuery(embedder: Embedder, query: string, cancel?: Cancel): Promise<Float32Array> {
  cancel?.signal?.throwIfAborted()
  const vectors = await embedder.embed([query], 'query', cancel)
  if (vectors.length !== 1) throw new Error(`the embedder returned ${vectors.length} vectors for 1 text`)
  return Float32Array.from(vectors[0]!)
}

const share = (value: number): number => Math.min(Math.max(value, 0), 1)

function meanOfBest(scores: readonly number[], count: number): number {
  const best = scores.toSorted((a, b) => compare(b, a)).slice(0, count)
  return best.length === 0 ? 0 : best.reduce((sum, score) => sum + score, 0) / best.length
}

// ——— by identifier ———

export interface IdentifierSeedOptions {
  /** Most identifiers of a query to look up, the first ones. Each is one read of the store. Defaults to 8. */
  maxIdentifiers?: number
  /** Put the entries that hold one before all others. Defaults to true. */
  pin?: boolean
  /** Entries to read for each, at least the limit. The store also finds `D120` for `D12`, so raise this where many begin alike. Defaults to 200. */
  probe?: number
  /** Defaults to a process warning. */
  log?: Log
}

/** The channel by identifier, such as `D123` or `ABC1d`: finds entries that hold it whole and in the same case, those about it first. */
export function identifierSeeds(options: IdentifierSeedOptions = {}): SeedSource {
  onlyKnown('identifierSeeds', options, ['maxIdentifiers', 'pin', 'probe', 'log'] satisfies (keyof IdentifierSeedOptions)[])
  const { maxIdentifiers = 8, pin = true, probe = 200, log = warn } = options
  requireCount(maxIdentifiers, 1, 'identifierSeeds', 'maxIdentifiers', 'to look nothing up, leave the channel out.')
  requireCount(probe, 1, 'identifierSeeds', 'probe', 'with no entries read there is nothing to look through.')
  return {
    name: 'identifier',
    kind: 'lexical',
    pins: pin,
    async seed({ store, engine, query: { taskKey, scope, query }, limit }, cancel) {
      const identifiers = extractIdentifiers(query, maxIdentifiers)
      if (identifiers.length === 0 || limit <= 0) return []
      const held = new Map<number, { node: GraphNode; weight: number }>()
      for (const id of identifiers) {
        cancel?.signal?.throwIfAborted()
        let hits: GraphNode[]
        try {
          hits = await store.seed(engine, taskKey, scope, id, bounded(Math.max(limit, probe)), cancel)
        } catch (error) {
          propagateStop(error, cancel)
          log({ level: 'warning', message: `identifier seed failed for ${engine}/${taskKey}; this channel contributes nothing`, error })
          continue
        }
        for (const node of hits) {
          const weight = node.matched === false ? 0 : weigh(node, id), earlier = held.get(node.id)
          if (weight > 0) held.set(node.id, { node: earlier?.node ?? node, weight: (earlier?.weight ?? 0) + weight })
        }
      }
      // at most 2 for each: 1 for the headline, and less than 1 for the content
      const most = 2 * identifiers.length
      return [...held.values()].sort((a, b) => b.weight - a.weight || b.node.id - a.node.id).slice(0, limit).map(({ node, weight }) => ({ ...node, relevance: weight / most, matched: true }))
    },
  }
}

/** 1 if the headline holds it, and up to 1 for the content: more the more often it does, and less the longer it is. */
function weigh({ headline, content }: GraphNode, id: string): number {
  const times = [...findIdentifier(content, id)].length
  return ([...findIdentifier(headline, id)].length > 0 ? 1 : 0) + (times === 0 ? 0 : times / (times + 1) * 1000 / (1000 + content.length))
}
