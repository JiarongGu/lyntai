// What a share or a difference is worth, where two ways to do something answered the same questions.

import { createHash } from 'node:crypto'

const quantile95 = 1.959964

/** Chance of a split at least this uneven between what only one and only the other got, if both were as good. Exact, since there are often fewer than 25 of them. */
export function mcNemar(onlyFirst: number, onlySecond: number): number {
  const n = onlyFirst + onlySecond
  if (n === 0) return 1
  let term = 0.5 ** n, tail = term
  for (let i = 0; i < Math.min(onlyFirst, onlySecond); i++) {
    term *= (n - i) / (i + 1)
    tail += term
  }
  return Math.min(1, 2 * tail)
}

export interface Interval { low: number; high: number }

/** Of the mean of differences, one for each question. One question alone bounds nothing. */
export function pairedMeanInterval(differences: readonly number[], quantile = quantile95): Interval & { mean: number } {
  const n = differences.length, mean = n === 0 ? 0 : differences.reduce((sum, d) => sum + d, 0) / n
  if (n < 2) return { mean, low: -Infinity, high: Infinity }
  const half = quantile * Math.sqrt(differences.reduce((sum, d) => sum + (d - mean) * (d - mean), 0) / (n - 1) / n)
  return { mean, low: mean - half, high: mean + half }
}

/** Of the change of a share, second minus first. With half a pair added to each of the four outcomes (Agresti and Min, 2005), so a few questions without a difference don't prove that there is none. */
export function pairedRateInterval(onlyFirst: number, onlySecond: number, total: number): Interval {
  if (total <= 0) return { low: -1, high: 1 }
  const n = total + 2, change = onlySecond - onlyFirst, half = quantile95 * Math.sqrt(onlyFirst + onlySecond + 1 - change * change / n) / n
  return { low: Math.max(-1, change / n - half), high: Math.min(1, change / n + half) }
}

export const chanceText = (p: number): string => (p < 0.0001 ? 'p<0.0001' : p < 0.001 ? 'p<0.001' : `p=${p.toFixed(p < 0.01 ? 4 : 3)}`)

export const meanOf = (values: readonly number[]): number => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length)

/** A short name for texts, which changes when they do. */
export const fingerprintOf = (texts: readonly string[]): string => createHash('sha256').update(texts.join('\u001e')).digest('hex').slice(0, 12)
