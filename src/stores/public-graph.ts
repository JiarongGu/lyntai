import { cancellable, graphCalls } from './cancel.ts'
import { onlyKnown } from '../core/options.ts'
import type { GraphStore, GraphExport, GraphEdgeWrite, GraphLink, GraphNeighbour } from '../core/store.ts'
import type { AtOnce } from './graph-state.ts'
import type { Promised } from './postgres/client.ts'

const methods = {
  atomic: true, replacedBy: true,
  upsert: true, seed: true, neighbours: true, get: true, preceding: true, removeEdges: true, touch: true, link: true, linkMany: true, writeBack: true,
  prune: true, delete: true, forget: true, recordReviews: true, reviews: true, recordSubjects: true, nodesBySubject: true, knownSubjects: true,
  count: true, supersede: true, end: true, confirm: true, due: true, linksAmong: true, receipt: true, upsertKeyed: true, linkKeyed: true,
  confirmKeyed: true, endKeyed: true, supersedeWith: true, find: true, deleteIfUnchanged: true, exportTask: true, importNodes: true,
  importLinks: true, close: true,
} satisfies Record<keyof GraphStore, true>

type MethodsOf<T> = Pick<GraphStore, keyof T & keyof GraphStore | 'link'>
export type PublicGraph<T extends GraphStore> = ReturnType<T['upsert']> extends Promise<number> ? Promised<MethodsOf<T>> : AtOnce<MethodsOf<T>>

function checked(edges: readonly GraphEdgeWrite[]): void {
  for (const edge of edges) onlyKnown('edge', edge, ['from', 'to', 'kind', 'weight', 'symmetric', 'connects', 'accumulate'] satisfies (keyof GraphEdgeWrite)[])
}

function project<T>(answer: T | Promise<T>, read: (value: T) => T): T | Promise<T> {
  return answer instanceof Promise ? answer.then(read) : read(answer)
}

function neighbours(rows: GraphNeighbour[]): GraphNeighbour[] {
  return rows.map(({ node, from, kind, weight, age, ages }) => ({ node, from, kind, weight, age, ages }))
}

function exported(task: GraphExport): GraphExport {
  return { ...task, links: task.links.map(({ from, to, kind, weight, age, ages, connects }) => ({ from, to, kind, weight, age, ages, connects })) }
}

/** Built-in adapters return plain objects whose functions close over the store. */
export function asGraph<T extends GraphStore>(store: T): PublicGraph<T> {
  const graph: GraphStore = Object.fromEntries(Object.entries(store).filter(([method]) => Object.hasOwn(methods, method))) as GraphStore
  if (store.atomic) graph.atomic = (work, cancel) => store.atomic!(within => work(asGraph(within)), cancel)
  graph.link = (engine, from, to, kind, weight, symmetric, cancel) => store.linkMany(engine, [{ from, to, kind, weight, symmetric }], cancel)
  graph.linkMany = (engine, edges) => {
    checked(edges)
    return store.linkMany(engine, edges)
  }
  graph.writeBack = (engine, work) => {
    checked(work.edges)
    return store.writeBack(engine, work)
  }
  graph.neighbours = (...args) => project(store.neighbours(...args), neighbours)
  if (store.exportTask) graph.exportTask = (...args) => project(store.exportTask!(...args), exported)
  if (store.importLinks) graph.importLinks = (engine, links) => {
    for (const link of links) onlyKnown('link', link, ['from', 'to', 'kind', 'weight', 'ages', 'age', 'connects'] satisfies (keyof GraphLink)[])
    return store.importLinks!(engine, links)
  }
  return cancellable(graph, graphCalls) as PublicGraph<T>
}
