// What is out of the ordinary. It lasts longer, and does not come first for that.

import { onlyKnown, ranges, requireCount, requireNumber } from '../options.ts'
import type { Signals } from '../records.ts'
import type { Salience, SalienceComposition } from './contracts.ts'

/** Give `structuralSalience` and `salienceRetention` the same ones, or entries fade sooner than their salience says. */
export interface SalienceOptions {
  /** Highest salience, 1 or above, and the most it can lengthen the stability. Defaults to 4. */
  maxSalience?: number
  /** Salience is `1 + noveltyWeight * novelty`. A negative weight gives none. Defaults to 1.5. */
  noveltyWeight?: number
  /** Give no salience until there are this many entries to compare with. More than the engine's `similarityK` + 1 turns it off. Defaults to 3. */
  minimumComparables?: number
}

/** The options with what was left out. */
export function salienceOptions(owner: string, options: SalienceOptions = {}): Required<SalienceOptions> {
  onlyKnown(owner, options, ['maxSalience', 'noveltyWeight', 'minimumComparables'] satisfies (keyof SalienceOptions)[])
  const { maxSalience = 4, noveltyWeight = 1.5, minimumComparables = 3 } = options
  requireNumber(maxSalience, ranges.atLeast(1), owner, 'maxSalience', 'an ordinary entry has 1, and without a finite ceiling prune has no bound.')
  requireNumber(noveltyWeight, ranges.finite, owner, 'noveltyWeight', 'it scales what is stored with the entry.')
  requireCount(minimumComparables, 1, owner, 'minimumComparables', 'zero would mark everything in an empty memory as out of the ordinary.')
  return { maxSalience, noveltyWeight, minimumComparables }
}

/** The default: the less an entry resembles what is stored, the more it stands out. Needs vectors. */
export function structuralSalience(options?: SalienceOptions): Salience {
  const { maxSalience, noveltyWeight, minimumComparables } = salienceOptions('structuralSalience', options)
  return {
    provenance: 1,
    signals(_write, context): Signals {
      if (context.comparableCount < minimumComparables) return {}
      const novelty = Number.isFinite(context.novelty) ? Math.min(Math.max(context.novelty, 0), 1) : 0
      const salience = Math.min(Math.max(1 + noveltyWeight * novelty, 1), maxSalience)
      return salience === 1 ? {} : { salience }
    },
  }
}

// it writes nothing, so nothing is ever put down to it, and the bit it shares does no harm
const neutral: Salience = { provenance: 1, signals: () => ({}) }

/** Turns salience off. No other salience can stand beside it. An empty list means the default instead. */
export const neutralSalience = (): Salience => neutral

export const isNeutral = (salience: Salience): boolean => salience === neutral

/** The default way to combine several: the highest of each signal. */
export const maximalSalience: SalienceComposition = (signals) => {
  if (signals.length === 0) return {}
  if (signals.length === 1) return signals[0]!
  const merged = new Map<string, number>()
  for (const bag of signals) for (const [name, value] of Object.entries(bag)) if (Number.isFinite(value)) merged.set(name, Math.max(merged.get(name) ?? value, value))
  return Object.fromEntries(merged)
}
