// What a dream reads: what was written since the last one, each beside what is nearest to it among what was read before. So a night costs what the day added, and not what the
// memory holds.

import { inTime } from '../entries.ts'
import type { Memory } from '../memory.ts'
import type { MemoryItem, Where } from '../types.ts'

/** How many entries read before each new one brings along, and of how many entries read at once one is an earlier dream. */
const nearestToEach = 3
const entriesPerDream = 66
/** What an entry costs beside its words. */
const overhead = 60
/** How near a tie makes two entries: 1 where it is not named here. What is only alike is found by its words. */
const nearness: Record<string, number> = { precedes: 0.05, follows: 0.05, 'precedes-in-thread': 2, 'follows-in-thread': 2, resembles: 0 }
/** Ties that do not say two entries were connected by somebody. */
const unsaid = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread', 'recalled-with', 'resembles', 'shares-subject', 'comes-from', 'led-to']

export interface Reading {
  /** What it is told of: originals, those that were read before among them, and earlier dreams, each with the `originals` it was made from. */
  rows: { item: MemoryItem; linked: number[]; known?: true; originals?: number[] }[]
  /** Those it reads for the first time, or once more since something made of them holds no longer. */
  read: number[]
  /** Of the earlier dreams that hold no longer, those whose originals it has read once more. */
  anew: number[]
  unread: number
}

export interface Book {
  /** What the dreams of this direction have read. */
  read: Set<number>
  /** What they wrote and is told still. */
  dreams: MemoryItem[]
  /** What they wrote and holds no longer, or is gone, each with the entries it was made of: these are read again, together where they fit. */
  again: { id: number; originals: number[] }[]
}

export async function nextReading(memory: Memory, which: { taskKey: string; scope?: string; where?: Where; entries: number; characters: number; newest: boolean }, { read: known, dreams, again }: Book): Promise<Reading> {
  const { taskKey, scope, where, entries, characters, newest } = which, cost = (i: MemoryItem) => i.content!.length + overhead
  const all = (await memory.entries({ taskKey, scope, validity: 'current', where: (e) => !e.derived && (where ? where(e) : !e.apart) })).filter((i) => cost(i) <= characters)
  const readable = new Map(all.map((i) => [i.id, i])), fresh = new Set(all.map((i) => i.id).filter((id) => !known.has(id))), unread = [...fresh]
  if (newest) unread.reverse()

  const rows = new Map<number, MemoryItem>()
  let spent = 0
  function take(...ids: number[]): boolean {
    const items = [...new Set(ids)].filter((id) => !rows.has(id)).map((id) => readable.get(id)!)
    if (rows.size + items.length > entries || spent + items.reduce((sum, i) => sum + cost(i), 0) > characters) return false
    for (const item of items) rows.set(item.id, item), spent += cost(item)
    return true
  }
  /** What shares words with an entry, or is tied to it, the nearest first. No model is asked, and nothing that a dream made of an entry brings it nearer. */
  async function near(id: number): Promise<number[]> {
    const found = new Map<number, number>(), add = (other: number, weight: number) => { if (weight > 0) found.set(other, (found.get(other) ?? 0) + weight) }
    const { items } = await memory.recall({ taskKey, scope, query: rows.get(id)!.content, lens: 'lookup', derived: 'nothing', channels: ['words'], limit: nearestToEach * 4, where: (e) => e.id !== id && readable.has(e.id) })
    for (const i of items) add(i.id, i.relevance)
    for (const { from, to, kind } of await memory.ties([id])) if (from === id) add(to, nearness[kind] ?? 1)
    return [...found].filter(([other]) => other !== id && readable.has(other)).sort((a, b) => b[1] - a[1]).map(([other]) => other)
  }

  // an earlier dream comes back with all it came from, so that it can be bettered, or found wrong
  const reopened: Reading['rows'] = []
  function reopen(ids: number[]): void {
    for (const dream of dreams) {
      if (reopened.length >= Math.max(1, Math.floor(entries / entriesPerDream))) return
      const originals = dream.from!.filter((id) => !dreams.some((d) => d.id === id))
      if (originals.some((id) => ids.includes(id)) && originals.every((id) => readable.has(id)) && take(...originals)) reopened.push({ item: dream, linked: [], originals })
    }
  }

  const anew: number[] = []
  for (const { id, originals } of again) {
    const group = originals.filter((original) => readable.has(original))
    // where less is read at once than there was then, as much of it as there is room for: what is left stays unread
    if (group.length > 0 && (take(...group) || (rows.size === 0 && group.filter((original) => take(original)).length > 0))) anew.push(id)
  }
  let related: number[] = [], isFirst = true
  const next = () => (newest ? undefined : related.find((id) => fresh.has(id) && !rows.has(id))) ?? unread.find((id) => !rows.has(id))
  for (let id = next(); id !== undefined && take(id); id = next()) {
    const others = known.size > 0 || isFirst ? await near(id) : []
    if (isFirst) {
      related = others
      if (dreams.length > 0) reopen([id, ...others.filter((other) => known.has(other)).slice(0, nearestToEach)])
      isFirst = false
    }
    for (const other of others.filter((other) => known.has(other) && !rows.has(other)).slice(0, nearestToEach)) take(other)
  }

  const chosen = inTime([...rows.values()]), ids = new Set(chosen.map((i) => i.id)), ties = (await memory.ties([...ids])).filter((t) => !unsaid.includes(t.kind) && ids.has(t.from) && ids.has(t.to))
  const linked = (id: number) => [...new Set(ties.flatMap((t) => (t.from === id ? [t.to] : t.to === id ? [t.from] : [])))]
  const read = chosen.filter((i) => fresh.has(i.id)).map((i) => i.id)
  return { rows: [...chosen.map((item) => ({ item, linked: linked(item.id), ...(fresh.has(item.id) ? {} : { known: true as const }) })), ...reopened], read, anew, unread: fresh.size - read.length }
}
