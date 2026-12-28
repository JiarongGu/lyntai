// What `openMemory` knows of an entry beyond what a graph engine does. It stands in the metadata under names of its own, so every
// store keeps it, an export carries it, and the .NET library, whose samples noted some of it in the same way, passes it by.

import { dayOf } from '../entries.ts'
import type { Metadata } from '../core/records.ts'
import { endOf } from '../core/records.ts'
import { validityOf, type GraphNode } from '../core/store.ts'
import type { MemoryEntry, Validity } from '../types.ts'

/** Names that are the memory's own, those of a sample beginning with `moment.`; and names of the application's that were set apart from them. */
const own = /^(?:said|moment)\./, setApart = /^(?:yours\.)+(?:said|moment|from|dream)\./
/** The name under which a key of the application's is kept: whatever it is called, it is never one of ours. */
export const keptAs = (key: string): string => (own.test(key) || setApart.test(key) ? `yours.${key}` : key)

/** Under which names an entry may have each of these: what a write states, what a sample noted, and what an application had put there by itself. */
export const namesOf = { story: ['said.story', 'moment.story', 'story', 'thread'], source: ['said.source', 'moment.source', 'source'] } as const

export const kindKey = 'said.kind', derivedKey = 'said.derived'
const daysKey = 'said.days', wordingsKey = 'said.found-by', cameKey = 'said.reason-came'

const noted = (metadata: Metadata | undefined, key: string): string | undefined => (metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined)

export const isDerived = ({ metadata }: Pick<GraphNode, 'metadata'>): boolean => noted(metadata, derivedKey) === '1'
export const kindOf = ({ metadata }: Pick<GraphNode, 'metadata'>): string | undefined => noted(metadata, kindKey)
/** What tells entries in the same words apart beside their occurrence. */
export const identityIn = (kind: string | undefined, derived: true | undefined): Metadata | undefined =>
  (kind === undefined && !derived ? undefined : { ...(kind !== undefined && { [kindKey]: kind }), ...(derived && { [derivedKey]: '1' }) })

/** The other wordings of an entry, each once. */
export function wordingsOf({ metadata }: Pick<GraphNode, 'metadata'>): string[] {
  const text = noted(metadata, wordingsKey)
  if (text === undefined) return []
  try {
    const all: unknown = JSON.parse(text)
    return Array.isArray(all) ? all.filter((one) => typeof one === 'string') : []
  } catch { return [] }
}

// ——— what is said of an entry ———

const exact = (date: Date): string => date.toISOString().replace('Z', '0000+00:00')

function dateIn(text: string | undefined): Date | undefined {
  const date = text !== undefined && /^\d{4}-\d\d-\d\d/.test(text) ? new Date(text) : undefined
  return date && !Number.isNaN(date.getTime()) ? date : undefined
}

type Said = Pick<MemoryEntry, 'by' | 'at' | 'source' | 'story'>

/** What a write said of who, when, where and of which story, without what an application had put there under names of its own. */
export const statedOf = ({ metadata }: Pick<GraphNode, 'metadata'>): Said => saidIn(Object.fromEntries(Object.entries(metadata ?? {}).filter(([key]) => own.test(key))))

function saidIn(metadata: Metadata): Said {
  const at = (name: string) => noted(metadata, name), stated = (name: string) => at(`said.${name}`) ?? at(`moment.${name}`)
  return {
    by: stated('by'), at: dateIn(stated('at') ?? at('at')), source: stated('source') ?? at('source'),
    // a sample named the story `thread` when it had no other name for it
    story: stated('story') ?? at('story') ?? (at('moment.at') === undefined ? undefined : at('thread')),
  }
}

export interface Notes {
  metadata?: Metadata
  by?: string
  at?: Date
  source?: string
  story?: string
  note?: string
  internal?: string
  kind?: string
  derived?: true
  days?: string[]
  foundBy?: readonly string[]
}

/**
 * The whole metadata an entry is to have: what is stated replaces what it holds, and what is left out stays. `undefined` if nothing
 * is stated.
 */
export function metadataFor({ metadata, by, at, source, story, note, internal, kind, derived, days, foundBy }: Notes, held?: Metadata): Metadata | undefined {
  const said = Object.entries({ by, at: at && exact(at), source, story, note, internal, kind, derived: derived && '1', days: days?.join(' ') }).flatMap(([name, value]) => (value === undefined ? [] : [[`said.${name}`, value] as const]))
  if (!metadata && said.length === 0 && !foundBy) return undefined
  const kept = Object.entries(held ?? {}).filter(([key]) => (!metadata || own.test(key)) && !(foundBy && key === wordingsKey))
  return Object.fromEntries([...kept, ...Object.entries(metadata ?? {}).map(([key, value]) => [keptAs(key), value]), ...said, ...(foundBy?.length ? [[wordingsKey, JSON.stringify(foundBy)]] : [])])
}

function theirsIn(metadata: Metadata): Record<string, string> | undefined {
  const theirs = Object.entries(metadata).filter(([key]) => !own.test(key)).map(([key, value]) => [setApart.test(key) ? key.slice(6) : key, value])
  return theirs.length > 0 ? Object.fromEntries(theirs) : undefined
}

/** The day an entry counts for if none is noted. */
const usualDays = (at: Date | undefined, written: Date): string[] => [dayOf(at ?? written)]
/** `undefined` for the days an entry has anyway. */
export const daysToNote = (days: string[], at: Date | undefined, written: Date): string[] | undefined => (days.join(' ') === usualDays(at, written).join(' ') ? undefined : days)

/** An entry as it is told. Fields without a value are there and `undefined`. */
export function entryOf(node: GraphNode, isApart: (kind: string | undefined) => boolean): MemoryEntry {
  const metadata = node.metadata ?? {}, at = (name: string) => noted(metadata, name), said = saidIn(metadata), kind = at(kindKey)
  return {
    id: node.id, taskKey: node.taskKey, scope: node.scope, headline: node.headline, content: node.content, grade: node.grade, kind, metadata: theirsIn(metadata), internal: at('said.internal'), occurrence: node.occurrence,
    written: node.createdAt, days: at(daysKey)?.split(' ') ?? usualDays(said.at, node.createdAt), ...said, note: at('said.note') ?? at('moment.felt'), derived: isDerived(node) || undefined, apart: isApart(kind) || undefined,
    recheck: node.recheck, confirmed: node.confirmedAt, validity: validityIn(node), revision: node.revision ?? 0,
  }
}

function validityIn(node: GraphNode): Validity | undefined {
  const { validFrom: from, supersededBy, endedReason } = node, held = validityOf(node), end = held && endOf(held)
  return from || end ? { from, end, supersededBy, endedReason } : undefined
}

// ——— whose a reason is ———

/**
 * Whether the reason of an end was said with what took the entry's place, or of an end of its own. The times tell it: an end of its
 * own is where the entry stopped holding before it was replaced. Where they would tell it wrongly it is noted.
 */
export function hasReasonCome({ metadata, endedReason, supersededAt, validTo }: GraphNode): boolean {
  if (endedReason === undefined || !supersededAt) return false
  const said = noted(metadata, cameKey)
  return said === undefined ? !validTo || validTo > supersededAt : said === '1'
}
/** The metadata that says so, or `undefined` if nothing has to be changed for it. */
export function reasonNoted(node: GraphNode, hasCome: boolean): Metadata | null | undefined {
  const { [cameKey]: said, ...rest } = node.metadata ?? {}, plain = { ...node, metadata: rest }
  if (node.endedReason === undefined || hasReasonCome(plain) === hasCome) return said === undefined ? undefined : Object.keys(rest).length > 0 ? rest : null
  return said === (hasCome ? '1' : '0') ? undefined : { ...rest, [cameKey]: hasCome ? '1' : '0' }
}
/** That an entry was ended as such, whatever may have taken its place besides. */
export const hasOwnEnd = (node: GraphNode): boolean => node.endedReason !== undefined && !hasReasonCome(node)
