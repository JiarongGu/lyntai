// Which originals go into one prompt together, and the rows a model is given of them.

import type { Cancel } from '../core/models.ts'
import { linkKinds } from '../core/policies/contracts.ts'
import { foldCase, isBlank, substringTerms } from '../core/text/search-terms.ts'
import { jsonText, type JsonValue } from './json.ts'
import { displayText, keyOf, outputsOf, type DreamChange, type DreamGeneration, type DreamSource, type PlanOptions } from './records.ts'
import { isLong, lineBytes } from './shorten.ts'
import { rebuilding } from './words.ts'

/** What a dream starts from, wherever its originals are kept. */
export interface Ground {
  sources: readonly DreamSource[]
  /** What each source is now, by its key. */
  fingerprints: ReadonlyMap<string, string>
  /** Links between sources, by their keys. */
  links: readonly { from: string; to: string; kind: string }[]
  /** The dreams that hold until now, absent before the first one. */
  active?: DreamGeneration
  /** Sources that no dream has read as they are now, in their order. */
  unread: readonly string[]
  /** Texts that were found wrong. They aren't proposed again. */
  corrected: readonly string[]
  /** Other sources somebody relates to one. The model is told of these links, and nothing goes by them. */
  related?(source: DreamSource): Iterable<string>
  /** What the model that proposes is given of an original in place of its text. */
  headline?(source: DreamSource): string | undefined
  /** Keep a headline that was written for a source. `headline` gives it from then on. */
  keepHeadline?(source: DreamSource, headline: string): void | Promise<void>
  /** Have headlines written for these, as far as that can be done. */
  shorten?(sources: readonly DreamSource[]): Promise<void>
  /** Keys of the sources that a search by words finds for a text, without a model. */
  matching?(text: string, limit: number): Promise<string[]>
}

export interface Window {
  sources: DreamSource[]
  data: string
  /** Key of the retired dream it is to make anew. */
  rebuild?: string
  newest: boolean
}

/** Bytes of a compact window beside its rows. */
const wrapper = 128
/** Read neighbours of each new source, and reopened dreams per `measuredRows`, but at least one. The first is a share of any window, and the second was measured at this size. */
const nearestToEach = 3
/** Of these, the ones that are shown themselves with `throughDreams`. */
const nearestItself = 1
const measuredRows = 200

/** The words of a text. As in .NET, letters past U+FFFF are none. */
const spelledOf = (text: string): string[] => text.match(/(?:(?![\u{10000}-\u{10FFFF}])[\p{L}\p{N}_])+/gu) ?? []
/** Whatever their case. */
const wordsOf = (text: string): Set<string> => new Set(spelledOf(text).map(foldCase))
/** With the runs of characters in them that a search looks for. */
const runsOf = (text: string): Set<string> => new Set(spelledOf(text).flatMap((word) => [word, ...substringTerms(word)]).map(foldCase))
const shared = (words: ReadonlySet<string>, others: ReadonlySet<string>): string[] => [...words].filter((word) => others.has(word))
const best = <T>(all: readonly T[], score: (one: T) => number): { one: T; score: number }[] => all.map((one) => ({ one, score: score(one) })).sort((a, b) => b.score - a.score)

const dayText = ({ createdAt }: DreamSource): string => createdAt.toISOString().slice(0, 10)
const compactRow = (source: DreamSource, number: number, tells: { kind: boolean; date: boolean }, linked?: number[]): JsonValue => ({
  source: number, kind: tells.kind ? source.kind : undefined, date: tells.date ? dayText(source) : undefined, text: source.text, linked,
})
const gradeNames = { associative: 'Associative', authoritative: 'Authoritative' } as const
const fullRow = ({ kind, createdAt, sequence, revision, grade, text }: DreamSource, number: number): string =>
  jsonText({ source: number, kind, createdAt, sequence: sequence ?? null, revision: revision ?? null, grade: gradeNames[grade], text })

/** Links between sources in both directions: those that are there, those of earlier dreams, and those a host knows of. */
function linksOf({ sources, links, active, related }: Ground): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>(), of = (key: string) => map.get(key) ?? map.set(key, new Set()).get(key)!
  const add = (a: string, b: string) => { if (a !== b) of(a).add(b), of(b).add(a) }
  for (const { from, to, kind } of links) if (kind !== linkKinds.resembles) add(from, to)
  for (const { kind, evidence: [one, other, ...more] } of active ? outputsOf(active) : []) if (kind === 'link' && one && other && more.length === 0) add(one.key, other.key)
  if (related) for (const source of sources) for (const key of related(source)) add(source.key, key)
  return map
}

/** `previous` are the dreams that can be cited, by their keys. `room` is what is left of a prompt beside the instructions. */
export async function* windowsOf(ground: Ground, previous: ReadonlyMap<string, DreamChange>, options: PlanOptions, room: number, cancel?: Cancel): AsyncGenerator<Window, void> {
  const { active, unread: unreadKeys } = ground, { windowSize: limit, maxCalls, recipe, room: { sizeOf } } = options, { compactRows: isCompact, nearestOnly: isClose } = recipe
  const capacity = room - (isCompact ? wrapper : 0), linked = isCompact && recipe.linkedRows ? linksOf(ground) : undefined
  if (!(capacity > 0) || limit < 2) return

  /** A source as its row tells it. What takes the place of its originals has to keep each fact, so a fold reads them whole. */
  function toldOf(source: DreamSource): DreamSource {
    const headline = options.deleteOriginals || previous.has(source.key) ? undefined : ground.headline?.(source)
    return isBlank(headline) ? source : { ...source, text: headline! }
  }
  /** What a headline was asked for. It is asked for once in a dream, and what still has none is read whole. */
  const tried = new Set<string>()
  const lacksHeadline = (source: DreamSource): boolean => ground.shorten !== undefined && !previous.has(source.key) && !tried.has(source.key) && isLong(source, options) && toldOf(source) === source
  const sizes = new Map<string, number>()
  function rowSize(source: DreamSource): number {
    let size = sizes.get(source.key)
    if (size === undefined) {
      const links = linked?.get(source.key)?.size ?? 0, told = lacksHeadline(source) ? { ...source, text: ' '.repeat(lineBytes) } : toldOf(source)
      // each row it is linked to takes a number and a comma at most
      size = isCompact ? sizeOf(jsonText(compactRow(told, limit, { kind: true, date: true }), true)) + (links > 0 ? 12 + 4 * links : 0) : sizeOf(fullRow(told, limit))
      sizes.set(source.key, size)
    }
    return size
  }
  function dataOf(sources: readonly DreamSource[]): string {
    const rows = sources.map(toldOf)
    if (!isCompact) return `[${rows.map((source, i) => fullRow(source, i + 1)).join(',')}]`
    const isOne = (values: string[]) => new Set(values).size === 1, first = rows[0]!, tells = { kind: !isOne(rows.map((s) => s.kind)), date: !isOne(rows.map(dayText)) }
    const number = new Map(rows.map((source, i) => [source.key, i + 1]))
    const told = rows.map((source, i) => {
      const near = [...linked?.get(source.key) ?? []].flatMap((key) => number.get(key) ?? []).filter((n) => n !== i + 1).sort((a, b) => a - b)
      return compactRow(source, i + 1, tells, near.length > 0 ? near : undefined)
    })
    return jsonText({ same: { kind: tells.kind ? undefined : first.kind, date: tells.date ? undefined : dayText(first) }, rows: told }, true)
  }

  const pageOf = (change: DreamChange): DreamSource => ({ key: keyOf(change), kind: 'dream', text: displayText(change), createdAt: change.originDate ?? active!.proposedAt, grade: 'associative' })
  // a dream whose originals are deleted takes their place among them
  const ordered = [...ground.sources.toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime()), ...[...previous.values()].filter((dream) => dream.evidence.every((e) => e.quote === '')).map(pageOf)]
  const pending = new Map(ordered.filter((source) => sizeOf(source.text) <= capacity && source.kind.length <= capacity && rowSize(source) <= capacity).map((source) => [source.key, source]))
  const wordsIn = recipe.characterRuns ? runsOf : wordsOf, words = new Map([...pending.values()].map((source) => [source.key, wordsIn(source.text)])), frequency = new Map<string, number>()
  for (const some of words.values()) for (const word of some) frequency.set(word, (frequency.get(word) ?? 0) + 1)
  const dreamWords = new Map([...previous.values()].map((dream) => [dream, wordsIn(dream.text)]))
  /** With `throughDreams`, the dreams that weren't shown yet, and which of them tell of a source. */
  const untold = recipe.throughDreams ? new Set([...previous.values()].filter((dream) => dream.evidence.some((e) => e.quote !== ''))) : undefined
  const tellers = Map.groupBy([...untold ?? []].flatMap((dream) => dream.evidence.map(({ key }) => ({ key, dream }))), ({ key }) => key)
  const edges = Map.groupBy(ground.links.filter(({ kind }) => kind !== linkKinds.resembles).flatMap(({ from, to, kind }) => [{ from, to, kind }, { from: to, to: from, kind }]), ({ from }) => from)

  let windows = 0
  for (const { key, sources: keys } of options.deleteOriginals ? [] : active?.rebuilds ?? []) {
    cancel?.signal?.throwIfAborted()
    if (windows >= maxCalls) return
    const sources = ordered.filter((source) => keys.includes(source.key))
    if (sources.length !== keys.length || sources.length > limit || new Set(sources.map((s) => s.text)).size < 2) continue
    const data = dataOf(sources)
    if (sizeOf(data) + sizeOf(rebuilding) > capacity + 2) continue
    windows++
    yield { sources, data, rebuild: key, newest: false }
  }

  const deferred = active?.deferred ?? [], unread = recipe.increment ? new Set(unreadKeys) : undefined, isUnread = (source: DreamSource) => unread!.has(source.key)
  const reopened = Math.max(1, Math.floor(limit * nearestToEach / measuredRows))
  const turns = recipe.bothEnds
  let newest = turns && active?.oldestNext !== true

  /** What stands near a source by its links and by a search for its words. */
  async function nearTo(anchor: DreamSource): Promise<Map<string, number>> {
    const near = new Map<string, number>(), boost = (key: string, weight: number) => near.set(key, (near.get(key) ?? 0) + weight)
    for (const { to, kind } of edges.get(anchor.key) ?? []) {
      boost(to, kind === linkKinds.precedes || kind === linkKinds.follows ? 0.05 : kind === linkKinds.precedesInThread || kind === linkKinds.followsInThread ? 2 : 1)
    }
    if (ground.matching) for (const key of await ground.matching(anchor.text, limit)) boost(key, 1)
    cancel?.signal?.throwIfAborted()
    return near
  }
  /** A word counts for more the fewer sources have it. */
  const closeness = (anchor: DreamSource, near: ReadonlyMap<string, number>) => (source: DreamSource): number =>
    (near.get(source.key) ?? 0) + shared(words.get(source.key)!, words.get(anchor.key)!).reduce((sum, word) => sum + 1 / frequency.get(word)!, 0)
      + (anchor.sequence !== undefined && source.sequence !== undefined ? 0.1 / (1 + Math.abs(anchor.sequence - source.sequence)) : 0)
  function seedOf(): DreamSource | undefined {
    const all = [...pending.values()]
    if (unread) return newest ? all.findLast(isUnread) : all.find(isUnread)
    return (active && all.find((source) => !previous.has(source.key) && !Object.hasOwn(active.inputs, source.key))) ?? deferred.map((key) => pending.get(key)).find((source) => source !== undefined) ?? all[0]
  }

  while (pending.size > 0 && windows < maxCalls) {
    cancel?.signal?.throwIfAborted()
    const seed = seedOf()
    if (!seed) return
    const seedWords = words.get(seed.key)!, nearSeed = await nearTo(seed), affinity = closeness(seed, nearSeed), window = new Set<DreamSource>()
    let remaining = capacity
    const add = (source: DreamSource): boolean => {
      const size = rowSize(source)
      if (window.size === limit || size > remaining) return false
      remaining -= size + 1
      window.add(source)
      return true
    }
    const take = (source: DreamSource) => { if (add(source)) pending.delete(source.key) }
    add(seed), pending.delete(seed.key)

    const parents: DreamSource[] = [], told = new Set<string>()
    /** Show a dream without its originals. */
    const tell = (dream: DreamChange): boolean => {
      const page = pageOf(dream)
      if (!add(page)) return false
      untold!.delete(dream)
      parents.push(page)
      for (const { key } of dream.evidence) told.add(key)
      return true
    }
    /** Whether a dream in the window tells of a read original, or can be shown in its place. */
    const isTold = (source: DreamSource): boolean => {
      if (told.has(source.key)) return true
      const [teller] = best((tellers.get(source.key) ?? []).map(({ dream }) => dream).filter((dream) => untold!.has(dream)), (dream) => shared(dreamWords.get(dream)!, words.get(source.key)!).length)
      return teller !== undefined && tell(teller.one)
    }
    const dreams = best([...previous.values()].filter((dream) => dream.evidence.some((e) => e.quote !== '')), (dream) => shared(dreamWords.get(dream)!, seedWords).length)
    for (const { one: dream } of isClose ? dreams.filter(({ score }) => score > 0).slice(0, reopened) : dreams) {
      if (untold) {
        if (untold.has(dream)) tell(dream)
        continue
      }
      // it comes back with all it rests on, or not at all
      const inWindow = new Set([...window].map((source) => source.key)), support = [...new Set(dream.evidence.filter((e) => e.quote !== '').map((e) => e.key))].filter((key) => !inWindow.has(key))
      if (support.some((key) => !pending.has(key))) continue
      const page = pageOf(dream), group = [...support.map((key) => pending.get(key)!), page]
      if (window.size + group.length > limit || group.reduce((sum, source) => sum + rowSize(source) + 1, 0) > remaining + 1) continue
      for (const source of group) add(source)
      for (const key of support) pending.delete(key)
      parents.push(page)
    }

    if (isClose) {
      for (let anchor = seed, near = nearSeed; ; near = await nearTo(anchor)) {
        const neighbours = best([...pending.values()].filter((source) => !isUnread(source)), closeness(anchor, near)).filter(({ score }) => score > 0).slice(0, nearestToEach)
        for (const [i, { one }] of neighbours.entries()) if (!untold || i < nearestItself || !isTold(one)) take(one)
        const rest = [...pending.values()].filter(isUnread)
        // by closeness what waited for long would crowd out what just happened
        const next = newest ? rest.at(-1) : best(rest, affinity)[0]?.one
        if (!next || !add(next)) break
        pending.delete(next.key)
        anchor = next
      }
    } else {
      for (const { one } of best([...pending.values()], affinity)) {
        if (window.size === limit) break
        take(one)
      }
    }
    const lacking = [...window].filter(lacksHeadline)
    if (lacking.length > 0) {
      await ground.shorten!(lacking)
      cancel?.signal?.throwIfAborted()
      for (const { key } of lacking) tried.add(key), sizes.delete(key)
      // what stayed long can be too much now, and then the last ones wait for another dream
      let size = 0
      for (const source of window) if ((size += rowSize(source) + 1) > capacity + 1) size -= rowSize(source) + 1, window.delete(source)
    }
    if (![...window].some((source) => source.text !== seed.text)) continue
    const sources = [...ordered.filter((source) => window.has(source)), ...parents.filter((page) => window.has(page))]
    windows++
    yield { sources, data: dataOf(sources), newest }
    if (turns) newest = !newest
  }
}
