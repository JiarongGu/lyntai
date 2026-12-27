// Looking back on one thing that went on, from its beginning to its end, over a memory and from outside of it.
//
// Only what somebody stated makes a story: the name an entry gives, what it came from, what replaced it, how a matter ended. What was merely written next to an entry, or found together with it,
// does not: that is what `wander` follows. Nothing is stored a second time for this, nothing is searched for once an entry of it is known, and looking back changes nothing.

import { dayOf, inTime, oneLine, whenOf } from './entries.ts'
import { answered, Given, Mistake } from './given.ts'
import type { Memory } from './memory.ts'
import type { MemoryItem, Tool, Where } from './types.ts'

/**
 * What holds a story together: what is written for `from`, what is yours to state of two entries, and what the .NET library's samples wrote of a matter and its end. That one entry replaced
 * another does as well.
 */
const storyTies = ['comes-from', 'led-to', 'same-story', 'left-open-by', 'settles']
/** From how many of the entries that match a topic it looks further. */
const mostMatches = 20

/** The entries of one thing that went on, in the order they happened, each whole and whether or not it still holds. */
export interface Story {
  /** Missing where entries came from one another and none names a story. */
  name?: string
  items: MemoryItem[]
  /** How many more there are, past the `limit`. */
  more: number
}

export interface RetraceQuery {
  taskKey: string
  /** What it was about: words of any of its entries, or its name. */
  query?: string
  /** Any entry of it, such as one a walk came upon. */
  id?: number
  /** The most entries to return: all when left out. What matched stays, then how each story ended, its own entries, and the nearest of the rest. */
  limit?: number
  /** Shows only the entries of which this is true. */
  where?: Where
  /** Follows these kinds of `links` into other stories as well, such as a `reminds-of`. They come after. */
  links?: string[]
}

/**
 * Brings back the whole of each story a topic or an entry belongs to, the best match's first. An entry that names no story comes with what it came from and what it led to. What belongs together is yours to
 * say: by `story` and `from` in a write, by a `link` of kind `same-story` later. A topic that is part of no story finds none, and an entry that is, itself alone.
 */
export async function retrace(memory: Memory, { taskKey, query, id, limit = Infinity, where, links = [] }: RetraceQuery): Promise<Story[]> {
  const known = new Map<number, MemoryItem>()
  /** Those of these entries that can be part of a story: all but what was derived from it. */
  async function load(ids: number[]): Promise<MemoryItem[]> {
    const missing = ids.filter((i) => !known.has(i))
    if (missing.length > 0) for (const item of await memory.entries({ taskKey, ids: missing })) known.set(item.id, item)
    return ids.flatMap((i) => known.get(i) ?? []).filter((i) => !i.derived)
  }
  /** The other end of every tie that holds a story together. One that was stated from one end alone counts from both. */
  async function tiesOf(ids: number[]): Promise<{ at: number; other: number; kind: string }[]> {
    const own = new Set(ids), stated = (await memory.ties(ids, storyTies)).flatMap(({ from, to, kind }) =>
      [...(own.has(from) ? [{ at: from, other: to, kind }] : []), ...(own.has(to) && kind !== 'comes-from' && kind !== 'led-to' ? [{ at: to, other: from, kind }] : [])])
    const versions = (await load(ids)).flatMap((i) => [i.validity?.supersededBy, ...(i.earlier ?? []).map((e) => e.id)].flatMap((other) => (other === undefined ? [] : [{ at: i.id, other, kind: '' }])))
    return [...stated, ...versions]
  }

  /**
   * All that belongs with these entries and to no other story: what they came from, what replaced any of it, and what was made of it alone. What was made of other things as well may be a summary of many, and
   * belongs only where it names the story; from an entry in no story, what was made of that very entry is all there is to go by.
   */
  async function gather(start: MemoryItem[], name: string | undefined): Promise<Set<number>> {
    const found = new Set<number>()
    for (let frontier = new Map(start.map((i) => [i.id, true])); frontier.size > 0;) {
      for (const at of frontier.keys()) found.add(at)
      const ties = await tiesOf([...frontier.keys()]), next = new Map<number, boolean>(), items = new Map((await load(ties.map((t) => t.other))).map((i) => [i.id, i]))
      for (const { at, other, kind } of ties) {
        const item = items.get(other), isWhole = frontier.get(at)!
        if (!item || found.has(other)) continue
        if (item.story !== undefined && item.story !== name) {
          // what an entry in no story came from is told, and leads no further
          if (name === undefined && isWhole && kind === 'comes-from') found.add(other)
          continue
        }
        if (kind === 'led-to' && item.story === undefined && (name !== undefined || !isWhole) && !item.from?.every((source) => found.has(source))) continue
        next.set(other, next.get(other) || (kind === '' ? isWhole : kind !== 'comes-from'))
      }
      frontier = next
    }
    return found
  }

  const gathered = new Map<string, Promise<Set<number>>>()
  function called(name: string): Promise<Set<number>> {
    const ids = gathered.get(name) ?? memory.entries({ taskKey, story: name }).then((items) => { for (const i of items) known.set(i.id, i); return gather(items.filter((i) => !i.derived), name) })
    gathered.set(name, ids)
    return ids
  }

  /** The names of the stories nearest to an entry that names none. */
  async function namesNear(item: MemoryItem): Promise<string[]> {
    const seen = new Set([item.id])
    for (let frontier = [item]; frontier.length > 0;) {
      frontier = await load([...new Set((await tiesOf(frontier.map((i) => i.id))).map((t) => t.other).filter((i) => !seen.has(i)))])
      for (const i of frontier) seen.add(i.id)
      const names = new Set(frontier.flatMap((i) => i.story ?? []))
      if (names.size > 0) return [...names]
    }
    return []
  }

  const stories = new Map<string, { name?: string; ids: Set<number>; isBeyond: boolean }>()
  async function open(at: number, isBeyond = false): Promise<void> {
    const [item] = await load([at]), found = []
    if (!item) return
    for (const name of item.story === undefined ? await namesNear(item) : [item.story]) found.push({ name, ids: await called(name) })
    const own = found.filter((s) => s.ids.has(at))
    for (const { name, ids } of own) if (!stories.has(`=${name}`)) stories.set(`=${name}`, { name, ids, isBeyond })
    if (own.length === 0 && ![...stories.values()].some((s) => s.ids.has(at))) stories.set(`#${at}`, { ids: await gather([item], undefined), isBeyond })
  }

  const said = query?.trim() ?? '', isNamed = id === undefined && said !== '' ? (await called(said)).size > 0 : false
  const matches = id !== undefined ? [id] : isNamed || said === '' ? [] : await matching(memory, taskKey, said)
  if (isNamed) stories.set(`=${said}`, { name: said, ids: await called(said), isBeyond: false })
  for (const at of matches) await open(at)
  if (links.length > 0) {
    for (const { ids, name } of [...stories.values()]) for (const { from, to } of await memory.ties([...ids], links)) for (const at of [from, to]) if (!ids.has(at) || known.get(at)?.story !== name) await open(at, true)
  }

  const hits = new Set(matches), told = [...stories.values()].map(({ name, ids, isBeyond }) => {
    const items = inTime([...ids].map((i) => known.get(i)!)).filter((i) => !where || where({ ...i, content: i.content! })), ends = items.findLast((i) => name !== undefined && i.story === name)
    const places = items.flatMap((i, at) => (hits.has(i.id) ? [at] : []))
    // when there are too many: what matched, how it ended, the entries that name the story, and what lies nearest in time
    const entries = items.map((item, at) => ({
      item, rank: (isBeyond ? 4 : 0) + (hits.has(item.id) ? 0 : item === ends ? 1 : name !== undefined && item.story === name ? 2 : 3), far: places.length > 0 ? Math.min(...places.map((p) => Math.abs(p - at))) : items.length - at,
    }))
    return { name: items.some((i) => i.story === name) ? name : undefined, entries }
  }).filter((s) => s.entries.length > 1 || s.name !== undefined || id !== undefined)
  const kept = new Set(told.flatMap((s) => s.entries).sort((a, b) => a.rank - b.rank || a.far - b.far).slice(0, limit))
  // what is known of each goes by `where` as well, such as what it took the place of
  const shown = where && new Map((await memory.entries({ taskKey, ids: [...kept].map((e) => e.item.id), where })).map((i) => [i.id, i]))
  return told.map(({ name, entries }) => {
    const items = entries.filter((e) => kept.has(e)).flatMap((e) => (shown ? shown.get(e.item.id) ?? [] : e.item))
    return { ...(name === undefined ? {} : { name }), items, more: entries.length - items.length }
  }).filter((s) => s.items.length > 0)
}

/** The entries a topic is about, the best match first: those that name a story, and any other. What holds one word of a topic is about something else where another entry holds the topic. */
async function matching(memory: Memory, taskKey: string, query: string): Promise<number[]> {
  const find = async (where?: Where) => (await memory.recall({ taskKey, query, where, lens: 'lookup', derived: 'nothing', validity: 'history', limit: mostMatches })).items
  const found = [...new Map([...await find((e) => e.story !== undefined), ...await find((e) => !e.derived)].map((i) => [i.id, i])).values()], best = found.reduce((most, i) => Math.max(most, i.score ?? 0), 0)
  if (best === 0) return found.slice(0, 3).map((i) => i.id)
  return found.filter((i) => i.score! >= (best * 2) / 3).sort((a, b) => b.score! - a.score!).slice(0, mostMatches).map((i) => i.id)
}

export interface StoryName {
  name: string
  entries: number
  /** When the first and the latest of them happened. */
  first: Date
  latest: Date
}

/** The names stories have, the one last added to first: the name to use again for the same one. */
export async function stories(memory: Memory, taskKey: string, { where }: { where?: Where } = {}): Promise<StoryName[]> {
  const items = await memory.entries({ taskKey, where: (e) => e.story !== undefined && !e.derived && (where?.(e) ?? true) })
  return [...Map.groupBy(items, (i) => i.story!)].map(([name, own]) => ({ name, entries: own.length, first: whenOf(own[0]!), latest: whenOf(own.at(-1)!) }))
    .sort((a, b) => b.latest.getTime() - a.latest.getTime() || (a.name < b.name ? -1 : 1))
}

/** A tool with which a language model looks back by itself. It changes nothing. `limit` is the most entries it is told, 20 when left out. */
export const retraceTool = (memory: Memory, { taskKey, name = 'look_back', limit = 20, where }: { taskKey: string; name?: string; limit?: number; where?: Where }): Tool => ({
  name,
  description: 'Look back on one thing from its beginning to its end: how it went and how it was for whom, as it was said, each with its day, oldest first. Give a topic, or the \'id\' of any entry that belongs to it. '
    + 'It is what was said then. It does not say how anybody feels now, and what was no longer so later on says so.',
  parameters: {
    type: 'object', properties: {
      topic: { type: 'string', description: 'What to look back on, in a word or two the person would have used.' }, id: { type: 'integer', description: 'In place of a topic, an entry that you were told of.' },
    },
  },
  run: (given) => answered(async () => {
    const asked = new Given(given), id = asked.number('id'), query = asked.text('topic')
    if (id === undefined && query === undefined) throw new Mistake('say in \'topic\' what to look back on, or give the \'id\' of an entry')
    const found = await retrace(memory, { taskKey, id, query, limit, where }), more = found.reduce((sum, s) => sum + s.more, 0)
    return found.length === 0 ? { found: 'nothing that is kept belongs to this' } : `${tellStories(found)}${more > 0 ? `\n… and ${more} more that lie farther off` : ''}`
  }),
})

/** Stories as a block for a prompt, a dated line for each entry, so that what somebody felt then is not taken for what they feel now; with why one holds no longer, where somebody said so. */
export const tellStories = (stories: Story[], heading = '## How it was, as said on each day, one thing at a time and oldest first. It does not say how they feel now'): string =>
  (stories.length === 0 ? '' : [heading, ...stories.flatMap(({ items }) => items.map((i) => {
    const { endedReason } = i.validity ?? {}, notes = [i.story, i.note, i.source, endedReason && `no longer so: ${endedReason}`].filter(Boolean).join('; ')
    return `- ${dayOf(whenOf(i))} ${oneLine(`${i.by ? `${i.by}: ` : ''}${i.content!}${notes ? ` (${notes})` : ''}`)}`
  }))].join('\n'))
