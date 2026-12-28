// How well an entry is still remembered. The curve is a power law, after FSRS.

import { ArgumentRangeError } from '../errors.ts'
import { onlyKnown, ranges, requireNumber } from '../options.ts'
import type { DecayState, Forgetting } from './contracts.ts'

export interface DsrOptions {
  /** Age at which a new entry has faded to one half. Defaults to 20. */
  initialStability?: number
  /** Exponent of the curve, below 0. Closer to 0 keeps old entries for longer. Defaults to -0.5. */
  decay?: number
  /** Reinforcement never grows a stability past this. One already above it stays as it is. Defaults to 2,000. */
  maxStability?: number
  /** How much links lengthen the stability, as `1 + connectionBoost * ln(1 + strength)`. 0 turns this off. Defaults to 0.5. */
  connectionBoost?: number
  /** The most links can multiply the stability by, 1 or above. `prune` keeps entries for this much longer. Defaults to 4. */
  maxConnectionBoost?: number
  /** Age at which the strength of an entry's links has halved. The engine's own `edgeHalfLife` is about following links. Defaults to 100. */
  edgeHalfLife?: number
  /** How much a use grows the stability. Defaults to 0: a use sets the age back, and doesn't make the entry last longer. */
  reinforceGain?: number
  /** How much less an entry gains the more stable it already is. 0 turns this off. Defaults to 0.4. */
  stabilizationDecay?: number
  /** How much more an entry gains the more of it had faded, from 0 to 700. Defaults to 1.5. */
  spacingWeight?: number
  /** How much less a difficult entry gains. 0 turns this off. Defaults to 0.08. */
  difficultyWeight?: number
  /** How much a use moves the difficulty. Defaults to 3.0194, as in FSRS-6. */
  difficultyChangeWeight?: number
  /** How far each use pulls the difficulty toward its target, from 0 to 1. Defaults to 0.001, as in FSRS-6. */
  difficultyReversionWeight?: number
  /** What the difficulty is pulled toward. Defaults to -4.77, as in FSRS-6. */
  difficultyReversionTarget?: number
  /** Difficulty of an entry for which none is known, from 1 to 10. Defaults to 5. */
  neutralDifficulty?: number
}
const names = [
  'initialStability', 'decay', 'maxStability', 'connectionBoost', 'maxConnectionBoost', 'edgeHalfLife', 'reinforceGain', 'stabilizationDecay', 'spacingWeight', 'difficultyWeight',
  'difficultyChangeWeight', 'difficultyReversionWeight', 'difficultyReversionTarget', 'neutralDifficulty',
] as const satisfies readonly (keyof DsrOptions)[]

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

/**
 * The default curve: `(1 + F * age / stability) ^ decay`, with `F` chosen so that one half is left at an age equal to the
 * stability. Links lengthen the stability. The constants are published FSRS values or reasoned ones, not fitted to a memory.
 */
export function dsr(options: DsrOptions = {}): Forgetting {
  onlyKnown('dsr', options, names)
  const {
    initialStability = 20, decay = -0.5, maxStability = 2000, connectionBoost = 0.5, maxConnectionBoost = 4, edgeHalfLife = 100, reinforceGain = 0, stabilizationDecay = 0.4, spacingWeight = 1.5,
    difficultyWeight = 0.08, difficultyChangeWeight = 3.0194, difficultyReversionWeight = 0.001, difficultyReversionTarget = -4.77, neutralDifficulty = 5,
  } = options
  requireNumber(initialStability, ranges.positive, 'dsr', 'initialStability', 'it stands in for a stability that was never set, and any other value would make a use of the entry store no number.')
  requireNumber(decay, ranges.negative, 'dsr', 'decay', 'at zero nothing would ever fade while prune still deletes, and above zero the curve is no number at large ages.')
  requireNumber(maxStability, ranges.positive, 'dsr', 'maxStability', 'a ceiling at or below zero would shorten every entry it bounds. For no ceiling use Number.MAX_VALUE.')
  requireNumber(connectionBoost, ranges.nonNegative, 'dsr', 'connectionBoost', 'a negative value would do nothing while prune still allows for it, and an infinite one is no number for an entry without links.')
  requireNumber(maxConnectionBoost, ranges.atLeast(1), 'dsr', 'maxConnectionBoost', 'a value below 1 would be read as 1, and without a finite one prune has no bound.')
  requireNumber(edgeHalfLife, ranges.positive, 'dsr', 'edgeHalfLife', 'any other value would keep the strength of old links for ever instead of letting it fade.')
  requireNumber(reinforceGain, ranges.nonNegative, 'dsr', 'reinforceGain', 'a negative or infinite gain would silently do nothing.')
  requireNumber(stabilizationDecay, ranges.nonNegative, 'dsr', 'stabilizationDecay', 'a negative value would let the most stable entries gain the most, up to the ceiling.')
  requireNumber(spacingWeight, ranges.closed(0, 700), 'dsr', 'spacingWeight', 'a negative value would silently do nothing, and past 700 the exponential overflows for exactly the faint entries it is for.')
  requireNumber(difficultyWeight, ranges.nonNegative, 'dsr', 'difficultyWeight', 'a negative value would let difficult entries gain more.')
  requireNumber(difficultyChangeWeight, ranges.nonNegative, 'dsr', 'difficultyChangeWeight', 'a negative value would lower the difficulty where it should rise.')
  requireNumber(difficultyReversionWeight, ranges.closed(0, 1), 'dsr', 'difficultyReversionWeight', 'it is a share between the new difficulty and its target.')
  requireNumber(difficultyReversionTarget, ranges.finite, 'dsr', 'difficultyReversionTarget', 'any other value would make the difficulty no number.')
  requireNumber(neutralDifficulty, ranges.closed(1, 10), 'dsr', 'neutralDifficulty', 'it stands in for a difficulty, which is from 1 to 10.')

  // `decay` alone doesn't tell: close to 0 this overflows and everything is forgotten at once, far below it rounds to 0 and nothing ever is
  const factor = 0.5 ** (1 / decay) - 1
  if (!Number.isFinite(factor) || factor <= 0) throw new ArgumentRangeError(`dsr.decay is ${decay}, which leaves no curve: 0.5 ^ (1 / decay) - 1 came to ${factor} rather than a finite positive number.`)

  const effectiveStrength = (state: DecayState): number => {
    if (state.strength <= 0) return 0
    return state.strengthAge <= 0 ? state.strength : state.strength * 2 ** (-state.strengthAge / edgeHalfLife)
  }
  // never below the stored stability, or an entry above the ceiling would fade sooner than `candidateCutoff` allows for
  const effectiveStability = (state: DecayState): number => {
    const stability = state.stability > 0 ? state.stability : initialStability
    const boost = Math.min(1 + connectionBoost * Math.log(1 + effectiveStrength(state)), Math.max(1, maxConnectionBoost))
    return Math.max(stability, Math.min(stability * boost, maxStability))
  }
  const retrievability = (state: DecayState): number => (state.age <= 0 ? 1 : clamp((1 + factor * state.age / effectiveStability(state)) ** decay, 0, 1))

  // Nobody grades a recall, so what was left of the entry tells how hard it was: from 2 (hard) at 0 to 4 (easy) at 1. There is no
  // grade where nothing was written since the last use, or the difficulty would follow how often an entry is read
  const derivedGrade = (state: DecayState): number | undefined => {
    if (state.age <= 0) return undefined
    const left = retrievability(state)
    return Number.isFinite(left) ? 2 + 2 * left : undefined
  }
  // without the pull toward the target an entry at 10 would stay there
  const nextDifficulty = (difficulty: number, grade: number): number => {
    const delta = -difficultyChangeWeight * (grade - 3)
    const damped = difficulty + (10 - difficulty) * delta / 9
    return clamp(difficultyReversionWeight * difficultyReversionTarget + (1 - difficultyReversionWeight) * damped, 1, 10)
  }

  return {
    initialStability,
    // 1 belongs to a curve that is gone. Entries can still carry it
    provenance: 2,
    retrievability,
    derivedGrade,
    reinforce(state) {
      const stability = state.stability > 0 ? state.stability : initialStability, left = retrievability(state)
      const difficulty = Number.isFinite(state.difficulty) ? clamp(state.difficulty, 1, 10) : neutralDifficulty
      const increase = reinforceGain * Math.exp(-difficultyWeight * (difficulty - 1)) * stability ** -stabilizationDecay * (Math.exp(spacingWeight * (1 - left)) - 1)
      // an age that is no number comes from an aging of somebody else, and must not be stored
      const growth = Number.isFinite(increase) ? Math.max(0, increase) : 0, grade = derivedGrade(state)
      return {
        ...state,
        stability: Math.max(stability, Math.min(stability * (1 + growth), maxStability)),
        difficulty: grade === undefined ? difficulty : nextDifficulty(difficulty, grade),
      }
    },
    // A store compares with the stored stability, so what links can add to it is allowed for. The last factor covers rounding: the
    // curve and its inverse are two separate powers, and an entry exactly at the bound would otherwise be deleted
    candidateCutoff: (minRetrievability) => (minRetrievability <= 0 || minRetrievability > 1
      ? Infinity
      : (minRetrievability ** (1 / decay) - 1) / factor * Math.max(1, maxConnectionBoost) * (1 + 1e-9)),
  }
}
