// Vectors: how they are compared, a store that keeps them in this process, and a guard against mixing those of two models.

import { ArgumentError, ArgumentRangeError } from './errors.ts'
import { compareOrdinal, scrub } from './keys.ts'
import { warn } from './models.ts'
import type { Log } from './models.ts'
import type { VectorEntry, VectorFilter, VectorMatch, VectorStore } from './stores.ts'
import { isBlank } from './text/search-terms.ts'

// ——— arithmetic ———

// The components are 32-bit and every sum is a double, added up in order, so that all stores get the same score.

const squaredNorm = (vector: Float32Array): number => {
  let sum = 0
  for (const component of vector) sum += component * component
  return sum
}

function cosineOf(a: Float32Array, squaredA: number, b: Float32Array, squaredB: number): number {
  if (a.length !== b.length || squaredA === 0 || squaredB === 0) return 0
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!
  return dot / (Math.sqrt(squaredA) * Math.sqrt(squaredB))
}

/** Cosine similarity, from -1 to 1. 0 for a vector of zeros, and for two lengths, so that a stray vector of another model comes last. */
export const cosine = (a: Float32Array, b: Float32Array): number => cosineOf(a, squaredNorm(a), b, squaredNorm(b))

/** Scale a vector to length 1, in place. One of zeros stays as it is. */
export function normalizeInPlace(vector: Float32Array): void {
  if (!vector) throw new ArgumentError('There is no vector to normalize.')
  const length = Math.sqrt(squaredNorm(vector))
  if (length > 0) for (let i = 0; i < vector.length; i++) vector[i] = vector[i]! / length
}

/**
 * One vector of length 1 for several, such as the parts of a text that is too long to embed at once: the direction of their
 * weighted sum, each scaled to length 1 first. If they cancel out, the direction of the heaviest. Zeros if all are zeros.
 */
export function weightedMeanDirection(vectors: readonly Float32Array[], weights: readonly number[]): Float32Array {
  if (!vectors || !weights) throw new ArgumentError('Give the vectors and one weight for each.')
  if (vectors.length === 0) throw new ArgumentError('There is nothing to pool.')
  if (weights.length !== vectors.length) throw new ArgumentError(`${weights.length} weights were given for ${vectors.length} vectors.`)
  const dimension = vectors[0]?.length ?? 0
  const sum = new Float64Array(dimension)
  let heaviest: number | undefined
  for (const [j, vector] of vectors.entries()) {
    const weight = weights[j]!
    if (!vector) throw new ArgumentError(`Vector ${j} is missing.`)
    if (vector.length !== dimension) throw new ArgumentError(`Vector ${j} has ${vector.length} dimensions where the first has ${dimension}.`)
    if (!vector.every(Number.isFinite)) throw new ArgumentError(`Vector ${j} has a component that is not a finite number.`)
    if (!Number.isFinite(weight) || weight < 0) throw new ArgumentRangeError(`Weight ${j} is not a finite, non-negative number (got ${String(weight)}).`)
    const length = Math.sqrt(squaredNorm(vector))
    if (length === 0) continue
    if (heaviest === undefined || weight > weights[heaviest]!) heaviest = j
    for (let k = 0; k < dimension; k++) sum[k]! += weight * vector[k]! / length
  }
  const total = Math.sqrt(sum.reduce((squares, x) => squares + x * x, 0))
  if (total > 0) return Float32Array.from(sum, (x) => x / total)
  if (heaviest === undefined) return new Float32Array(dimension)
  const unit = vectors[heaviest]!.slice()
  normalizeInPlace(unit)
  return unit
}

/** Refuse a vector that no search could place. Every store does so before it writes. */
export function requireVector(vector: Float32Array): void {
  if (!vector) throw new ArgumentError('There is no vector to store.')
  if (vector.length === 0) throw new ArgumentError('a vector must have at least one component: an empty one is refused')
  if (!vector.every(Number.isFinite)) throw new ArgumentError('a vector component must be finite: NaN and infinity are refused')
}

// ——— search ———

/** Whether a filter lets an ID through, which is compared as stores keep it. Reads its lists once, so make one per search. */
export function admitsOf({ ids, excludeIds }: VectorFilter): (id: string) => boolean {
  const among = ids && new Set(ids.map((id) => scrub(id)))
  const except = new Set(excludeIds?.map((id) => scrub(id)))
  return (id) => (!among || among.has(scrub(id))) && !except.has(scrub(id))
}

/** Best first, equal scores by ID. The result of a search must not depend on the order in which vectors were stored. */
export const compareMatches = (a: VectorMatch, b: VectorMatch): number => {
  const [one, other] = [a, b].map(({ score }) => (Number.isNaN(score) ? -Infinity : score)) as [number, number]
  return one === other ? compareOrdinal(a.id, b.id) : other - one
}

/**
 * Search with a filter in a store of any kind. A store that takes no filter ignores it without a word, and gives itself away
 * by a match that isn't let through. Then this reads the whole collection and filters that.
 */
export async function searchWithin(vectors: VectorStore, collection: string, query: Float32Array, k: number, filter: VectorFilter): Promise<VectorMatch[]> {
  if (k <= 0) return []
  const admits = admitsOf(filter)
  const found = await vectors.search(collection, query, k, filter)
  if (found.every(({ id }) => admits(id))) return found
  return (await vectors.search(collection, query, 2 ** 31 - 1)).filter(({ id }) => admits(id)).slice(0, k)
}

// ——— in this process ———

type FullVectorStore = VectorStore & Required<Pick<VectorStore, 'listCollections' | 'get' | 'idsIn'>>

/**
 * Keeps vectors in memory and compares a query with every one of a collection. Good for some thousands of them. Nothing is left
 * after the process ends.
 */
export function memoryVectors(): FullVectorStore {
  type Collection = Map<string, { vector: Float32Array; payload: string; squared: number }>
  const collections = new Map<string, Collection>()
  const of = (collection: string): Collection | undefined => collections.get(scrub(collection))
  return {
    upsert(collection, id, vector, payload) {
      requireVector(vector)
      const kept: Collection = of(collection) ?? new Map()
      // a copy, since the caller may go on using the buffer
      kept.set(scrub(id), { vector: vector.slice(), payload: scrub(payload), squared: squaredNorm(vector) })
      collections.set(scrub(collection), kept)
    },
    search(collection, query, k, filter) {
      const kept = of(collection)
      if (k <= 0 || !kept) return []
      const admits = filter ? admitsOf(filter) : () => true
      const squared = squaredNorm(query)
      const matches: VectorMatch[] = []
      for (const [id, item] of kept) if (admits(id)) matches.push({ id, payload: item.payload, score: cosineOf(query, squared, item.vector, item.squared) })
      return matches.sort(compareMatches).slice(0, k)
    },
    delete(collection, id) {
      of(collection)?.delete(scrub(id))
    },
    removeCollection(collection) {
      collections.delete(scrub(collection))
    },
    listCollections: (prefix) => [...collections].filter(([name, kept]) => kept.size > 0 && name.startsWith(scrub(prefix))).map(([name]) => name),
    idsIn: (collection) => [...of(collection)?.keys() ?? []],
    get(collection, ids) {
      const kept = of(collection)
      return [...new Set(ids.map((id) => scrub(id)))].sort(compareOrdinal).flatMap((id): VectorEntry[] => {
        const item = kept?.get(id)
        return item ? [{ id, vector: item.vector.slice(), payload: item.payload }] : []
      })
    },
  }
}

// ——— one model per collection ———

/** A store that knows which model wrote each collection. */
export interface SpacedVectors extends VectorStore {
  readonly space: string
  /** What the collection is marked with, or `undefined` for one without a mark. */
  stampOf(collection: string): Promise<string | undefined>
  /** Mark a collection as this space's, once all of it was embedded again. */
  stamp(collection: string): Promise<void>
  /** Note that the entries up to this ID were embedded again. Until `stamp`, nobody can search the collection. */
  markMoving(collection: string, through: number): Promise<void>
  /** The ID up to which an interrupted run into this space got, or `undefined` if there was none. */
  resumePoint(collection: string): Promise<number | undefined>
}

export const isSpaced = (vectors: VectorStore | undefined): vectors is SpacedVectors => vectors !== undefined && 'resumePoint' in vectors

// the leading separator keeps this apart from every collection of an engine, which starts with a name
const stamps = '\u001flyntai\u001fvector-space'
const moving = '\u001fmoving\u001f'

function movingOf(stamp: string | undefined): { through: number; space: string } | undefined {
  const [, through, space] = /^\u001fmoving\u001f\s*([+-]?\d+)\s*\u001f([^]*)$/.exec(stamp ?? '') ?? []
  return space === undefined ? undefined : { through: Number(through), space }
}

export interface VectorSpaceOptions {
  /** Name of the model, such as `embedder.model`. Another name means that the vectors can't be compared. */
  space: string
  /** Leave the store below open when this one is closed, if something else uses it too. Defaults to false. */
  kept?: boolean
  log?: Log
}

/**
 * Keep the vectors of two models apart, even if they have the same length. A collection belongs to the space that wrote it first.
 * Another one finds nothing in it, and can write to it only after `reindex` or `forget`. A collection from before belongs to the
 * first that writes to it.
 */
export function spacedVectors(inner: VectorStore, { space, kept = false, log = warn }: VectorSpaceOptions): SpacedVectors {
  if (!inner) throw new ArgumentError('There is no vector store to guard.')
  if (isBlank(space)) throw new ArgumentError('A vector space needs a name.')
  const mark = Float32Array.of(1)
  const warned = new Set<string>()
  const stampOf = async (collection: string): Promise<string | undefined> => (await searchWithin(inner, stamps, mark, 1, { ids: [collection] }))[0]?.payload
  const stamp = async (collection: string): Promise<void> => { await inner.upsert(stamps, collection, mark, space) }
  const describe = (held: string): string => {
    const move = movingOf(held)
    return move ? `an unfinished re-embed into vector space '${move.space}'` : `vector space '${held}'`
  }
  const mismatch = (collection: string, held: string): Error => new Error(`Vector collection '${collection}' holds ${describe(held)}, and this deployment declares `
    + `'${space}'. Its vectors cannot be mixed or compared with this embedder's: re-embed it (\`reindex\`) or forget it first.`)

  return {
    space,
    stampOf,
    stamp,
    async markMoving(collection, through) {
      await inner.upsert(stamps, collection, mark, `${moving}${through}\u001f${space}`)
    },
    async resumePoint(collection) {
      const move = movingOf(await stampOf(collection))
      return move?.space === space ? move.through : undefined
    },
    async upsert(collection, id, vector, payload) {
      const held = await stampOf(collection)
      // one that is moving into this space takes writes, and is marked as moved only at the end
      if (held !== undefined && held !== space && movingOf(held)?.space !== space) throw mismatch(collection, held)
      await inner.upsert(collection, id, vector, payload)
      if (held === undefined) await stamp(collection)
    },
    async search(collection, query, k, filter) {
      const held = await stampOf(collection)
      if (held !== undefined && held !== space) {
        if (!warned.has(collection)) log({ level: 'warning', message: `vector collection ${collection} holds ${describe(held)} and this deployment declares '${space}'; it is not searched until it is re-embedded or forgotten` })
        warned.add(collection)
        return []
      }
      return filter ? searchWithin(inner, collection, query, k, filter) : inner.search(collection, query, k)
    },
    delete: (collection, id) => inner.delete(collection, id),
    async removeCollection(collection) {
      await inner.removeCollection(collection)
      await inner.delete(stamps, collection)
    },
    ...(inner.listCollections && { listCollections: async (prefix: string) => (await inner.listCollections!(prefix)).filter((name) => name !== stamps) }),
    ...(inner.idsIn && { idsIn: (collection: string) => inner.idsIn!(collection) }),
    ...(inner.get && {
      async get(collection: string, ids: readonly string[]) {
        const held = await stampOf(collection)
        if (held !== undefined && held !== space) throw mismatch(collection, held)
        return inner.get!(collection, ids)
      },
    }),
    ...(!kept && inner.close && { close: () => inner.close!() }),
  }
}
