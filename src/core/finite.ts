// How a store takes a number that a policy got wrong, so that a NaN never reaches a column that a search orders by.

/** The least stability that is above 0, so that an age can be divided by it. */
export const minimumStability = 0.000001

/** 1 for a weight that is no finite number, as for one that isn't stated. */
export const finiteWeight = (weight?: number): number => (Number.isFinite(weight) ? weight! : 1)
/** 5 for a difficulty that is no finite number, as for one that isn't stated. */
export const finiteDifficulty = (difficulty?: number): number => (Number.isFinite(difficulty) ? difficulty! : 5)
/** 0 for a stability that is no finite number, which means that it was never set. */
export const finiteStability = (stability: number): number => (Number.isFinite(stability) ? stability : 0)
/** The stability after a use, or `undefined` to keep the stored one. */
export const touchedStability = (stability: number): number | undefined => (Number.isFinite(stability) ? stability : undefined)
/** The stability that `prune` takes for an entry that has none, or `undefined` to keep such entries. */
export const unsetStability = (initial?: number): number | undefined => (Number.isFinite(initial) && initial! > 0 ? initial : undefined)
