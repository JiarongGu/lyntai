// Which links to follow, and which first.

import { onlyKnown, ranges, requireNumber } from '../options.ts'
import { orderKinds } from './contracts.ts'
import type { Traversal } from './contracts.ts'

/** Without `capTotal` one read brings at most this many times its limit. */
export const kindsPerRead = 8

/** A count that a store can take: SQL has no `Infinity`. */
export const bounded = (count: number): number => Math.min(count, 2 ** 31 - 1)

export interface KindWeightedOptions {
  /** Weight of every kind not named. 0 follows only the named ones. Defaults to 1. */
  otherKinds?: number
  /** Read no more links than the limit in all, before any is weighed, so a common kind can crowd out the rest. Defaults to false. */
  capTotal?: boolean
}

/** Weigh links by their kind. Those of a kind with weight 0 aren't read at all. */
export function kindWeighted(weights: Readonly<Record<string, number>> = {}, options: KindWeightedOptions = {}): Traversal {
  onlyKnown('kindWeighted', options, ['otherKinds', 'capTotal'] satisfies (keyof KindWeightedOptions)[])
  const { otherKinds = 1, capTotal = false } = options, why = 'a negative weight would follow a link it means to leave out.'
  requireNumber(otherKinds, ranges.nonNegative, 'kindWeighted', 'otherKinds', why)
  const each = new Map(Object.entries(weights))
  for (const weight of each.values()) requireNumber(weight, ranges.nonNegative, 'kindWeighted', 'weights', why)
  const named = [...each], followed = named.flatMap(([kind, weight]) => (weight > 0 ? [kind] : [])), left = named.flatMap(([kind, weight]) => (weight === 0 ? [kind] : []))
  return {
    request: (frontier, limit) => ({
      ids: frontier, limitPerKind: limit, maxNeighbours: capTotal ? limit : bounded(limit * kindsPerRead),
      ...(otherKinds > 0 ? left.length > 0 && { excludedKinds: left } : { includedKinds: followed }),
    }),
    weigh: (edge) => (each.get(edge.kind) ?? otherKinds) * edge.decayedWeight,
  }
}

const usual = kindWeighted(Object.fromEntries(orderKinds.map((kind) => [kind, 0])), { capTotal: true })

/** The default: every kind alike, but not the order of writing, which connects almost everything. */
export const defaultTraversal = (): Traversal => usual
