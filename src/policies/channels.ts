// Search channels produce candidates. A ranking combines their signals.

import { identifiersIn, occurrencesOf } from '../matching.ts'
import { pairsIn } from '../search-terms.ts'
import type { Among, MemoryStore } from '../store.ts'
import { names } from './annotation.ts'

export interface Channel {
  /** Unique channel name used in queries, lenses and ranking diagnostics. */
  name: string
  /** Return matching IDs in order, up to `limit`. Recall can retry with a wider window after filtering. */
  find(asked: Asked): Found[]
  /** Cap this channel's initial candidate window. */
  most?: number
  /** Promote this channel's ranked matches ahead of the rest. */
  leads?: boolean
  /** Request an embedding of the query before search. */
  embeds?: boolean
  /** Run asynchronous preparation before the read. The result is available as `prepared`. */
  prepare?(query: string): Promise<unknown>
}

export interface Asked {
  /** Trimmed search text. Absent for a blank or missing query. */
  query?: string
  /** Query vector from the configured embedder, when available. */
  vector?: Float32Array
  model?: string
  among: Among
  /** Maximum candidates requested. Support `Infinity` for unrestricted comparisons. */
  limit: number
  /**
   * Pass your matches, best first. Returns those that become candidates. Hidden and ended entries don't, and neither
   * do matches past the size of the candidate pool, which stays the same when `limit` grows. Leave the others out
   * if you score by place or against the best match. Absent when only the order of the matches counts.
   */
  told?: (ids: number[]) => Set<number>
  prepared?: unknown
  store: MemoryStore
}

export interface Found {
  id: number
  /** Higher values indicate better matches within this channel. Omit if the channel has no ranking signal. */
  relevance?: number
}

/**
 * Asked in a script without spaces, an entry that holds less of the question than this share of what the best one holds is not ranked by it. The words of asking
 * cannot be told from the others there, and so many entries hold one that they would bury the best. That is the best of those that may be told: whoever asks by the very words of an entry, and
 * hides that one, would be left with none that is ranked.
 */
const leastShare = 0.25

/** Search words and overlapping character pairs. Without a query, select recent activity. */
export const words = (): Channel => ({
  name: 'words',
  find({ query, among, limit, told, store }) {
    const hits = query === undefined ? store.latest(among, limit) : store.search(query, among, limit), may = told?.(hits.map((h) => h.id)), counted = may ? hits.filter((h) => may.has(h.id)) : hits
    const least = query !== undefined && pairsIn(query).length > 0 ? leastShare * counted.reduce((most, h) => Math.max(most, h.score), 0) : -Infinity
    // score by place among the visible matches, so that ended or hidden ones and the size of the window don't affect the others
    const places = new Map(counted.map((h, i) => [h.id, i]))
    return hits.map(({ id, score }) => ({ id, relevance: score < least || !places.has(id) ? undefined : 1 - places.get(id)! / counted.length }))
  },
})

/**
 * Find the nearest vectors for the configured model. Defaults to 20 candidates. Even a weak match can be the
 * nearest.
 */
export const meaning = ({ most = 20 } = {}): Channel => ({
  name: 'meaning',
  most,
  embeds: true,
  find: ({ vector, model, among, limit, store }) =>
    (vector && model !== undefined ? store.nearest(vector, model, among, limit) : []).map(({ id, score }) => ({ id, relevance: Math.min(Math.max(score, 0), 1) })),
})

/**
 * Match subject names in the query. Scan up to 256 names and take 5 recent entries per matching subject by
 * default.
 */
export const subjects = ({ each = 5, among: many = 256 } = {}): Channel => ({
  name: 'subjects',
  find({ query, among, limit, told, store }) {
    const most = Math.min(each, limit), about = query === undefined || most <= 0 ? [] : store.subjects(among, many).filter((subject) => names(query, subject))
    /** The latest entries about a subject. Reads further when ended or hidden ones take up the places. */
    const latest = (subject: string): number[] => {
      for (let window = most; ; window *= 4) {
        const ids = store.about(subject, among, window), may = told?.(ids), last = may && [...may][most - 1]
        if (!may || last !== undefined || ids.length < window) return last === undefined ? ids : ids.slice(0, ids.indexOf(last) + 1)
      }
    }
    return [...new Set(about.flatMap(latest))].slice(0, limit).map((id) => ({ id }))
  },
})

/**
 * Search whole, case-sensitive identifiers such as D123 or README.md. Defaults to `most: 8`, `probe: 200` and
 * `leads: true`. Each identifier adds a search.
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

/** Create the default word, meaning and subject channels. */
export const usualChannels = (): Channel[] => [words(), meaning(), subjects()]
