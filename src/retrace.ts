// Looking back on one thing that went on. Only what somebody stated makes a story: the name an entry gives, what it came from, what
// replaced it, what was left open by it. What was merely written next to an entry, or found together with it, does not.

import { wantedBy, whenOf } from './items.ts'
import { isDreamt, saidIn } from './notes.ts'
import { narrow } from './search-terms.ts'
import type { Node, Store } from './store.ts'
import type { RetraceQuery, StoryName, Where } from './types.ts'

/**
 * What holds a story together. The first two are written for `from`, the last for what settles a follow-up; `same-story` is for the
 * application to state of two entries, and stands in files of the .NET library's samples, as the fourth does.
 */
const storyTies = ['comes-from', 'led-to', 'same-story', 'left-open-by', 'settles']
/** From how many of the entries that match a topic it looks further. */
const mostMatches = 20

export interface Told {
  name?: string
  nodes: Node[]
  more: number
}

const storyOf = (node: Pick<Node, 'metadata'>): string | undefined => saidIn(node.metadata).story

const inTime = (a: Node, b: Node): number => whenOf(a).getTime() - whenOf(b).getTime() || a.id - b.id

/** The stories a topic or an entry belongs to, the best match's first. `alike` finds entries by meaning where no word matches. */
export function retrace(store: Store, { taskKey, query = '', id, limit = Infinity, where, links = [] }: RetraceQuery, alike: () => number[], now: Date): Told[] {
  const known = new Map<number, Node>(), standing = new Map<number, number>(), wanted = wantedBy(where, now)
  /**
   * Those of these entries that can be part of a story: all but what dreams wrote of it. The way goes through what is gone as it did before, and a place
   * is what stands in it, which is of the same story, by a number of its own.
   */
  const load = (ids: Iterable<number>): Node[] => {
    const all = [...new Set(ids)], missing = all.filter((i) => !known.has(i))
    if (missing.length > 0) {
      const tellers = [...store.tellers(missing)].flatMap(([place, teller]) => (teller === undefined ? [] : [[place, teller] as const]))
      for (const node of store.some([...missing, ...tellers.map(([, teller]) => teller)])) known.set(node.id, node)
      for (const [place, teller] of tellers) known.set(place, { ...known.get(teller)!, id: place }), standing.set(place, teller)
    }
    return all.flatMap((i) => known.get(i) ?? []).filter((n) => n.taskKey === taskKey && (n.standing ?? 'beside') === 'beside' && !isDreamt(n.kind))
  }
  const tiesOf = (ids: number[]) => [...store.ties(ids, storyTies), ...store.versions(ids).map((v) => ({ ...v, kind: '' }))]

  /**
   * All that belongs with these entries and to no other story: what they came from, what replaced any of it, and what was made of it
   * alone. What was made of other things as well may be a summary of many, and belongs only where it names the story; from an entry in no
   * story, what was made of that very entry is all there is to go by.
   */
  function gather(start: Node[], name: string | undefined): Set<number> {
    const found = new Set<number>()
    for (let frontier = new Map(start.map((n) => [n.id, true])); frontier.size > 0;) {
      for (const at of frontier.keys()) found.add(at)
      const ties = tiesOf([...frontier.keys()]), next = new Map<number, boolean>()
      const nodes = new Map(load(ties.map((t) => t.other)).map((n) => [n.id, n]))
      const sources = Map.groupBy(store.ties(ties.filter((t) => t.kind === 'led-to').map((t) => t.other), ['comes-from']), (t) => t.id)
      for (const { id: at, other, kind } of ties) {
        const node = nodes.get(other), whole = frontier.get(at)!, story = node && storyOf(node)
        if (!node || found.has(other)) continue
        if (story !== undefined && story !== name) {
          // what an entry in no story came from is told, and leads no further
          if (name === undefined && whole && kind === 'comes-from') found.add(other)
          continue
        }
        const alone = () => sources.get(other)?.every((source) => found.has(source.other))
        if (kind === 'led-to' && story === undefined && (name !== undefined || !whole) && !alone()) continue
        next.set(other, next.get(other) || (kind === '' ? whole : kind !== 'comes-from'))
      }
      frontier = next
    }
    return found
  }

  const gathered = new Map<string, Set<number>>()
  function named(name: string): Set<number> {
    const ids = gathered.get(name) ?? gather(load(store.naming(taskKey, name)).filter((n) => storyOf(n) === name), name)
    gathered.set(name, ids)
    return ids
  }

  /** The names of the stories nearest to an entry that names none. */
  function namesNear(node: Node): string[] {
    const seen = new Set([node.id])
    for (let frontier = [node]; frontier.length > 0;) {
      frontier = load(tiesOf(frontier.map((n) => n.id)).map((t) => t.other).filter((i) => !seen.has(i)))
      for (const n of frontier) seen.add(n.id)
      const names = new Set(frontier.map(storyOf).filter((name) => name !== undefined))
      if (names.size > 0) return [...names]
    }
    return []
  }

  const stories = new Map<string, { name?: string; ids: Set<number>; beyond: boolean }>()
  function open(at: number, beyond = false): void {
    const node = load([at])[0] ?? store.some([at]).find((n) => n.taskKey === taskKey)
    if (!node) return
    const own = storyOf(node)
    const found = (own === undefined ? namesNear(node) : [own])
      .map((name) => ({ name, ids: named(name) })).filter((s) => s.ids.has(at))
    for (const { name, ids } of found) if (!stories.has(`=${name}`)) stories.set(`=${name}`, { name, ids, beyond })
    if (found.length > 0 || [...stories.values()].some((s) => s.ids.has(at))) return
    known.set(node.id, node)
    stories.set(`#${at}`, { ids: gather([node], undefined), beyond })
  }

  const said = query.trim()
  const matches = id !== undefined ? [id] : said && named(said).size > 0 ? said : matching(store, taskKey, said, alike, (ids) => {
    if (!where) return ids.slice(0, mostMatches)
    // those that are shown first, but a story may be found by what is not
    const [shown, others] = [true, false].map((show) => load(ids).filter((n) => wanted(n) === show).slice(0, mostMatches).map((n) => n.id)) as [number[], number[]]
    return [...shown, ...others]
  })
  if (typeof matches === 'string') stories.set(`=${matches}`, { name: matches, ids: named(matches), beyond: false })
  else for (const at of matches) open(at)
  if (links.length > 0) for (const { ids } of [...stories.values()]) for (const { other } of store.ties(ids, links)) open(other, true)

  const hits = new Set(typeof matches === 'string' ? [] : matches)
  const told = [...stories.values()].map(({ name, ids, beyond }) => {
    const nodes = [...new Set([...ids].map((i) => standing.get(i) ?? i))].map((i) => known.get(i)!).filter(wanted).sort(inTime)
    const ends = nodes.findLast((n) => name !== undefined && storyOf(n) === name)
    const places = nodes.flatMap((n, i) => (hits.has(n.id) ? [i] : []))
    // when there are too many: what matched, how it ended, the entries that name the story, and what lies nearest in time
    const entries = nodes.map((node, i) => ({
      node,
      rank: (beyond ? 4 : 0) + (hits.has(node.id) ? 0 : node === ends ? 1 : name !== undefined && storyOf(node) === name ? 2 : 3),
      far: places.length > 0 ? Math.min(...places.map((p) => Math.abs(p - i))) : nodes.length - i,
    }))
    return { name: nodes.some((n) => storyOf(n) === name) ? name : undefined, entries }
  })
  const kept = new Set(told.flatMap((s) => s.entries).sort((a, b) => a.rank - b.rank || a.far - b.far).slice(0, limit))
  return told.map(({ name, entries }) => {
    const nodes = entries.filter((e) => kept.has(e)).map((e) => e.node)
    return { name, nodes, more: entries.length - nodes.length }
  }).filter((s) => s.nodes.length > 0)
}

/** The entries a topic is about, the best match first, or the name of the story it names. */
function matching(store: Store, taskKey: string, query: string, alike: () => number[], best: (ids: number[]) => number[]): number[] | string {
  const topic = folded(query)
  if (topic === '') return []
  const entries = store.belonging(taskKey, storyTies, true).map((e) => ({ ...e, story: storyOf(e) }))
  const name = entries.find((e) => e.story !== undefined && folded(e.story) === topic)?.story
  if (name !== undefined) return name
  const words = [...new Set(topic.match(/\p{Lo}{2,}|[\p{Lu}\p{Ll}\p{Lt}\p{Lm}\p{N}]{2,}/gu) ?? [topic])]
  const found = entries.map((e) => ({ id: e.id, share: shareHeld(words, folded(`${e.story ?? ''}\n${e.text}`)) })).filter((e) => e.share > 0)
  if (found.length === 0) {
    const among = new Set(entries.map((e) => e.id))
    return best(alike().filter((id) => among.has(id)).slice(0, 3))
  }
  // what holds one word of a topic is about something else where another entry holds the topic
  const least = found.reduce((most, f) => Math.max(most, f.share), 0) * 2 / 3
  return best(found.filter((f) => f.share >= least).sort((a, b) => b.share - a.share || b.id - a.id).map((f) => f.id))
}

const folded = (text: string): string => narrow(text).toLowerCase()

/**
 * How much of a topic a text holds. A word counts whole. A stretch of Chinese counts by its pairs as well, when they cover a third of
 * it or stand in two places, so that one common pair in a long sentence is no match.
 */
function shareHeld(words: string[], text: string): number {
  let held = 0
  for (const word of words) {
    if (text.includes(word)) held += word.length
    else if (/^\p{Lo}/u.test(word)) {
      let covered = 0, places = 0, last = -1
      for (let i = 0; i + 1 < word.length; i++) {
        if (!text.includes(word.slice(i, i + 2))) continue
        if (i > last) places++
        covered += i > last ? 2 : 1
        last = i + 1
      }
      if (covered * 3 >= word.length || places > 1) held += covered
    }
  }
  return held / words.reduce((sum, word) => sum + word.length, 0)
}

/** The names in use, the story with the latest entry first. */
export function storyNames(store: Store, taskKey: string, where: Where | undefined, now: Date): StoryName[] {
  const all = store.belonging(taskKey, []), shown = where && new Set(store.some(all.map((e) => e.id)).filter(wantedBy(where, now)).map((n) => n.id))
  const entries = all.filter((e) => !shown || shown.has(e.id)).map((e) => ({ name: storyOf(e), at: whenOf(e) })).filter((e) => e.name !== undefined)
  return [...Map.groupBy(entries, (e) => e.name!)].map(([name, own]) => {
    const times = own.map((e) => e.at.getTime())
    return { name, entries: own.length, first: new Date(Math.min(...times)), latest: new Date(Math.max(...times)) }
  }).sort((a, b) => b.latest.getTime() - a.latest.getTime() || (a.name < b.name ? -1 : 1))
}
