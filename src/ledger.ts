// What accepting a dream did to entries that were there before it, noted step by step in the record of that dream. It is taken back by the
// same steps, the last first, and not by what can still be seen of them: a note, or an entry that took a place, may be gone by then.

import type { Node, Store } from './store.ts'

export type Step = {
  /** The entry of the dream that did it. */
  entry: number
} & (
  | { did: 'ended' | 'restored'; id: number; by: number; at: string }
  | { did: 'retired'; id: number }
  | { did: 'tied'; id: number; by: number }
)

/** Why an entry ended that nobody found wrong, only what it was built on. */
export const retired = 'what it was built on was taken back'

/**
 * Takes steps back, the last first. What a person said since stands: where they replaced or ended an entry of the dream, `own`, they spoke of
 * all it stood for. Says which entries were gone, and what it did itself, for whoever has to take that back in turn.
 */
export function revert(store: Store, steps: Step[], own: Set<number>): { steps: Step[]; missing: number[] } {
  const done: Step[] = [], missing: number[] = []
  for (const step of steps.toReversed()) {
    if (step.did === 'retired') store.unretire(step.id, retired)
    else if (step.did === 'tied') {
      if (!store.linkedBy(step.id, step.by, step.entry)) store.untie(step.id, step.by, 'dreamt')
    } else {
      const node = store.node(step.id)
      if (!node) missing.push(step.id)
      else if (step.did === 'restored') {
        if (!node.validity?.end && store.node(step.by)) store.supersede(step.id, step.by, new Date(step.at))
      } else if (node.validity?.supersededBy === step.by) {
        store.restore(step.id, step.by)
        done.push({ ...step, did: 'restored' })
        const since = own.has(step.by) ? store.node(step.by)?.validity : undefined
        if (since?.supersededBy !== undefined) store.supersede(step.id, since.supersededBy, since.end!)
        else if (since?.endedReason !== undefined && since.endedReason !== retired) store.end(step.id, since.endedReason, since.end!)
      }
    }
  }
  return { steps: done, missing }
}

/**
 * Ends what dreams built on these entries, and what was built on that, after taking back what each of those did. The next dream makes them
 * anew, from the originals and from what came `instead`.
 */
export function retire(store: Store, ids: number[], instead: number[], now: Date, entry = 0): Step[] {
  const built = new Set<number>(), steps: Step[] = []
  for (let next = store.builtOn(ids); next.length > 0; next = store.builtOn(next).filter((id) => !built.has(id))) for (const id of next) built.add(id)
  for (const id of [...built].sort((a, b) => b - a)) {
    steps.push(...revert(store, stepsOf(store, store.node(id)!), new Set([id])).steps.map((step) => ({ ...step, entry })))
    // unless somebody replaced or ended it meanwhile
    if (store.node(id)!.validity?.end) continue
    store.end(id, retired, now)
    store.noteAgain(id, [...new Set([...originalsOf(store, id), ...instead])])
    steps.push({ did: 'retired', id, entry })
  }
  return steps
}

/** What one entry of a dream did. */
export function stepsOf(store: Store, node: Node): Step[] {
  const record = Number(node.metadata?.['dream.id'])
  return store.record(record).steps.filter((step) => step.entry === node.id)
}

/** What people said that an entry comes from, through whatever dreams. */
function originalsOf(store: Store, id: number): number[] {
  const sources = store.some((store.sources([id]).get(id) ?? []).map((s) => s.id))
  return sources.flatMap((n) => (n.metadata?.['dream.id'] === undefined ? [n.id] : originalsOf(store, n.id)))
}
