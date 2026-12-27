// A task of one memory as text, and into another: a companion that moves into a file where others live already, or a memory that is to be kept somewhere else than in SQLite. It goes by what a
// `MemoryStore` gives and by nothing else. A whole file is moved by copying it.
//
// An entry comes with all that is known of it, and as well remembered as it was: ages are told by how far it lay behind, so it lies as far behind where it comes to, and nothing there ages for it. What is not
// carried are vectors, for they are made by a model from the words, and `reindex` makes them again.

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

/** The number an entry has now, of the number it had. Nothing for one that was not carried. */
export type NumberOf = (id: number) => number | undefined

/** Something built on the memory that names entries by their numbers, in its notes or in what it says of an entry. Where entries got other numbers, it says there the ones they have now. */
export interface Renumbering {
  /** Nothing where this is no note of its own. */
  note?(name: string, value: string, numberOf: NumberOf): string | undefined
  entry?(entry: Node, numberOf: NumberOf): Pick<Stated, 'metadata' | 'recheck'> | undefined
}

export interface Carried {
  entries: number
  /** Entries that were there already, in the same words and of the same time: they are left as they were. */
  there: number
  ties: number
  /** Ties whose other end was not carried, as it is in another scope. */
  loose: number
  /** Notes that were left behind, by their names: one of that name is there, or entries have other numbers now and nobody said what that means for it. */
  left: string[]
  /** Which number each entry has now, of the one it had. It is the same up to the first that was taken. */
  numbers: Map<number, number>
}

/** A task as text, or one scope of it, a line for each entry, tie and note. The notes of what is built on the memory are the task's, and do not go with a scope. */
export function exportTask(store: MemoryStore, { taskKey, scope }: { taskKey: string; scope?: string }): string[] {
  const line = (record: string, body: object) => JSON.stringify({ v: version, record, ...body })
  return store.reading(() => {
    const nodes = store.list({ taskKey, scope }), ids = nodes.map((n) => n.id), own = new Set(ids), wordings = store.wordings(ids), { at: here, moved } = store.position()
    return [
      line('from', { at: here, moved, numbered: store.numbered() } satisfies { [K in keyof FromLine]: FromLine[K] | Date }),
      ...nodes.map((n) => {
        const subjects = store.subjectsOf(n.id), { id, content, headline, grade, kind, occurrence, metadata, by, at, source, story, note, derived, apart, recheck, confirmed, written, restated, days, validity, ends, position, stability, difficulty, salience } = n
        return line('entry', {
          id, scope: n.scope, content, headline, grade, kind, occurrence, metadata, by, at, source, story, note, derived, apart, recheck, confirmed, written, restated, days, validFrom: validity?.from, validTo: ends.stated, replaced: ends.replaced,
          supersededBy: validity?.supersededBy, reason: validity?.endedReason, reasonCame: ends.reasonCame, age: here - position, stability, difficulty, salience, foundBy: wordings.get(id), subjects: subjects.length > 0 ? subjects : undefined,
        } satisfies { [K in keyof EntryLine]: EntryLine[K] | Date })
      }),
      ...store.ties(ids).filter((t) => own.has(t.from)).map(({ from, to, kind, weight, position, connects, note, seen, derived }) => line('tie', { from, to, kind, weight, age: here - position, connects, note, seen, derived } satisfies TieLine)),
      ...(scope === undefined ? store.notes(taskKey, '').map(({ name, value }) => line('note', { name, value })) : []),
    ]
  })
}

/**
 * Takes such a text in, under the task you name, whole or not at all; into one scope where you name one, else each entry into its own. An entry that is there already is left as it is, so the same text twice adds
 * nothing. No memory knows what was forgotten in it: a text that is older than that brings it back.
 *
 * Entries keep their numbers where none there has ever had one as high: in a new file, the first task that comes. Else what names entries by number has to be told: `renumbering` has `dreamNumbers` of `lyntai/dreaming` and
 * `companionNumbers` of `lyntai/companions`, and yours. `numbers` are those of a task that was carried before, where entries of this one name some of that. `aging` is what you give to `openMemory`, where that has time pass
 * though nobody writes, as `byCalendar()` does.
 */
export function importTask(store: MemoryStore, lines: Iterable<string>, { taskKey, scope, renumbering = [], numbers: before, aging }: { taskKey: string; scope?: string; renumbering?: Renumbering[]; numbers?: Map<number, number>; aging?: Aging }): Carried {
  if (!taskKey.trim()) throw new TypeError('taskKey is blank')
  const { entries, ties, notes, origin } = read(lines)
  return store.transaction(() => {
    const here = standIn(store, origin, aging), numbers = new Map<number, number>(), made = new Map<number, EntryLine>(), done: Carried = { entries: 0, there: 0, ties: 0, loose: 0, left: [], numbers }, dateOf = (text: string | undefined) => (text === undefined ? undefined : new Date(text))
    const known = new Set(entries.map((e) => e.id)), endOf = (e: EntryLine) => [e.validTo, e.replaced].flatMap((d) => dateOf(d) ?? []).sort((a, b) => a.getTime() - b.getTime())[0]
    for (const e of entries) {
      const { content, headline, grade, kind, occurrence, metadata, by, source, story, note, derived, apart, recheck, days, stability, difficulty, salience } = e, identity = { taskKey, scope: scope ?? e.scope, content, kind, occurrence, derived }, validFrom = dateOf(e.validFrom)
      // what came back in the same words is another entry, and of those that were carried just now the ends are not told yet
      const until = endOf(e), isOfThen = ({ validity }: Node) => overlaps(validity, validFrom, until) || (validity?.from?.getTime() === validFrom?.getTime() && validity?.end?.getTime() === until?.getTime())
      const held = store.inWords(identity).find((n) => !made.has(n.id) && isOfThen(n)), id = held?.id ?? store.insert({
        ...identity, headline, grade, metadata, by, at: dateOf(e.at), source, story, note, apart, recheck, days, stability, difficulty, salience, validFrom, id: e.id, now: new Date(e.written), restated: dateOf(e.restated), position: here - e.age,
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
