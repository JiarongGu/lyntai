// What is still unsettled, over a memory and from outside of it: a promise, a question that was left, something to ask after. It comes back by itself when its day has come, until somebody
// says how it ended.
//
// A matter is an entry like any other, whose words say that something is not settled yet. It is open because somebody said so. How strongly it was felt, how often it was found and how old it is
// neither open one, nor order them, nor settle one: read off the words, that told no better than chance what would be asked after.

import { randomUUID } from 'node:crypto'
import { oneLine } from './entries.ts'
import { answered, Given } from './given.ts'
import type { Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite, Tool, Where } from './types.ts'

/** How it is written in an entry's `recheck`, and what goes before its `occurrence`, so that an event told in the same words is another entry. */
const mark = 'open-matter'

export interface Matter extends MemoryItem {
  /** From when on it is to be brought up. */
  opens?: Date
  /** When it was brought up last. */
  raised?: Date
}

/** The matter an entry is, while it is open; nothing where it is none, or is over. */
export function matterOf(item: MemoryItem, now = new Date()): Matter | undefined {
  const { recheck, confirmed, validity } = item, from = recheck?.startsWith(`${mark};from=`) ? new Date(recheck.slice(mark.length + 6)) : undefined
  if ((recheck !== mark && (!from || Number.isNaN(from.getTime()))) || (validity?.end && validity.end <= now)) return undefined
  return { ...item, ...(from ? { opens: from } : {}), ...(confirmed ? { raised: confirmed } : {}) }
}

/** A matter as it was read, or an entry by its number. Where it says a `revision`, nothing is done if the entry is another by now. */
export type Read = Pick<MemoryItem, 'id' | 'taskKey'> & { revision?: number }

export function openMatters(memory: Memory, { now = () => new Date() }: { now?: () => Date } = {}) {
  const all = async (which: { taskKey: string; scope?: string; where?: Where }): Promise<Matter[]> => (await memory.due(which)).flatMap((item) => matterOf(item, now()) ?? [])

  /**
   * The open matter a telling repeats: the one with its occurrence; else one in the same words that came from the same entries, or from none, the one brought up last. What is said by
   * another, or of another story, is another.
   */
  function sameAs({ content, kind, occurrence, by, story, from = [] }: MemoryWrite, open: Matter[]): Matter | undefined {
    if (occurrence !== undefined) return open.find((m) => m.content === content && m.occurrence === `${mark}/${occurrence}`)
    const isOther = (stated: string | undefined, held: string | undefined) => stated !== undefined && held !== undefined && stated !== held
    const alike = open.filter((m) => m.content === content && m.kind === kind && !isOther(by, m.by) && !isOther(story, m.story)).reverse()
    return from.length === 0 ? alike[0] : alike.find((m) => from.every((id) => m.from?.includes(id))) ?? alike.find((m) => !m.from)
  }

  return {
    /**
     * Writes that something is not settled, to be brought up from a day on, such as `2026-03-02` by the clock of this computer, from a `Date`, or at any time. Write what happened as an entry of its own
     * and name it in `from`: that stays true when the matter is over. Told again while it is open it is the same one, and keeps its day unless another is said. One that is over is opened again as
     * often as it returns, but not under the `occurrence` it had.
     */
    async open(write: MemoryWrite, { from }: { from?: string | Date } = {}): Promise<{ id: number }> {
      const { taskKey, scope, content, occurrence } = write, held = sameAs(write, await all({ taskKey, scope }))
      if (!held && occurrence !== undefined && (await memory.entries({ taskKey, scope, occurrence: `${mark}/${occurrence}`, where: (e) => e.content === content })).length > 0) {
        throw new Error(`the matter told as '${occurrence}' is over; under another occurrence it is open again`)
      }
      const opens = from === undefined ? held?.opens : typeof from === 'string' ? startOf(from) : from
      const { id } = await memory.remember({ ...write, occurrence: held?.occurrence ?? `${mark}/${occurrence ?? randomUUID()}`, recheck: opens ? `${mark};from=${opens.toISOString().replace('Z', '0000+00:00')}` : mark })
      return { id }
    },

    /** Every matter that is open, also one that waits for its day. */
    all,

    /**
     * What to bring up now: the day has come, and it was not brought up within `quietDays`. What was never brought up comes first, by its day, then what was left alone for longest; a day agreed on
     * after it was brought up counts before the quiet. How soon a second mention is one too many is yours to say, so this has no default. Changes nothing.
     */
    async due({ quietDays, limit = 10, ...which }: { taskKey: string; scope?: string; quietDays: number | ((matter: Matter) => number); limit?: number; where?: Where }): Promise<Matter[]> {
      const at = now().getTime(), quiet = (m: Matter) => (typeof quietDays === 'number' ? quietDays : quietDays(m)) * 86_400_000
      const due = (await all(which)).filter(({ opens, raised, ...m }) => !(opens && opens.getTime() > at) && (!raised || (opens !== undefined && opens > raised) || raised.getTime() + quiet({ ...m, opens, raised }) <= at))
      const turn = (m: Matter) => (m.raised ?? m.opens)?.getTime() ?? Infinity
      return due.sort((a, b) => Number(a.raised !== undefined) - Number(b.raised !== undefined) || turn(a) - turn(b) || a.id - b.id).slice(0, limit)
    },

    /** Says that one was really brought up, not only put before somebody, so that it is left alone for a while. False when it is over, or was said otherwise since it was read. */
    raised: ({ id, taskKey, revision }: Read): Promise<boolean> => memory.change((change) => {
      const entry = change.entry(id)
      if (!entry?.recheck?.startsWith(mark) || entry.taskKey !== taskKey || (revision !== undefined && entry.revision !== revision) || (entry.validity?.end && entry.validity.end <= now())) return false
      change.confirm(id, { taskKey, at: now() })
      return true
    }),

    /** Writes how it ended, which ends it, in one change: an entry of its own, for two matters may end in the same words. Gives the number of the outcome; nothing when the matter was over by then, or said otherwise. */
    settle: ({ id, taskKey, revision }: Read, outcome: Omit<MemoryWrite, 'taskKey'>): Promise<number | undefined> => memory.change((change) => {
      const entry = change.entry(id)
      if (entry?.taskKey !== taskKey || entry.validity?.end || (revision !== undefined && entry.revision !== revision)) return undefined
      return change.remember({ ...outcome, taskKey, occurrence: outcome.occurrence ?? randomUUID(), supersedes: [...outcome.supersedes ?? [], id] })
    }),

    /** Lets one go, with a reason and nothing that came of it. */
    drop: ({ id, taskKey, revision }: Read, reason: string): Promise<boolean> => memory.change((change) =>
      (revision === undefined || change.entry(id)?.revision === revision) && change.end(id, { taskKey, reason })),
  }
}

export type Matters = ReturnType<typeof openMatters>

/**
 * A tool with which a language model notes that something is not settled yet. It opens and never settles one: a model that thinks one is over proposes that by the `end` of `lyntai/tools`, for a matter is an entry like
 * any other, and somebody else decides. `stamp` is what you want noted of each, such as whose word it is.
 */
export const matterTool = (book: Pick<Matters, 'open'>, { taskKey, scope, name = 'note_unsettled', stamp }: { taskKey: string; scope: string; name?: string; stamp?: Pick<MemoryWrite, 'by' | 'source' | 'story' | 'from' | 'metadata'> }): Tool => ({
  name,
  description: 'Note something the person said is not settled yet, so a later conversation can come back to it: a promise either of you made, an answer being waited for, a quarrel not made up. How strongly they feel is not the test. A promise said flatly is one; '
    + 'a strong feeling about something that is over is not. If you are not sure it is unsettled, ask them instead of noting it.',
  parameters: {
    type: 'object', required: ['matter'], properties: {
      matter: { type: 'string', description: 'What is unsettled, in one short sentence and the person\'s own language.' },
      from: { type: 'string', description: 'Only if they gave a time: the date before which there is nothing to ask, such as 2026-03-06.' },
    },
  },
  run: (given) => answered(async () => {
    const asked = new Given(given), content = asked.needed('matter', 'what is unsettled'), day = asked.text('from'), from = day !== undefined && /^\d{4}-\d\d-\d\d$/.test(day) ? day : asked.date('from'), { id } = await book.open({ ...stamp, taskKey, scope, content }, { from })
    return { id, open: content, from: day }
  }),
})

/** Matters as a block for the beginning of a conversation, a line for each; nothing where there are none. */
export const tellMatters = (matters: Pick<Matter, 'headline' | 'content'>[], heading = '## Still unsettled, as they were told to you. Bring one up only where it fits'): string =>
  (matters.length === 0 ? '' : `${heading}\n${matters.map((m) => `- ${oneLine(m.content ?? m.headline)}`).join('\n')}`)

function startOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number), start = new Date(year!, month! - 1, date), is = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  if (is !== day) throw new RangeError(`'${day}' is no day such as 2026-03-02`)
  return start
}
