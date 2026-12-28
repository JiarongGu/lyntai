import type { Cancel } from '../core/models.ts'
import type { GraphStore } from '../core/store.ts'
import type { CuratedStore, VectorStore, WordStore } from '../core/stores.ts'

// Counts include the final cancellation argument. Check these against the interface, including optional parameters.
type Calls<T> = {
  [K in Exclude<keyof T, 'close'>]-?: NonNullable<T[K]> extends (...args: infer P) => unknown ? Required<P>['length'] : never
}

export const graphCalls = {
  upsert: 2, seed: 6, neighbours: 4, get: 3, preceding: 4, removeEdges: 5,
  touch: 3, link: 7, linkMany: 3, writeBack: 3, prune: 7, delete: 3,
  forget: 4, recordReviews: 4, reviews: 2, recordSubjects: 4, nodesBySubject: 6, knownSubjects: 5,
  count: 4, supersede: 3, end: 3, confirm: 3, due: 7, linksAmong: 5,
  receipt: 5, upsertKeyed: 3, linkKeyed: 7, confirmKeyed: 4, endKeyed: 4, supersedeWith: 6,
  find: 6, deleteIfUnchanged: 3, exportTask: 4, importNodes: 4, importLinks: 3,
} satisfies Calls<GraphStore>

export const wordCalls = {
  remember: 5, recall: 5, forget: 3, prune: 3,
} satisfies Calls<WordStore>

export const curatedCalls = {
  add: 2, update: 4, remove: 2, get: 2, list: 2, search: 3,
  forComposition: 4,
} satisfies Calls<CuratedStore>

export const vectorCalls = {
  upsert: 5, search: 5, delete: 3, removeCollection: 2, listCollections: 2, get: 3,
  idsIn: 2,
} satisfies Calls<VectorStore>

/** Check before entering a store step. A transaction that has started must finish or roll back. */
export function cancellable<T extends object>(store: T, calls: Record<string, number>): T {
  const result = { ...store }
  for (const [name, count] of Object.entries(calls)) {
    const method = Reflect.get(store, name)
    if (typeof method !== 'function') continue
    Reflect.set(result, name, (...args: unknown[]) => {
      const cancel = args[count - 1] as Cancel | undefined
      cancel?.signal?.throwIfAborted()
      return Reflect.apply(method, store, args)
    })
  }
  return result
}
