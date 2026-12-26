// What a write states beside its words, kept in the entry's metadata, in its occurrence and in its re-check. The .NET library's samples
// kept the same things there, so what they wrote is read as well.

import { createHash, randomUUID } from 'node:crypto'
import type { MemoryWrite } from './types.ts'

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

type Metadata = Record<string, string>

/** Keys of ours; those of the samples begin with `moment.`. */
const ours = /^(?:said|moment|from|dream)\./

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
export function metadataOf(write: MemoryWrite, held: Metadata = {}, more: Metadata = {}): Metadata | undefined {
  const { by, at, source, story, note } = write
  const stated = Object.fromEntries(Object.entries({
    'said.by': by, 'said.at': at && exact(at), 'said.source': source, 'said.story': story, 'said.note': note, ...more,
  }).filter(([, value]) => value !== undefined)) as Metadata
  if (!write.metadata && Object.keys(stated).length === 0) return undefined
  const kept = Object.entries(held).filter(([key]) => !write.metadata || ours.test(key))
  return { ...Object.fromEntries(kept), ...write.metadata, ...stated }
}

/** The metadata without what is ours, for its writer to read back. */
export function theirsIn(metadata: Metadata | undefined): Metadata | undefined {
  const theirs = Object.entries(metadata ?? {}).filter(([key]) => !ours.test(key))
  return theirs.length > 0 ? Object.fromEntries(theirs) : undefined
}

const matter = 'open-matter'

/**
 * Which happening a write is, where it does not say so itself. The same words by somebody else, at another time or in another story
 * are another one.
 */
export function occurrenceOf({ occurrence, followUp, by, at, story, source = '' }: MemoryWrite): string | undefined {
  if (followUp) return `${matter}/${occurrence ?? randomUUID()}`
  if (occurrence !== undefined || (by === undefined && !at && story === undefined)) return occurrence
  // as the samples made it, so that a happening they kept is the same one when it is told again
  const ticks = at && (BigInt(at.getTime()) + 62135596800000n) * 10000n
  return sha256(`${ticks ?? ''}:${source.length}:${source}${story ?? ''}${by === undefined ? '' : `\n${by}`}`)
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
