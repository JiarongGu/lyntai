import { checkedTime, instantOf } from '../../core/time.ts'
// One record in a file: a header of `name: JSON` lines between `---`, and then its text as it is. The header is valid YAML too, so
// tools for Markdown read it, and the text is what somebody opens the file for.

import { hash } from 'node:crypto'
import { InvalidDataError } from '../../core/errors.ts'
import { compareOrdinal } from '../../core/keys.ts'
import type { Metadata } from '../../core/records.ts'

/** A file or a line that isn't what it should be. It is skipped and left alone. */
export class Unreadable extends Error {}

/** Files of a newer version are refused, since nothing here could tell what they mean. */
const version = 1

type Value = string | number | boolean | Metadata | undefined

/** The text of a file. A field with `undefined` is written as `null`; leave out what is to be absent. */
export const recordText = (fields: Readonly<Record<string, Value>>, body: string): string =>
  ['---', `lyntai: ${version}`, ...Object.entries(fields).map(([name, value]) => `${name}: ${jsonOf(value)}`), '---', body].join('\n')

function jsonOf(value: Value): string {
  // a program without types can put `null` into metadata
  if (typeof value !== 'object' || value === null) return typeof value === 'string' ? JSON.stringify(value.toWellFormed()) : String(value ?? null)
  return `{${Object.entries(value).sort(([a], [b]) => compareOrdinal(a, b)).map(([key, text]) => `${jsonOf(key)}:${jsonOf(text)}`).join(',')}}`
}

/** As the .NET library writes a time, to the ten-millionth of a second. */
export const timeText = (at: number): string => `${new Date(checkedTime(new Date(at))).toISOString().slice(0, -1)}0000+00:00`

export function timeOf(text: string): number {
  const at = instantOf(text, true)
  if (!at) throw new Unreadable(`'${text}' is not a time`)
  return at.getTime()
}

/** Text of a file, without a byte order mark that an editor put there. */
export const decode = (bytes: Uint8Array, keepsMark = false): string => {
  const encoding = keepsMark ? 'utf-8' : bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try { return new TextDecoder(encoding, { fatal: true, ignoreBOM: keepsMark }).decode(bytes) } catch (cause) { throw new Unreadable('it is not valid UTF-8', { cause }) }
}

export function parseJson(text: string, revive?: (key: string, value: unknown) => unknown): unknown {
  try { return JSON.parse(text, revive) } catch (cause) { throw new Unreadable('it is not valid JSON', { cause }) }
}

/** Throws `Unreadable` for what is no record, and `InvalidDataError` for one of a newer version. */
export function parseRecord(text: string): { fields: RecordFields; body: string } {
  let at = 0
  // a header that an editor saved with other line ends still counts
  const next = (): string => {
    if (at >= text.length) throw new Unreadable('the header has no closing \'---\'')
    const end = text.indexOf('\n', at)
    const line = text.slice(at, end < 0 ? text.length : end)
    at = end < 0 ? text.length : end + 1
    return line.endsWith('\r') ? line.slice(0, -1) : line
  }
  if (next() !== '---') throw new Unreadable('a record starts with a \'---\' line')
  const values = new Map<string, string>()
  for (let line = next(); line !== '---'; line = next()) {
    const colon = line.indexOf(':')
    if (colon <= 0) throw new Unreadable(`a header line is not 'name: value': ${line}`)
    values.set(line.slice(0, colon), line.slice(colon + 1).trim())
  }
  const fields = new RecordFields(values)
  const written = fields.number('lyntai')
  if (written === undefined) throw new Unreadable('the header has no \'lyntai\' version')
  if (written > version) throw new InvalidDataError(`This record was written by version ${written} of the format, and this package reads up to ${version}.`)
  return { fields, body: text.slice(at) }
}

/** A header. A field is `undefined` if it is absent or `null`, and `Unreadable` is thrown for one of the wrong type. */
export class RecordFields {
  readonly #values: ReadonlyMap<string, string>

  constructor(values: ReadonlyMap<string, string>) {
    this.#values = values
  }

  #read<T>(name: string, what: string, is: (value: unknown) => value is T): T | undefined {
    const text = this.#values.get(name)
    const value = text === undefined ? null : parseJson(text)
    if (value === null) return undefined
    if (!is(value)) throw new Unreadable(`'${name}' must be ${what}`)
    return value
  }

  string(name: string): string | undefined { return this.#read(name, 'a string', (value) => typeof value === 'string') }
  number(name: string): number | undefined { return this.#read(name, 'an integer', (value): value is number => Number.isInteger(value)) }
  boolean(name: string): boolean | undefined { return this.#read(name, 'true or false', (value) => typeof value === 'boolean') }

  time(name: string): number | undefined {
    const text = this.string(name)
    return text === undefined ? undefined : timeOf(text)
  }

  /** `undefined` for an empty one too. */
  metadata(name: string): Metadata | undefined {
    const map = this.#read(name, 'an object of strings', (value): value is Record<string, string> => typeof value === 'object' && !Array.isArray(value) && Object.values(value!).every((text) => typeof text === 'string' || text === null))
    return map && Object.keys(map).length > 0 ? map : undefined
  }

  /** The value of a field that has to be there. */
  required<K extends 'string' | 'number' | 'time'>(name: string, type: K): NonNullable<ReturnType<RecordFields[K]>> {
    const value = this[type](name)
    if (value === undefined) throw new Unreadable(`'${name}' is required`)
    return value as NonNullable<ReturnType<RecordFields[K]>>
  }
}

const slugChars = 32

/**
 * What somebody typed as the name of a file or folder: something to read, and a part of its hash that tells it from all others. The
 * exact text is in the header, and nothing ever reads it from the name. So no path, no reserved name of Windows and no two names
 * that differ only in case can come of it.
 */
export function nameOf(text: string): string {
  let slug = ''
  for (let i = 0; i < text.length && slug.length < slugChars; i++) {
    const char = text[i]!
    if (/[\p{L}\p{Nd}]/u.test(char)) {
      const lower = char.toLowerCase()
      slug += lower.length === 1 ? lower : char
    } else if (slug !== '' && !slug.endsWith('-')) slug += '-'
  }
  const digest = hash('sha256', text.toWellFormed(), 'hex').slice(0, 16)
  slug = slug.replace(/-$/, '')
  return slug === '' ? digest : `${slug}-${digest}`
}
