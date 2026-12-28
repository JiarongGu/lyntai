import { isBlank } from '../text/search-terms.ts'
import { checkedTime } from '../time.ts'
// A memory of linked entries that fade unless they are used. How it reads, writes and keeps them is in the files beside this one.

import type { MemoryEngine, MemoryView, Permits, Pruning } from '../engine.ts'
import { ArgumentError, UnsupportedError } from '../errors.ts'
import type { Cancel } from '../models.ts'
import type {
  Confirmation, ConfirmResult, Ending, EndResult, Expansion, ExportResult, Grade, GraphCounts, ImportResult, MemoryItem, MemoryQuery, MemoryRecall, MemoryRef, MemoryWrite, MemoryWriteResult, Receipt, ReindexResult, Relation,
  Supersession, SupersessionResult, UpdateCandidate,
} from '../records.ts'
import type { GraphStore } from '../store.ts'
import { refuseView } from '../view.ts'
import * as changing from './changing.ts'
import { batch, type BatchChange, type BatchResult } from './batch.ts'
import { bounded, GraphCore, grades } from './core.ts'
import * as keeping from './keeping.ts'
import type { GraphOptions, GraphParts } from './options.ts'
import * as reading from './reading.ts'
import { run } from './steps.ts'
import { graphView } from './view.ts'
import { atomicIn, checkKey, holdsNoOccurrence, keyedIn, receiptOf, remember, supersede } from './writing.ts'

export type { GraphOptions, GraphParts } from './options.ts'

const cores = new WeakMap<GraphMemory, GraphCore>()
/** The parts of an engine, for what stands on it within this package. */
export const coreOf = (memory: GraphMemory): GraphCore => cores.get(memory)!

/** Commit explicit changes to one graph and task. No model, vector index or automatic linking calls. */
export function graphBatch(memory: GraphMemory, taskKey: string, changes: readonly BatchChange[], cancel?: Cancel): Promise<BatchResult[]> {
  return batch(coreOf(memory), taskKey, changes, cancel)
}

/** Keep entries in a graph store. Every option and part has a default. */
export const graphMemory = (name: string, store: GraphStore, options?: GraphOptions, parts?: GraphParts): GraphMemory => new GraphMemory(name, store, options, parts)

export class GraphMemory implements MemoryEngine {
  readonly name: string
  readonly supported: readonly Grade[] = grades
  readonly #core: GraphCore

  constructor(name: string, store: GraphStore, options?: GraphOptions, parts?: GraphParts) {
    this.name = name
    this.#core = new GraphCore(name, store, options, parts)
    if (this.#core.options.includePredecessors && !store.replacedBy) throw new UnsupportedError('includePredecessors requires a graph store with replacedBy.')
    cores.set(this, this.#core)
  }

  get holdsValidity(): boolean { return this.#core.store.supersede !== undefined }
  get holdsOccurrences(): boolean { return this.#core.store.find !== undefined }
  get holdsReceipts(): boolean { return keyedIn(this.#core) !== undefined }
  get holdsSupersession(): boolean { return atomicIn(this.#core) !== undefined }
  get holdsView(): boolean { return this.#core.store.end !== undefined }
  /** Whether a check of an entry can be recorded. */
  get holdsConfirmation(): boolean { return this.#core.store.confirm !== undefined }
  /** Whether a task can be exported and imported with all that is known of its entries. */
  get carries(): boolean { return keeping.carries(this.#core.store) }

  /** Every write is embedded, and no channel searches by meaning. */
  get embedsWithoutSeeding(): boolean { return this.#core.vectors.enriches && !this.#core.mightSeed('semantic') }
  /** Every write is annotated, and no channel finds an entry by its subjects. */
  get recordsSubjectsWithoutSeeding(): boolean { return this.#core.annotate !== undefined && !this.#core.mightSeed('subject') }
  /** A provider was selected but the graph has nowhere to keep its vectors. */
  get pinsWithoutIndex(): boolean { return !isBlank(this.#core.options.vectorProviderId) && !this.#core.vectors.isWired }

  async remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
    return remember(this.#core.forCall(cancel), write, cancel)
  }

  async supersede(supersession: Supersession, cancel?: Cancel): Promise<SupersessionResult> {
    cancel?.signal?.throwIfAborted()
    return supersede(this.#core.forCall(cancel), supersession, cancel)
  }

  async recall(query: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall> {
    const core = this.#core.forCall(cancel), read = await reading.recall(core, query, {}, cancel)
    return core.options.includePredecessors ? reading.withPredecessors(core, read, cancel) : read.recall
  }

  async expand(expansion: Expansion, cancel?: Cancel): Promise<MemoryRecall> {
    const core = this.#core.forCall(cancel), read = await reading.expand(core, expansion, {}, cancel)
    return core.options.includePredecessors ? reading.withPredecessors(core, read, cancel) : read.recall
  }

  async findUpdates(write: MemoryWrite, limit = 10, cancel?: Cancel): Promise<UpdateCandidate[]> {
    const core = this.#core.forCall(cancel)
    return (await reading.findUpdates(core, write, limit, {}, cancel)).map(({ node, score, byWords, byMeaning }) => {
      const { recheck: _, confirmedAt: _c, ...item } = core.itemOf(node, { content: node.content, relevance: score })
      return { item, byWords, byMeaning }
    })
  }

  async find(taskKey: string, scope: string, content: string, occurrence?: string, cancel?: Cancel): Promise<MemoryItem | undefined> {
    cancel?.signal?.throwIfAborted()
    const core = this.#core.forCall(cancel), { store, name } = core
    if (!store.find) throw holdsNoOccurrence(core, 'an entry could not be told from another')
    const node = await store.find(name, taskKey, scope, content, occurrence)
    return node && core.opened(node)
  }

  async end(taskKey: string, entry: MemoryRef, ending: Ending, cancel?: Cancel): Promise<EndResult> {
    cancel?.signal?.throwIfAborted()
    return run(changing.end(this.#core.forCall(cancel), taskKey, entry, ending))
  }

  async confirm(taskKey: string, entry: MemoryRef, confirmation: Confirmation, cancel?: Cancel): Promise<ConfirmResult> {
    cancel?.signal?.throwIfAborted()
    return run(changing.confirm(this.#core.forCall(cancel), taskKey, entry, confirmation))
  }

  async due(taskKey: string, notConfirmedSince: Date, { scope, limit = 50 }: { scope?: string; limit?: number } = {}, cancel?: Cancel): Promise<MemoryItem[]> {
    cancel?.signal?.throwIfAborted()
    const core = this.#core.forCall(cancel), { store, name, now } = core
    checkedTime(notConfirmedSince)
    if (!store.due) throw new UnsupportedError(`Memory engine '${name}' cannot answer what is due: its store has no \`due\`.`)
    return (await store.due(name, taskKey, scope, notConfirmedSince, now(), bounded(limit))).map((node) => core.opened(node))
  }

  async relate(taskKey: string, from: MemoryRef, to: MemoryRef, relation: Relation, operationKey?: string, cancel?: Cancel): Promise<Receipt | undefined> {
    cancel?.signal?.throwIfAborted()
    return run(changing.relate(this.#core.forCall(cancel), taskKey, from, to, relation, operationKey))
  }

  async receipt(taskKey: string, key: string, cancel?: Cancel): Promise<Receipt | undefined> {
    cancel?.signal?.throwIfAborted()
    checkKey(key)
    const core = this.#core.forCall(cancel), store = keyedIn(core)
    if (!store) throw new UnsupportedError(`Memory engine '${this.name}' holds no receipts: its store has no keyed calls.`)
    const held = await store.receipt(this.name, taskKey, key, this.#core.now())
    return held && receiptOf(core, held, false)
  }

  async link(from: MemoryRef, to: MemoryRef, how?: { kind?: string; weight?: number; symmetric?: boolean }, cancel?: Cancel): Promise<void> {
    cancel?.signal?.throwIfAborted()
    return run(changing.link(this.#core.forCall(cancel), from, to, how))
  }

  async relink(taskKey: string, which?: { scope?: string; kinds?: readonly string[] }, cancel?: Cancel): Promise<number> {
    return keeping.relink(this.#core.forCall(cancel), taskKey, which, cancel)
  }

  async prune(taskKey: string, which?: Pruning, cancel?: Cancel): Promise<number> {
    return keeping.prune(this.#core.forCall(cancel), taskKey, which, cancel)
  }

  async count(taskKey: string, which?: { scope?: string; minRetrievability?: number }, cancel?: Cancel): Promise<GraphCounts | undefined> {
    cancel?.signal?.throwIfAborted()
    return keeping.count(this.#core.forCall(cancel), taskKey, which)
  }

  async forget(taskKey: string, scope?: string, cancel?: Cancel): Promise<void> {
    cancel?.signal?.throwIfAborted()
    return keeping.forget(this.#core.forCall(cancel), taskKey, scope, cancel)
  }

  async reindex(taskKey: string, scope?: string, cancel?: Cancel): Promise<ReindexResult> {
    return keeping.reindex(this.#core.forCall(cancel), taskKey, scope, cancel)
  }

  async export(taskKey: string, scope: string | undefined, write: (line: string) => void | Promise<void>, cancel?: Cancel): Promise<ExportResult> {
    return keeping.exportTo(this.#core.forCall(cancel), taskKey, scope, write, cancel)
  }

  async import(taskKey: string, scope: string | undefined, lines: Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<ImportResult> {
    return keeping.importFrom(this.#core.forCall(cancel), taskKey, scope, lines, cancel)
  }

  viewOf(taskKey: string, permits?: Permits): MemoryView {
    if (isBlank(taskKey)) throw new ArgumentError('taskKey is blank')
    if (!this.holdsView) throw refuseView(this.name)
    return graphView(this.#core, taskKey, permits)
  }
}
