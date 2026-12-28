import type { Cancel } from '../core/models.ts'
import type { Calls } from '../core/store.ts'
import type { CuratedStore, VectorStore, WordStore } from '../core/stores.ts'

export { graphCalls } from '../core/store.ts'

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
