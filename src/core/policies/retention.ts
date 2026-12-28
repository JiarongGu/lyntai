// What lengthens the stability beside use and links.

import { salienceOf } from '../signals.ts'
import type { DecayState, Forgetting, Retention, RetentionComposition } from './contracts.ts'
import { salienceOptions } from './salience.ts'
import type { SalienceOptions } from './salience.ts'

/** Multiply the stability by the salience of the entry. */
export function salienceRetention(options?: SalienceOptions): Retention {
  const { maxSalience } = salienceOptions('salienceRetention', options)
  return { name: 'salience', maxStabilityFactor: maxSalience, stabilityFactor: (state) => Math.min(salienceOf(state.signals), maxSalience) }
}

/** The default way to combine several: their product. */
export const multipliedRetention: RetentionComposition = (factors) => {
  let product = 1
  for (const factor of factors) product *= factor
  return product
}

const wrapped = new WeakSet<Forgetting>()

/** Whether this curve has retentions in it. With more of them beside it, each would count twice. */
export const isModulated = (forgetting: Forgetting): boolean => wrapped.has(forgetting)

/**
 * Lengthen what a curve reads, by each retention within its declared maximum. Only reading sees it: what is stored stays as the
 * curve itself computed it, so a signal that changes later leaves nothing behind.
 */
export function modulated(inner: Forgetting, retentions: Iterable<Retention>, composition: RetentionComposition = multipliedRetention): Forgetting {
  const all = [...retentions]
  // the one place this is read, or an entry could be lengthened by more than prune allows for, and be deleted
  const declared = ({ maxStabilityFactor: most }: Retention): number => (Number.isFinite(most) ? Math.max(1, most) : 1)
  const composed = (factors: readonly number[], upper: number): number => {
    const factor = composition(factors)
    return Number.isFinite(factor) ? Math.min(Math.max(factor, 1), upper) : 1
  }
  const maxFactor = composed(all.map(declared), Infinity)
  const lengthened = (state: DecayState): DecayState => {
    if (all.length === 0) return state
    const factor = composed(all.map((retention) => {
      const most = declared(retention), reported = retention.stabilityFactor(state)
      return Number.isFinite(reported) ? Math.min(Math.max(reported, 1), most) : 1
    }), maxFactor)
    return factor === 1 ? state : { ...state, stability: state.stability * factor }
  }
  const forgetting: Forgetting = {
    initialStability: inner.initialStability,
    provenance: inner.provenance,
    retrievability: (state) => inner.retrievability(lengthened(state)),
    reinforce: (state) => inner.reinforce(state),
    candidateCutoff: (minRetrievability) => inner.candidateCutoff(minRetrievability) * maxFactor,
    derivedGrade: (state) => inner.derivedGrade(state),
  }
  wrapped.add(forgetting)
  return forgetting
}
