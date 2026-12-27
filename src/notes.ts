// What a write states beside its words, kept in the entry's metadata, in its occurrence and in its re-check. The .NET library's samples
// kept the same things there, so what they wrote is read as well.

import { createHash, randomUUID } from 'node:crypto'
import type { MemoryWrite, Part } from './types.ts'

export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

type Metadata = Record<string, string>

/** Keys of ours; those of the samples begin with `moment.`. */
const ours = /^(?:said|moment|from|dream)\./
/** A key of the application's that might be taken for one we write, or for one that was set apart from these before. */
const alike = /^(?:yours\.)*(?:said|from|dream)\./
const statements = ['by', 'at', 'source', 'story', 'note', 'anew'].map((name) => `said.${name}`)

/** The name under which a key of the application's is kept: whatever it is called, it is never one of ours. */
export const keptAs = (key: string): string => (alike.test(key) ? `yours.${key}` : key)
const calledBefore = (key: string): string => (key.startsWith('yours.') && alike.test(key.slice(6)) ? key.slice(6) : key)

/**
 * The metadata of an entry as the file has it. Earlier versions kept every key as it was given: so what looks like a note of ours is one only where it can be,
 * and what a dream notes only where a dream `wrote` the entry, which the file knows apart from this. All else is the application's.
 */
export function metadataIn(text: string | null, wrote: boolean): Metadata | undefined {
  if (!text) return undefined
  const all = JSON.parse(text) as Metadata
  const isStray = (key: string) => (key.startsWith('dream.') ? !wrote : key.startsWith('from.') ? key !== 'from.over' || overNoted(all[key]) === undefined : key.startsWith('said.') && !statements.includes(key))
  return Object.keys(all).some(isStray) ? Object.fromEntries(Object.entries(all).map(([key, value]) => [isStray(key) ? keptAs(key) : key, value])) : all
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

/** What these entries all say alike of where they belong, for one that is to stand for them; and when they were said, which is when the last of them was. */
export function commonOf(nodes: Stated[]) {
  const said = nodes.map((n) => saidIn(n.metadata)), same = <T>(values: T[]): T | undefined => (values.every((v) => v === values[0]) ? values[0] : undefined)
  const at = said.every((s) => s.at) ? new Date(Math.max(...said.map((s) => s.at!.getTime()))) : undefined
  return { scope: nodes[0]!.scope, kind: same(nodes.map((n) => n.kind)), at, by: same(said.map((s) => s.by)), story: same(said.map((s) => s.story)) }
}

/**
 * What else an entry has to state that stands in the place of these. A source and a note are about the words they were given with, and none of
 * them about the whole, unless all give the same: else each is told in `parts` as what that one said. A key of the application's stands on the
 * whole where one has it and no other says otherwise, for it may be a mark that has to go on counting; the parts tell whose it was.
 */
export function statedBy(nodes: (Stated & { id: number })[]): { said: Pick<MemoryWrite, 'source' | 'note' | 'metadata'>; more: Metadata } {
  const said = nodes.map((n) => saidIn(n.metadata)), theirs = nodes.map((n) => theirsIn(n.metadata) ?? {})
  const every = (values: (string | undefined)[]) => (new Set(values).size === 1 ? values[0] : undefined)
  const source = every(said.map((s) => s.source)), note = every(said.map((s) => s.note)), keys = [...new Set(theirs.flatMap(Object.keys))]
  const metadata = Object.fromEntries(keys.flatMap((key) => { const given = [...new Set(theirs.flatMap((t) => t[key] ?? []))]; return given.length === 1 ? [[key, given[0]!]] : [] }))
  const parts = nodes.flatMap((n, i): Part[] => {
    const { at, source: from, note: with_ } = said[i]!, own = Object.fromEntries(Object.entries(theirs[i]!).filter(([key]) => theirs.some((t) => t[key] !== theirs[i]![key])))
    const part = { ...(from !== source ? { source: from } : {}), ...(with_ !== note ? { note: with_ } : {}), ...(Object.keys(own).length > 0 ? { metadata: own } : {}) }
    return [...partsIn(n.metadata) ?? [], ...(Object.keys(part).length > 0 ? [{ id: n.id, ...(at ? { at } : {}), ...part }] : [])]
  })
  return { said: { source, note, metadata }, more: parts.length > 0 ? { 'dream.parts': JSON.stringify(parts) } : {} }
}

/**
 * The metadata of what stands in the place of an entry, and of these `others`, once that has been said more of: its part is told anew, and a key that no other has goes
 * for the whole. If it was somebody else who had said it, the whole is nobody's, and the parts tell who said which.
 */
export function partAnew(whole: Metadata, node: Stated & { id: number }, others: number[]): Metadata {
  const said = saidIn(node.metadata), common = saidIn(whole), theirs = Object.entries(theirsIn(node.metadata) ?? {}), all = theirsIn(whole) ?? {}
  const parts = new Map((partsIn(whole) ?? []).map((p) => [p.id, p])), had = parts.get(node.id), beside = [...parts.values()].filter((p) => p !== had)
  const isSplit = common.by === undefined ? beside.some((p) => p.by !== undefined) || (said.by !== undefined && had?.by !== undefined) : said.by !== common.by
  const added = theirs.filter(([key]) => all[key] === undefined && beside.every((p) => p.metadata?.[key] === undefined))
  const own = theirs.filter((one) => added.includes(one) || all[one[0]] !== one[1] || had?.metadata?.[one[0]] !== undefined)
  const part = {
    ...(isSplit && said.by !== undefined ? { by: said.by } : {}), ...(said.source !== undefined && said.source !== common.source ? { source: said.source } : {}),
    ...(said.note !== undefined && said.note !== common.note ? { note: said.note } : {}), ...(own.length > 0 ? { metadata: Object.fromEntries(own) } : {}),
  }
  parts.set(node.id, { id: node.id, ...(said.at ? { at: said.at } : {}), ...part })
  if (Object.keys(part).length === 0) parts.delete(node.id)
  if (isSplit && common.by !== undefined) for (const id of others) if (id !== node.id && parts.get(id)?.by === undefined) parts.set(id, { ...parts.get(id), id, by: common.by })
  const { 'dream.parts': _, 'said.by': by, ...rest } = whole
  return {
    ...rest, ...(by !== undefined && !isSplit ? { 'said.by': by } : {}), ...Object.fromEntries(added.map(([key, value]) => [keptAs(key), value])),
    ...(parts.size > 0 ? { 'dream.parts': JSON.stringify([...parts.values()]) } : {}),
  }
}

/**
 * That it was said by another, at another time or in another story than it had been put down: after which entry somebody corrected that, and when. What a dream
 * wrote before then goes by what it had read.
 */
export const anewIn = (metadata: Metadata | undefined): { after: number; at: string } | undefined => (metadata?.['said.anew'] ? JSON.parse(metadata['said.anew']) : undefined)

/** What those had said beside their words in whose place an entry stands. */
export const partsIn = (metadata: Metadata = {}): Part[] | undefined =>
  metadata['dream.parts'] ? (JSON.parse(metadata['dream.parts']) as Part[]).map((p) => (p.at ? { ...p, at: new Date(p.at) } : p)) : undefined

/** All that was said beside the words of an entry, and why a dream wrote it: not the names under which this is kept, for nobody said those. */
export function wordsBeside(metadata: Metadata | undefined): string {
  const { by, source, story, note } = saidIn(metadata), theirs = (all: Metadata | undefined) => Object.entries(all ?? {}).flat()
  return [by, source, story, note, metadata?.['dream.reason'], ...theirs(theirsIn(metadata)), ...(partsIn(metadata) ?? []).flatMap((p) => [p.by, p.source, p.note, ...theirs(p.metadata)])].filter(Boolean).join('\n')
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
