// Reading a task of somebody else through several engines at once.

import type { MemoryView } from './engine.ts'
import { isCallerMistake, UnsupportedError } from './errors.ts'
import { isStopped } from './models.ts'
import { ranOf, refKey, type MemoryItem, type MemoryRef, type Source, type ViewItem, type ViewRecall } from './records.ts'
import { cutToBudget } from './text/budget.ts'

export const refuseView = (engine: string): UnsupportedError =>
  new UnsupportedError(`Memory engine '${engine}' holds no read-only view: it needs a graph member over a store that keeps revisions. Nothing was read.`)

export const emptyView = (): ViewRecall => ({ items: [], ran: [] })

/** The view that has the entry, as each names the engines it reads. */
export const viewWith = (views: readonly MemoryView[], { engine }: MemoryRef): MemoryView | undefined => views.find((view) => view.engines.includes(engine))

/** At most this many, authoritative items first and then the best matches. */
export function cutToLimit<T>(items: readonly T[], limit: number, itemOf: (one: T) => MemoryItem): T[] {
  const most = Math.max(limit, 0), rank = (one: T) => (itemOf(one).grade === 'authoritative' ? 1 : 0)
  // each member was asked for that many, so together they can have more. Their match signals aren't comparable, but the grade is
  return items.length <= most ? [...items] : items.toSorted((a, b) => rank(b) - rank(a) || itemOf(b).relevance - itemOf(a).relevance).slice(0, most)
}

/** Several views of one task side by side. */
export function joinedView(taskKey: string, views: readonly MemoryView[]): MemoryView {
  return {
    taskKey,
    engines: views.flatMap((view) => view.engines),

    async recall(query, cancel) {
      let items: ViewItem[] = []
      const ran: Source[] = []
      for (const view of views) {
        cancel?.signal?.throwIfAborted()
        try {
          const recall = await view.recall(query, cancel)
          items.push(...recall.items)
          ran.push(...recall.ran)
        } catch (error) {
          // one that fails costs its own share
          if (isStopped(cancel) || isCallerMistake(error)) throw error
        }
      }
      if (query.limit !== undefined) items = cutToLimit(items, query.limit, ({ item }) => item)
      if (query.charBudget !== undefined) {
        const kept = new Set(cutToBudget(items.map(({ item }) => item), query.charBudget).map(({ reference }) => refKey(reference)))
        items = items.filter(({ item }) => kept.has(refKey(item.reference)))
      }
      return items.length === 0 ? emptyView() : { items, ran: ranOf(...ran) }
    },

    async expand(reference, how, cancel) {
      return await viewWith(views, reference)?.expand(reference, how, cancel) ?? emptyView()
    },

    async revisionOf(reference, cancel) {
      return viewWith(views, reference)?.revisionOf(reference, cancel)
    },
  }
}
