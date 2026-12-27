// What a write states beside its words, kept in the entry's metadata, in its occurrence and in its re-check. The .NET library's samples
// kept the same things there, so what they wrote is read as well.

import { createHash, randomUUID } from 'node:crypto'
import type { MemoryWrite, Part } from './types.ts'

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

type Metadata = Record<string, string>

/** Keys of ours; those of the samples begin with `moment.`. */
const ours = /^(?:said|moment|from|dream)\./
/** A key of the application's that might be taken for one we write or a sample wrote, or for one that was set apart from these before. */
const alike = /^(?:yours\.)*(?:said|moment|from|dream)\./

/** The name under which a key of the application's is kept: whatever it is called, it is never one of ours. */
export const keptAs = (key: string): string => (alike.test(key) ? `yours.${key}` : key)
const calledBefore = (key: string): string => (key.startsWith('yours.') && alike.test(key.slice(6)) ? key.slice(6) : key)

/**
 * The metadata of an entry as the file has it. Earlier versions kept every key as it was given: so what looks like a note of ours is one only where it can be,
 * and what a dream notes only where a dream `wrote` the entry, which the file knows apart from this. All else is the application's, and beside such a one a key
 * that looks as if it had been set apart is as it was given too.
 */
export function metadataIn(text: string | null, wrote: boolean): Metadata | undefined {
  if (!text) return undefined
  const all = JSON.parse(text) as Metadata
  const isStray = (key: string) => (key.startsWith('dream.') ? !wrote : key.startsWith('from.') ? key !== 'from.over' || overNoted(all[key]) === undefined : key.startsWith('said.') && !(statements as readonly string[]).includes(key.slice(5)))
  return Object.keys(all).some(isStray) ? Object.fromEntries(Object.entries(all).map(([key, value]) => [isStray(key) || key.startsWith('yours.') ? keptAs(key) : key, value])) : all
}

export interface Said {
  by?: string
  at?: Date
  source?: string
  story?: string
  note?: string
}

/**
 * Who said it, when, where, in what story. A sample named the story `story`, or `thread` when it had no other name for it, and what was
 * felt was the one note it had.
 */
export function saidIn(metadata: Metadata = {}): Said {
  const stated = (name: string) => metadata[`said.${name}`] ?? metadata[`moment.${name}`]
  return {
    by: stated('by'),
    at: dateIn(stated('at') ?? metadata.at),
    source: stated('source') ?? metadata.source,
    story: stated('story') ?? metadata.story ?? (metadata['moment.at'] === undefined ? undefined : metadata.thread),
    note: metadata['said.note'] ?? metadata['moment.felt'],
  }
}

/** The metadata to keep: what the write states replaces what is held, and what it leaves out stays. Nothing when it states none. */
export function metadataOf(write: Pick<MemoryWrite, 'by' | 'at' | 'source' | 'story' | 'note' | 'metadata'>, held: Metadata = {}, more: Metadata = {}): Metadata | undefined {
  const { by, at, source, story, note } = write
  const stated = Object.fromEntries(Object.entries({
    'said.by': by, 'said.at': at && exact(at), 'said.source': source, 'said.story': story, 'said.note': note, ...more,
  }).filter(([, value]) => value !== undefined)) as Metadata
  if (!write.metadata && Object.keys(stated).length === 0) return undefined
  const kept = Object.entries(held).filter(([key]) => !write.metadata || ours.test(key))
  return { ...Object.fromEntries(kept), ...Object.fromEntries(Object.entries(write.metadata ?? {}).map(([key, value]) => [keptAs(key), value])), ...stated }
}

/** The metadata without what is ours, for its writer to read back. */
export function theirsIn(metadata: Metadata | undefined): Metadata | undefined {
  const theirs = Object.entries(metadata ?? {}).filter(([key]) => !ours.test(key)).map(([key, value]) => [calledBefore(key), value])
  return theirs.length > 0 ? Object.fromEntries(theirs) : undefined
}

interface Stated { scope: string; kind?: string; metadata?: Metadata }

/** What these entries all say alike of where they belong, for one that is to stand for them. */
export function commonOf(nodes: Stated[]) {
  const said = nodes.map((n) => saidIn(n.metadata)), same = <T>(values: T[]): T | undefined => (values.every((v) => v === values[0]) ? values[0] : undefined)
  return { scope: nodes[0]!.scope, kind: same(nodes.map((n) => n.kind)), by: same(said.map((s) => s.by)), story: same(said.map((s) => s.story)) }
}

/**
 * All that an entry said beside its words, as that keeps it which stands in its place. What the whole says follows from these, and is worked out anew when one of them is
 * said otherwise. One that was told by an entry which stands there in its turn is `under` that.
 */
export interface Kept extends Part { days: string[]; foundBy: string[]; under?: number; own?: Own }

/**
 * What an entry that stands in the place of others says of itself, whatever these say, since somebody has said it of that one: and of its metadata, its other words and its days also
 * which it is not to have, `null`, for as long as a part has them. It is noted when it is said, for by what an entry says nobody could tell afterwards whose word that was.
 */
export interface Own extends Said { metadata?: Record<string, string | null>; foundBy?: Record<string, true | null>; days?: Record<string, true | null> }

export const ownIn = (metadata: Metadata = {}): Own => (metadata['dream.said'] ? dated(JSON.parse(metadata['dream.said']) as Own) : {})
/** What was noted has its time as text. */
const dated = <T extends Said>(said: T): T => (said.at ? { ...said, at: new Date(said.at) } : said)

export const keptOf = ({ id, metadata }: { id: number; metadata?: Metadata }, days: string[], foundBy: string[]): Kept =>
  ({ id, ...saidIn(metadata), metadata: theirsIn(metadata), days, foundBy, ...(metadata?.['dream.said'] ? { own: ownIn(metadata) } : {}) })

/** What those had said beside their words in whose place an entry stands. Earlier versions kept only what was not said of the whole as well. */
export const partsIn = (metadata: Metadata = {}): Kept[] =>
  (metadata['dream.parts'] ? JSON.parse(metadata['dream.parts']) as Kept[] : []).map((p) => ({ ...(p.days ? {} : { ...saidIn(metadata), days: [], foundBy: [] }), ...dated(p), ...(p.own ? { own: dated(p.own) } : {}) }))

export const statements = ['by', 'at', 'source', 'story', 'note'] as const
/** Keys of the application's that tell where something stands and when it was said, if only the application goes by them. */
const readAsSaid = ['source', 'at', 'story', 'thread']

/** What an entry says beside its words. */
type Beside = Omit<Kept, 'id' | 'under' | 'own'>

/**
 * What follows from these parts for the entry that stands in their place, or for the one that some of them are `under`. What was given with some words is about these alone, and nothing of
 * it about the whole, unless all give the same: a source, a note, who said it. A key of the application's stands on the whole where one has it and no other says otherwise, for it may be
 * a mark that has to go on counting.
 */
function followingFrom(parts: Kept[], under: number | undefined): Beside {
  const below = (id?: number): Kept[] => parts.filter((p) => p.under === id).flatMap((p) => [...below(p.id), p]), next = parts.filter((p) => p.under === under), all = below(under)
  const alike = (name: 'by' | 'source' | 'story' | 'note') => (next.every((p) => p[name] === next[0]![name]) && all.every((p) => p[name] === undefined || p[name] === next[0]![name]) ? next[0]?.[name] : undefined)
  const metadata = Object.fromEntries([...new Set(next.flatMap((p) => Object.keys(p.metadata ?? {})))].flatMap((key) => {
    const given = [...new Set(next.flatMap(({ metadata = {} }) => (metadata[key] === undefined && !readAsSaid.includes(key) ? [] : [metadata[key]])))]
    return given.length === 1 && given[0] !== undefined ? [[key, given[0]]] : []
  }))
  return {
    by: alike('by'), at: next.length > 0 && next.every((p) => p.at) ? new Date(Math.max(...next.map((p) => p.at!.getTime()))) : undefined, source: alike('source'), story: alike('story'), note: alike('note'),
    metadata, days: [...new Set(next.flatMap((p) => p.days))].sort(), foundBy: [...new Set(next.flatMap((p) => p.foundBy))],
  }
}

const each = <T>(all: string[], value: T): Record<string, T> => Object.fromEntries(all.map((one) => [one, value]))

/** All that an entry says beside its words that stands in the place of these, or that one of them says which some are `under`: what follows from the parts, and before that what was said of it itself. */
export function wholeOf(parts: Kept[], own: Own = {}, under?: number): Beside & { own?: Own } {
  const { metadata = {}, foundBy, days, ...said } = followingFrom(parts, under), { metadata: keys, foundBy: words, days: on, ...stated } = own
  const as = <T>(is: Record<string, T>, noted: Record<string, T | null> = {}) => Object.fromEntries(Object.entries({ ...is, ...noted }).filter(([, value]) => value !== null)) as Record<string, T>
  /** What no part has any more need not be kept away, nor is it to be found in the file. */
  const still = <T>(is: Record<string, unknown>, noted: Record<string, T | null> = {}) => { const left = Object.entries(noted).filter(([one, value]) => value !== null || Object.hasOwn(is, one)); return left.length > 0 ? Object.fromEntries(left) : undefined }
  const [found, came] = [each(foundBy, true as const), each(days, true as const)], noted = Object.fromEntries(Object.entries({ ...stated, metadata: still(metadata, keys), foundBy: still(found, words), days: still(came, on) }).filter(([, value]) => value !== undefined))
  return { ...said, ...stated, metadata: as(metadata, keys), foundBy: Object.keys(as(found, words)), days: Object.keys(as(came, on)).sort(), ...(Object.keys(noted).length > 0 ? { own: noted } : {}) }
}

/** What an entry says of itself once this is stated of it as well. What is given whole, the metadata and the other words, takes away what it says now and is not given again. */
export function ownAs({ own = {}, metadata = {}, foundBy, days }: Kept, stated: Said & Partial<Beside>): Own {
  const { metadata: keys, foundBy: words, days: on = days } = stated, some = <T extends object>(all: T): T | undefined => (Object.keys(all).length > 0 ? all : undefined)
  const now = {
    ...own, ...Object.fromEntries(statements.filter((name) => stated[name] !== undefined).map((name) => [name, stated[name]])),
    metadata: some({ ...own.metadata, ...(keys ? { ...each(Object.keys(metadata), null), ...keys } : {}) }), foundBy: some({ ...own.foundBy, ...(words ? { ...each(foundBy, null), ...each(words, true) } : {}) }),
    days: some({ ...own.days, ...each(days.filter((day) => !on.includes(day)), null), ...each(on.filter((day) => !days.includes(day)), true) }),
  }
  return Object.fromEntries(Object.entries(now).filter(([, value]) => value !== undefined))
}

/** The metadata of an entry that says this beside its words, with what is noted there of the dream that wrote it. */
export const metadataFor = (said: Beside & { own?: Own }, noted: Metadata = {}): Metadata =>
  ({ ...Object.fromEntries(Object.entries(noted).filter(([key]) => /^(?:dream|from)\./.test(key) && key !== 'dream.said')), ...metadataOf(said), ...ownNoted(said.own) })

export const ownNoted = (own: Own = {}): Metadata => (Object.keys(own).length > 0 ? { 'dream.said': JSON.stringify(own) } : {})

/** Of what each part had said that which is not said of the whole, or not by all: for whoever reads that. */
export function partsTold(metadata: Metadata | undefined): Part[] | undefined {
  const parts = partsIn(metadata), whole = saidIn(metadata), theirs = theirsIn(metadata) ?? {}
  const told = parts.flatMap((p) => {
    const own = Object.entries(p.metadata ?? {}).filter(([key, value]) => theirs[key] !== value || parts.some((other) => other.metadata?.[key] !== value))
    const said = statements.filter((name) => p[name] !== undefined && p[name].valueOf() !== whole[name]?.valueOf()).map((name) => [name, p[name]])
    return said.length + own.length > 0 ? [{ id: p.id, ...Object.fromEntries(said), ...(own.length > 0 ? { metadata: Object.fromEntries(own) } : {}) }] : []
  })
  return told.length > 0 ? told : undefined
}

/** All that was said beside the words of an entry, and why a dream wrote it: not the names under which this is kept, for nobody said those. */
export function wordsBeside(metadata: Metadata | undefined): string {
  const theirs = (all: Metadata | undefined) => Object.entries(all ?? {}).flat()
  return [metadata?.['dream.reason'], ...[{ ...saidIn(metadata), metadata: theirsIn(metadata) }, ...partsIn(metadata)].flatMap((p) => [p.by, p.source, p.story, p.note, ...theirs(p.metadata)])].filter(Boolean).join('\n')
}

const namesIn = (text: string | undefined): string[] => (text ? (JSON.parse(text) as unknown[]).filter((name) => typeof name === 'string') : [])
/** The names that a dream wrote, which it had read in an entry it does not cite. */
export const heardIn = (metadata: Metadata | undefined): string[] => namesIn(metadata?.['dream.heard'])
/** All names in what a dream wrote that nobody says of whom it was made, be they heard or the dream's own. It is no witness to them, though it may be all that is left of others. */
export const unsaidIn = (metadata: Metadata | undefined): string[] => [...heardIn(metadata), ...namesIn(metadata?.['dream.own'])]

/**
 * Which version of an entry this is: what a dream is told of it beside its words, which never change, and so of its time the day alone. Part by part, so that it can be seen whether what
 * was told is said otherwise by now; where only more is said, what was made of it stands. `told` is as much of it as was, where something of it was not to be shown.
 */
export const versionOf = ({ metadata, written }: { metadata?: Metadata; written: Date }, told?: Said): string => {
  const said = saidIn(metadata), is = { ...said, at: dayOf(said.at ?? written) }
  return (['by', 'at', 'story', 'note'] as const).map((name) => (is[name] === undefined || (told && said[name] !== undefined && told[name] === undefined) ? '' : sha256(is[name]).slice(0, 12))).join('/')
}
export function isOtherwise(was: string, is: string): boolean {
  const parts = is.split('/')
  return was.split('/').some((part, i) => part !== '' && part !== parts[i])
}

/** Whether an entry that says no more than this can be found wherever that one is, and tells whose it was. */
export function standsFor(common: ReturnType<typeof commonOf>, node: Stated): boolean {
  const { by, story } = saidIn(node.metadata)
  return node.scope === common.scope && node.kind === common.kind && by === common.by && story === common.story
}

const matter = 'open-matter'

/**
 * Which happening a write is, where it does not say so itself. The same words by somebody else, at another time or in another story
 * are another one.
 */
export function occurrenceOf({ occurrence, followUp, by, at, story, source = '' }: Pick<MemoryWrite, 'occurrence' | 'followUp' | 'by' | 'at' | 'story' | 'source'>): string | undefined {
  if (followUp) return `${matter}/${occurrence ?? randomUUID()}`
  if (occurrence !== undefined || (by === undefined && !at && story === undefined)) return occurrence
  // as the samples made it, so that a happening they kept is the same one when it is told again
  const ticks = at && (BigInt(at.getTime()) + 62135596800000n) * 10000n
  return sha256(`${ticks ?? ''}:${source.length}:${source}${story ?? ''}${by === undefined ? '' : `\n${by}`}`)
}

/**
 * Which happening an entry is once it is said to be by another, or of another time: worked out as it was before, from what had been stated as such, or by a sample from all that
 * stood in the metadata. What the writer had named it stays.
 */
export function happeningOf(occurrence: string | undefined, before: Metadata = {}, after: Metadata = before): string | undefined {
  const stated = (metadata: Metadata) => saidIn(Object.fromEntries(Object.entries(metadata).filter(([key]) => key.startsWith('said.'))))
  const how = [stated, saidIn].find((way) => occurrenceOf(way(before)) === occurrence)
  return how ? occurrenceOf(how(after)) : occurrence
}

/** What a writer stated as the occurrence, without what sets a follow-up apart from an event told in the same words. */
export const statedIn = (occurrence: string | undefined): string | undefined => occurrence?.replace(`${matter}/`, '')

/** What a dream made of several entries is of kind `dream`, and what it noted of two of them, a link or a correction, of kind `dream-note`. */
export const dreamKinds = ['dream', 'dream-note']
export const isDreamt = (kind: string | undefined): boolean => kind !== undefined && dreamKinds.includes(kind)

/** Where the words stand, by the names a write and the samples have for it. */
export const sourceKeys = ['said.source', 'moment.source', 'source']

/** Marks an entry as one to come back to, from a day on. */
export const markOf = (followUp: string | Date | true): string =>
  (followUp === true ? matter : `${matter};from=${exact(typeof followUp === 'string' ? startOfDay(followUp) : followUp)}`)

function startOfDay(day: string): Date {
  const [year, month, date] = day.split('-').map(Number), start = new Date(year!, month! - 1, date)
  if (Number.isNaN(start.getTime()) || dayOf(start) !== day) throw new RangeError(`'${day}' is no day such as 2026-03-02`)
  return start
}

/** From when on to come back to it; nothing where an entry is not one to come back to. */
export function followUpIn(recheck: string | undefined): { from?: Date } | undefined {
  if (recheck === matter) return {}
  const from = recheck?.startsWith(`${matter};from=`) ? dateIn(recheck.slice(matter.length + 6)) : undefined
  return from && { from }
}

const exact = (date: Date): string => date.toISOString().replace('Z', '0000+00:00')

function dateIn(text: string | undefined): Date | undefined {
  const date = text !== undefined && /^\d{4}-\d\d-\d\d/.test(text) ? new Date(text) : undefined
  return date && !Number.isNaN(date.getTime()) ? date : undefined
}

/** The day by the clock of the computer, which is the day of whoever sits at it. */
export const dayOf = (at: Date): string =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

export const listIn = (text: string | undefined): number[] => (text ? JSON.parse(text) as number[] : [])

/** The sources of an entry that had ended by the time it was written, each with what had taken its place, if anything had. */
export const overIn = (metadata: Metadata | undefined): Record<number, number | null> => overNoted(metadata?.['from.over']) ?? {}

function overNoted(text: unknown): Record<number, number | null> | undefined {
  let over: unknown
  try { over = JSON.parse(String(text ?? '{}')) } catch { return undefined }
  if (over === null || typeof over !== 'object' || !Object.values(over).every((id) => id === null || Number.isInteger(id))) return undefined
  return Array.isArray(over) ? Object.fromEntries(over.map((id) => [id, null])) : over as Record<number, number | null>
}

export const overAs = (over: Record<number, number | null>): Metadata => (Object.keys(over).length > 0 ? { 'from.over': JSON.stringify(over) } : {})
