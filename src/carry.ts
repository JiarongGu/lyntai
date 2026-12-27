// Transfer one task or scope between stores. Preserve history, retention and references across ID changes.

import { overlaps } from './entries.ts'
import type { Aging } from './policies/aging.ts'
import type { MemoryStore, NewTie, Node, Stated } from './store.ts'
import type { Grade } from './types.ts'

const version = 1

interface EntryLine {
  id: number
  scope: string
  content: string
  headline: string
  grade: Grade
  kind?: string
  occurrence?: string
  metadata?: Record<string, string>
  internal?: string
  by?: string
  at?: string
  source?: string
  story?: string
  note?: string
  derived?: true
  apart?: true
  recheck?: string
  confirmed?: string
  written: string
  /** When it was last written, or something said of it. */
  restated?: string
  days: string[]
  validFrom?: string
  /** When it ended by itself, or was to end; and when another took its place, and which. */
  validTo?: string
  replaced?: string
  supersededBy?: number
  reason?: string
  reasonCame?: true
  /** How far it lay behind, and how firmly it is held. */
  age: number
  stability: number
  difficulty: number
  salience: number
  foundBy?: string[]
  subjects?: string[]
}
interface TieLine extends Omit<NewTie, 'position' | 'adds'> { age: number }
/** What they come from: where that memory stood, and since when, and the highest number that an entry had had there. */
interface FromLine { at: number; moved?: string; numbered: number }

/** Map an exported entry ID to its destination ID. Returns `undefined` for a missing reference. */
export type NumberOf = (id: number) => number | undefined

/** Adapter for updating references in task notes and entry fields when IDs change. */
export interface Renumbering {
  /** Return the rewritten JSON string or `undefined` for a note this adapter doesn't own. */
  note?(name: string, value: string, numberOf: NumberOf): string | undefined
  entry?(entry: Node, numberOf: NumberOf): Pick<Stated, 'metadata' | 'internal' | 'recheck'> | undefined
}

/** Counts, skipped notes and the ID map for a completed task import. */
export interface Carried {
  /** New entries inserted. */
  entries: number
  /** Matching entries already present and left unchanged. */
  there: number
  /** New ties inserted. */
  ties: number
  /** Skipped ties with an endpoint outside the import. */
  loose: number
  /** Names of notes skipped due to a name conflict or a missing renumbering adapter. */
  left: string[]
  /** Map from exported IDs to destination IDs. */
  numbers: Map<number, number>
}

/**
 * Export a task as JSON lines containing entries, outgoing ties and task notes. A scope export omits task notes.
 * Vectors are excluded.
 */
export function exportTask(store: MemoryStore, { taskKey, scope }: { taskKey: string; scope?: string }): string[] {
  const line = (record: string, body: object) => JSON.stringify({ v: version, record, ...body })
  return store.reading(() => {
    const nodes = store.list({ taskKey, scope }), ids = nodes.map((n) => n.id), own = new Set(ids), wordings = store.wordings(ids), { at: here, moved } = store.position()
    return [
      line('from', { at: here, moved, numbered: store.numbered() } satisfies { [K in keyof FromLine]: FromLine[K] | Date }),
      ...nodes.map((n) => {
        const subjects = store.subjectsOf(n.id), { id, content, headline, grade, kind, occurrence, metadata, internal, by, at, source, story, note, derived, apart, recheck, confirmed, written, restated, days, validity, ends, position, stability, difficulty, salience } = n
        return line('entry', {
          id, scope: n.scope, content, headline, grade, kind, occurrence, metadata, internal, by, at, source, story, note, derived, apart, recheck, confirmed, written, restated, days, validFrom: validity?.from, validTo: ends.stated, replaced: ends.replaced,
          supersededBy: validity?.supersededBy, reason: validity?.endedReason, reasonCame: ends.reasonCame, age: here - position, stability, difficulty, salience, foundBy: wordings.get(id), subjects: subjects.length > 0 ? subjects : undefined,
        } satisfies { [K in keyof EntryLine]: EntryLine[K] | Date })
      }),
      ...store.ties(ids).filter((t) => own.has(t.from)).map(({ from, to, kind, weight, position, connects, note, seen, derived }) => line('tie', { from, to, kind, weight, age: here - position, connects, note, seen, derived } satisfies TieLine)),
      ...(scope === undefined ? store.notes(taskKey, '').map(({ name, value }) => line('note', { name, value })) : []),
    ]
  })
}

/**
 * Import JSON lines atomically. Existing matching entries keep their data. Inspect `numbers` for changed IDs and
 * pass `renumbering` adapters for references. Use `aging` for calendar time. Old exports can restore forgotten
 * entries.
 */
export function importTask(store: MemoryStore, lines: Iterable<string>, { taskKey, scope, renumbering = [], numbers: before, aging }: { taskKey: string; scope?: string; renumbering?: Renumbering[]; numbers?: Map<number, number>; aging?: Aging }): Carried {
  if (!taskKey.trim()) throw new TypeError('taskKey is blank')
  const { entries, ties, notes, origin } = read(lines)
  return store.transaction(() => {
    const here = standIn(store, origin, aging), numbers = new Map<number, number>(), made = new Map<number, EntryLine>(), done: Carried = { entries: 0, there: 0, ties: 0, loose: 0, left: [], numbers }, dateOf = (text: string | undefined) => (text === undefined ? undefined : new Date(text))
    const known = new Set(entries.map((e) => e.id)), endOf = (e: EntryLine) => [e.validTo, e.replaced].flatMap((d) => dateOf(d) ?? []).sort((a, b) => a.getTime() - b.getTime())[0]
    for (const e of entries) {
      const { content, headline, grade, kind, occurrence, metadata, internal, by, source, story, note, derived, apart, recheck, days, stability, difficulty, salience } = e, identity = { taskKey, scope: scope ?? e.scope, content, kind, occurrence, derived }, validFrom = dateOf(e.validFrom)
      // what came back in the same words is another entry, and of those that were carried just now the ends are not told yet
      const until = endOf(e), isOfThen = ({ validity }: Node) => overlaps(validity, validFrom, until) || (validity?.from?.getTime() === validFrom?.getTime() && validity?.end?.getTime() === until?.getTime())
      const held = store.inWords(identity).find((n) => !made.has(n.id) && isOfThen(n)), id = held?.id ?? store.insert({
        ...identity, headline, grade, metadata, internal, by, at: dateOf(e.at), source, story, note, apart, recheck, days, stability, difficulty, salience, validFrom, id: e.id, now: new Date(e.written), restated: dateOf(e.restated), position: here - e.age,
        // without the one that took its place it is over all the same
        validTo: dateOf(e.validTo ?? (e.supersededBy !== undefined && known.has(e.supersededBy) ? undefined : e.replaced)),
      })
      numbers.set(e.id, id)
      if (held) { done.there++; continue }
      made.set(id, e), done.entries++
    }
    const numberOf: NumberOf = (id) => numbers.get(id) ?? before?.get(id), isMoved = [...numbers].some(([was, is]) => was !== is)

    // what names one that is gone is not to mean another by it one day
    if (!isMoved && origin) store.numbered(origin.numbered)

    for (const [id, e] of made) {
      const written = new Date(e.written), by = e.supersededBy === undefined ? undefined : numbers.get(e.supersededBy), replaced = dateOf(e.replaced)
      if (e.foundBy) store.keepWordings(id, e.foundBy, written)
      if (e.subjects) store.keepSubjects(id, e.subjects)
      if (e.confirmed) store.confirm(id, new Date(e.confirmed))
      const isOwn = e.reason !== undefined && !(e.reasonCame && by !== undefined)
      if (isOwn) store.end(id, e.reason!, dateOf(e.validTo ?? e.replaced)!)
      if (replaced && by !== undefined) store.supersede(id, by, replaced, isOwn ? undefined : e.reason)
      if (isMoved || before) for (const { entry } of renumbering) {
        const stated = entry?.(store.get([id])[0]!, numberOf)
        if (stated) store.state(id, stated, { now: dateOf(e.restated) ?? written })
      }
    }

    const held = new Set(store.ties(numbers.values()).map((t) => `${t.from} ${t.to} ${t.kind}`))
    for (const { age, seen, ...t } of ties) {
      const from = numbers.get(t.from), to = numbers.get(t.to)
      if (from === undefined || to === undefined) { done.loose++; continue }
      if (held.has(`${from} ${to} ${t.kind}`)) continue
      // how a source stood names what had taken its place
      store.tie({ ...t, from, to, position: here - age, seen: seen?.replace(/^\d+(?=\|)/, (was) => String(numbers.get(Number(was)) ?? 'over')) })
      done.ties++
    }

    const there = new Set(store.notes(taskKey, '').map((n) => n.name))
    for (const { name, value } of notes) {
      const told = there.has(name) ? undefined : isMoved ? renumbering.reduce<string | undefined>((found, r) => found ?? r.note?.(name, value, numberOf), undefined) : value
      if (told === undefined) done.left.push(name)
      else store.note(taskKey, name, told)
    }
    return done
  })
}

/** Where the memory stands as these entries see it. One in which nothing was ever written goes on where they come from; in another the time between the two counts as time counts there. */
function standIn(store: MemoryStore, origin: FromLine | undefined, { idle = () => 0 }: Partial<Aging> = {}): number {
  const { at, moved } = store.position()
  if (origin?.moved === undefined) return at
  const last = new Date(origin.moved)
  if (moved) return at + (last > moved ? idle(moved, last) : -idle(last, moved))
  if (at > 0) return at
  store.moveTo(origin.at, last)
  return origin.at
}

/** All lines, looked through before any of them is written. */
function read(lines: Iterable<string>): { entries: EntryLine[]; ties: TieLine[]; notes: { name: string; value: string }[]; origin?: FromLine } {
  const all = { entry: [] as EntryLine[], tie: [] as TieLine[], note: [] as { name: string; value: string }[], from: [] as FromLine[] }
  let at = 0
  for (const line of lines) {
    at++
    if (!line.trim()) continue
    const wrong = (what: string): never => { throw new Error(`line ${at} ${what}; nothing was written`) }
    let body: { v?: unknown; record?: unknown } & Record<string, unknown>
    try { body = JSON.parse(line) } catch { return wrong('is no JSON') }
    const { v, record, ...rest } = body ?? {}
    if (v !== version) wrong(`is of version ${String(v)}, and this reads version ${version}`)
    const isText = (...names: string[]) => names.every((name) => typeof rest[name] === 'string'), isNumber = (...names: string[]) => names.every((name) => Number.isFinite(rest[name]))
    const isWhole = record === 'entry' ? isText('scope', 'content', 'headline', 'grade', 'written') && isNumber('id', 'age', 'stability', 'difficulty', 'salience') && Array.isArray(rest.days) : record === 'tie' ? isText('kind') && isNumber('from', 'to', 'weight', 'age') : record === 'note' ? isText('name', 'value') : record === 'from' && isNumber('at', 'numbered')
    if (!isWhole) wrong('is no entry, tie or note as `exportTask` writes them')
    if (['written', 'restated', 'confirmed', 'validFrom', 'validTo', 'replaced', 'moved', ...(record === 'entry' ? ['at'] : [])].some((name) => rest[name] !== undefined && Number.isNaN(Date.parse(String(rest[name]))))) wrong('has a date that is none')
    if (rest.reason !== undefined && rest.validTo === undefined && rest.replaced === undefined) wrong('says why it ended, and not when')
    all[record as keyof typeof all].push(rest as never)
  }
  return { entries: all.entry, ties: all.tie, notes: all.note, origin: all.from[0] }
}
