// What the tests of what a graph engine writes are made with: stores that can do less than ours, that fail or that keep one waiting.

import type { GraphMemory } from '../../../src/core/graph/engine.ts'
import type { MemoryQuery, MemoryRecall, MemoryRef, MemoryWrite, Reading, Source } from '../../../src/core/records.ts'
import type { GraphNeighbour, GraphStore } from '../../../src/core/store.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say } from '../engine-fakes.ts'
import { idOf } from '../recall/helpers.ts'

const month = (number: string): Date => new Date(`2026-${number}-01T00:00:00Z`)
export const [jan, feb, mar, jun, jul] = [month('01'), month('02'), month('03'), month('06'), month('07')]
export const day = 86_400_000
export const later = (date: Date, milliseconds: number): Date => new Date(date.getTime() + milliseconds)

// ——— what is said and asked ———

/** A write that began to hold in January. */
export const fact = (content: string, write: Partial<MemoryWrite> = {}): MemoryWrite => say(content, { validFrom: jan, ...write })
/** A query for whole entries of the time asked about. */
export const reading = (query: string, validity?: Reading, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, detail: 'full', ...(validity !== undefined && { validity }), ...more })
export const contents = ({ items }: MemoryRecall): string[] => items.map((item) => item.content!).sort()

/** The text of an export. */
export async function exported(engine: Pick<GraphMemory, 'export'>, scope: string | undefined = 's'): Promise<string> {
  let text = ''
  await engine.export('t', scope, (line) => { text += line })
  return text
}
export const linesOf = (text: string): Record<string, unknown>[] => text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>)

export const took = ({ ran }: { ran: readonly Source[] }, source: Source): boolean => ran.includes(source)

/** Whether an error is of exactly this kind and says all of this. */
export const thrown = (kind: abstract new (...given: never[]) => Error, ...says: string[]) => (error: Error): boolean => error.constructor === kind && says.every((text) => error.message.includes(text))

// ——— stores ———

const required = [
  'upsert', 'seed', 'neighbours', 'get', 'preceding', 'removeEdges', 'touch', 'linkMany', 'prune', 'delete', 'forget', 'recordReviews', 'reviews', 'recordSubjects', 'nodesBySubject', 'knownSubjects',
] as const satisfies (keyof GraphStore)[]
const timed = ['supersede'] as const, ending = [...timed, 'end'] as const, checking = [...ending, 'confirm', 'due'] as const
const superseding = [...checking, 'linksAmong', 'receipt', 'upsertKeyed', 'linkKeyed', 'confirmKeyed', 'endKeyed', 'supersedeWith'] as const
/** What a store can have beside the methods that every store has. */
export const abilities = { timed, ending, checking, superseding, carrying: ['exportTask', 'importNodes', 'importLinks'] } as const satisfies Record<string, readonly (keyof GraphStore)[]>

export const pick = <K extends keyof GraphStore>(store: GraphStore, names: readonly K[]): Pick<GraphStore, K> => Object.fromEntries(names.map((name) => [name, store[name]])) as Pick<GraphStore, K>

/** A store that has no more than every store has, and what a test gives it. What is learned reaches it one part at a time. */
export function plainStore(more: Partial<GraphStore> = {}, inner: GraphStore = memoryGraph()): GraphStore {
  const store: GraphStore = {
    ...pick(inner, required),
    async writeBack(engine, { touches, edges, reviews, reviewLogCap }) {
      if (touches.length > 0) await store.touch(engine, touches)
      if (edges.length > 0) await store.linkMany(engine, edges)
      if (reviews.length > 0) await store.recordReviews(engine, reviews, reviewLogCap)
    },
    ...more,
  }
  return store
}

export const outOfTime = 'the request was canceled due to its own time limit'
export const sawTheCaller = 'the store saw that the caller stopped the call'

/**
 * A store whose own time limit runs out in these methods. With `caller` it is the caller who stops the call just then, and the
 * store that notices.
 */
export function timingOut(methods: readonly (keyof GraphStore)[], caller?: AbortController): { store: GraphStore; readonly timedOut: number } {
  let timedOut = 0
  const fail = (): never => {
    timedOut++
    throw stoppedBy(caller)
  }
  return { store: plainStore(Object.fromEntries(methods.map((name) => [name, fail]))), get timedOut() { return timedOut } }
}

export function stoppedBy(caller: AbortController | undefined): Error {
  caller?.abort()
  return new DOMException(caller ? sawTheCaller : outOfTime, 'AbortError')
}

/** A store that counts the calls that link, and what they write. */
export function countingLinks(): { store: GraphStore; readonly calls: number; readonly edges: number } {
  let calls = 0, written = 0
  const inner = memoryGraph(), store = plainStore({
    linkMany(engine, edges) {
      calls++
      written += edges.length
      inner.linkMany(engine, edges)
    },
  }, inner)
  return { store, get calls() { return calls }, get edges() { return written } }
}

export const noSubjects = (): GraphStore => plainStore({ recordSubjects() { throw new Error('the subject index is unavailable') } })

// ——— links ———

export const linksFrom = async (store: GraphStore, reference: MemoryRef, limitPerKind = 50): Promise<GraphNeighbour[]> => store.neighbours(reference.engine, 't', { ids: [idOf(reference)], limitPerKind })
/** The links of some entries as `[from, kind, to, weight]`, in an order of their own. */
export async function linksOf(store: GraphStore, entries: readonly MemoryRef[]): Promise<[from: number, kind: string, to: number, weight: number][]> {
  const links = (await Promise.all(entries.map((entry) => linksFrom(store, entry)))).flat()
  return links.map(({ from, kind, node, weight }): [number, string, number, number] => [from, kind, node.id, weight]).sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) || a[2] - b[2])
}

// ——— vectors ———

type Vectors = ReturnType<typeof memoryVectors>

/** Vectors that can be searched and nothing more: they are neither listed nor read back. */
export const searchedOnly = ({ upsert, search, delete: remove, removeCollection }: VectorStore = memoryVectors()): VectorStore => ({ upsert, search, delete: remove, removeCollection })
export const unlisted = ({ listCollections: _, ...vectors }: Vectors = memoryVectors()): VectorStore & Pick<Vectors, 'get'> => vectors

/** Vectors that can't be written. */
export function writeHostile(): { vectors: VectorStore; readonly upserts: number } {
  let upserts = 0
  return { vectors: { ...searchedOnly(), upsert() { upserts++; throw new Error('the vector store is read-only') } }, get upserts() { return upserts } }
}

/** A gate that somebody waits at until it is opened. */
export interface Gate {
  /** Somebody waits. */
  reached: Promise<void>
  open(): void
  wait(): Promise<void>
}
export function gate(): Gate {
  const reached = Promise.withResolvers<void>(), opened = Promise.withResolvers<void>()
  return { reached: reached.promise, open: opened.resolve, wait() { reached.resolve(); return opened.promise } }
}

/** Vectors whose next write waits at a gate, once it was told to. */
export function parking(): { vectors: VectorStore & Pick<Vectors, 'get'>; parkNext(): void; gate: Gate } {
  const inner = unlisted(), at = gate()
  let parksNext = false
  return {
    gate: at,
    parkNext() { parksNext = true },
    vectors: {
      ...inner,
      async upsert(...given) {
        const parks = parksNext
        parksNext = false
        if (parks) await at.wait()
        await inner.upsert(...given)
      },
    },
  }
}

/** Whether a call is still going on after everything that could run did. */
export async function isWaiting(call: Promise<unknown>): Promise<boolean> {
  let isDone = false
  call.then(() => { isDone = true }, () => { isDone = true })
  for (let i = 0; i < 5; i++) await new Promise((next) => setImmediate(next))
  return !isDone
}
