// How the numbers noted of an entry are read, compared and kept. Every reader goes by these, so that one value means the same everywhere.

import { compareOrdinal, jsonNumber, jsonString, membersAsWritten } from './keys.ts'
import type { Signals } from './records.ts'

const read = (signals: Signals, name: string, absent: number): number => (Object.hasOwn(signals, name) ? signals[name]! : absent)

/** From 1, for nothing out of the ordinary. A value that is no finite number counts as none, since NaN would empty a whole recall. */
export function salienceOf(signals: Signals): number {
  const salience = read(signals, 'salience', 1)
  return Number.isFinite(salience) ? Math.max(1, salience) : 1
}

/** From 1, for easy to retain, to 10. 5 if nothing is known of it, or no finite number. */
export function difficultyOf(signals: Signals): number {
  const difficulty = read(signals, 'difficulty', 5)
  return Number.isFinite(difficulty) ? Math.min(Math.max(difficulty, 1), 10) : 5
}

/** Whether both have the same names and values. NaN equals NaN here. */
export function isSameSignals(a: Signals, b: Signals): boolean {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every((name) => Object.hasOwn(b, name) && isSameNumber(a[name]!, b[name]!))
}

export const isSameNumber = (a: number, b: number): boolean => a === b || (Number.isNaN(a) && Number.isNaN(b))

/** A JSON object with its keys in order. `undefined` for none. Leaves out what JSON can't hold: a lost signal is no lost memory. */
export function signalsToJson(signals: Signals = {}): string | undefined {
  const kept = Object.keys(signals).filter((name) => Number.isFinite(signals[name])).sort(compareOrdinal)
  return kept.length === 0 ? undefined : `{${kept.map((name) => `${jsonString(name)}:${jsonNumber(signals[name]!)}`).join(',')}}`
}

/** Read them back. Leaves out what is no number, and has none for a text that is no JSON object, so that the entry can still be read. */
export function signalsFromJson(text?: string | null): Signals {
  let parsed: unknown
  try { parsed = JSON.parse(text ?? '') } catch { return {} }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
  if (Object.values(parsed).every((value) => typeof value === 'number')) return parsed as Signals
  // a repeated key has its last number, whatever else follows
  return Object.fromEntries(membersAsWritten(text!).filter(([, value]) => /^[-\d]/.test(value)).map(([name, value]) => [name, Number(value)]))
}
