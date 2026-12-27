// The seventh .NET dream recipe. Generate and review findings separately from accepting them.
// The default keeps originals and adds derived entries and ties. Folding deletes originals.

import { randomUUID } from 'node:crypto'
import { onlyKnown, type Names } from '../known.ts'
import type { Changes, Memory } from '../memory.ts'
import type { Ask, MemoryItem, Where } from '../types.ts'
import { checked, isSame, proposedBy, recordsOf, reviewed } from './answers.ts'
import { nextReading, type Book } from './reading.ts'
import { folding, proposing } from './words.ts'

export interface DreamSettings {
  /** Send the supplied system and user messages to your model and return its reply as text. */
  ask: Ask
  /**
   * Check proposals against their sources. The default `'soft'` rejects contradictions and misattributions.
   * `'strict'` also checks that merges preserve every source. Use false to skip checking and hunch detection.
   */
  check?: false | 'soft' | 'strict'
  /** Model for checks and hunch reviews. Defaults to `ask`. */
  checkedBy?: Ask
  /** Custom proposal instructions. Keep the built-in JSON reply format. */
  wording?: string
  /** Maximum original entries per batch, including context. Defaults to 40. Minimum 2. */
  entries?: number
  /** Estimated character budget per part. Defaults to 32,000. Oversized entries are skipped. */
  characters?: number
  /**
   * Start with the oldest unread entry by default. `'both'` alternates between newest and oldest, starting with
   * newest.
   */
  end?: 'oldest' | 'newest' | 'both'
}

/** Options for one batch or night. Settings here override the runner defaults. */
export interface DreamOptions extends Partial<DreamSettings> {
  taskKey: string
  scope?: string
  /** Name for independent reading progress within a task. Defaults to `'default'`. */
  direction?: string
  /** Extra instructions describing the goal and exclusions for this direction. */
  wants?: string
  /**
   * Select current originals to consider. By default isolated kinds are skipped. Providing a predicate replaces
   * that default.
   */
  where?: Where
  /** Delete sources when accepting a checked summary. Irreversible, even with `undo`. Defaults to false. */
  fold?: boolean
}

/** One proposed entry, link or hunch verdict. Remove unwanted findings before acceptance. */
export type Finding =
  | {
    /** Combine evidence into a reusable rule, a topic summary or a merge of repeated information. */
    what: 'entry'
    form: 'rule' | 'topic' | 'merge'
    text: string
    /** Original evidence IDs. */
    from: number[]
    /** IDs of earlier dream entries used as evidence. */
    builtOn?: number[]
    /** Reason supported by the evidence, if provided. */
    reason?: string
    /** The model considers this rule broadly applicable. */
    general?: true
    /** At least one claim lacks direct support. Label this as a guess when displaying it. */
    hunch?: true
    /** Prior dream entry to replace. A hunch omits the replacement reason from history. */
    revises?: number
  }
  /** A proposed connection, symmetric `'reminds-of'` by default. Set `kind` to choose another relationship. */
  | { what: 'link'; text: string; from: number[]; kind?: string }
  /** New evidence confirms or corrects an earlier hunch. You can add a reason for a correction. */
  | { what: 'verdict'; of: number; outcome: 'confirmed' | 'corrected'; from: number[]; reason?: string }

/** A proposal that became no finding, as the model wrote it. It was not checked. */
export interface Dropped {
  proposal: unknown
  /**
   * `'form'` lacks a known kind, a text or a citation of a passage that was shown. `'evidence'` breaks the rules
   * for its kind, for example by citing one source. `'there'` repeats the exact text of an entry or of an earlier
   * dream of this direction.
   */
  why: 'form' | 'evidence' | 'there'
}

/** Reviewable batch. The reading position changes only when you accept it. */
export interface Dream {
  key: string
  taskKey: string
  direction: string
  fold?: true
  found: Finding[]
  /** Findings rejected by the check. Only findings in `found` are applied. */
  refused: Finding[]
  /** Proposals set aside before the check. With `found` and `refused` this accounts for all that the model proposed. */
  dropped: Dropped[]
  /** IDs read for the first time or reconsidered. An empty array ends a night. */
  read: number[]
  /** Stale dream entries whose sources were revisited. */
  anew: number[]
  /** Revisions read for this batch. Acceptance skips findings based on entries that changed meanwhile. */
  seen: Record<number, number>
  /** Number of eligible entries remaining after this batch. */
  unread: number
}

/** Result of accepting one dream batch. */
export interface Accepted {
  /** Batch ID to pass to `undo` with the task key. */
  id: number
  /** IDs of newly written entries. Use these with `judge`. */
  entries: number[]
  /**
   * Findings skipped at acceptance because evidence changed, a link existed or folding would affect protected
   * content.
   */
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

/** Provenance and review state for a dream entry. */
export interface DreamMark {
  /** Batch ID for `undo`. */
  id: number
  direction: string
  form?: 'rule' | 'topic' | 'merge'
  /** Flag unsupported claims when displaying this entry. */
  hunch?: true
  /** A later review confirmed the hunch. */
  confirmed?: true
  general?: true
  reason?: string
}

/** What dreams wrote that is told no longer, with the entries it was made of. */
interface Loose { id: number; originals: number[] }

const known: Names<DreamOptions> = { ask: true, check: true, checkedBy: true, wording: true, entries: true, characters: true, end: true, taskKey: true, scope: true, direction: true, wants: true, where: true, fold: true }
const kind = 'dream', notes = 'dreaming/'
/** Why a hunch ended, where nobody gave a reason. */
const spokenAgainst = 'something said later speaks against it'

/** Read dream provenance from an item's metadata. Returns `undefined` for an unmarked entry. */
export function dreamOf({ metadata = {} }: Pick<MemoryItem, 'metadata'>): DreamMark | undefined {
  const { 'dream.id': id, 'dream.direction': direction = '', 'dream.form': form, 'dream.reason': reason } = metadata, has = (name: string) => (metadata[`dream.${name}`] === undefined ? {} : { [name]: true })
  return id === undefined ? undefined : { id: Number(id), direction, ...(form ? { form: form as DreamMark['form'] } : {}), ...has('hunch'), ...has('confirmed'), ...has('general'), ...(reason ? { reason } : {}) }
}

/** Remap IDs in dream records and folded entries during `importTask` from `lyntai/carry`. */
export const dreamNumbers = {
  /** What was folded away is gone, and its number belongs to another entry where this one comes to. */
  entry({ metadata }: Pick<MemoryItem, 'metadata'>, numberOf: (id: number) => number | undefined): { metadata: Record<string, string> } | undefined {
    const folded = metadata?.['dream.id'] === undefined ? undefined : metadata['dream.folded']
    return folded === undefined ? undefined : { metadata: { ...metadata, 'dream.folded': JSON.stringify((JSON.parse(folded) as number[]).flatMap((id) => numberOf(id) ?? [])) } }
  },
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

/** Create a dream runner for this memory. Supply `ask` here. Each call can override settings. */
export function dreaming(memory: Memory, settings: DreamSettings) {
  /** What the dreams of a direction have read and written until now. */
  async function bookOf(taskKey: string, direction: string): Promise<Book & { all: MemoryItem[]; again: Loose[]; turns: number }> {
    const records = (await memory.notes<DreamRecord>(taskKey, notes)).map((n) => n.value).filter((r) => r.direction === direction)
    // chosen from the list and not by `where`, which would leave out what each was made of as well
    const all = (await memory.entries({ taskKey, kind })).filter((e) => e.derived === true && e.metadata?.['dream.direction'] === direction), dreamt = new Set(all.map((e) => e.id))
    const standing = all.filter((e) => !e.validity?.end), again = [
      ...standing.filter((e) => e.changed).map((e) => ({ id: e.id, originals: e.from!.filter((id) => !dreamt.has(id)) })),
      ...records.flatMap((r) => Object.entries(r.made ?? {})).filter(([id]) => !dreamt.has(Number(id))).map(([id, originals]) => ({ id: Number(id), originals })),
    ]
    const read = new Set(records.flatMap((r) => r.read))
    for (const { originals } of again) for (const id of originals) read.delete(id)
    return { read, dreams: standing.filter((e) => !e.changed && e.from), again, all, turns: records.filter((r) => !r.undone).length }
  }

  /** Prepare one batch for review. Does not accept it. Model or reply format errors reject the promise. */
  async function dream(options: DreamOptions): Promise<Dream> {
    onlyKnown('dreaming', { ...settings, ...options }, known)
    const { taskKey, scope, direction = 'default', wants, where, fold = false, ask, check = 'soft', checkedBy = ask, wording = proposing, entries = 40, characters = 32_000, end = 'oldest' } = { ...settings, ...options }
    if (!direction.trim()) throw new TypeError('direction is blank')
    if (check !== false && check !== 'soft' && check !== 'strict') throw new RangeError(`check: '${check}' is neither false nor 'soft' nor 'strict'`)
    // version 0.1 took these names here, and the model would now get the bare word as its instructions
    if (wording === 'full' || wording === 'brief') throw new RangeError(`wording: '${wording}' was an option in version 0.1. Leave it out for the built-in instructions, or pass your own text`)
    if (fold && !check) throw new RangeError('what takes the place of others that are deleted has to be checked')
    if (!(entries >= 2)) throw new RangeError('a dream reads two entries at least')
    const book = await bookOf(taskKey, direction), reading = await nextReading(memory, { taskKey, scope, where, entries, characters, newest: end === 'newest' || (end === 'both' && book.turns % 2 === 0) }, book)
    const user = recordsOf(reading), system = `${wording}${fold ? folding : ''}${wants?.trim() ? `\n\nWhat this dream is for, and what to leave out:\n${wants.trim()}` : ''}`
    // what is told still is not said again in the same words, nor what was found wrong. In other words it may be: whether two say the same is not to be seen by what they rest on, and what is seen in it
    // only now would be lost with it
    const before = new Set(book.all.filter((e) => !e.changed || e.validity?.endedReason !== undefined).map((e) => e.content!))
    const { found: proposed, dropped } = user === undefined ? { found: [], dropped: [] } : await proposedBy(ask, { system, user }, reading, fold, before)
    const found = check ? await checked(checkedBy!, check, proposed, reading, { characters, isFold: fold }) : proposed, refused = proposed.filter((p) => !found.some((f) => isSame(f, p)))
    if (check && !fold) found.push(...await reviewed(checkedBy!, reading, found))
    return { key: randomUUID(), taskKey, direction, ...(fold ? { fold: true as const } : {}), found, refused, dropped, read: reading.read, anew: reading.anew, seen: Object.fromEntries(reading.rows.map(({ item }) => [item.id, item.revision])), unread: reading.unread }
  }

  /**
   * Commit selected findings and record reading progress, even with an empty `found` list. Returns a batch ID,
   * entry IDs and skipped findings.
   */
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
          if (!tieUp(change, record, f.from as [number, number], f.kind ?? 'reminds-of', f.text)) left.push(f)
        } else if (f.outcome === 'confirmed') bearOut(change, taskKey, f.of), record.confirmed!.push(f.of)
        else if (change.end(f.of, { taskKey, reason: f.reason ?? spokenAgainst })) {
          record.corrected!.push(f.of)
          // which one it was stands as a tie: a number among the words would be told to who may not see that one, and mean another in another memory
          for (const original of f.from) tieUp(change, record, [original, f.of], 'disputes')
        }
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

  /** Ties two entries, and notes it for whoever takes the dream back. Where somebody has tied them so already, that stays theirs. */
  function tieUp(change: Changes, record: DreamRecord, [from, to]: [number, number], kind: string, note?: string): boolean {
    if (change.ties([from], [kind]).some((t) => t.to === to || t.from === to)) return false
    const symmetric = kind === 'reminds-of'
    change.link(from, to, { kind, symmetric, note, derived: true })
    record.tied.push([from, to, kind], ...(symmetric ? [[to, from, kind] as [number, number, string]] : []))
    return true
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
    /** Prepare one batch for review without accepting it. A model failure rejects the promise. */
    dream,
    /** Commit reviewed findings and advance reading progress. Check `left` for findings skipped at acceptance. */
    accept,

    /**
     * Process and accept up to 8 batches by default. Yields each accepted batch with its draft. Stops when no
     * eligible entries remain.
     */
    async* night({ parts = 8, ...options }: DreamOptions & { parts?: number }): AsyncGenerator<Accepted & { dream: Dream }, void> {
      for (let i = 0; i < parts; i++) {
        const next = await dream(options)
        if (next.read.length === 0) return
        yield { ...await accept(next), dream: next }
      }
    },

    /**
     * Undo an accepted batch and dependent derivations. Returns false for an unknown or already undone ID. Cannot
     * restore folded originals.
     */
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
     * Confirm a dream entry or mark it wrong by entry ID. A wrong entry remains in history and its evidence becomes
     * eligible for rereading.
     */
    async judge(entry: number, { taskKey, outcome, reason = 'it was wrong' }: { taskKey: string; outcome: 'wrong' | 'confirmed'; reason?: string }): Promise<void> {
      await memory.change((change) => {
        if (!change.entry(entry)?.metadata?.['dream.id']) throw new RangeError(`entry ${entry} was written by no dream`)
        if (outcome === 'confirmed') return bearOut(change, taskKey, entry)
        change.end(entry, { taskKey, reason })
        readAgain(change, taskKey, [entry, ...restingOn(change, [entry])])
      })
    },

    /** Group hunch entries into `confirmed`, `corrected` and `open` arrays. Use their lengths for counts. */
    async hunches(taskKey: string): Promise<Record<'confirmed' | 'corrected' | 'open', MemoryItem[]>> {
      const all = (await memory.entries({ taskKey, kind })).filter((e) => e.metadata?.['dream.hunch'] || e.metadata?.['dream.confirmed']), isOver = (e: MemoryItem) => e.validity?.endedReason !== undefined && e.validity.supersededBy === undefined
      return { confirmed: all.filter((e) => !isOver(e) && e.metadata!['dream.confirmed']), corrected: all.filter(isOver), open: all.filter((e) => !e.validity?.end && e.metadata!['dream.hunch']) }
    },
  }
}
