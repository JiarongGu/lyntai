// How an entry stands in the file, and what it is once it is read. The .NET library's samples kept beside an entry's words the same things in its metadata, so what they
// wrote is read as well.

import { createHash } from 'node:crypto'
import type { Identity, Node, Stated } from '../store.ts'
import type { Grade, Validity } from '../types.ts'

export type Row = Record<string, any>
type Metadata = Record<string, string>

export const grades: Record<Grade, number> = { associative: 1, authoritative: 2 }

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** The .NET library's key of an entry, and one more part for the kind it does not know. */
export const hashOf = ({ content, occurrence, kind }: Pick<Identity, 'content' | 'occurrence' | 'kind'>): string =>
  [sha256(content), ...(occurrence === undefined && kind === undefined ? [] : [occurrence === undefined ? '' : sha256(occurrence)]), ...(kind === undefined ? [] : [sha256(kind)])].join(':')

/** Keys of the metadata that are the memory's own, those of a sample beginning with `moment.`; and keys of the application's that were set apart from them. */
const own = /^(?:said|moment)\./, setApart = /^(?:yours\.)+(?:said|moment|from|dream)\./
/** The name under which a key of the application's is kept: whatever it is called, it is never one of ours. */
export const keptAs = (key: string): string => (own.test(key) || setApart.test(key) ? `yours.${key}` : key)

const statements = ['by', 'at', 'source', 'story', 'note', 'internal'] as const
/** Under which names an entry may have each of these: what a write states, what a sample noted, and what an application had put there by itself. */
export const namesOf = { story: ['said.story', 'moment.story', 'story', 'thread'], source: ['said.source', 'moment.source', 'source'] }

function saidIn(metadata: Metadata): Pick<Node, (typeof statements)[number]> {
  const stated = (name: string) => metadata[`said.${name}`] ?? metadata[`moment.${name}`]
  return {
    by: stated('by'),
    at: dateIn(stated('at') ?? metadata.at),
    source: stated('source') ?? metadata.source,
    // a sample named the story `thread` when it had no other name for it
    story: stated('story') ?? metadata.story ?? (metadata['moment.at'] === undefined ? undefined : metadata.thread),
    note: metadata['said.note'] ?? metadata['moment.felt'],
    internal: metadata['said.internal'],
  }
}

function theirsIn(metadata: Metadata): Metadata | undefined {
  const theirs = Object.entries(metadata).filter(([key]) => !own.test(key)).map(([key, value]) => [setApart.test(key) ? key.slice(6) : key, value])
  return theirs.length > 0 ? Object.fromEntries(theirs) : undefined
}

/** The metadata a row is to have: what is stated replaces what it holds, and what is left out stays. Nothing where none of it is stated. */
export function metadataFor(stated: Stated, held: string | null = null): string | null | undefined {
  const said = Object.fromEntries(statements.flatMap((name) => {
    const value = stated[name]
    return value === undefined ? [] : [[`said.${name}`, value instanceof Date ? exact(value) : value]]
  }))
  if (!stated.metadata && Object.keys(said).length === 0) return undefined
  const kept = Object.entries(JSON.parse(held ?? '{}') as Metadata).filter(([key]) => !stated.metadata || own.test(key))
  const all = { ...Object.fromEntries(kept), ...Object.fromEntries(Object.entries(stated.metadata ?? {}).map(([key, value]) => [keptAs(key), value])), ...said }
  return Object.keys(all).length > 0 ? JSON.stringify(Object.fromEntries(Object.entries(all).sort(([a], [b]) => (a < b ? -1 : 1)))) : null
}

export function nodeOf(row: Row): Node {
  const metadata = row.metadata ? JSON.parse(row.metadata) as Metadata : {}, said = saidIn(metadata), written = timeOf(row.created_at)!
  return {
    id: row.id,
    taskKey: row.task_key,
    scope: row.scope,
    headline: row.headline,
    content: row.content,
    grade: row.grade === 2 ? 'authoritative' : 'associative',
    kind: row.entry_kind ?? undefined,
    metadata: theirsIn(metadata),
    occurrence: row.occurrence ?? undefined,
    written,
    // an entry of the .NET library has no days noted, and then it is the one it was said
    days: row.days?.split(' ') ?? [dayOf(said.at ?? written)],
    ...said,
    derived: row.derived === 1 ? true : undefined,
    recheck: row.recheck ?? undefined,
    confirmed: timeOf(row.confirmed_at),
    validity: validityOf(row),
    revision: row.revision,
    position: row.last_recalled_position,
    stability: row.stability,
    difficulty: row.difficulty,
    salience: row.salience,
    degree: row.degree,
    strength: row.strength,
    tiedAt: row.tied_at,
    said: saidIn(Object.fromEntries(Object.entries(metadata).filter(([key]) => own.test(key)))),
    ends: { stated: timeOf(row.valid_to), replaced: timeOf(row.superseded_at), reasonCame: row.reason_came === 1 ? true : undefined },
    restated: timeOf(row.written_at) ?? written,
    apart: row.standing === 'beside' ? true : undefined,
  }
}

function validityOf(row: Row): Validity | undefined {
  const [from, to, supersededAt] = [timeOf(row.valid_from), timeOf(row.valid_to), timeOf(row.superseded_at)]
  if (!from && !to && !supersededAt) return undefined
  return {
    from,
    end: to && supersededAt ? (to < supersededAt ? to : supersededAt) : (to ?? supersededAt),
    supersededBy: row.superseded_by ?? undefined,
    endedReason: row.ended_reason ?? undefined,
  }
}

// written as the .NET library writes them, so the two kinds sort together: '2026-01-31 09:30:00.25+00:00'
export const timeText = (time: Date | undefined): string | undefined => time?.toISOString().replace('T', ' ').replace(/\.?0*Z$/, '+00:00')
export const timeOf = (text: string | null): Date | undefined => (text === null ? undefined : new Date(text.replace(' ', 'T').replace(/(\+00:00)?$/, 'Z')))

const exact = (date: Date): string => date.toISOString().replace('Z', '0000+00:00')

function dateIn(text: string | undefined): Date | undefined {
  const date = text !== undefined && /^\d{4}-\d\d-\d\d/.test(text) ? new Date(text) : undefined
  return date && !Number.isNaN(date.getTime()) ? date : undefined
}

/** The day by the clock of the computer, which is the day of whoever sits at it. */
const dayOf = (at: Date): string => [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
