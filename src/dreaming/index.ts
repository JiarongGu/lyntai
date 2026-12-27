// Dreams, over a memory and from outside of it. At night a model goes through what the day added, and what it makes of that is written into the same memory: entries that say several in one,
// and ties between two that nobody had seen. By day `lookup` finds what was said by these and `wander` tells and follows them, and nobody waits for a model. It is the seventh dream of the .NET library.
//
// What it writes is `derived`, so the memory itself sees to the rest: it is told before what it was made from, or says to `lookup` where that is, no longer once that is over or said otherwise, and goes when that is forgotten.
// No dream ever changes what somebody said.

import { randomUUID } from 'node:crypto'
import type { Changes, Memory } from '../memory.ts'
import type { Ask, MemoryItem, Where } from '../types.ts'
import { checked, findingsIn, recordsOf, reviewed } from './answers.ts'
import { nextReading, type Book } from './reading.ts'
import { folding, proposing } from './words.ts'

export interface DreamSettings {
  /** The model that dreams. */
  ask: Ask
  /**
   * How what it hands back is checked against the words it came from, by a call of its own. `soft` when left out: what contradicts them, or says of one thing what they say of another, is left out;
   * a detail may be missing. `strict` goes claim by claim, and leaves out as well a merge that loses what any of its entries said. `false` asks nobody: a call less and more is put together, but
   * nothing tells a guess from what was said.
   */
  check?: false | 'soft' | 'strict'
  /** The model that checks: the one that dreams when left out. */
  checkedBy?: Ask
  /** What the model is told, in place of the words that were measured. It has to ask for the same answer. */
  wording?: string
  /** The most entries it reads at once, 40 when left out, of so many characters together, 32000 when left out: the instructions go along with each part, so fewer parts take fewer tokens. A longer entry is never read. */
  entries?: number
  characters?: number
  /** Which end of what is unread it begins at: the `oldest` when left out. `both` takes turns, so that what is new does not wait until all that is old has been read. */
  end?: 'oldest' | 'newest' | 'both'
}

export interface DreamOptions extends Partial<DreamSettings> {
  taskKey: string
  scope?: string
  /** What you call this way of dreaming. Each reads the memory for itself, and what it wrote carries the name. `default` when left out. */
  direction?: string
  /** What it is for and what to leave out, in words for the model. */
  wants?: string
  /** What it may read, asked of every entry that holds now and was not dreamt. All that is not kept apart when left out. */
  where?: Where
  /** Has what it writes take the place of what it was made from, which is deleted once you accept it: to save room, at the price of the words themselves. It cannot be undone, and has to be checked. */
  fold?: boolean
}

/** What a dream found. Take out what you do not want. */
export type Finding =
  | {
    /** Several entries in one: a `rule` for the next time, a `topic` that sums up, or a `merge` of what was said more than once. */
    what: 'entry'
    form: 'rule' | 'topic' | 'merge'
    text: string
    /** The entries it comes from, and the earlier dreams it was built on. */
    from: number[]
    builtOn?: number[]
    /** Why, where the entries give a reason. */
    reason?: string
    /** The model holds this rule to be lasting and general: one to be told every time, perhaps. */
    general?: true
    /** Not all of it is said there. */
    hunch?: true
    /** The entry of an earlier dream that it stands instead of. The `reason` is told with that then, unless this is a `hunch`: of one nobody can say which part was guessed. */
    revises?: number
  }
  /** Two entries that have to do with one another. Of kind `reminds-of`, unless you say what it is: `disputes`, `amends`. */
  | { what: 'link'; text: string; from: number[]; kind?: string }
  /** What an entry that was read now says of an earlier hunch. The model says no more than which entry it is; you may add the `reason` why the hunch was wrong. */
  | { what: 'verdict'; of: number; outcome: 'confirmed' | 'corrected'; from: number[]; reason?: string }

/** Plain data, to look through now or later. Nothing is written before it is accepted. */
export interface Dream {
  key: string
  taskKey: string
  direction: string
  fold?: true
  found: Finding[]
  /** What the check would not let pass, to see how strict it is with what you keep. Nothing becomes of it, unless you put one of these into `found`. */
  refused: Finding[]
  /** The entries it read for the first time. None are left when it is empty. */
  read: number[]
  /** What earlier dreams wrote and holds no longer, whose originals it has read once more: once it is accepted these are gone. */
  anew: number[]
  /** In which revision it was told of each entry. What rests on one that is another by the time it is accepted is not written, and that one is read again. */
  seen: Record<number, number>
  /** How many are left once this one is accepted. */
  unread: number
}

export interface Accepted {
  /** For `undo`. */
  id: number
  /** The entries it wrote. */
  entries: number[]
  /** What was not written, since an entry it rests on is no longer as it was read, two were tied so already, or it would have been folded with one that must not be forgotten. */
  left: Finding[]
}

/** What the memory keeps of an accepted dream: numbers alone, so that nothing of what was forgotten stays here. */
interface DreamRecord {
  id: number
  key?: string
  direction: string
  read: number[]
  wrote: number[]
  /** Of each entry it wrote, the originals: they are read again once it is gone, because one of them was forgotten. */
  made?: Record<string, number[]>
  tied: [from: number, to: number, kind: string][]
  /** What it said of earlier hunches: which it bore out, and which it ended. */
  confirmed?: number[]
  corrected?: number[]
  /** It was taken back. Its number stays its own: whoever takes it back once more is not to hit another. */
  undone?: true
}

/** What is known of an entry that a dream wrote. */
export interface DreamMark {
  /** For `undo`. */
  id: number
  direction: string
  form?: 'rule' | 'topic' | 'merge'
  /** Not all of it is said in what it came from: show that wherever you show the entry. */
  hunch?: true
  /** A hunch that something said later bore out. */
  confirmed?: true
  general?: true
  reason?: string
}

/** What dreams wrote that is told no longer, with the entries it was made of. */
interface Loose { id: number; originals: number[] }

const kind = 'dream', notes = 'dreaming/'

/** What a dream noted of an entry it wrote; nothing where none did. */
export function dreamOf({ metadata = {} }: Pick<MemoryItem, 'metadata'>): DreamMark | undefined {
  const { 'dream.id': id, 'dream.direction': direction = '', 'dream.form': form, 'dream.reason': reason } = metadata, has = (name: string) => (metadata[`dream.${name}`] === undefined ? {} : { [name]: true })
  return id === undefined ? undefined : { id: Number(id), direction, ...(form ? { form: form as DreamMark['form'] } : {}), ...has('hunch'), ...has('confirmed'), ...has('general'), ...(reason ? { reason } : {}) }
}

/** For `lyntai/carry`: what dreams noted names entries by their numbers, and this says which they have now. */
export const dreamNumbers = {
  note(name: string, value: string, numberOf: (id: number) => number | undefined): string | undefined {
    if (!name.startsWith(notes)) return undefined
    const { read, wrote, made = {}, tied, confirmed, corrected, ...record } = JSON.parse(value) as DreamRecord, all = (ids: number[] = []) => ids.flatMap((id) => numberOf(id) ?? [])
    return JSON.stringify({
      ...record, read: all(read), wrote: all(wrote), made: Object.fromEntries(Object.entries(made).flatMap(([id, from]) => { const is = numberOf(Number(id)); return is === undefined ? [] : [[is, all(from)]] })),
      tied: tied.flatMap(([from, to, tie]) => { const ends = all([from, to]); return ends.length === 2 ? [[...ends, tie]] : [] }), confirmed: all(confirmed), corrected: all(corrected),
    })
  },
}

export type Dreaming = ReturnType<typeof dreaming>

/** Dreams over a memory. What is said here goes for every dream that does not say otherwise. */
export function dreaming(memory: Memory, settings: DreamSettings) {
  /** What the dreams of a direction have read and written until now. */
  async function bookOf(taskKey: string, direction: string): Promise<Book & { all: MemoryItem[]; again: Loose[]; turns: number }> {
    const records = (await memory.notes<DreamRecord>(taskKey, notes)).map((n) => n.value).filter((r) => r.direction === direction)
    const all = await memory.entries({ taskKey, kind, where: (e) => e.derived === true && e.metadata?.['dream.direction'] === direction }), dreamt = new Set(all.map((e) => e.id))
    const standing = all.filter((e) => !e.validity?.end), again = [
      ...standing.filter((e) => e.changed).map((e) => ({ id: e.id, originals: e.from!.filter((id) => !dreamt.has(id)) })),
      ...records.flatMap((r) => Object.entries(r.made ?? {})).filter(([id]) => !dreamt.has(Number(id))).map(([id, originals]) => ({ id: Number(id), originals })),
    ]
    const read = new Set(records.flatMap((r) => r.read))
    for (const { originals } of again) for (const id of originals) read.delete(id)
    return { read, dreams: standing.filter((e) => !e.changed && e.from), again, all, turns: records.filter((r) => !r.undone).length }
  }

  /**
   * Reads one part of what was written since the last dream of this direction, beside what is nearest to it, and says what a model makes of it. Dream again until `read` is empty. Changes nothing,
   * and fails when the model does.
   */
  async function dream(options: DreamOptions): Promise<Dream> {
    const { taskKey, scope, direction = 'default', wants, where, fold = false, ask, check = 'soft', checkedBy = ask, wording = proposing, entries = 40, characters = 32_000, end = 'oldest' } = { ...settings, ...options }
    if (!direction.trim()) throw new TypeError('direction is blank')
    if (check !== false && check !== 'soft' && check !== 'strict') throw new RangeError(`check: '${check}' is neither false nor 'soft' nor 'strict'`)
    if (fold && !check) throw new RangeError('what takes the place of others that are deleted has to be checked')
    if (!(entries >= 2)) throw new RangeError('a dream reads two entries at least')
    const book = await bookOf(taskKey, direction), reading = await nextReading(memory, { taskKey, scope, where, entries, characters, newest: end === 'newest' || (end === 'both' && book.turns % 2 === 0) }, book)
    const user = recordsOf(reading), system = `${wording}${fold ? folding : ''}${wants?.trim() ? `\n\nWhat this dream is for, and what to leave out:\n${wants.trim()}` : ''}`
    // what is told still is not said again, nor what was found wrong
    const before = new Set(book.all.filter((e) => !e.changed || e.validity?.endedReason !== undefined).map((e) => e.content))
    const proposed = user === undefined ? [] : findingsIn(await ask({ system, user }), reading, fold).filter((f) => f.what === 'verdict' || !before.has(f.text))
    const found = check ? await checked(checkedBy!, check, proposed, reading, { characters, isFold: fold }) : proposed, refused = proposed.filter((p) => !found.some((f) => 'text' in f && 'text' in p && f.text === p.text))
    if (check && !fold) found.push(...await reviewed(checkedBy!, reading, found))
    return { key: randomUUID(), taskKey, direction, ...(fold ? { fold: true as const } : {}), found, refused, read: reading.read, anew: reading.anew, seen: Object.fromEntries(reading.rows.map(({ item }) => [item.id, item.revision])), unread: reading.unread }
  }

  /** Writes what a dream found and notes what it read, so that the next one reads on. With nothing left in `found` it notes that alone. */
  async function accept({ key, taskKey, direction, fold: isFold, found, read, anew, seen }: Dream): Promise<Accepted> {
    const fold = isFold === true
    const { again: loose } = await bookOf(taskKey, direction)
    return memory.change((change) => {
      const records = change.notes<DreamRecord>(taskKey, notes).map((n) => n.value), id = Math.max(0, ...records.map((r) => r.id)) + 1
      if (records.some((r) => r.key === key)) throw new Error('this dream was accepted before')
      const isAsRead = (entry: number) => seen[entry] !== undefined && change.entry(entry)?.revision === seen[entry]
      const cited = (f: Finding) => [...f.from, ...(f.what === 'entry' ? [...f.builtOn ?? [], ...(f.revises === undefined ? [] : [f.revises])] : f.what === 'verdict' ? [f.of] : [])]
      const changed = found.filter((f) => !cited(f).every(isAsRead)), again = new Set(changed.flatMap((f) => f.from))
      // folded, all goes that it was made of, whatever led to that, and all that was made of it
      const isLasting = (f: Finding) => fold && [...f.from, ...restingOn(change, f.from)].some((entry) => change.entry(entry)?.grade === 'authoritative')
      const sound = found.filter((f) => !changed.includes(f) && !isLasting(f)), left = found.filter((f) => !sound.includes(f)), now = read.filter((entry) => isAsRead(entry) && !again.has(entry))
      // what was made of these before and holds no longer is made anew by now, or there is nothing left to make it of
      const isOver = (entry: number) => change.entry(entry)?.validity?.end !== undefined || !change.entry(entry)
      clearAway(change, taskKey, direction, loose.filter((l) => l.originals.every((o) => isOver(o) || now.includes(o) || (anew.includes(l.id) && !read.includes(o)))))

      const record: DreamRecord = { id, key, direction, read: now, wrote: [], made: {}, tied: [], confirmed: [], corrected: [] }
      for (const f of sound) {
        if (f.what === 'entry') {
          const wrote = write(change, f, { taskKey, id, key, direction, fold })
          record.wrote.push(wrote)
          if (!fold) record.made![wrote] = f.from
        }
        else if (f.what === 'link') {
          const [from, to] = f.from as [number, number], tie = f.kind ?? 'reminds-of'
          // somebody has tied them so already, and that stays theirs
          if (change.ties([from], [tie]).some((t) => t.to === to || t.from === to)) { left.push(f); continue }
          change.link(from, to, { kind: tie, symmetric: tie === 'reminds-of', note: f.text, derived: true })
          record.tied.push([from, to, tie], ...(tie === 'reminds-of' ? [[to, from, tie] as [number, number, string]] : []))
        } else if (f.outcome === 'confirmed') bearOut(change, taskKey, f.of), record.confirmed!.push(f.of)
        else if (change.end(f.of, { taskKey, reason: f.reason ?? `entry ${f.from[0]} says otherwise` })) record.corrected!.push(f.of)
      }
      if (fold) {
        const folded = sound.flatMap((f) => (f.what === 'entry' ? f.from : []))
        readAgain(change, taskKey, restingOn(change, folded))
        change.forget(taskKey, folded)
      }
      change.note(taskKey, `${notes}${id}`, record)
      return { id, entries: record.wrote, left }
    })
  }

  function write(change: Changes, f: Finding & { what: 'entry' }, { taskKey, id, key, direction, fold }: { taskKey: string; id: number; key: string; direction: string; fold: boolean }): number {
    const metadata = {
      'dream.id': String(id), 'dream.direction': direction, 'dream.form': f.form, ...(f.hunch ? { 'dream.hunch': 'true' } : {}), ...(f.general ? { 'dream.general': 'true' } : {}), ...(f.reason ? { 'dream.reason': f.reason } : {}),
      // what each dream writes is its own, though another should come to the same words
    }, { scope } = change.entry(f.from[0]!)!, own = { taskKey, scope, kind, content: f.text, occurrence: `dream/${key}` }
    // what stands in the place of deleted entries is all there is of them, and says which they were
    if (fold) return change.remember({ ...own, from: f.from, metadata: { ...metadata, 'dream.folded': JSON.stringify(f.from) } })
    return change.remember({ ...own, derived: true, from: [...f.from, ...f.builtOn ?? []], ...(f.revises === undefined ? {} : { supersedes: [f.revises], reason: f.hunch ? undefined : f.reason }), metadata })
  }

  function bearOut(change: Changes, taskKey: string, entry: number): void {
    const { 'dream.hunch': _, ...metadata } = change.entry(entry)!.metadata!
    change.amend(entry, { taskKey, metadata: { ...metadata, 'dream.confirmed': 'true' } })
  }

  /** What was made of these entries, and of that in turn. */
  function restingOn(change: Changes, entries: number[]): number[] {
    const known = new Set(entries), resting: number[] = []
    for (let some = entries; some.length > 0; resting.push(...some)) some = change.derivedFrom(some).filter((id) => !known.has(id) && known.add(id))
    return resting
  }

  /** Takes away what dreams wrote and holds no longer, with what they knew of it. What it was made of counts as unread, but for what is read by now. */
  function clearAway(change: Changes, taskKey: string, direction: string, loose: Loose[]): void {
    if (loose.length === 0) return
    const gone = new Set(loose.map((l) => String(l.id))), originals = new Set(loose.flatMap((l) => l.originals))
    for (const { name, value } of change.notes<DreamRecord>(taskKey, notes).filter((n) => n.value.direction === direction)) {
      const read = value.read.filter((id) => !originals.has(id)), made = Object.fromEntries(Object.entries(value.made ?? {}).filter(([id]) => !gone.has(id)))
      if (read.length < value.read.length || Object.keys(made).length < Object.keys(value.made ?? {}).length) change.note(taskKey, name, { ...value, read, made })
    }
    change.forget(taskKey, loose.map((l) => l.id).filter((id) => { const entry = change.entry(id); return entry?.derived && entry.metadata?.['dream.direction'] === direction }))
  }

  /** Has the dreams that made these entries not have read what they were made of, for they go or hold no longer. What another direction has read it has read. */
  function readAgain(change: Changes, taskKey: string, made: number[]): void {
    const directionOf = new Map(made.map((id) => [id, change.entry(id)?.metadata?.['dream.direction']])), sources = Map.groupBy(change.ties(made, ['comes-from']).filter((t) => directionOf.has(t.from)), (t) => directionOf.get(t.from))
    for (const { name, value } of change.notes<DreamRecord>(taskKey, notes)) {
      const originals = new Set(sources.get(value.direction)?.map((t) => t.to))
      if (value.read.some((id) => originals.has(id))) change.note(taskKey, name, { ...value, read: value.read.filter((id) => !originals.has(id)) })
    }
  }

  return {
    dream,
    accept,

    /** A night: dreams and accepts, part after part, until nothing is left to read or so many `parts` were read, 8 when left out. */
    async* night({ parts = 8, ...options }: DreamOptions & { parts?: number }): AsyncGenerator<Accepted & { dream: Dream }, void> {
      for (let i = 0; i < parts; i++) {
        const next = await dream(options)
        if (next.read.length === 0) return
        yield { ...await accept(next), dream: next }
      }
    },

    /** Takes back all that accepting a dream did. What it read is read again, and what a later dream built on it goes as well. False when there is no such dream. */
    async undo(id: number, { taskKey }: { taskKey: string }): Promise<boolean> {
      return memory.change((change) => {
        const record = change.notes<DreamRecord>(taskKey, notes).map((n) => n.value).find((r) => r.id === id)
        if (!record || record.undone) return false
        change.note(taskKey, `${notes}${id}`, { id, direction: record.direction, read: [], wrote: [], tied: [], undone: true } satisfies DreamRecord)
        const wrote = record.wrote.filter((wrote) => { const entry = change.entry(wrote); return entry?.derived && entry.metadata?.['dream.id'] === String(id) })
        readAgain(change, taskKey, restingOn(change, wrote))
        if (wrote.length > 0) change.forget(taskKey, wrote)
        // what somebody has said themselves since is theirs
        for (const [from, to, tie] of record.tied) if (change.ties([from], [tie]).some((t) => t.from === from && t.to === to && t.derived)) change.unlink(from, to, { kind: tie })
        for (const entry of record.corrected ?? []) if (change.entry(entry)) change.reopen(entry, { taskKey })
        for (const entry of (record.confirmed ?? []).filter((e) => change.entry(e))) {
          const { 'dream.confirmed': _, ...metadata } = change.entry(entry)!.metadata!
          change.amend(entry, { taskKey, metadata: { ...metadata, 'dream.hunch': 'true' } })
        }
        return true
      })
    },

    /**
     * Says of one entry of a dream that it is wrong, which ends it, or that it is borne out. A wrong one stays as history and does not come back in the same words; what was built on it is told no
     * longer; and what it was made from is read again.
     */
    async judge(entry: number, { taskKey, outcome, reason = 'it was wrong' }: { taskKey: string; outcome: 'wrong' | 'confirmed'; reason?: string }): Promise<void> {
      await memory.change((change) => {
        if (!change.entry(entry)?.metadata?.['dream.id']) throw new RangeError(`entry ${entry} was written by no dream`)
        if (outcome === 'confirmed') return bearOut(change, taskKey, entry)
        change.end(entry, { taskKey, reason })
        readAgain(change, taskKey, [entry, ...restingOn(change, [entry])])
      })
    },

    /** The hunches there have been: those borne out, those found wrong, and those nobody knows of yet. */
    async hunches(taskKey: string): Promise<Record<'confirmed' | 'corrected' | 'open', MemoryItem[]>> {
      const all = (await memory.entries({ taskKey, kind })).filter((e) => e.metadata?.['dream.hunch'] || e.metadata?.['dream.confirmed']), isOver = (e: MemoryItem) => e.validity?.endedReason !== undefined && e.validity.supersededBy === undefined
      return { confirmed: all.filter((e) => !isOver(e) && e.metadata!['dream.confirmed']), corrected: all.filter(isOver), open: all.filter((e) => !e.validity?.end && e.metadata!['dream.hunch']) }
    },
  }
}
