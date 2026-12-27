// The ways in which a recall finds entries. Each looks in its own way and puts what it finds in an order of its own; `ranking` makes one order of all of these.

import { identifiersIn, occurrencesOf } from '../matching.ts'
import { pairsIn } from '../search-terms.ts'
import type { Among, MemoryStore } from '../store.ts'
import { names } from './annotation.ts'

export interface Channel {
  /** By which a lens chooses among the channels, and a ranking tells them apart. */
  name: string
  /** The entries it finds, the best first, `limit` of them at most. It is asked again for more where many of these are not to be told. */
  find(asked: Asked): Found[]
  /** The most it is to bring, where that is less than a recall would take. */
  most?: number
  /** What it finds comes before all else, whatever the ranking makes of the rest: for what is sure to be meant. */
  leads?: boolean
  /** It goes by what the embedder makes of the question, which is asked for that only where a channel wants it. */
  embeds?: boolean
  /** Asked before the memory is read, for what cannot be had at once: `find` is given the answer as `prepared`. */
  prepare?(query: string): Promise<unknown>
}

export interface Asked {
  /** What was asked. Missing where nothing was, and then a channel that goes by a question has nothing to say. */
  query?: string
  /** What the embedder made of it, and by which model. */
  vector?: Float32Array
  model?: string
  among: Among
  /** `Infinity` for all it finds: where it has to be told which of a few answers best, however far down they are. */
  limit: number
  prepared?: unknown
  store: MemoryStore
}

export interface Found {
  id: number
  /** The higher the better, among what this channel found. Left out where it has no opinion of how well an entry answers. */
  relevance?: number
}

/**
 * Asked in a script without spaces, an entry that holds less of the question than this share of what the best one holds is not ranked by it. The words of asking
 * cannot be told from the others there, and so many entries hold one that they would bury the best.
 */
const leastShare = 0.25

/** By the words of the question, those of three characters and more and all of a script without spaces. Without a question, what was used last. */
export const words = (): Channel => ({
  name: 'words',
  find({ query, among, limit, store }) {
    const hits = query === undefined ? store.latest(among, limit) : store.search(query, among, limit)
    const least = query !== undefined && pairsIn(query).length > 0 ? leastShare * hits.reduce((most, h) => Math.max(most, h.score), 0) : -Infinity
    return hits.map(({ id, score }, i) => ({ id, relevance: score < least ? undefined : 1 - i / hits.length }))
  },
})

/** By meaning, where there is an embedder: the nearest there are. Something is always nearest, so few of them are taken. */
export const meaning = ({ most = 20 } = {}): Channel => ({
  name: 'meaning',
  most,
  embeds: true,
  find: ({ vector, model, among, limit, store }) =>
    (vector && model !== undefined ? store.nearest(vector, model, among, limit) : []).map(({ id, score }) => ({ id, relevance: Math.min(Math.max(score, 0), 1) })),
})

/** By what an entry is about, where the question says the name of that: the latest of each. That it is about the same says nothing of how well it answers. */
export const subjects = ({ each = 5, among: many = 256 } = {}): Channel => ({
  name: 'subjects',
  find({ query, among, limit, store }) {
    const about = query === undefined ? [] : store.subjects(among, many).filter((subject) => names(query, subject))
    return [...new Set(about.flatMap((subject) => store.about(subject, among, each)))].slice(0, limit).map((id) => ({ id }))
  },
})

/**
 * By an identifier the question names, such as D123, ABC1d or README.md, where an entry holds it whole and in the same case: the one that is about it first, then
 * those that mention it. For an archive that is asked for by such names. Not among the usual ones, for it looks once for each.
 */
export const identifiers = ({ most = 8, probe = 200, leads = true } = {}): Channel => ({
  name: 'identifiers',
  leads,
  find({ query, among, limit, store }) {
    const weights = new Map<number, number>()
    for (const name of identifiersIn(query ?? '').slice(0, most)) {
      for (const { id, headline, content } of store.get(store.search(name, among, Math.max(limit, probe)).map((h) => h.id))) {
        const times = occurrencesOf(name, content), weight = (occurrencesOf(name, headline) > 0 ? 1 : 0) + ((times / (times + 1)) * 1000) / (1000 + content.length)
        if (weight > 0) weights.set(id, (weights.get(id) ?? 0) + weight)
      }
    }
    return [...weights].map(([id, relevance]) => ({ id, relevance })).sort((a, b) => b.relevance - a.relevance || b.id - a.id).slice(0, limit)
  },
})

/** What a memory finds by when it is told nothing else. */
export const usualChannels = (): Channel[] => [words(), meaning(), subjects()]
