// Engines and stores that do no more than a test asks of them.

import type { MemoryEngine } from '../../src/core/engine.ts'
import { UnsupportedError } from '../../src/core/errors.ts'
import type { Embedder, Log, Notice } from '../../src/core/models.ts'
import type { Grade, MemoryItem, MemoryRecall, MemoryWrite, Source } from '../../src/core/records.ts'
import type { SemanticMemory } from '../../src/core/semantic.ts'
import type { CuratedEntry, CuratedFilter, CuratedStore, LogEntry, WordStore } from '../../src/core/stores.ts'

export const both: readonly Grade[] = ['associative', 'authoritative']

export const itemOf = (engine: string, id: string, item: Partial<MemoryItem> = {}): MemoryItem =>
  ({ reference: { engine, id }, headline: id, content: id, grade: 'associative', relevance: 1, retrievability: 1, degree: 0, ...item })
export const say = (content: string, write: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 't', scope: 's', content, ...write })

export async function allOf<T>(source: AsyncIterable<T>): Promise<T[]> {
  const all: T[] = []
  for await (const one of source) all.push(one)
  return all
}

/** A log that keeps what it is told. */
export function noting(): { log: Log; notices: Notice[] } {
  const notices: Notice[] = []
  return { notices, log: (notice) => { notices.push(notice) } }
}

const contains = (text: string, part: string): boolean => text.toLowerCase().includes(part.toLowerCase())

// ——— stores ———

export function fakeWords(): WordStore {
  let entries: LogEntry[] = [], next = 1
  return {
    remember(taskKey, scope, content) {
      if (!entries.some((e) => e.taskKey === taskKey && e.scope === scope && e.content === content)) entries.push({ id: next++, taskKey, scope, content, createdAt: new Date() })
    },
    recall: (taskKey, scope, query, limit) => entries.filter((e) => e.taskKey === taskKey && (scope === undefined || e.scope === scope) && (!query?.trim() || contains(e.content, query))).slice(0, limit),
    forget(taskKey, scope) { entries = entries.filter((e) => e.taskKey !== taskKey || (scope !== undefined && e.scope !== scope)) },
    prune: () => 0,
  }
}

export function fakeCurated(): CuratedStore {
  let entries: CuratedEntry[] = [], next = 1
  const pick = ({ kind, taskKey, scope, enabledOnly, limit }: CuratedFilter, text = '') =>
    entries.filter((e) => contains(e.content, text) && (kind === undefined || e.kind === kind) && (taskKey === undefined || e.taskKey === taskKey) && (scope === undefined || e.scope === scope) && (!enabledOnly || e.enabled)).slice(0, limit)
  return {
    add({ kind, content, enabled = true, taskKey, scope, dedup, metadata }) {
      const held = dedup ? entries.find((e) => e.kind === kind && e.content === content && e.taskKey === taskKey && e.scope === scope) : undefined
      if (held) return held.id
      const now = new Date()
      entries.push({ id: next, kind, content, enabled, createdAt: now, updatedAt: now, taskKey, scope, metadata, revision: 1 })
      return next++
    },
    update: () => 'not-found',
    remove(id) {
      const before = entries.length
      entries = entries.filter((e) => e.id !== id)
      return entries.length < before
    },
    get: (id) => entries.find((e) => e.id === id),
    list: (filter = {}) => pick(filter),
    search: (query, filter = {}) => (query.trim() ? pick(filter, query) : []),
    forComposition: (taskKey, scopes, enabledOnly = true) => entries.filter((e) => (e.taskKey ?? taskKey) === taskKey && (scopes.length === 0 || !e.scope || scopes.includes(e.scope)) && (!enabledOnly || e.enabled)),
  }
}

export function fakeSemantic(): SemanticMemory {
  let entries: { taskKey: string; scope: string; content: string }[] = []
  return {
    async remember(taskKey, scope, content) {
      if (!entries.some((e) => e.taskKey === taskKey && e.scope === scope && e.content === content)) entries.push({ taskKey, scope, content })
    },
    recall: async (taskKey, scope, query, { k = 5 } = {}) =>
      entries.filter((e) => e.taskKey === taskKey && (scope === undefined || e.scope === scope) && contains(e.content, query)).slice(0, k).map((e) => ({ content: e.content, score: 0.9, ...(scope === undefined && { scope: e.scope }) })),
    async forget(taskKey, scope) { entries = entries.filter((e) => e.taskKey !== taskKey || e.scope !== scope) },
  }
}

// ——— models ———

/** Counts the words of a text, each at a place of its own. Two texts are alike by the words they share. */
export function wordEmbedder(dimension = 64): Embedder {
  const placeOf = (word: string): number => {
    let hash = 2_166_136_261
    for (let i = 0; i < word.length; i++) hash = Math.imul(hash ^ word.charCodeAt(i), 16_777_619)
    return (hash & 0x7fffffff) % dimension
  }
  return {
    model: 'words',
    embed: async (texts) => texts.map((text) => {
      const vector = new Float32Array(dimension)
      for (const word of text.toLowerCase().split(/\s+/).filter(Boolean)) vector[placeOf(word)]! += 1
      return vector
    }),
  }
}

export const mapEmbedder = (vectors: Record<string, number[]>): Embedder => ({ model: 'map', embed: async (texts) => texts.map((text) => vectors[text] ?? [0, 0, 1]) })

// ——— engines ———

const nothing = async (): Promise<MemoryRecall> => ({ items: [], ran: [] })
const writing = (name: string, source: Source): MemoryEngine['remember'] => async (write) => ({ reference: { engine: name, id: write.content }, ran: [source] })

/** Returns the same whatever is asked. */
export const staticEngine = (name: string, items: MemoryItem[], { ran = ['lexical'], supported = ['associative'], answered }: { ran?: Source[]; supported?: readonly Grade[]; answered?: boolean } = {}): MemoryEngine => ({
  name, supported,
  remember: async () => { throw new UnsupportedError(`'${name}' is a read-only test engine.`) },
  async recall(_query, cancel) {
    cancel?.signal?.throwIfAborted()
    return items.length === 0 && answered === undefined ? { items: [], ran: [] } : { items, ran, ...(answered !== undefined && { answered }) }
  },
})

export const faultingEngine = (name: string): MemoryEngine => ({ name, supported: ['associative'], remember: async () => { throw new Error('boom') }, recall: async () => { throw new Error('boom') } })

/** Keeps the writes it gets, and returns the items it was given. */
export class RecordingEngine implements MemoryEngine {
  readonly name: string
  readonly supported: readonly Grade[]
  readonly writes: MemoryWrite[] = []
  readonly items: MemoryItem[] = []

  constructor(name: string, supported: readonly Grade[] = ['associative']) {
    this.name = name
    this.supported = supported
  }

  returning(headline: string, grade: Grade, relevance: number): this {
    this.items.push(itemOf(this.name, headline, { content: undefined, grade, relevance }))
    return this
  }

  remember: MemoryEngine['remember'] = async (write) => {
    this.writes.push(write)
    return { reference: { engine: this.name, id: String(this.writes.length) }, ran: ['lexical'] }
  }

  recall: MemoryEngine['recall'] = async (_query, cancel) => {
    cancel?.signal?.throwIfAborted()
    return this.items.length === 0 ? { items: [], ran: [] } : { items: this.items, ran: ['lexical'] }
  }
}

export const expandableEngine = (name: string): MemoryEngine => ({
  name, supported: both, remember: writing(name, 'graph'), recall: nothing,
  expand: async ({ reference }) => ({ items: [{ ...itemOf(name, `expanded ${reference.id}`, { degree: 1 }), reference }], ran: ['graph'] }),
})

export type Asked = { taskKey: string; scope?: string }
export function forgettableEngine(name: string, pruneCount = 0): MemoryEngine & { prunes: Asked[]; forgets: Asked[] } {
  const prunes: Asked[] = [], forgets: Asked[] = []
  return {
    name, supported: both, prunes, forgets, remember: writing(name, 'graph'), recall: nothing,
    async prune(taskKey, { scope } = {}) {
      prunes.push({ taskKey, scope })
      return pruneCount
    },
    async forget(taskKey, scope) { forgets.push({ taskKey, scope }) },
  }
}

export function forgetOnlyEngine(name: string): MemoryEngine & { forgets: Asked[] } {
  const forgets: Asked[] = []
  return { name, supported: ['associative'], forgets, remember: writing(name, 'semantic'), recall: nothing, async forget(taskKey, scope) { forgets.push({ taskKey, scope }) } }
}
