import type { GraphStore } from '../core/store.ts'

const methods = {
  upsert: true, seed: true, neighbours: true, get: true, preceding: true, removeEdges: true, touch: true, linkMany: true, writeBack: true,
  prune: true, delete: true, forget: true, recordReviews: true, reviews: true, recordSubjects: true, nodesBySubject: true, knownSubjects: true,
  count: true, supersede: true, end: true, confirm: true, due: true, linksAmong: true, receipt: true, upsertKeyed: true, linkKeyed: true,
  confirmKeyed: true, endKeyed: true, supersedeWith: true, find: true, deleteIfUnchanged: true, exportTask: true, importNodes: true,
  importLinks: true, close: true,
} satisfies Record<keyof GraphStore, true>

export type PublicGraph<T extends GraphStore> = Pick<T, keyof T & keyof GraphStore>

/** Built-in adapters return plain objects whose functions close over the store. */
export function asGraph<T extends GraphStore>(store: T): PublicGraph<T> {
  return Object.fromEntries(Object.entries(store).filter(([method]) => Object.hasOwn(methods, method))) as PublicGraph<T>
}
