// The vectors of an engine's entries. They are kept beside the entries and never hold a write up: what fails here is told, and the
// entry stands without it.

import { vectorCollection, vectorPrefix } from '../keys.ts'
import { propagateStop, type Cancel, type Embedder, type Log } from '../models.ts'
import type { VectorMatch } from '../policies/contracts.ts'
import type { MemoryWrite } from '../records.ts'
import type { GraphNode } from '../store.ts'
import type { VectorStore } from '../stores.ts'
import { isSpaced, type SpacedVectors } from '../vectors.ts'

/** A write's vector and what is nearest to it in its scope. */
export interface Near {
  vector: Float32Array
  near: VectorMatch[]
}

type Kept = Pick<GraphNode, 'taskKey' | 'scope'>

export class VectorProjection {
  readonly #engine: string
  readonly #embedder: Embedder | undefined
  readonly #vectors: VectorStore | undefined
  readonly #log: Log

  constructor(engine: string, embedder: Embedder | undefined, vectors: VectorStore | undefined, log: Log) {
    this.#engine = engine
    this.#embedder = embedder
    this.#vectors = vectors
    this.#log = log
  }

  get isWired(): boolean { return this.#vectors !== undefined }
  /** An outage can prevent an expected vector even if the model was never called. */
  get expectsVector(): boolean { return this.isWired && this.#embedder !== undefined }
  get enriches(): boolean { return this.expectsVector && this.#embedder!.available !== false }
  /** Whether a stored vector can be read back. */
  get isReadable(): boolean { return this.#vectors?.get !== undefined }

  collectionOf({ taskKey, scope }: Kept): string {
    return vectorCollection(this.#engine, taskKey, scope)
  }

  async embed(texts: string[], cancel?: Cancel, validate = true): Promise<Float32Array[]> {
    if (!this.enriches) throw new Error('No embedding provider is available.')
    const vectors = (await this.#embedder!.embed(texts, 'document', cancel)).map((vector) => Float32Array.from(vector))
    if (vectors.length !== texts.length) throw new Error(`the embedder returned ${vectors.length} vectors for ${texts.length} texts`)
    cancel?.signal?.throwIfAborted()
    if (validate && !vectors.every((vector) => vector.length > 0 && vector.every(Number.isFinite))) throw new Error('the embedder returned a vector that is empty or holds something other than finite numbers')
    return vectors
  }

  /** `undefined` if the write has no vector. */
  async search(write: MemoryWrite, k: number, cancel?: Cancel): Promise<Near | undefined> {
    if (!this.enriches || k <= 0) return undefined
    let vector: Float32Array
    try {
      vector = (await this.embed([write.content], cancel))[0]!
    } catch (error) {
      this.#goOn('embedding failed; storing without its vector, signals or links', error, cancel)
      return undefined
    }
    return this.nearest(write, vector, k, cancel)
  }

  /** The same for a write that was embedded with others. */
  async nearest(write: MemoryWrite, vector: Float32Array, k: number, cancel?: Cancel): Promise<Near> {
    try {
      return { vector, near: await this.#vectors!.search(this.collectionOf(write), vector, k + 1, undefined, cancel) }
    } catch (error) {
      this.#goOn('similarity search failed; storing without signals or links', error, cancel)
      return { vector, near: [] }
    }
  }

  async index(id: number, write: MemoryWrite, vector: Float32Array, cancel?: Cancel): Promise<boolean> {
    try {
      await this.#vectors!.upsert(this.collectionOf(write), String(id), vector, write.content, cancel)
      return true
    } catch (error) {
      this.#goOn('similarity enrichment failed; the entry is stored without its vector', error, cancel)
      return false
    }
  }

  async upsert(node: GraphNode, vector: Float32Array, cancel?: Cancel): Promise<void> {
    await this.#vectors!.upsert(this.collectionOf(node), String(node.id), vector, node.content, cancel)
  }

  /** What is nearest to an entry by the vector it is stored with. */
  async neighboursOfStored(node: GraphNode, k: number, cancel?: Cancel): Promise<VectorMatch[]> {
    const collection = this.collectionOf(node), [held] = await this.#vectors!.get!(collection, [String(node.id)], cancel)
    cancel?.signal?.throwIfAborted()
    return held ? await this.#vectors!.search(collection, held.vector, k + 1, undefined, cancel) : []
  }

  async forget(taskKey: string, scope: string | undefined, scopes: () => Promise<Iterable<string>>, cancel?: Cancel): Promise<void> {
    const vectors = this.#vectors
    if (!vectors) return
    if (scope !== undefined) return void await vectors.removeCollection(this.collectionOf({ taskKey, scope }), cancel)
    const collections = new Set([...await scopes()].map((one) => this.collectionOf({ taskKey, scope: one })))
    for (const one of await vectors.listCollections?.(vectorPrefix(this.#engine, taskKey), cancel) ?? []) collections.add(one)
    for (const collection of collections) {
      cancel?.signal?.throwIfAborted()
      await vectors.removeCollection(collection, cancel)
    }
  }

  /** Takes back the vector of an entry that was deleted while it was being indexed. */
  async retract(id: number, taskKey: string, scope: string, cancel?: Cancel): Promise<void> {
    try {
      await this.#vectors!.delete(this.collectionOf({ taskKey, scope }), String(id))
    } catch (error) {
      propagateStop(error, cancel)
      this.#log({ level: 'error', message: `a removal deleted entry ${id} of ${this.#engine} while it was being indexed, and its vector could not be taken back; forget its scope again to clear it`, error })
    }
  }

  async remove(removed: readonly GraphNode[], surviving: readonly GraphNode[], cancel?: Cancel): Promise<void> {
    if (!this.#vectors || removed.length === 0) return
    try {
      for (const node of removed) {
        cancel?.signal?.throwIfAborted()
        await this.#vectors.delete(this.collectionOf(node), String(node.id))
      }
      const held = this.#collectionsOf(surviving)
      for (const collection of this.#collectionsOf(removed)) {
        if (held.has(collection)) continue
        cancel?.signal?.throwIfAborted()
        await this.#vectors.removeCollection(collection)
      }
    } catch (error) {
      this.#goOn(`similarity index cleanup failed; ${removed.length} entries were removed from the store and their vectors remain as orphans`, error, cancel)
    }
  }

  /** Marks the collections that a re-embedding is about to move, and notes through which entry an interrupted one had come. */
  async beginMove(nodes: readonly GraphNode[], from: Map<string, number>): Promise<void> {
    const spaced = this.#spaced
    if (!spaced) return
    for (const collection of this.#collectionsOf(nodes)) {
      if (from.has(collection)) continue
      const through = await spaced.resumePoint(collection) ?? Number.MIN_SAFE_INTEGER
      await spaced.markMoving(collection, through)
      from.set(collection, through)
    }
  }

  async movedThrough(collection: string, through: number): Promise<void> {
    await this.#spaced?.markMoving(collection, through)
  }

  async claimSpace(collection: string): Promise<void> {
    await this.#spaced?.stamp(collection)
  }

  /** The store, if it knows which model wrote each collection. */
  get #spaced(): SpacedVectors | undefined {
    return isSpaced(this.#vectors) ? this.#vectors : undefined
  }

  #collectionsOf(nodes: readonly GraphNode[]): Set<string> {
    return new Set(nodes.map((node) => this.collectionOf(node)))
  }

  #goOn(what: string, error: unknown, cancel: Cancel | undefined): void {
    propagateStop(error, cancel)
    this.#log({ level: 'warning', message: `${this.#engine}: ${what}`, error })
  }
}
