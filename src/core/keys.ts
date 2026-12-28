// What entries, calls and vectors are known by, and the text a store keeps for them. Two stores that make a key differently
// disagree on whether a memory is already there, so every key is made here.

import { hash } from 'node:crypto'
import { InvalidDataError } from './errors.ts'
import { limits } from './records.ts'
import type { Metadata, OperationKind } from './records.ts'
import { isBlank } from './text/search-terms.ts'

// ——— text as every store keeps it ———

/** The text with U+FFFD for each NUL and each half of a surrogate pair, which PostgreSQL and UTF-8 can't hold. Applied on writing and on looking up. */
export function scrub(text: string): string
export function scrub(text: string | undefined): string | undefined
export function scrub(text: string | undefined): string | undefined {
  return text?.toWellFormed().replaceAll('\0', '\ufffd')
}

/** The same for a query, but a NUL stays: it separates two words. */
export const scrubQuery = (query: string | undefined): string | undefined => query?.toWellFormed()

export const scrubMetadata = (metadata: Metadata | undefined): Metadata | undefined =>
  metadata && Object.fromEntries(Object.entries(metadata).map(([key, value]) => [scrub(key), scrub(value)]))

/** Order by UTF-16 units, as JavaScript compares. */
export const compareOrdinal = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

/** Order by code points, as SQLite and PostgreSQL compare UTF-8. It differs from the order above for characters past U+FFFF. */
export function compareUtf8(a: string, b: string): number {
  const one = a.toWellFormed()
  const other = b.toWellFormed()
  // a surrogate begins a character past all others, but as a number it is less than U+E000
  const place = (text: string, at: number): number => {
    const unit = text.charCodeAt(at)
    return unit >= 0xd800 && unit < 0xe000 ? unit + 0x10000 : unit
  }
  for (let i = 0; i < Math.min(one.length, other.length); i++) if (one[i] !== other[i]) return place(one, i) - place(other, i)
  return one.length - other.length || compareOrdinal(a, b)
}

// ——— keys ———

// half of a surrogate pair has no UTF-8 but that of U+FFFD, so both have the same key, as a store keeps them alike
const sha256 = (text: string): string => hash('sha256', text.toWellFormed(), 'hex')

/** What tells two entries of a scope apart: the exact words, and which occurrence of them it is. */
export const contentKey = (content: string, occurrence?: string): string => (occurrence === undefined ? sha256(content) : `${sha256(content)}:${sha256(occurrence)}`)

export const contentId = (taskKey: string, scope: string, content: string): string =>
  sha256(`${taskKey.length}:${taskKey}|${scope.length}:${scope}|${content.length}:${content}`)

/**
 * What a repeated call has to say again for its receipt. Pass only what the caller stated: something worked out per call, such as
 * the time, would refuse every repetition. Lengths keep `'ab', 'c'` and `'a', 'bc'` apart, and `undefined` isn't `''`.
 */
export function fingerprint(kind: OperationKind, ...stated: (string | number | boolean | Date | undefined)[]): string {
  const texts = [kind[0]!.toUpperCase() + kind.slice(1), ...stated.map(statedText)]
  return sha256(texts.map((text) => (text === undefined ? '-1:' : `${Buffer.byteLength(text)}:${text}`)).join(''))
}

// written as the .NET library does, so that a receipt in a shared database answers either of them
function statedText(field: string | number | boolean | Date | undefined): string | undefined {
  if (typeof field === 'boolean') return field ? 'True' : 'False'
  if (field instanceof Date) return `${field.toISOString().slice(0, -1)}0000+00:00`
  return typeof field === 'number' ? String(field) : field?.toWellFormed()
}

/** Metadata as one text, in the order of its keys. `undefined` for none. */
export function bagText(bag?: Metadata): string | undefined {
  const entries = Object.entries(bag ?? {}).sort(([a], [b]) => compareOrdinal(a, b))
  return entries.length === 0 ? undefined : entries.map(([key, value]) => `${key.length}:${key}=${value.length}:${value}`).join('\n')
}

/** Why an occurrence can't be used, or `undefined`. */
export const occurrenceProblem = (occurrence?: string): string | undefined =>
  occurrence === undefined || (occurrence.length <= limits.occurrenceChars && !isBlank(occurrence)) ? undefined
    : `an occurrence is between 1 and ${limits.occurrenceChars} characters and not blank; got ${occurrence.length} characters`

// ——— collections of vectors ———

// a printable separator would give task `a`, scope `b|c` and task `a|b`, scope `c` one collection, and forgetting one the other
const separator = '\u001f'

export const vectorCollection = (engine: string, taskKey: string, scope: string): string => `${engine}${separator}${taskKey}${separator}${scope}`
/** What the collections of a task start with, and those of no other task. */
export const vectorPrefix = (engine: string, taskKey: string): string => `${engine}${separator}${taskKey}${separator}`

export const semanticCollection = (taskKey: string, scope: string): string => `${taskKey}${separator}${scope}`
/** Collections of a graph engine that is named like the task start with it too. `semanticScopeOf` tells them apart. */
export const semanticPrefix = (taskKey: string): string => `${taskKey}${separator}`
/** The scope of a collection with this prefix, or `undefined` for one of a graph engine. */
export function semanticScopeOf(collection: string, prefix: string): string | undefined {
  const scope = collection.slice(prefix.length)
  return scope.includes(separator) ? undefined : scope
}

// ——— JSON in a column ———

// The .NET library escapes all but plain ASCII, and what could end a string in HTML. A store that compares the text of a
// column to see whether an entry changed needs the same text from both.
const escaped = /[^ !#-%(-*,-;=?-[\]-_a-~]/g
const named: Record<string, string> = { '\b': '\\b', '\t': '\\t', '\n': '\\n', '\f': '\\f', '\r': '\\r', '\\': '\\\\' }

export const jsonString = (text: string): string =>
  `"${text.toWellFormed().replace(escaped, (unit) => named[unit] ?? `\\u${unit.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`)}"`

/** A finite number as the .NET library writes it, such as `1E+17` and `1E-05`. */
export function jsonNumber(value: number): string {
  if (Object.is(value, -0)) return '-0'
  const [digits, exponent] = value.toExponential().split('e') as [string, string]
  const power = Number(exponent)
  return power > -5 && power < 17 ? String(value) : `${digits}E${power < 0 ? '-' : '+'}${String(Math.abs(power)).padStart(2, '0')}`
}

/** A JSON object with its keys in order. `undefined` for no metadata. */
export function metadataToJson(metadata?: Metadata): string | undefined {
  const entries = Object.entries(metadata ?? {}).sort(([a], [b]) => compareOrdinal(a, b))
  return entries.length === 0 ? undefined : `{${entries.map(([key, value]) => `${jsonString(key)}:${(value as string | null) === null ? 'null' : jsonString(value)}`).join(',')}}`
}

/**
 * Read it back. `undefined` for a blank text and for JSON that is no object. A value that is no string is read as its JSON.
 * Throws `InvalidDataError` for a text that isn't JSON: read as no metadata, the next write would delete what could still be repaired.
 */
export function metadataFromJson(text?: string | null): Metadata | undefined {
  if (isBlank(text)) return undefined
  let parsed: unknown
  try { parsed = JSON.parse(text!) } catch (cause) { throw new InvalidDataError('Stored metadata is not valid JSON.', { cause }) }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined
  const members = Object.entries(parsed as Record<string, unknown>)
  if (members.length === 0) return undefined
  if (members.every((member): member is [string, string] => typeof member[1] === 'string')) return Object.fromEntries(members)
  return Object.fromEntries(membersAsWritten(text!).map(([key, value]) => [key, value.startsWith('"') ? JSON.parse(value) as string : value]))
}

/** The members of an object in valid JSON with the text of each value, in order and with repeated keys. */
export function membersAsWritten(json: string): [key: string, value: string][] {
  const members: [string, string][] = []
  let depth = 0
  let key: string | undefined
  let start: number | undefined
  let end = 0
  for (const { 0: token, index } of json.matchAll(/"(?:[^"\\]+|\\.)*"|[{}[\],:]|[^\s"{}[\],:]+/g)) {
    if (depth === 1 && (token === ',' || token === '}')) {
      if (key !== undefined) members.push([key, json.slice(start, end)])
      key = start = undefined
    } else if (depth === 1 && key === undefined) key = JSON.parse(token) as string
    else if (depth > 0 && token !== ':') start ??= index
    if (token === '{' || token === '[') depth++
    if (token === '}' || token === ']') depth--
    end = index + token.length
  }
  return members
}
