// A task as somebody else may read it.

import type { MemoryView, Permits } from '../engine.ts'
import { isValidAt, type MemoryRecall, type Standing, type Validity, type ViewRecall } from '../records.ts'
import { emptyView } from '../view.ts'
import { idIn, revisionOf, type GraphCore } from './core.ts'
import { expand, recall } from './reading.ts'

const standingOf = (validity: Validity | undefined, now: Date): Standing => (!validity || isValidAt(validity, now) ? 'current' : validity.from && validity.from > now ? 'not-yet-valid' : 'ended')

/** Nothing that is read through it is learned from. `permits` is asked before an entry is opened by its reference, not of what a recall finds. */
export function graphView(core: GraphCore, taskKey: string, permits?: Permits): MemoryView {
  const seen = ({ items, ran }: MemoryRecall): ViewRecall => {
    if (items.length === 0) return emptyView()
    const now = core.now()
    return { items: items.map((item) => ({ item, sourceTask: taskKey, standing: standingOf(item.validity, now) })), ran }
  }
  return {
    taskKey,
    engines: [core.name],
    recall: async (query, cancel) => seen((await recall(core.forCall(cancel), { ...query, taskKey, explain: false, spanChars: undefined }, { learns: false }, cancel)).recall),
    async expand(reference, how = {}, cancel) {
      if (permits && !await permits(reference)) return emptyView()
      return seen((await expand(core.forCall(cancel), { ...how, reference, taskKey }, { learns: false }, cancel)).recall)
    },
    async revisionOf(reference, cancel) {
      if (permits && !await permits(reference)) return undefined
      cancel?.signal?.throwIfAborted()
      const id = core.owns(reference) ? idIn(reference.id) : undefined, node = id === undefined ? undefined : await core.store.get(core.name, id, cancel)
      return node?.taskKey === taskKey ? revisionOf(node) : undefined
    },
  }
}
