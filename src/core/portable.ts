// A memory as text, one JSON object per line. Lyntai for .NET reads and writes the same lines, so they are written here as its
// JSON writer does, byte for byte.

import { reviveBits, type Provenance } from './provenance.ts'
import { InvalidDataError } from './errors.ts'
import { compareOrdinal, jsonNumber, jsonString, occurrenceProblem } from './keys.ts'
import type { Cancel } from './models.ts'
import type { Grade, Metadata, Signals } from './records.ts'
import { validityOf, type GraphExport, type GraphLink, type GraphNodeImport } from './store.ts'

/** The version of a line. One that holds valid time or an occurrence has a higher one, so that a reader without them refuses it. */
export const portableVersion = { plain: 1, temporal: 2, occurrence: 3 } as const
export const portableRecord = { curated: 'curated', graph: 'graph', link: 'link' } as const

// ——— writing ———

/** A number that is counted rather than measured. It is never written with an exponent. */
export interface Whole { whole: Provenance }
export const whole = (value: Provenance): Whole => ({ whole: value })
export type PortableValue = string | number | boolean | Date | Whole | readonly string[] | PortableFields | null | undefined
/** In the order they are written. Fields that are undefined are left out. */
export type PortableFields = ReadonlyMap<string, PortableValue>
export const fieldsOf = (fields: Record<string, PortableValue>): PortableFields => new Map(Object.entries(fields))
/** The entries of a map by their keys, which an object of its own would put in another order where they are numbers. */
export const inKeyOrder = <T extends string | number>(map: Readonly<Record<string, T>>): Map<string, T> => new Map(Object.entries(map).sort(([a], [b]) => compareOrdinal(a, b)))

/** One line with its line break. */
export const portableLine = (record: string, engine: string, body: PortableFields, version: number = portableVersion.plain): string =>
  `${objectText(new Map<string, PortableValue>([['v', whole(version)], ['record', record], ['engine', engine], ...body]))}\n`

const objectText = (fields: PortableFields): string => `{${[...fields].filter(([, value]) => value !== undefined).map(([name, value]) => `${jsonString(name)}:${valueText(value!)}`).join(',')}}`

function valueText(value: Exclude<PortableValue, undefined>): string {
  if (typeof value === 'string') return jsonString(value)
  if (typeof value === 'number') return jsonNumber(value)
  if (value === null) return 'null'
  if (typeof value === 'boolean') return String(value)
  // the `+` of the offset, which is escaped in any other text, is not in a time
  if (value instanceof Date) return `"${timeText(value)}"`
  if (Array.isArray(value)) return `[${value.map(jsonString).join(',')}]`
  if (value instanceof Map) return objectText(value)
  return BigInt((value as Whole).whole).toString()
}

const timeText = (time: Date): string => time.toISOString().replace(/\.?0*Z$/, '+00:00')

// ——— reading ———

export interface PortableLine {
  /** Starts at 1 and counts blank lines, so an error names the line that an editor shows. */
  number: number
  /** The line as it was read. */
  text: string
  record: string
  /** `''` if the line names none. */
  engine: string
  body: Record<string, unknown>
}

export const refuseLine = (number: number, what: string, cause?: unknown): InvalidDataError =>
  new InvalidDataError(`Memory import refused: line ${number} ${what}. Nothing was imported.`, cause === undefined ? undefined : { cause })

/** Lines come one by one, with or without their line breaks, or as one text. */
async function* linesIn(source: string | Iterable<string> | AsyncIterable<string>): AsyncGenerator<string> {
  for await (const piece of typeof source === 'string' ? [source] : source) yield* piece.replace(/(?:\r\n|\r|\n)$/, '').split(/\r\n|\r|\n/)
}

/** Every line that isn't blank. Throws at the first that isn't one of ours. */
export async function readPortable(source: string | Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<PortableLine[]> {
  const lines: PortableLine[] = []
  let number = 0
  for await (const text of linesIn(source)) {
    cancel?.signal?.throwIfAborted()
    number++
    if (!text.trim()) continue
    let body: unknown
    try { body = JSON.parse(text, reviveBits) } catch (error) { throw refuseLine(number, 'is not JSON', error) }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw refuseLine(number, 'is not a JSON object')
    const fields = body as Record<string, unknown>, version = field(fields, 'v'), record = stringIn(fields, 'record'), isGraph = record === portableRecord.graph
    if (!Number.isInteger(version)) throw refuseLine(number, 'carries no format version ("v")')
    if (version !== portableVersion.plain && !(isGraph && (version === portableVersion.temporal || version === portableVersion.occurrence))) {
      throw refuseLine(number, `was written in format version ${version}; this reader understands ${isGraph ? `versions ${portableVersion.plain} to ${portableVersion.occurrence}` : `version ${portableVersion.plain}${record === undefined ? '' : ` for a '${record}' record`}`}`)
    }
    if (record === undefined) throw refuseLine(number, 'names no "record"')
    lines.push({ number, text, record, engine: stringIn(fields, 'engine') ?? '', body: fields })
  }
  return lines
}

const field = (body: Record<string, unknown>, name: string): unknown => (Object.hasOwn(body, name) ? body[name] : undefined)
const isAbsent = (value: unknown): value is null | undefined => value === undefined || value === null

/** A text, or `undefined` for anything else. */
export const stringIn = (body: Record<string, unknown>, name: string): string | undefined => {
  const value = field(body, name)
  return typeof value === 'string' ? value : undefined
}

/** `undefined` if it isn't there. Anything but a text is refused, and not read as if it weren't. */
export function optionalString({ number, body }: PortableLine, name: string): string | undefined {
  const value = field(body, name)
  if (isAbsent(value)) return undefined
  if (typeof value !== 'string') throw refuseLine(number, `carries a "${name}" that is not a string`)
  return value
}

export function optionalBool({ number, body }: PortableLine, name: string, absent: boolean): boolean {
  const value = field(body, name)
  if (isAbsent(value)) return absent
  if (typeof value !== 'boolean') throw refuseLine(number, `carries a "${name}" that is not a boolean`)
  return value
}

/** `undefined` if it isn't there or is empty. */
export function mapIn({ number, body }: PortableLine, name: string): Metadata | undefined {
  const value = field(body, name)
  if (isAbsent(value)) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw refuseLine(number, `carries a "${name}" that is not an object`)
  const entries = Object.entries(value)
  for (const [key, one] of entries) if (typeof one !== 'string') throw refuseLine(number, `carries a non-string ${name} value for '${key}'`)
  return entries.length === 0 ? undefined : Object.fromEntries(entries as [string, string][])
}

export function numberIn({ number, body }: PortableLine, name: string, nonNegative = false): number {
  const value = field(body, name)
  if (typeof value !== 'number' || !Number.isFinite(value) || (nonNegative && value < 0)) throw refuseLine(number, `carries no finite${nonNegative ? ' non-negative' : ''} "${name}"`)
  return value
}

export function wholeIn({ number, body }: PortableLine, name: string, nonNegative = false): number {
  const value = field(body, name)
  if (typeof value !== 'number' || !Number.isInteger(value) || (nonNegative && value < 0)) throw refuseLine(number, `carries no whole${nonNegative ? ' non-negative' : ''} "${name}"`)
  return value
}

function required({ number, body }: PortableLine, name: string, orEmpty = false): string {
  const value = stringIn(body, name)
  if (value === undefined || (value === '' && !orEmpty)) throw refuseLine(number, `carries no "${name}"`)
  return value
}

/** A time as JSON has it in .NET: a date, with or without a time of day and an offset. Without one it is local. */
function timeIn(value: unknown): Date | undefined {
  const parts = typeof value === 'string' ? /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d{1,16}))?)?(Z|[+-]\d\d(?::?\d\d)?)?)?$/.exec(value) : undefined
  if (!parts) return undefined
  const [year, month, day, hour = 0, minute = 0, second = 0] = parts.slice(1, 7).map((part) => (part === undefined ? undefined : Number(part))) as [number, number, number, number?, number?, number?]
  const milliseconds = Number((parts[7] ?? '').slice(0, 3).padEnd(3, '0')), zone = parts[8]
  if (month < 1 || month > 12 || day < 1 || day > new Date(Date.UTC(2000, month, 0)).getUTCDate() || (month === 2 && day === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) || hour > 23 || minute > 59 || second > 59) return undefined
  if (zone === undefined) return new Date(year, month - 1, day, hour, minute, second, milliseconds)
  const [offsetHours, offsetMinutes] = zone === 'Z' ? [0, 0] : [Number(zone.slice(1, 3)), Number(zone.slice(3).replace(':', ''))], offset = (offsetHours * 60 + offsetMinutes) * (zone[0] === '-' ? -1 : 1)
  if (offsetMinutes > 59 || Math.abs(offset) > 14 * 60) return undefined
  return new Date(Date.UTC(year, month - 1, day, hour, minute, second, milliseconds) - offset * 60_000)
}

function optionalTime({ number, body }: PortableLine, name: string): Date | undefined {
  const value = field(body, name)
  if (isAbsent(value)) return undefined
  const time = timeIn(value)
  if (!time) throw refuseLine(number, `carries a "${name}" that is not a time`)
  return time
}

// ——— graph entries ———

const gradeNames: Record<Grade, string> = { associative: 'Associative', authoritative: 'Authoritative' }

/** Refuses before the first line, for an export can't be taken back. */
function checkFinite({ nodes, links }: GraphExport): void {
  for (const n of nodes) if (![n.stability, n.difficulty, n.age, n.ages.ordinal, n.ages.volume, n.ages.elapsedDays].every(Number.isFinite)) throw new InvalidDataError(`Memory export refused: entry ${n.id} carries a non-finite number. Nothing was written.`)
  for (const l of links) if (![l.weight, l.age, l.ages.ordinal, l.ages.volume, l.ages.elapsedDays].every(Number.isFinite)) throw new InvalidDataError(`Memory export refused: the link from ${l.from} to ${l.to} carries a non-finite number. Nothing was written.`)
}

const agesOf = ({ age, ages }: Pick<GraphLink, 'age' | 'ages'>) => ({ age, ordinalAge: ages.ordinal, volumeAge: ages.volume, elapsedAge: ages.elapsedDays })

/** The lines of an export, entries before links. */
export function graphLines(engine: string, kept: GraphExport): Iterable<string> {
  checkFinite(kept)
  return linesOf(engine, kept)
}

function* linesOf(engine: string, { nodes, links, subjects }: GraphExport): Generator<string> {
  for (const node of nodes) {
    const signals = inKeyOrder(Object.fromEntries(Object.entries(node.signals).filter(([, value]) => Number.isFinite(value)))), about = subjects.get(node.id) ?? []
    const isPlain = !validityOf(node) && node.recheck === undefined && !node.confirmedAt
    yield portableLine(portableRecord.graph, engine, fieldsOf({
      id: whole(node.id), taskKey: node.taskKey, scope: node.scope, headline: node.headline, content: node.content, grade: gradeNames[node.grade],
      metadata: node.metadata && Object.keys(node.metadata).length > 0 ? inKeyOrder(node.metadata) : undefined, signals: signals.size > 0 ? signals : undefined, subjects: about.length > 0 ? about : undefined,
      createdAt: node.createdAt, recallCount: whole(node.recallCount), stability: node.stability, difficulty: node.difficulty,
      provenanceRetrievability: whole(node.provenanceRetrievability), provenanceSalience: whole(node.provenanceSalience), ...agesOf(node),
      validFrom: node.validFrom, validTo: node.validTo, supersededAt: node.supersededAt, supersededBy: node.supersededBy === undefined ? undefined : whole(node.supersededBy), endedReason: node.endedReason,
      recheck: node.recheck, confirmedAt: node.confirmedAt, occurrence: node.occurrence,
    }), node.occurrence !== undefined ? portableVersion.occurrence : isPlain ? portableVersion.plain : portableVersion.temporal)
  }
  for (const link of links) {
    // what the .NET library knows nothing of comes last, and only where there is any
    yield portableLine(portableRecord.link, engine, fieldsOf({
      from: whole(link.from), to: whole(link.to), kind: link.kind, weight: link.weight, ...agesOf(link), connects: link.connects ? undefined : false, note: link.note, seen: link.seen, derived: link.derived ? true : undefined,
    }))
  }
}

/** An entry with the ID it had where it was exported, by which links and replacements name it. */
export interface CarriedNode {
  id: number
  node: GraphNodeImport
  supersededBy?: number
}
export const isTimed = ({ node }: CarriedNode): boolean => !!node.validFrom || !!node.validTo || !!node.supersededAt || node.endedReason !== undefined
export const hasConfirmation = ({ node }: CarriedNode): boolean => node.recheck !== undefined || node.confirmedAt !== undefined

const mostRecalls = 2 ** 31 - 1

/** Checks every line before anything is written. `scope` takes the place of the one each line names. */
export function readGraphLines(lines: readonly PortableLine[], engine: string, scope?: string): { nodes: CarriedNode[]; links: GraphLink[] } {
  const nodes: CarriedNode[] = [], links: GraphLink[] = [], ids = new Set<number>()
  const agesIn = (line: PortableLine) => ({ age: numberIn(line, 'age', true), ages: { ordinal: numberIn(line, 'ordinalAge', true), volume: numberIn(line, 'volumeAge', true), elapsedDays: numberIn(line, 'elapsedAge') } })
  for (const line of lines) {
    const refuse = (what: string) => refuseLine(line.number, what)
    if (line.record === portableRecord.link) {
      const ends = { from: wholeIn(line, 'from'), to: wholeIn(line, 'to'), kind: optionalString(line, 'kind') ?? '', weight: numberIn(line, 'weight', true) }
      const note = optionalString(line, 'note'), seen = optionalString(line, 'seen')
      links.push({ ...ends, ...agesIn(line), connects: optionalBool(line, 'connects', true), ...(note !== undefined && { note }), ...(seen !== undefined && { seen }), ...(optionalBool(line, 'derived', false) && { derived: true }) })
      continue
    }
    if (line.record !== portableRecord.graph) throw refuse(`is a '${line.record}' record, and engine '${engine}' takes only '${portableRecord.graph}' and '${portableRecord.link}' records`)
    const id = wholeIn(line, 'id')
    if (ids.has(id)) throw refuse(`repeats id ${id}`)
    ids.add(id)
    const named = stringIn(line.body, 'grade'), grade = (['associative', 'authoritative'] as const).find((one) => gradeNames[one] === named)
    if (!grade) throw refuse(`carries no "grade" of ${gradeNames.associative} or ${gradeNames.authoritative}`)
    const recallCount = Math.min(wholeIn(line, 'recallCount', true), mostRecalls), createdAt = timeIn(line.body.createdAt)
    const inScope = scope ?? required(line, 'scope', true), headline = required(line, 'headline', true), content = required(line, 'content')
    if (!createdAt) throw refuse('carries no "createdAt" time')
    const wholeOr0 = (name: string) => {
      const bits = field(line.body, name)
      return typeof bits === 'bigint' ? bits : bits === undefined ? 0 : wholeIn(line, name)
    }
    const state = { stability: numberIn(line, 'stability', true), difficulty: numberIn(line, 'difficulty'), signals: signalsIn(line), provenanceRetrievability: wholeOr0('provenanceRetrievability'), provenanceSalience: wholeOr0('provenanceSalience') }
    const metadata = mapIn(line, 'metadata'), subjects = subjectsIn(line), ages = agesIn(line)
    const stated = {
      validFrom: optionalTime(line, 'validFrom'), validTo: optionalTime(line, 'validTo'), supersededAt: optionalTime(line, 'supersededAt'), endedReason: optionalString(line, 'endedReason'),
      recheck: optionalString(line, 'recheck'), confirmedAt: optionalTime(line, 'confirmedAt'), occurrence: optionalString(line, 'occurrence'), metadata,
    }
    const supersededBy = Object.hasOwn(line.body, 'supersededBy') ? wholeIn(line, 'supersededBy') : undefined
    if (supersededBy !== undefined && !stated.supersededAt) throw refuse('carries a "supersededBy" and no "supersededAt"')
    if (stated.endedReason !== undefined && !stated.supersededAt && !stated.validTo) throw refuse('carries an "endedReason" and neither "supersededAt" nor "validTo"')
    const problem = occurrenceProblem(stated.occurrence)
    if (problem !== undefined) throw refuse(`carries an "occurrence" that is not one (${problem})`)
    const known = Object.fromEntries(Object.entries(stated).filter(([, value]) => value !== undefined)) as Partial<GraphNodeImport>
    nodes.push({ id, node: { scope: inScope, headline, content, grade, createdAt, recallCount, ...state, subjects, ...ages, ...known }, ...(supersededBy !== undefined && { supersededBy }) })
  }
  return { nodes, links }
}

function signalsIn({ number, body }: PortableLine): Signals {
  const value = field(body, 'signals')
  if (isAbsent(value)) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw refuseLine(number, 'carries "signals" that are not an object')
  for (const [name, one] of Object.entries(value)) if (typeof one !== 'number') throw refuseLine(number, `carries a non-numeric signal '${name}'`)
  return Object.fromEntries(Object.entries(value))
}

function subjectsIn({ number, body }: PortableLine): string[] {
  const value = field(body, 'subjects')
  if (isAbsent(value)) return []
  if (!Array.isArray(value)) throw refuseLine(number, 'carries "subjects" that are not an array')
  if (value.some((subject) => typeof subject !== 'string')) throw refuseLine(number, 'carries a subject that is not a string')
  return value as string[]
}
