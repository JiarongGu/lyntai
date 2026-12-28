// Retention depends on age, past use, connections and novelty.

import type { MemoryEntry } from '../types.ts'

export interface DecayState {
  age: number
  /** Base age at which retention falls to one half. */
  stability: number
  /** Difficulty from 1 (easiest) to 10. */
  difficulty: number
  /** Novelty multiplier. Ordinary entries have 1. */
  salience: number
  /** Combined weight of contributing ties. */
  strength: number
  /** Age since the last contributing tie. */
  strengthAge: number
}

export interface Forgetting {
  /** Base stability assigned to a new entry. */
  initialStability: number
  /** Return current retention from 0 to 1. */
  retrievability(state: DecayState, entry: MemoryEntry): number
  /** Optionally update stability and difficulty when an entry is used. */
  reinforce?(state: DecayState, entry: MemoryEntry): Pick<DecayState, 'stability' | 'difficulty'>
  /**
   * Age in stability units up to which `prune` keeps every entry. Leave room for whatever can lengthen retention, since
   * a deleted entry doesn't come back.
   */
  past(floor: number): number
}

export interface PowerLawOptions {
  /** Base stability for new entries. Defaults to 20. */
  initialStability?: number
  /** Tail exponent. Defaults to -0.5. Values closer to 0 give longer tails. */
  decay?: number
  /** Strength of the retention boost from ties. Defaults to 0.5. */
  tiesBoost?: number
  /** Maximum tie multiplier. Defaults to 4. */
  mostBoost?: number
  /** Half-life of the tie contribution. Defaults to 100 age units. */
  tiesHalfLife?: number
  /** Maximum novelty multiplier. Defaults to 4. */
  mostSalience?: number
  /** Permanent stability growth per use. Defaults to 0 because growth reinforced ranking errors in .NET trials. */
  gain?: number
  /** Cap on stability growth. Defaults to 2,000. */
  mostStability?: number
  /** FSRS coefficients for positive gain. Collect `onUsed` records before fitting them to your workload. */
  laws?: Partial<Laws>
}

/** FSRS-6 coefficients. These defaults were not fitted to this memory. */
export interface Laws {
  /** Difficulty penalty. Defaults to 0.08. */
  hard: number
  /** Penalty for existing stability. Defaults to 0.4. */
  held: number
  /** Growth from spaced use. Defaults to 1.5. */
  spacing: number
  /** Difficulty adjustment per use. Defaults to 3.0194. */
  change: number
  /** Fraction of the distance toward `backTo` on each update. Defaults to 0.001. */
  back: number
  /** Target of the difficulty adjustment. Defaults to -4.77. */
  backTo: number
}
const usualLaws: Laws = { hard: 0.08, held: 0.4, spacing: 1.5, change: 3.0194, back: 0.001, backTo: -4.77 }

/**
 * Create the default power-law retention curve. Without boosts, retention reaches one half at the entry's
 * stability.
 */
export function powerLaw({ initialStability = 20, decay = -0.5, tiesBoost = 0.5, mostBoost = 4, tiesHalfLife = 100, mostSalience = 4, gain = 0, mostStability = 2000, laws }: PowerLawOptions = {}): Forgetting {
  const { hard, held, spacing, change, back, backTo } = { ...usualLaws, ...laws }
  if (![hard, held, spacing, change].every((n) => n >= 0) || !(back >= 0 && back <= 1) || !Number.isFinite(backTo)) throw new RangeError('laws: each counts for a number from 0 up, and back is a share, 0 to 1')
  const factor = 0.5 ** (1 / decay) - 1
  if (!(factor > 0 && Number.isFinite(factor))) throw new RangeError(`decay is ${decay}, which makes no curve`)
  const stabilityOf = (state: DecayState) => (state.stability > 0 ? state.stability : initialStability)
  const retrievability = (state: DecayState): number => {
    if (state.age <= 0) return 1
    const stability = stabilityOf(state) * Math.min(Math.max(state.salience, 1), mostSalience)
    const boost = Math.min(1 + tiesBoost * Math.log(1 + halved(state.strength, state.strengthAge, tiesHalfLife)), mostBoost)
    return (1 + (factor * state.age) / Math.max(stability, Math.min(stability * boost, mostStability))) ** decay
  }
  return {
    initialStability,
    retrievability,
    // without a gain nothing lasts longer for being used, but how hard it is goes on being noted, for whoever sets one later
    reinforce(state: DecayState) {
      const stability = stabilityOf(state), left = retrievability(state), difficulty = Math.min(Math.max(state.difficulty, 1), 10)
      const grown = stability * (1 + gain * Math.exp(-hard * (difficulty - 1)) * stability ** -held * (Math.exp(spacing * (1 - left)) - 1))
      // nobody grades a recall, so how hard it was is told by how much had been forgotten
      const damped = difficulty - (change * (2 * left - 1) * (10 - difficulty)) / 9
      return { stability: Math.max(stability, Math.min(grown, mostStability)), difficulty: state.age <= 0 ? difficulty : Math.min(Math.max(back * backTo + (1 - back) * damped, 1), 10) }
    },
    // what is deleted does not come back: so it has to be past this even if its ties and its novelty held it for as long as they ever can
    past: (floor) => (floor > 0 ? ((floor ** (1 / decay) - 1) / factor) * Math.max(mostBoost, 1) * Math.max(mostSalience, 1) * (1 + 1e-9) : Infinity),
  }
}

/** Scale age per entry. Return 1 for normal fading, 0.5 for half speed or 0 to prevent fading. */
export const paced = (forgetting: Forgetting, pace: (entry: MemoryEntry) => number): Forgetting => {
  const at = (state: DecayState, entry: MemoryEntry) => ({ ...state, age: state.age * pace(entry) })
  return {
    ...forgetting,
    retrievability: (state, entry) => forgetting.retrievability(at(state, entry), entry),
    ...(forgetting.reinforce && { reinforce: (state: DecayState, entry: MemoryEntry) => forgetting.reinforce!(at(state, entry), entry) }),
  }
}

/** What is left of a weight that halves with every `halfLife`. */
export const halved = (weight: number, age: number, halfLife: number): number => (age <= 0 ? weight : weight * 2 ** (-age / halfLife))

/** Compute a novelty multiplier from the entry and its nearest similarity scores, or return `undefined`. */
export type Salience = (written: { entry: MemoryEntry; nearest: number[] }) => number | undefined

/** Slow fading for unusual entries. Defaults to `weight: 1.5` and at least 3 neighbors. */
export const novelty = ({ weight = 1.5, least = 3 } = {}): Salience => ({ nearest }) => {
  const novel = Math.min(1 - (nearest[0] ?? 1), 1)
  return nearest.length >= least && novel > 0 ? 1 + weight * novel : undefined
}
