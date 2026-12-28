// JSON as the .NET library writes and reads it. A model gets the same prompt from both, a journal of one can be read by the other,
// and a reply that one of them refuses is refused here too.

import { jsonNumber, jsonString } from '../core/keys.ts'

// ——— times ———

// .NET counts to a ten-thousandth of a millisecond. A time that was read keeps its text, so that it is written as it was
const exact = new WeakMap<Date, string>()

/** `2026-01-31T09:30:00.25+00:00`, with no zeros at the end of the fraction. */
const plainTime = (time: Date): string => time.toISOString().replace(/\.?0*Z$/, '+00:00')
export const timeText = (time: Date): string => exact.get(time) ?? plainTime(time)

export function timeFrom(text: string): Date {
  const time = new Date(text)
  if (Number.isNaN(time.getTime())) throw new SyntaxError(`'${text}' is not a time`)
  if (plainTime(time) !== text) exact.set(time, text)
  return time
}

/** The texts of all other times that .NET knows within the same millisecond. */
export function* finerTimes(time: Date): Generator<string> {
  const [seconds, milliseconds] = time.toISOString().slice(0, -1).split('.') as [string, string]
  for (let i = 1; i < 10_000; i++) yield `${seconds}.${`${milliseconds}${String(i).padStart(4, '0')}`.replace(/0+$/, '')}+00:00`
}
export const setFiner = (time: Date, text: string): void => void exact.set(time, text)

// ——— writing ———

export type JsonValue = string | number | boolean | null | undefined | Date | readonly JsonValue[] | { readonly [name: string]: JsonValue }

// Its relaxed writer leaves letters of all scripts as they are, and not what can't be seen, what isn't assigned, or what lies past U+FFFF
const escaped = /["\\\p{Cc}\p{Cn}\p{Co}\p{Zl}\p{Zp}\ufeff]|(?! )\p{Zs}|[\u{10000}-\u{10FFFF}]/gu
const named: Record<string, string> = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '"': '\\"', '\\': '\\\\' }
const unitText = (unit: string): string => `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
const relaxedString = (text: string): string => `"${text.toWellFormed().replace(escaped, (char) => named[char] ?? char.split('').map(unitText).join(''))}"`

/** Members that are `undefined` are left out. `isRelaxed` escapes only what it has to. */
export function jsonText(value: JsonValue, isRelaxed = false): string {
  if (typeof value === 'string') return isRelaxed ? relaxedString(value) : jsonString(value)
  if (typeof value === 'number') return jsonNumber(value)
  if (value === null || value === undefined || typeof value === 'boolean') return String(value ?? null)
  if (value instanceof Date) return `"${timeText(value)}"`
  if (Array.isArray(value)) return `[${value.map((one) => jsonText(one, isRelaxed)).join(',')}]`
  return `{${Object.entries(value).filter(([, one]) => one !== undefined).map(([name, one]) => `${isRelaxed ? relaxedString(name) : jsonString(name)}:${jsonText(one, isRelaxed)}`).join(',')}}`
}

export const byteLength = (text: string): number => Buffer.byteLength(text)

// ——— reading a reply ———

/** Parsed JSON with what `JSON.parse` forgets: a member that comes twice, and whether `1` was written `1.0`. */
export type Parsed = string | boolean | null | Parsed[] | { number: string } | { members: [name: string, value: Parsed][] }

const deepest = 64

/** Throws a `SyntaxError` for what isn't JSON, or is nested too deep. */
export function parsed(text: string): Parsed {
  JSON.parse(text)
  const tokens = text.matchAll(/"(?:[^"\\]+|\\.)*"|[{}[\]]|[^\s"{}[\],:]+/g), next = (): string => tokens.next().value![0]
  const read = (token: string, depth: number): Parsed => {
    if ((token === '{' || token === '[') && depth >= deepest) throw new SyntaxError(`JSON is nested more than ${deepest} deep`)
    if (token === '{') {
      const members: [string, Parsed][] = []
      for (let name = next(); name !== '}'; name = next()) members.push([JSON.parse(name) as string, read(next(), depth + 1)])
      return { members }
    }
    if (token === '[') {
      const items: Parsed[] = []
      for (let item = next(); item !== ']'; item = next()) items.push(read(item, depth + 1))
      return items
    }
    return token.startsWith('"') || token === 'true' || token === 'false' || token === 'null' ? JSON.parse(token) as string | boolean | null : { number: token }
  }
  return read(next(), 0)
}

/** The same as `JSON.parse` gives it. */
export function plainOf(value: Parsed): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(plainOf)
  return 'number' in value ? Number(value.number) : Object.fromEntries(value.members.map(([name, one]) => [name, plainOf(one)]))
}

/** Reads one value, or throws if it isn't of this type. */
export type Reader<T> = (value: Parsed) => T
const refuse = (what: string): never => { throw new SyntaxError(`expected ${what}`) }

/** Half of a surrogate pair is no text. */
export const text: Reader<string | null> = (value) => (value === null || (typeof value === 'string' && value.isWellFormed()) ? value : refuse('a text'))
export const flag: Reader<boolean> = (value) => (typeof value === 'boolean' ? value : refuse('true or false'))
export const whole: Reader<number> = (value) => {
  const number = value !== null && typeof value === 'object' && 'number' in value && /^-?\d+$/.test(value.number) ? Number(value.number) : NaN
  return number >= -(2 ** 31) && number < 2 ** 31 ? number : refuse('a whole number')
}
export const listOf = <T>(one: Reader<T>): Reader<T[]> => (value) => (Array.isArray(value) ? value.map(one) : refuse('a list'))
export const orNull = <T>(one: Reader<T>): Reader<T | null> => (value) => (value === null ? null : one(value))

/** An object with no other members than these, each at most once. The case of a name doesn't matter, and a member can be missing. */
export const objectOf = <T extends object>(readers: { [K in keyof T]-?: Reader<T[K]> }): Reader<Partial<T>> => (value) => {
  if (value === null || typeof value !== 'object' || !('members' in value)) return refuse('an object')
  const read = new Map<string, unknown>(), names = Object.keys(readers) as (keyof T & string)[]
  for (const [said, one] of value.members) {
    const name = names.find((known) => known.toLowerCase() === said.toLowerCase())
    if (name === undefined || read.has(name)) return refuse(`${names.join(', ')}, each once`)
    read.set(name, readers[name](one))
  }
  return Object.fromEntries(read) as Partial<T>
}

/** `undefined` for a value that isn't of this type. */
export function readAs<T>(value: Parsed, reader: Reader<T>): T | undefined {
  try {
    return reader(value)
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}
