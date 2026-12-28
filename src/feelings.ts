// How somebody felt about something and how that changed, kept as ordinary entries of an engine and found again by topic, a whole
// thread at a time. Feeling chooses nothing: a flat remark about something long over is reached as an anxious one is.

import { renderMemory } from './core/composition.ts'
import type { MemoryEngine } from './core/engine.ts'
import { ArgumentError, UnsupportedError } from './core/errors.ts'
import { contentKey } from './core/keys.ts'
import { statesValidity } from './core/lexical.ts'
import type { Cancel } from './core/models.ts'
import { requireCount } from './core/options.ts'
import { linkKinds, type Lens } from './core/policies/contracts.ts'
import { kindWeighted } from './core/policies/traversal.ts'
import { refKey, type MemoryItem, type MemoryQuery, type MemoryRecall, type MemoryRef, type MemoryWrite, type MemoryWriteResult } from './core/records.ts'
import { isBlank, trim } from './core/text/search-terms.ts'
import { walkEngine } from './core/walk.ts'
import type { Tool } from './types.ts'

const lensName = 'feeling-wander'

/**
 * What the engine has to be given: `graphMemory(name, store, options, { lenses: feelingLenses })`. It follows links as `'wander'`
 * does, without those that nobody stated: between entries that were only written next to each other or recalled together. Matches are
 * ordered as in `'lookup'`, for what is looked back on is old, and nothing is learned. Have the engine link the entries of a thread
 * too, by `threadLinking({ key: 'thread' })` in `linking`.
 */
export const feelingLenses: Readonly<Record<typeof lensName, Lens>> = {
  [lensName]: {
    seeds: ({ kind }) => kind === 'lexical' || kind === 'semantic',
    ranking: 'lookup',
    traversal: kindWeighted({ [linkKinds.resembles]: 0, [linkKinds.precedes]: 0, [linkKinds.follows]: 0, [linkKinds.recalledWith]: 0 }),
    recallHops: 0,
    learning: { recall: false, expand: false, together: 0, weight: 1, walked: false },
  },
}

/** One thing that somebody said, as it was that day. An entry that was kept in another way has its words alone. */
export interface Moment {
  /** The entry that holds it. Its `reach` says how a walk came to it. */
  item: MemoryItem
  /** What was said, exactly. */
  words: string
  at?: Date
  /** Minutes by which the clock of the speaker was ahead of UTC. */
  offset?: number
  /** What it belongs to. */
  thread?: string
  /** Where it was said, such as the ID of a message. */
  source?: string
  /** How it seemed, where the words don't show it. */
  felt?: string
}

const atKey = 'moment.at', sourceKey = 'moment.source', feltKey = 'moment.felt'

// ——— when it was said ———

/** To a ten-millionth of a second, counted from the year 1 as .NET does, with the minutes that the clock was ahead of UTC. */
interface Instant {
  ticks: bigint
  offset: number
}
const perSecond = 10_000_000n, secondsTo1970 = 62_135_596_800n

function instantIn(text: string | undefined): Instant | undefined {
  const [, date, time, fraction = '', zone = ''] = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?(Z|[+-]\d\d:\d\d)$/.exec(text ?? '') ?? [], local = new Date(`${date}T${time}Z`)
  // February 30 would be a day in March
  if (date === undefined || Number.isNaN(local.getTime()) || !local.toISOString().startsWith(date)) return undefined
  const [hours = 0, minutes = 0] = zone.slice(1).split(':').map(Number), offset = (zone.startsWith('-') ? -1 : 1) * (hours * 60 + minutes)
  if (minutes > 59 || Math.abs(offset) > 14 * 60) return undefined
  return { ticks: (BigInt(local.getTime() / 1000) + secondsTo1970 - BigInt(offset * 60)) * perSecond + BigInt(fraction.padEnd(7, '0')), offset }
}

const instantOf = (at: Date): Instant => ({ ticks: (BigInt(at.getTime()) + secondsTo1970 * 1000n) * 10_000n, offset: Math.round(-at.getTimezoneOffset()) })
const dateOf = ({ ticks }: Instant): Date => new Date(Number(ticks / 10_000n - secondsTo1970 * 1000n))
const clock = (minutes: number): string => [Math.trunc(minutes / 60), minutes % 60].map((n) => String(n).padStart(2, '0')).join(':')

/** As the clock of the speaker showed it, such as `2026-03-02T22:00:00.0000000+08:00`. */
function textOf({ ticks, offset }: Instant): string {
  const local = ticks + BigInt(offset * 60) * perSecond, seconds = new Date(Number(local / perSecond - secondsTo1970) * 1000).toISOString().slice(0, 19)
  return `${seconds}.${String(local % perSecond).padStart(7, '0')}${offset < 0 ? '-' : '+'}${clock(Math.abs(offset))}`
}

// ——— telling ———

/**
 * Moments for a prompt, one line each with its day and where it was said. `''` for none. Nothing is cut: without its last lines an
 * old feeling would look like the latest one. Two that are alike to the second are one line.
 */
export const renderMoments = (moments: readonly Moment[], heading = '## How it was, as said on each day, one thread at a time and oldest first. It does not say how they feel now'): string =>
  renderMemory('', moments.map((moment): MemoryItem => ({ ...moment.item, headline: lineOf(moment), grade: 'associative' })), { associativeHeading: heading, budget: Infinity }).text

function lineOf({ words, at, offset, thread, felt, source }: Moment): string {
  const notes = [thread, felt, source].filter((note) => !isBlank(note)).join('; ')
  // seconds only where there are some: a line that is there already is left out, and two moments of one minute are two lines
  const day = at ? new Date(at.getTime() + (offset ?? instantOf(at).offset) * 60_000).toISOString().slice(0, at.getUTCSeconds() === 0 ? 16 : 19).replace('T', ' ') : undefined
  return `${day === undefined ? '' : `${day} `}${words}${notes === '' ? '' : ` (${notes})`}`
}

// ——— keeping and finding ———

/**
 * Keep what somebody said about something and find it again. `threadKey` names the metadata that says what an entry belongs to, which
 * is the one that the engine links threads by. Defaults to `'thread'`. The engine needs `feelingLenses`, or a lens of your own under
 * that name, for example to follow only links that you state.
 */
export function feelingWander(engine: MemoryEngine, { threadKey = 'thread' }: { threadKey?: string } = {}) {
  if (isBlank(threadKey)) throw new ArgumentError('feelingWander: threadKey is blank')

  const metadataOf = ({ metadata }: MemoryItem, key: string): string | undefined => (metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined)

  /** Only as `keep` writes it. A time that something else noted under this key in another form is none. */
  const saidIn = (item: MemoryItem): Instant | undefined => { const text = metadataOf(item, atKey); return text?.[19] === '.' && /\d{7}/.test(text.slice(20, 27)) ? instantIn(text) : undefined }

  function read(item: MemoryItem): Moment {
    const said = saidIn(item), [thread, source, felt] = [threadKey, sourceKey, feltKey].map((key) => metadataOf(item, key))
    return {
      item, words: item.content ?? item.headline, ...(said && { at: dateOf(said), offset: said.offset }), ...(thread !== undefined && { thread }), ...(source !== undefined && { source }), ...(felt !== undefined && { felt }),
    }
  }

  async function held(from: MemoryEngine, query: MemoryQuery, maxItems: number, cancel?: Cancel): Promise<MemoryItem[]> {
    let items: MemoryItem[] = []
    // all that comes is followed, or a thread would be lost for having matched fourth
    for await (const step of walkEngine(from, { ...query, detail: 'full' }, { lens: lensName, maxItems, seedsPerStep: maxItems }, cancel)) items = step.items
    return items
  }

  /** One thread after the other as each was reached, the oldest first. What doesn't say when comes before, in the order it was written. */
  function inOrder(items: readonly MemoryItem[]): Moment[] {
    const threads = Map.groupBy(items.map((item) => ({ moment: read(item), ticks: saidIn(item)?.ticks ?? -1n, written: writtenIn(item) })), ({ moment: { thread, item } }) => (thread === undefined ? `-${refKey(item.reference)}` : `+${thread}`))
    return [...threads.values()].flatMap((thread) => thread.sort((a, b) => (a.ticks === b.ticks ? a.written - b.written : a.ticks < b.ticks ? -1 : 1)).map(({ moment }) => moment))
  }

  const bounded = (maxItems: number, call: string): number => requireCount(maxItems, 1, call, 'maxItems', 'it is the most to return.')

  return {
    /**
     * Keep what somebody said. The entry's text is these words and nothing else, and the rest is noted beside them in its metadata.
     * The same words at another time, in another source or about another thread are another moment. The same call again is the one
     * that is there, with the notes given now. An `occurrence` in `words` decides alone which moment it is, so that the time, the
     * source or the thread can be put right.
     *
     * `at` is a time with its offset, such as `'2026-03-02T22:00:00+08:00'`, which is how it is told later, or a Date, which is told by
     * the clock of this process. `felt` is how it seemed, where the words don't show it. It is never searched. Throws if the words
     * state when they hold or replace something: what was felt once stays so, and an ended entry leaves an ordinary recall.
     */
    async keep(words: MemoryWrite, { thread, at, source, felt }: { thread: string; at: Date | string; source: string; felt?: string }, cancel?: Cancel): Promise<MemoryWriteResult> {
      for (const [name, text] of Object.entries({ content: words.content, thread, source })) if (isBlank(text)) throw new ArgumentError(`keep: ${name} is blank`)
      if (statesValidity(words)) throw new ArgumentError('A moment states no valid time and supersedes nothing: ending it would hide what was said.')
      const said = typeof at === 'string' ? instantIn(at) : instantOf(at)
      if (!said) throw new ArgumentError(`keep: at is '${String(at)}', and no time with an offset such as 2026-03-02T22:00:00+08:00`)
      const metadata = { ...words.metadata, [threadKey]: thread, [atKey]: textOf(said), [sourceKey]: source, ...(!isBlank(felt) && { [feltKey]: felt! }) }
      // as a hash, so that a source or a thread of any length fits. The length says where the source ends
      return engine.remember({ ...words, metadata, occurrence: words.occurrence ?? contentKey(`${said.ticks}:${source.length}:${source}${thread}`) }, cancel)
    },

    /**
     * What was said about a topic and what it leads to: one thread after the other, that of the best match first, and each from its
     * oldest moment on. `limit` of the topic is how many matches it starts from. `maxItems` is the most to return, and a thread that is
     * longer is cut to what lies nearest to the matches. Changes nothing.
     *
     * Without a channel by meaning at least one moment has to have a word of the topic. With one something is always nearest, so
     * judge how near it is.
     */
    async about(topic: MemoryQuery, { maxItems }: { maxItems: number }, cancel?: Cancel): Promise<Moment[]> {
      return inOrder(await held(engine, topic, bounded(maxItems, 'about'), cancel))
    },

    /**
     * What one entry belongs to and leads to, without a search. Its own thread comes first and takes its places first, then what is
     * linked to that. An entry without a thread or links comes back alone. Empty for an entry that the task doesn't have. Changes
     * nothing. Throws if the engine can't open entries.
     */
    async from(reference: MemoryRef, { taskKey, maxItems }: { taskKey: string; maxItems: number }, cancel?: Cancel): Promise<Moment[]> {
      if (isBlank(taskKey)) throw new ArgumentError('from: taskKey is blank')
      bounded(maxItems, 'from')
      if (!engine.expand) throw new UnsupportedError(`Memory engine '${engine.name}' cannot open an entry by its reference; give the recipe a graph engine, or a blend holding one.`)

      /** The same engine with entries that are known in place of a search, so that a walk can start from them and pass only what is `within`. */
      const startingAt = (recall: MemoryEngine['recall'], within?: (item: MemoryItem) => boolean): MemoryEngine => ({
        name: engine.name, supported: engine.supported, recall, remember: (write, stop) => engine.remember(write, stop),
        async expand(expansion, stop) {
          if (!within) return engine.expand!(expansion, stop)
          // what is left out here must not have used up the engine's own budget
          const near = await engine.expand!({ ...expansion, charBudget: Infinity }, stop)
          return { ...near, items: near.items.filter(within) }
        },
      })
      const walked = (recall: MemoryEngine['recall'], within?: (item: MemoryItem) => boolean) => held(startingAt(recall, within), { taskKey }, maxItems, cancel)

      let own: string | undefined
      async function open(query: MemoryQuery, stop?: Cancel): Promise<MemoryRecall> {
        const opened = await engine.expand!({ reference, taskKey: query.taskKey, hops: 0, detail: query.detail, lens: query.lens, chosen: false }, stop)
        own = opened.items[0] && metadataOf(opened.items[0], threadKey)
        return opened
      }
      // its own thread by itself before anything that is linked to it, which would take the places of its ends otherwise
      const thread = await walked(open, (item) => !!own && metadataOf(item, threadKey) === own)
      return inOrder(thread.length === maxItems ? thread : await walked(async () => ({ items: thread, ran: ['graph'] })))
    },

    /** Read an entry that any recall returned. Ask that recall for `detail: 'full'`, or a long one comes shortened. */
    read,
  }
}

export type FeelingWander = ReturnType<typeof feelingWander>

/** A graph engine numbers its entries as they are written. */
const writtenIn = ({ reference: { id } }: MemoryItem): number => (/^\d+$/.test(id) ? Number(id) : 0)

/**
 * A tool by which a model looks back on a topic, answered with the dated lines of `renderMoments`. Other tools print no metadata, so
 * through them a model isn't told when a moment was. `place` says whose memory it is at each call, which a model never does.
 */
export const feelingTool = (feelings: Pick<FeelingWander, 'about'>, { name, place, maxItems }: { name: string; place: () => { taskKey: string; scope: string }; maxItems: number }): Tool => ({
  name,
  description: 'Look back on how something was for the person and how that changed: what they said about it, each with its day, oldest first. It is what they said then. It does not say how they feel now.',
  parameters: { type: 'object', required: ['topic'], properties: { topic: { type: 'string', description: 'What to look back on, in a word or two the person would have used.' } } },
  async run(given, cancel) {
    cancel?.signal?.throwIfAborted()
    let stated = given
    if (typeof given === 'string') try { stated = JSON.parse(given) } catch { stated = undefined }
    const topic = typeof stated === 'object' && stated !== null && 'topic' in stated ? stated.topic : undefined
    if (typeof topic !== 'string' || isBlank(topic)) return JSON.stringify({ error: 'say in \'topic\', as a text, what to look back on' })
    const moments = await feelings.about({ ...place(), query: trim(topic) }, { maxItems }, cancel)
    return moments.length === 0 ? JSON.stringify({ found: 'nothing kept is about this' }) : renderMoments(moments)
  },
})
