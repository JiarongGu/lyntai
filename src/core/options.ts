// The one place options are checked, where they are set rather than where they are read.

import { ArgumentError, ArgumentRangeError } from './errors.ts'

/** A stretch of the finite numbers. NaN and the infinities are never in it. */
export interface Range {
  min: number
  minInclusive: boolean
  max: number
  maxInclusive: boolean
}

export const ranges = {
  finite: { min: -Infinity, minInclusive: false, max: Infinity, maxInclusive: false } as Range,
  positive: { min: 0, minInclusive: false, max: Infinity, maxInclusive: false } as Range,
  negative: { min: -Infinity, minInclusive: false, max: 0, maxInclusive: false } as Range,
  nonNegative: { min: 0, minInclusive: true, max: Infinity, maxInclusive: false } as Range,
  atLeast: (min: number): Range => ({ min, minInclusive: true, max: Infinity, maxInclusive: false }),
  /** `[min, max]` */
  closed: (min: number, max: number): Range => ({ min, minInclusive: true, max, maxInclusive: true }),
  /** `[min, max)` */
  fromInclusive: (min: number, max: number): Range => ({ min, minInclusive: true, max, maxInclusive: false }),
  /** `(min, max]` */
  toInclusive: (min: number, max: number): Range => ({ min, minInclusive: false, max, maxInclusive: true }),
}

export const isWithin = ({ min, minInclusive, max, maxInclusive }: Range, value: number): boolean =>
  Number.isFinite(value) && (minInclusive ? value >= min : value > min) && (maxInclusive ? value <= max : value < max)

/** The range in words, made from the bounds that are tested, so that the two can't disagree. */
export function describeRange({ min, minInclusive, max, maxInclusive }: Range): string {
  const text = (bound: number): string => String(Number(bound.toFixed(4)))
  if (min === -Infinity && max === Infinity) return 'a finite number'
  if (min === -Infinity && max === 0 && !maxInclusive) return 'a finite negative number'
  if (max === Infinity && min === 0) return minInclusive ? 'a finite non-negative number' : 'a finite positive number'
  if (max === Infinity) return `a finite number ${minInclusive ? 'at or above' : 'above'} ${text(min)}`
  if (min === -Infinity) return `a finite number ${maxInclusive ? 'at or below' : 'below'} ${text(max)}`
  return `a finite number in ${minInclusive ? '[' : '('}${text(min)}, ${text(max)}${maxInclusive ? ']' : ')'}`
}

/** Return the value, or refuse one outside the range. `why` says what such a value would do. */
export function requireNumber(value: number, range: Range, owner: string, name: string, why: string): number {
  if (isWithin(range, value)) return value
  throw new ArgumentRangeError(`${owner}.${name} must be ${describeRange(range)} — ${why} (got ${String(value)})`)
}

/** Return the whole number, or refuse one below `min`. `Infinity` is allowed, for no bound. */
export function requireCount(value: number, min: number, owner: string, name: string, why: string): number {
  if ((Number.isInteger(value) || value === Infinity) && value >= min) return value
  const domain = min === 0 ? 'a non-negative integer' : min === 1 ? 'a positive integer' : `an integer at or above ${min}`
  throw new ArgumentRangeError(`${owner}.${name} must be ${domain} — ${why} (got ${String(value)})`)
}

/** Refuse an option that isn't there, which is most often a misspelled one that would do nothing. */
export function onlyKnown(owner: string, options: object | undefined, names: readonly string[]): void {
  const unknown = Object.keys(options ?? {}).find((name) => !names.includes(name))
  if (unknown !== undefined) throw new ArgumentError(`${owner} has no option '${unknown}'. It has ${names.length === 0 ? 'none' : names.join(', ')}.`)
}
