// Explicit reminders for unresolved questions and promises. Only the application decides when to raise or settle them.
// `matterBook` keeps them in any engine that can, and `openMatters` in a `Memory`. The rules are the same.

import { randomUUID } from 'node:crypto'
import { renderMemory } from './core/composition.ts'
import type { MemoryEngine } from './core/engine.ts'
import { ArgumentError, UnsupportedError } from './core/errors.ts'
import { roundTrip } from './core/gate.ts'
import { Lock } from './core/graph/core.ts'
import { run, runNow, wait, type Steps } from './core/graph/steps.ts'
import type { Awaitable, Cancel } from './core/models.ts'
import { ranges, requireCount, requireNumber } from './core/options.ts'
import { refKey, type MemoryItem as EngineItem, type MemoryWrite as EngineWrite } from './core/records.ts'
import { isBlank, trim } from './core/text/search-terms.ts'
import { oneLine } from './entries.ts'
import { answered, Given, keptUnseen } from './given.ts'
import { onlyKnown, type Names } from './known.ts'
import type { Changes, Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite, Tool, Where } from './types.ts'

// ——— the rules ———

/** How it is written in an entry's `recheck`, and what goes before its `occurrence`, so that an event told in the same words is another entry. */
const mark = 'open-matter', dated = `${mark};from=`
const markOf = (from: Date | undefined): string => (from ? `${dated}${roundTrip(from)}` : mark)
const occurrenceOf = (telling = randomUUID().replaceAll('-', '')): string => `${mark}/${telling}`

/** Since when it can be brought up, as an entry says it. `undefined` for an entry that is no matter. */
function openingIn(recheck: string | undefined): { from?: Date } | undefined {
  if (recheck === mark) return {}
  if (!recheck?.startsWith(dated)) return undefined
  const [, time, offset] = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3})\d{4}(Z|[+-]\d\d:\d\d)$/.exec(recheck.slice(dated.length)) ?? [], from = new Date(`${time}${offset}`)
  return Number.isNaN(from.getTime()) ? undefined : { from }
}

/**
 * Which matter in the same words a telling repeats: the last one that has all that this one comes from, or else the last one that was
 * told without any of it. A telling that names nothing repeats the last one. `alike` has those first that were never brought up, so
 * the last is the one that was brought up last, or else opened last.
 */
function* repeated<M>(alike: readonly M[], sources: readonly string[], sourcesOf: (matter: M) => Awaitable<ReadonlySet<string>>): Steps<M | undefined> {
  if (sources.length === 0) return alike.at(-1)
  let without: M | undefined
  for (const matter of alike.toReversed()) {
    const came = yield* wait(sourcesOf(matter))
    if (sources.every((source) => came.has(source))) return matter
    if (came.size === 0) without ??= matter
  }
  return without
}

/**
 * What to bring up now: its day has come, and it wasn't brought up within `quiet` milliseconds. First what never was, and of that
 * what has a day, then what was left the longest.
 */
function toBringUp<M>(matters: readonly M[], { at, quiet, limit }: { at: Date; quiet: (matter: M) => number; limit: number }, timesOf: (matter: M) => { from?: Date; raised?: Date }): M[] {
  const now = at.getTime(), turn = (matter: M) => { const { from, raised } = timesOf(matter); return (raised ?? from)?.getTime() ?? Infinity }
  return matters
    .filter((matter) => { const { from, raised } = timesOf(matter); return !(from && from.getTime() > now) && !(raised && raised.getTime() + quiet(matter) >= now) })
    .sort((a, b) => Number(timesOf(a).raised !== undefined) - Number(timesOf(b).raised !== undefined) || (turn(a) === turn(b) ? 0 : turn(a) - turn(b)))
    .slice(0, limit)
}

const heading = '## Still unsettled, as they were told to you. Bring one up only where it fits'
const toolText = 'Note something the person said is not settled yet, so a later conversation can come back to it: a promise either of you made, an answer being waited for, a quarrel not made up. How strongly they feel is not the test. A promise said flatly is one; '
  + 'a strong feeling about something that is over is not. If you are not sure it is unsettled, ask them instead of noting it.'
const matterText = 'What is unsettled, in one short sentence and the person\'s own language.'

// ——— over an engine ———

/** Something that somebody said is unsettled. */
export interface OpenMatter {
  /** The entry that holds it, with the metadata it was written with. */
  item: EngineItem
  /** What is unsettled, as it was written. */
  text: string
  /** Earliest time to bring it up. */
  from?: Date
  /** When it was last brought up. */
  lastRaised?: Date
}

/** Read an entry of an engine as a matter, or return `undefined` for one that isn't. Whether it is over isn't looked at. */
export function readMatter(item: EngineItem): OpenMatter | undefined {
  const opening = openingIn(item.recheck)
  return opening && { item, text: item.content ?? item.headline, ...opening, ...(item.confirmedAt && { lastRaised: item.confirmedAt }) }
}

/** Matters for a prompt, one line each under a heading. `''` for none. */
export const renderMatters = (matters: readonly OpenMatter[], told = heading): string =>
  // in one section whatever the grade: a matter is something to ask about, and not an exact fact
  renderMemory('', matters.map(({ item, text }): EngineItem => ({ ...item, headline: text, grade: 'associative' })), { associativeHeading: told }).text

type Able = MemoryEngine & Required<Pick<MemoryEngine, 'due' | 'confirm' | 'end' | 'expand' | 'find' | 'viewOf' | 'supersede'>>
const isAble = (engine: MemoryEngine): engine is Able =>
  [engine.due, engine.confirm, engine.end, engine.expand].every((method) => method !== undefined) && engine.holdsOccurrences === true && engine.holdsView === true && engine.holdsSupersession === true

/** Later than anything was brought up, so that every open matter is due. */
const ever = new Date(Date.UTC(9000, 0))

/**
 * Keep what is unsettled in an engine and read it back without a question. A matter is an ordinary entry that says so in its
 * `recheck`: it is open because somebody said so, and ends when somebody says that it is over. Nothing here infers it from how
 * strongly something was felt, how old it is or how often it was recalled.
 *
 * Needs a graph engine, or a composite with one. Throws `UnsupportedError` for any other. Reading or opening goes through all entries
 * of the scope that have a `recheck`. One book makes its changes in turn; two books that open the same words at once can make two
 * matters of them, unless both state the `occurrence`.
 */
export function matterBook(engine: MemoryEngine, { now = () => new Date() }: { now?: () => Date } = {}) {
  if (!isAble(engine)) throw new UnsupportedError(`Memory engine '${engine.name}' cannot hold an open matter; use a graph engine.`)
  // two that are told at once would each find nothing open
  const writing = new Lock()

  const read = async (taskKey: string, scope: string | undefined, cancel?: Cancel): Promise<OpenMatter[]> =>
    (await engine.due(taskKey, ever, { scope, limit: Infinity }, cancel)).flatMap((item) => readMatter(item) ?? [])

  const sourcesOf = async ({ item }: OpenMatter, taskKey: string, kinds: readonly string[], cancel?: Cancel): Promise<Set<string>> => {
    const came = new Set<string>()
    // one kind at a time, for an expansion names one link to each neighbor
    for (const kind of kinds) {
      const { items: [, ...others] } = await engine.expand({ reference: item.reference, taskKey, includedKinds: [kind], validity: 'history', charBudget: Infinity, chosen: false }, cancel)
      for (const { reference } of others) came.add(`${kind}\n${refKey(reference)}`)
    }
    return came
  }

  return {
    /**
     * Record that something is unsettled. Write the event itself as another entry and link the two by the `links` of this write, for
     * the event stays true. Told again while it is open it is the same matter, with the metadata given now, and it keeps its day
     * unless you give a new one. The same words are another matter where this telling names something in links that the open one
     * doesn't have. If you know which telling it is, state it as `occurrence`: that alone decides then, and one that is over already
     * throws. `from` is the time before which it shouldn't be brought up.
     */
    async open(write: EngineWrite, { from }: { from?: Date } = {}, cancel?: Cancel): Promise<OpenMatter> {
      const { taskKey, scope, content, occurrence, links = [] } = write
      if (isBlank(content)) throw new ArgumentError('open: content is blank')
      return writing.hold(async () => {
        cancel?.signal?.throwIfAborted()
        const stated = occurrence === undefined ? undefined : occurrenceOf(occurrence), alike = (await read(taskKey, scope, cancel)).filter(({ text }) => text === content)
        const kinds = [...new Set(links.map(({ kind }) => kind))]
        const same = stated === undefined ? await run(repeated(alike, links.map(({ to, kind }) => `${kind}\n${refKey(to)}`), (matter) => sourcesOf(matter, taskKey, kinds, cancel))) : alike.find(({ item }) => item.occurrence === stated)
        // asked before the write, which would change what a matter that is over says of itself
        if (stated !== undefined && !same && await engine.find(taskKey, scope, content, stated, cancel)) throw new Error(`The matter told as '${occurrence}' is over. Told again it is a new occurrence.`)

        const { reference } = await engine.remember({ ...write, occurrence: same?.item.occurrence ?? stated ?? occurrenceOf(), recheck: markOf(from ?? same?.from) }, cancel)
        // read back, for a write can succeed and open nothing
        const { items: [held] } = await engine.viewOf(taskKey).expand(reference, { hops: 0 }, cancel), opened = held?.standing === 'current' ? readMatter(held.item) : undefined
        if (!opened) throw new Error('The matter was written and does not read as open: its own valid time says it is not current, or it was settled meanwhile.')
        return opened
      })
    },

    /** All that is open, also what waits for its day. Changes nothing. */
    all: ({ taskKey, scope }: { taskKey: string; scope?: string }, cancel?: Cancel): Promise<OpenMatter[]> => read(taskKey, scope, cancel),

    /**
     * What to bring to a new conversation: its day has come, and it wasn't brought up within the last `quiet` milliseconds. First what
     * never was, and of that what has a day, then what was left the longest. Changes nothing: call `raised` once one was really
     * brought up.
     */
    async toRaise({ taskKey, scope, quiet, limit }: { taskKey: string; scope?: string; quiet: number; limit: number }, cancel?: Cancel): Promise<OpenMatter[]> {
      requireNumber(quiet, ranges.nonNegative, 'toRaise', 'quiet', 'it is how long a matter that was brought up is left alone.')
      requireCount(limit, 0, 'toRaise', 'limit', 'it is the most to bring up.')
      const at = now()
      return toBringUp(await read(taskKey, scope, cancel), { at, quiet: () => quiet, limit }, ({ from, lastRaised: raised }) => ({ from, raised }))
    },

    /**
     * Record that a matter was brought up and is still open. Returns it as it is now, to settle it by. `undefined` if it was settled,
     * written again or brought up since you read it.
     */
    async raised(taskKey: string, matter: OpenMatter, cancel?: Cancel): Promise<OpenMatter | undefined> {
      const at = now(), { item } = matter, { outcome, revision } = await engine.confirm(taskKey, item.reference, { outcome: 'held', at, expectedRevision: item.revision }, cancel)
      if (outcome === 'stamped') return { ...matter, item: { ...item, confirmedAt: at, revision }, lastRaised: at }
      return outcome === 'unchanged' ? { ...matter, item: { ...item, revision } } : undefined
    },

    /**
     * End a matter by what came of it, which is stored in the same change and linked to it. An entry that says the same already stays
     * as it is, unless the outcome states its `occurrence`. Returns false and stores nothing if the matter was settled, written again
     * or brought up since you read it.
     */
    async settle(matter: OpenMatter, outcome: EngineWrite, reason = 'settled', cancel?: Cancel): Promise<boolean> {
      if (isBlank(outcome.content)) throw new ArgumentError('settle: the content of the outcome is blank')
      return writing.hold(async () => {
        cancel?.signal?.throwIfAborted()
        const { reference: entry, revision } = matter.item
        // asked first, for an engine refuses to replace what something else replaced already
        if (revision === undefined || await engine.viewOf(outcome.taskKey).revisionOf(entry, cancel) !== revision) return false
        const successor: EngineWrite = {
          ...outcome, occurrence: outcome.occurrence ?? randomUUID().replaceAll('-', ''),
          // both ways, so that the event it came from still leads to how it ended
          links: [...outcome.links ?? [], { to: entry, kind: 'settles', symmetric: true }],
        }
        return (await engine.supersede({ successor, predecessors: [{ entry, expectedRevision: revision }], reason }, cancel)).applied
      })
    },

    /** End a matter with a reason and no outcome. Returns false if it was settled, written again or brought up since you read it. */
    drop: async (taskKey: string, { item }: OpenMatter, reason: string, cancel?: Cancel): Promise<boolean> =>
      (await engine.end(taskKey, item.reference, { reason, expectedRevision: item.revision }, cancel)).outcome === 'ended',

    render: renderMatters,
  }
}

export type MatterBook = ReturnType<typeof matterBook>

const refused = JSON.stringify({ error: '\'matter\' is a text and \'from\' an ISO 8601 date such as 2026-03-06; nothing was written' })

/** An ISO 8601 date or date and time. In UTC where no offset is stated. */
function instantIn(text: string): Date | undefined {
  const [, date, time = '00:00', offset = 'Z'] = /^\s*(\d{4}-\d\d-\d\d)(?:[Tt ](\d\d:\d\d(?::\d\d(?:\.\d+)?)?)\s*([Zz]|[+-]\d\d:\d\d)?)?\s*$/.exec(text) ?? [], at = new Date(`${date}T${time}${offset.toUpperCase()}`)
  // February 30 would be a day in March
  return !date || Number.isNaN(at.getTime()) || !new Date(`${date}T00:00Z`).toISOString().startsWith(date) ? undefined : at
}

/**
 * A tool by which a model notes in a `matterBook` what somebody left unsettled. It opens and never settles: add `engineWriteTools`
 * for a model to propose that something is over. `place` says whose memory it is at each call, which a model never does. If the book
 * fails, the call rejects.
 */
export const openMatterTool = (book: Pick<MatterBook, 'open'>, { name, place }: { name: string; place: () => { taskKey: string; scope: string } }): Tool => ({
  name,
  description: toolText,
  parameters: {
    type: 'object', required: ['matter'], properties: {
      matter: { type: 'string', description: matterText }, from: { type: 'string', description: 'Only if they gave a time: the ISO 8601 date before which there is nothing to ask.' },
    },
  },
  async run(given) {
    let stated = given
    if (typeof given === 'string') try { stated = JSON.parse(given) } catch { return refused }
    const { matter, from: date } = (typeof stated === 'object' && stated !== null && !Array.isArray(stated) ? stated : {}) as { matter?: unknown; from?: unknown }, from = typeof date === 'string' ? instantIn(date) : undefined
    if (((matter ?? undefined) !== undefined && typeof matter !== 'string') || ((date ?? undefined) !== undefined && !from)) return refused
    if (typeof matter !== 'string' || isBlank(matter)) return JSON.stringify({ error: 'say in \'matter\' what is unsettled; nothing was written' })
    const open = await book.open({ ...place(), content: trim(matter) }, { from })
    return JSON.stringify({ open: open.text, from: open.from ? roundTrip(open.from) : null })
  },
})

// ——— over a memory ———

export interface Matter extends MemoryItem {
  /** Earliest time to bring up this matter. */
  opens?: Date
  /** Last time someone actually raised it. */
  raised?: Date
}

/** Read the reminder and last mention from an open matter. Returns `undefined` for an ended or unmarked entry. */
export function matterOf(item: MemoryItem, now = new Date()): Matter | undefined {
  const { recheck, confirmed, validity } = item, opening = openingIn(recheck)
  if (!opening || (validity?.end && validity.end <= now)) return undefined
  return { ...item, ...(opening.from && { opens: opening.from }), ...(confirmed && { raised: confirmed }) }
}

/** Pass the matter you read to check its revision before modifying it. */
export type Read = Pick<MemoryItem, 'id' | 'taskKey'> & { revision?: number }

/** Which matters to list. */
export interface MatterQuery { taskKey: string; scope?: string; where?: Where }
/** Which matters to bring up now. */
export interface DueMatters extends MatterQuery { quietDays: number | ((matter: Matter) => number); limit?: number }
/** How to open a matter. */
export interface Opening { from?: string | Date; where?: Where }

/** Track explicitly open questions and promises in this memory. The clock defaults to system time. */
export function openMatters(memory: Memory, { now = () => new Date() }: { now?: () => Date } = {}) {

  /** The open matter a telling repeats. What is said by another, or of another story, is another. */
  function sameAs({ content, kind, occurrence, by, story, from = [], links = [] }: MemoryWrite, open: Matter[], ties: Changes['ties']): Matter | undefined {
    if (occurrence !== undefined) return open.find((m) => m.content === content && m.occurrence === occurrenceOf(occurrence))
    const isOther = (stated: string | undefined, held: string | undefined) => stated !== undefined && held !== undefined && stated !== held
    const alike = open.filter((m) => m.content === content && m.kind === kind && !isOther(by, m.by) && !isOther(story, m.story))
    const kinds = [...new Set(links.map((link) => link.kind))], cameFrom = (id: number) => `\n${id}`, linked = ({ to, kind }: { to: number; kind: string }) => `${kind}\n${to}`
    return runNow(repeated(alike, [...from.map(cameFrom), ...links.map(linked)], (m) => new Set([
      ...(from.length > 0 ? m.from ?? [] : []).map(cameFrom), ...(kinds.length > 0 ? ties([m.id], kinds).filter((tie) => tie.from === m.id) : []).map(linked),
    ])))
  }

  const among = (items: MemoryItem[]): Matter[] => items.flatMap((item) => matterOf(item, now()) ?? [])
  const dueOf = (matters: Matter[], { quietDays, limit = 10 }: DueMatters): Matter[] =>
    toBringUp(matters, { at: now(), quiet: (m) => (typeof quietDays === 'number' ? quietDays : quietDays(m)) * 86_400_000, limit }, ({ opens: from, raised }) => ({ from, raised }))
  function whichOf({ quietDays, limit: _, ...which }: DueMatters): MatterQuery {
    // without it, a matter that was raised once would never be due again
    if (typeof quietDays !== 'function' && !(quietDays >= 0)) throw new TypeError('due: quietDays is required. Pass a number of days from 0 up, or a function of the matter')
    return which
  }

  /**
   * Use the book inside `memory.change`, together with other writes that succeed or fail as one. Every method does the
   * same as on the book and returns its result at once, without a promise. `open` returns `{ id }`.
   */
  function within(change: Changes) {
    const all = (which: MatterQuery): Matter[] => among(change.due(which))
    /** The entry, if it is as it was read and isn't over. */
    const current = ({ id, taskKey, revision }: Read) => {
      const entry = change.entry(id), { end, supersededBy, endedReason } = entry?.validity ?? {}
      return entry?.taskKey !== taskKey || (revision !== undefined && entry.revision !== revision) || supersededBy !== undefined || endedReason !== undefined || (end && end <= now()) ? undefined : entry
    }
    return {
      open(write: MemoryWrite, opening: Opening = {}): { id: number } {
        onlyKnown('open', opening, { from: true, where: true } satisfies Names<Opening>)
        const { from, where } = opening, { taskKey, scope, content, occurrence } = write, held = sameAs(write, all({ taskKey, scope, where }), (ids, kinds) => change.ties(ids, kinds))
        if (!held && occurrence !== undefined && change.entries({ taskKey, scope, occurrence: occurrenceOf(occurrence), where: (e) => e.content === content }).length > 0) {
          throw new Error(`the matter told as '${occurrence}' is over; under another occurrence it is open again`)
        }
        const id = change.remember({ ...write, occurrence: held?.occurrence ?? occurrenceOf(occurrence), recheck: markOf(typeof from === 'string' ? startOf(from) : from ?? held?.opens) })
        // a write can succeed and open nothing, where it says itself when it holds
        if ((write.validFrom || write.validTo) && !change.due({ taskKey, scope }).some((e) => e.id === id)) throw new Error('the matter does not read as open: its own valid time says that it is not current')
        return { id }
      },
      all,
      due: (which: DueMatters): Matter[] => dueOf(all(whichOf(which)), which),
      raised(matter: Read): boolean {
        if (!openingIn(current(matter)?.recheck)) return false
        change.confirm(matter.id, { taskKey: matter.taskKey, at: now() })
        return true
      },
      settle(matter: Read, outcome: Omit<MemoryWrite, 'taskKey'>): number | undefined {
        const { id, taskKey } = matter
        if (!current(matter)) return undefined
        // tied as well, for what it had come from leads on by ties, and to how it ended by this one
        return change.remember({
          ...outcome, taskKey, occurrence: outcome.occurrence ?? randomUUID().replaceAll('-', ''), reason: outcome.reason ?? 'settled',
          supersedes: [...outcome.supersedes ?? [], id], links: [...outcome.links ?? [], { to: id, kind: 'settles', symmetric: true }],
        })
      },
      drop: ({ id, taskKey, revision }: Read, reason: string): boolean => (revision === undefined || change.entry(id)?.revision === revision) && change.end(id, { taskKey, reason }),
    }
  }

  return {
    within,

    /**
     * Open a matter or refresh a matching open one. Set `from` to a Date or local YYYY-MM-DD string. Reuse the
     * existing reminder by omitting `from`. The same words with other sources in `from` or `links` open another
     * matter. Choose a new occurrence after resolution. With `where`, a hidden matter is never the matching one.
     */
    open: (write: MemoryWrite, opening?: Opening): Promise<{ id: number }> => memory.change((change) => within(change).open(write, opening)),

    /** List all open matters, including those scheduled for later. */
    all: async (which: MatterQuery): Promise<Matter[]> => among(await memory.due(which)),

    /**
     * Return up to 10 due matters by default, never raised first. Supply `quietDays` as a number or function. A
     * matter that was raised rests for that long, also if it got a new day since. This read makes no changes.
     */
    due: async (which: DueMatters): Promise<Matter[]> => dueOf(among(await memory.due(whichOf(which))), which),

    /** Record an actual mention. Returns false for a closed, missing or stale matter. */
    raised: (matter: Read): Promise<boolean> => memory.change((change) => within(change).raised(matter)),

    /**
     * End the matter and write a separate outcome atomically. The reason defaults to `'settled'`. Returns the outcome
     * ID or `undefined` for a stale or ended matter.
     */
    settle: (matter: Read, outcome: Omit<MemoryWrite, 'taskKey'>): Promise<number | undefined> => memory.change((change) => within(change).settle(matter, outcome)),

    /** End the matter with a reason and no outcome entry. Returns whether it changed. */
    drop: (matter: Read, reason: string): Promise<boolean> => memory.change((change) => within(change).drop(matter, reason)),
  }
}

export type Matters = ReturnType<typeof openMatters>

/**
 * Create the `note_unsettled` tool. It can open matters. Use the separate end tool for reviewed closure
 * proposals. Pass the same `where` as to the other tools, so that the model learns of no hidden matter.
 */
export const matterTool = (book: Pick<Matters, 'open'> & Partial<Pick<Matters, 'all'>>, { taskKey, scope, name = 'note_unsettled', stamp, where }: { taskKey: string; scope: string; name?: string; stamp?: Pick<MemoryWrite, 'by' | 'source' | 'story' | 'from' | 'metadata'>; where?: Where }): Tool => ({
  name,
  description: `${toolText} It comes up again until it is ended by its 'id': do that as soon as you hear that it is settled.`,
  parameters: {
    type: 'object', required: ['matter'], properties: {
      matter: { type: 'string', description: matterText },
      from: { type: 'string', description: 'Only if they gave a time: the date before which there is nothing to ask, such as 2026-03-06.' },
    },
  },
  run: (given) => answered(async () => {
    const asked = new Given(given), content = asked.needed('matter', 'what is unsettled'), day = asked.text('from'), from = day !== undefined && /^\d{4}-\d\d-\d\d$/.test(day) ? day : asked.date('from'), { id } = await book.open({ ...stamp, taskKey, scope, content }, { from, where })
    const isSeen = !where || (await book.all?.({ taskKey, scope, where }))?.some((m) => m.id === id)
    return { ...(isSeen ? { id } : { message: keptUnseen }), open: content, from: day }
  }),
})

/**
 * Format one line per matter for a conversation prompt, with its ID in brackets so that a model can end it. Returns
 * an empty string for no matters.
 */
export const tellMatters = (matters: (Pick<Matter, 'headline' | 'content'> & { id?: number })[], told = heading): string =>
  (matters.length === 0 ? '' : `${told}\n${matters.map((m) => `- ${m.id === undefined ? '' : `[${m.id}] `}${oneLine(m.content ?? m.headline)}`).join('\n')}`)

function startOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number), start = new Date(year!, month! - 1, date), is = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  if (is !== day) throw new RangeError(`'${day}' is no day such as 2026-03-02`)
  return start
}
