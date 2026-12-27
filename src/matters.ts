// Explicit reminders for unresolved questions and promises. Only the application decides when to raise or settle them.

import { randomUUID } from 'node:crypto'
import { oneLine } from './entries.ts'
import { answered, Given, keptUnseen } from './given.ts'
import type { Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite, Tool, Where } from './types.ts'

/** How it is written in an entry's `recheck`, and what goes before its `occurrence`, so that an event told in the same words is another entry. */
const mark = 'open-matter'

export interface Matter extends MemoryItem {
  /** Earliest time to bring up this matter. */
  opens?: Date
  /** Last time someone actually raised it. */
  raised?: Date
}

/** Read the reminder and last mention from an open matter. Returns `undefined` for an ended or unmarked entry. */
export function matterOf(item: MemoryItem, now = new Date()): Matter | undefined {
  const { recheck, confirmed, validity } = item, from = recheck?.startsWith(`${mark};from=`) ? new Date(recheck.slice(mark.length + 6)) : undefined
  if ((recheck !== mark && (!from || Number.isNaN(from.getTime()))) || (validity?.end && validity.end <= now)) return undefined
  return { ...item, ...(from ? { opens: from } : {}), ...(confirmed ? { raised: confirmed } : {}) }
}

/** Pass the matter you read to check its revision before modifying it. */
export type Read = Pick<MemoryItem, 'id' | 'taskKey'> & { revision?: number }

/** Track explicitly open questions and promises in this memory. The clock defaults to system time. */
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
     * Open a matter or refresh a matching open one. Set `from` to a Date or local YYYY-MM-DD string. Reuse the
     * existing reminder by omitting `from`. Choose a new occurrence after resolution. With `where`, a hidden matter
     * is never the matching one.
     */
    async open(write: MemoryWrite, { from, where }: { from?: string | Date; where?: Where } = {}): Promise<{ id: number }> {
      const { taskKey, scope, content, occurrence } = write, held = sameAs(write, await all({ taskKey, scope, where }))
      if (!held && occurrence !== undefined && (await memory.entries({ taskKey, scope, occurrence: `${mark}/${occurrence}`, where: (e) => e.content === content })).length > 0) {
        throw new Error(`the matter told as '${occurrence}' is over; under another occurrence it is open again`)
      }
      const opens = from === undefined ? held?.opens : typeof from === 'string' ? startOf(from) : from
      const { id } = await memory.remember({ ...write, occurrence: held?.occurrence ?? `${mark}/${occurrence ?? randomUUID()}`, recheck: opens ? `${mark};from=${opens.toISOString().replace('Z', '0000+00:00')}` : mark })
      return { id }
    },

    /** List all open matters, including those scheduled for later. */
    all,

    /**
     * Return up to 10 due matters by default, never raised first. Supply `quietDays` as a number or function. An
     * agreed later reminder overrides the quiet period. This read makes no changes.
     */
    async due({ quietDays, limit = 10, ...which }: { taskKey: string; scope?: string; quietDays: number | ((matter: Matter) => number); limit?: number; where?: Where }): Promise<Matter[]> {
      const at = now().getTime(), quiet = (m: Matter) => (typeof quietDays === 'number' ? quietDays : quietDays(m)) * 86_400_000
      const due = (await all(which)).filter(({ opens, raised, ...m }) => !(opens && opens.getTime() > at) && (!raised || (opens !== undefined && opens > raised) || raised.getTime() + quiet({ ...m, opens, raised }) <= at))
      const turn = (m: Matter) => (m.raised ?? m.opens)?.getTime() ?? Infinity
      return due.sort((a, b) => Number(a.raised !== undefined) - Number(b.raised !== undefined) || turn(a) - turn(b) || a.id - b.id).slice(0, limit)
    },

    /** Record an actual mention. Returns false for a closed, missing or stale matter. */
    raised: ({ id, taskKey, revision }: Read): Promise<boolean> => memory.change((change) => {
      const entry = change.entry(id)
      if (!entry?.recheck?.startsWith(mark) || entry.taskKey !== taskKey || (revision !== undefined && entry.revision !== revision) || (entry.validity?.end && entry.validity.end <= now())) return false
      change.confirm(id, { taskKey, at: now() })
      return true
    }),

    /**
     * End the matter and write a separate outcome atomically. Returns the outcome ID or `undefined` for a stale or
     * ended matter.
     */
    settle: ({ id, taskKey, revision }: Read, outcome: Omit<MemoryWrite, 'taskKey'>): Promise<number | undefined> => memory.change((change) => {
      const entry = change.entry(id)
      if (entry?.taskKey !== taskKey || entry.validity?.end || (revision !== undefined && entry.revision !== revision)) return undefined
      return change.remember({ ...outcome, taskKey, occurrence: outcome.occurrence ?? randomUUID(), supersedes: [...outcome.supersedes ?? [], id] })
    }),

    /** End the matter with a reason and no outcome entry. Returns whether it changed. */
    drop: ({ id, taskKey, revision }: Read, reason: string): Promise<boolean> => memory.change((change) =>
      (revision === undefined || change.entry(id)?.revision === revision) && change.end(id, { taskKey, reason })),
  }
}

export type Matters = ReturnType<typeof openMatters>

/**
 * Create the `note_unsettled` tool. It can open matters. Use the separate end tool for reviewed closure
 * proposals. Pass the same `where` as to the other tools, so that the model learns of no hidden matter.
 */
export const matterTool = (book: Pick<Matters, 'open'> & Partial<Pick<Matters, 'all'>>, { taskKey, scope, name = 'note_unsettled', stamp, where }: { taskKey: string; scope: string; name?: string; stamp?: Pick<MemoryWrite, 'by' | 'source' | 'story' | 'from' | 'metadata'>; where?: Where }): Tool => ({
  name,
  description: 'Note something the person said is not settled yet, so a later conversation can come back to it: a promise either of you made, an answer being waited for, a quarrel not made up. How strongly they feel is not the test. A promise said flatly is one; '
    + 'a strong feeling about something that is over is not. If you are not sure it is unsettled, ask them instead of noting it. It comes up again until it is ended by its \'id\': do that as soon as you hear that it is settled.',
  parameters: {
    type: 'object', required: ['matter'], properties: {
      matter: { type: 'string', description: 'What is unsettled, in one short sentence and the person\'s own language.' },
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
export const tellMatters = (matters: (Pick<Matter, 'headline' | 'content'> & { id?: number })[], heading = '## Still unsettled, as they were told to you. Bring one up only where it fits'): string =>
  (matters.length === 0 ? '' : `${heading}\n${matters.map((m) => `- ${m.id === undefined ? '' : `[${m.id}] `}${oneLine(m.content ?? m.headline)}`).join('\n')}`)

function startOf(day: string): Date {
  const [year, month, date] = day.split('-').map(Number), start = new Date(year!, month! - 1, date), is = [start.getFullYear(), start.getMonth() + 1, start.getDate()].map((n) => String(n).padStart(2, '0')).join('-')
  if (is !== day) throw new RangeError(`'${day}' is no day such as 2026-03-02`)
  return start
}
