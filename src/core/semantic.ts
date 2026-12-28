import { propagateStop } from './models.ts'
import { selectEmbedder } from './embedding.ts'
import type { RoutingOptions } from './providers.ts'
// Finding by meaning alone: texts and their vectors, one collection for each task and scope, and an engine over them.

import type { MemoryEngine } from './engine.ts'
import { ArgumentError, UnsupportedError } from './errors.ts'
import { compareOrdinal, contentId, contentKey, semanticCollection, semanticPrefix, semanticScopeOf } from './keys.ts'
import { plainItem, refuseAuthoritative, refuseUnheld } from './lexical.ts'
import { warn, type Cancel, type Embedder, type Log } from './models.ts'
import { onlyKnown, requireCount } from './options.ts'
import { emptyRecall, type Grade, type MemoryQuery, type MemoryRecall, type MemoryWrite, type MemoryWriteResult } from './records.ts'
import type { VectorStore } from './stores.ts'
import { isBlank } from './text/search-terms.ts'

export interface SemanticHit {
  content: string
  /** Cosine similarity. */
  score: number
  /** Only from a recall without a scope. */
  scope?: string
}

export interface SemanticMemory {
  /** Store a text with its vector. Fails if it can't be embedded or stored. A blank text is skipped. */
  remember(taskKey: string, scope: string, content: string, cancel?: Cancel): Promise<void>
  /** Nearest texts, best first. `k` defaults to 5, `minScore` to 0. Without a scope it searches all scopes of the task. */
  recall(taskKey: string, scope: string | undefined, query: string, options?: { k?: number; minScore?: number }, cancel?: Cancel): Promise<SemanticHit[]>
  forget(taskKey: string, scope: string, cancel?: Cancel): Promise<void>
}

export interface SemanticStoreOptions {
  /** Without one every write fails, and every recall finds nothing. */
  embedder?: Embedder | readonly Embedder[]
  routing?: RoutingOptions
  /** A recall without a scope needs its `listCollections`. */
  vectors: VectorStore
  /** Told when a recall fails, which then finds nothing. Defaults to a process warning. */
  log?: Log
}

/** Texts found by meaning. After a change of the embedding model, forget and remember them again. */
export function semanticStore(options: SemanticStoreOptions): SemanticMemory {
  onlyKnown('semanticStore', options, ['embedder', 'vectors', 'log', 'routing'] satisfies (keyof SemanticStoreOptions)[])
  const { vectors, log = warn } = options
  const embedder = selectEmbedder(options.embedder, undefined, log, options.routing)
  if (options.embedder && !Array.isArray(options.embedder) && !embedder) throw new ArgumentError('semanticStore needs an embedder with an embed function.')
  let isToldUnlistable = false

  async function embed(text: string, role: 'document' | 'query', cancel?: Cancel): Promise<Float32Array> {
    if (!embedder || embedder.available === false) throw new UnsupportedError('Semantic memory needs to embed. Pass an available `embedder` to `semanticStore`.')
    cancel?.signal?.throwIfAborted()
    const [vector, ...others] = await embedder.embed([text], role, cancel)
    if (!vector || others.length > 0) throw new Error(`the embedder returned ${vector ? others.length + 1 : 0} vectors for 1 text`)
    return Float32Array.from(vector)
  }

  /** Each scope gives its best `k`, so the best `k` of all are among them. */
  async function acrossScopes(taskKey: string, vector: Float32Array, k: number, minScore: number, cancel?: Cancel): Promise<SemanticHit[]> {
    if (!vectors.listCollections) {
      if (!isToldUnlistable) log({ level: 'warning', message: 'semantic memory: a recall with no scope searches every scope of the task, which needs `listCollections`; these vectors have none, so nothing was searched' })
      isToldUnlistable = true
      return []
    }
    const prefix = semanticPrefix(taskKey), found: Required<SemanticHit>[] = []
    for (const collection of await vectors.listCollections(prefix, cancel)) {
      // a graph engine that is named like the task has collections with the same beginning
      const scope = semanticScopeOf(collection, prefix)
      if (scope === undefined) continue
      cancel?.signal?.throwIfAborted()
      for (const { payload, score } of await vectors.search(collection, vector, k, undefined, cancel)) if (score >= minScore) found.push({ content: payload, score, scope })
    }
    return found.sort((a, b) => b.score - a.score || compareOrdinal(a.scope, b.scope) || compareOrdinal(a.content, b.content)).slice(0, k)
  }

  return {
    async remember(taskKey, scope, content, cancel) {
      if (isBlank(content)) return
      await vectors.upsert(semanticCollection(taskKey, scope), contentKey(content), await embed(content, 'document', cancel), content, cancel)
    },

    async recall(taskKey, scope, query, { k = 5, minScore = 0 } = {}, cancel) {
      if (isBlank(query) || k <= 0) return []
      try {
        const vector = await embed(query, 'query', cancel)
        if (scope === undefined) return await acrossScopes(taskKey, vector, k, minScore, cancel)
        return (await vectors.search(semanticCollection(taskKey, scope), vector, k, undefined, cancel)).filter(({ score }) => score >= minScore).map(({ payload, score }) => ({ content: payload, score }))
      } catch (error) {
        propagateStop(error, cancel)
        log({ level: 'warning', message: `semantic recall failed for ${taskKey}/${scope ?? ''}; returning nothing (embed again after a change of the model)`, error })
        return []
      }
    },

    async forget(taskKey, scope, cancel) {
      cancel?.signal?.throwIfAborted()
      await vectors.removeCollection(semanticCollection(taskKey, scope), cancel)
    },
  }
}

// ——— the engine ———

export interface SemanticOptions {
  /** Results of a recall that names no limit. Defaults to 10. */
  defaultK?: number
  /** Told when a recall fails, which then finds nothing. Defaults to a process warning. */
  log?: Log
}

export class SemanticMemoryEngine implements MemoryEngine {
  readonly name: string
  readonly supported: readonly Grade[] = ['associative']
  readonly #semantic: SemanticMemory
  readonly #defaultK: number
  readonly #log: Log

  constructor(name: string, semantic: SemanticMemory, options: SemanticOptions = {}) {
    if (!semantic) throw new ArgumentError(`Semantic engine '${name}' needs SemanticMemory.`)
    onlyKnown('semanticMemory', options, ['defaultK', 'log'] satisfies (keyof SemanticOptions)[])
    this.name = name
    this.#semantic = semantic
    this.#defaultK = options.defaultK ?? 10
    this.#log = options.log ?? warn
  }

  async remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
    refuseUnheld(write, this.name)
    refuseAuthoritative(write, this.name)
    const { taskKey, scope, content } = write
    await this.#semantic.remember(taskKey, scope, content, cancel)
    return { reference: { engine: this.name, id: contentId(taskKey, scope, content) }, ran: isBlank(content) ? [] : ['semantic'] }
  }

  async recall({ taskKey, scope, query, limit, spanChars }: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall> {
    requireCount(spanChars ?? 400, 1, 'MemoryQuery', 'spanChars', 'a passage of no characters shows nothing.')
    cancel?.signal?.throwIfAborted()
    if (query === undefined || isBlank(query) || (limit !== undefined && limit <= 0)) return emptyRecall()
    try {
      const hits = await this.#semantic.recall(taskKey, scope, query, { k: limit ?? this.#defaultK }, cancel)
      if (hits.length === 0) return emptyRecall()
      // by the scope it was written in, or the ID would name nothing that was
      const refOf = (hit: SemanticHit) => ({ engine: this.name, id: contentId(taskKey, hit.scope ?? scope ?? '', hit.content) })
      return { items: hits.map((hit) => plainItem(refOf(hit), hit.content, Math.min(Math.max(hit.score, 0), 1))), ran: ['semantic'] }
    } catch (error) {
      propagateStop(error, cancel)
      this.#log({ level: 'warning', message: `semantic recall failed for ${this.name}/${taskKey}; returning nothing`, error })
      return emptyRecall()
    }
  }

  /** One scope at a time. Without a scope it refuses, and deletes nothing. */
  async forget(taskKey: string, scope?: string, cancel?: Cancel): Promise<void> {
    if (scope === undefined) {
      throw new UnsupportedError(`Memory engine '${this.name}' is backed by a vector store addressed by task and scope and cannot forget every scope of a task at once: it has no way to enumerate which scopes exist. Call \`forget\` once per scope you know of. Nothing was removed, deliberately: reporting success here would leave the embeddings in place.`)
    }
    await this.#semantic.forget(taskKey, scope, cancel)
  }
}

/** An engine that finds by meaning. Holds associative entries only, each text once per scope, and none of them fades. */
export const semanticMemory = (name: string, semantic: SemanticMemory, options?: SemanticOptions): SemanticMemoryEngine => new SemanticMemoryEngine(name, semantic, options)
