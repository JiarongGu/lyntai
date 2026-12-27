// How well an entry is still remembered at its age, what being used does to that, and what makes one unusual enough to be held longer.

import type { MemoryEntry } from '../types.ts'

export interface DecayState {
  age: number
  /** The age at which it is half forgotten. */
  stability: number
  /** 1, the easiest to keep, to 10. */
  difficulty: number
  /** 1 for an ordinary entry; more for one unlike everything around it. */
  salience: number
  /** The weight of its ties, and how long ago the last was made. */
  strength: number
  strengthAge: number
}

export interface Forgetting {
  /** The stability an entry begins with. */
  initialStability: number
  /** 0 to 1. Asked with the entry itself, for a rule of yours that goes by its kind, say. */
  retrievability(state: DecayState, entry: MemoryEntry): number
  /** What being used does beside making it fresh again. Nothing when left out. */
  reinforce?(state: DecayState, entry: MemoryEntry): Pick<DecayState, 'stability' | 'difficulty'>
  /** The age, counted in stabilities, past which an entry may be below `floor`. Younger ones are not looked at when it comes to deleting. */
  past(floor: number): number
}

export interface PowerLawOptions {
  initialStability?: number
  /** How long the tail is: nearer to 0 is longer. */
  decay?: number
  /** How much good ties lengthen the time an entry is held, and the most they do. */
  tiesBoost?: number
  mostBoost?: number
  /** After how long without another tie those it has count for half. */
  tiesHalfLife?: number
  /** The most that being unusual lengthens it. */
  mostSalience?: number
  /** Above 0, being used lengthens it for good. 0 when left out: measured in the .NET library, that deepens whatever the ranking got wrong. */
  gain?: number
  mostStability?: number
  /** What the laws of FSRS count for once there is a `gain`, for whoever has fitted them to what was used: `onUsed` tells that. */
  laws?: Partial<Laws>
}

/** Less is gained by what is hard, by what is held long already, and by what had hardly been forgotten. The numbers are those FSRS-6 publishes, and none was fitted to a memory such as this. */
export interface Laws {
  /** How much less for each step of difficulty. */
  hard: number
  /** How much less the longer it is held already. */
  held: number
  /** How much more the more of it had been forgotten. */
  spacing: number
  /** How far one use moves the difficulty: up where much had been forgotten, else down. */
  change: number
  /** Which share of the way it goes back each time, and to where: or what is hardest would stay so for good. */
  back: number
  backTo: number
}
const usualLaws: Laws = { hard: 0.08, held: 0.4, spacing: 1.5, change: 3.0194, back: 0.001, backTo: -4.77 }

/**
 * The curve of FSRS, a power law: a memory of many sorts of things fades so, though each by itself fades faster. Half is left at the age of its stability,
 * whatever the tail.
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
    ...(gain > 0 ? {
      reinforce(state: DecayState) {
        const stability = stabilityOf(state), left = retrievability(state), difficulty = Math.min(Math.max(state.difficulty, 1), 10)
        const grown = stability * (1 + gain * Math.exp(-hard * (difficulty - 1)) * stability ** -held * (Math.exp(spacing * (1 - left)) - 1))
        // nobody grades a recall, so how hard it was is told by how much had been forgotten
        const damped = difficulty - (change * (2 * left - 1) * (10 - difficulty)) / 9
        return { stability: Math.max(stability, Math.min(grown, mostStability)), difficulty: state.age <= 0 ? difficulty : Math.min(Math.max(back * backTo + (1 - back) * damped, 1), 10) }
      },
    } : {}),
    past: (floor) => (floor > 0 ? (floor ** (1 / decay) - 1) / factor : Infinity),
  }
}

/** The same curve, at a speed for each entry: 1 as it is, 0.5 half as fast, 0 never. */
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

/** How unusual a new entry is, by how near the nearest of the others are to it, the nearest first. Nothing where that cannot be told. */
export type Salience = (written: { entry: MemoryEntry; nearest: number[] }) => number | undefined

/** What is unlike all that is there is held longer. Says nothing until there are `least` to compare it with. */
export const novelty = ({ weight = 1.5, least = 3 } = {}): Salience => ({ nearest }) => {
  const novel = Math.min(1 - (nearest[0] ?? 1), 1)
  return nearest.length >= least && novel > 0 ? 1 + weight * novel : undefined
}
