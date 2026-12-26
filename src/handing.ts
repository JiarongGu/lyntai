// Deleting an entry in whose place a dream has put another is no forgetting: its words are told there, and nothing else goes with it. What hung on it
// is handed on to that other. What was made of the one is made of the other from now on; what the one had replaced or corrected stands behind the
// other; and so does what it stood for itself, and the other rests on what that rested on. So nothing is hidden by an entry that is not there, and it
// is still known what an entry is all that is left of, and when a part of it is over.

import { overAs, overIn } from './notes.ts'
import type { Store } from './store.ts'

/** Hands on what hangs on each of these that another stands in the place of. They are to be deleted afterwards. */
export function handOn(store: Store, deleted: number[]): void {
  // the earlier first, for one of them may stand behind another of them
  for (const id of deleted.toSorted((a, b) => a - b)) {
    const [on] = store.inPlaceOf([id])
    if (on === undefined) continue
    // only one of a dream was made of others in this sense; what somebody wrote `from` something keeps that to itself
    const sources = isDreamt(store, id) ? store.sourcesOf(id) : []
    const hidden = store.replacedBy(id), given = new Set([...hidden, ...store.claims('successor', id).filter((c) => c.what === 'corrected').map((c) => c.about)])
    handClaims(store, id, on)
    store.handHistory(id, on)
    handNews(store, id, on, sources, hidden, given)
    handTies(store, id, on, sources)
    handLinks(store, id, on)
  }
}

const isDreamt = (store: Store, id: number): boolean => store.held(id)?.metadata['dream.id'] !== undefined

/** What it hid is hidden by the other. What else had been said of it, and does not count, is over with it. */
function handClaims(store: Store, id: number, on: number): void {
  const about = store.claims('about', id).filter((c) => c.what !== 'linked'), placed = about.filter((c) => c.what === 'placed' && c.by === on)
  store.strike(about.filter((c) => !placed.includes(c)).map((c) => c.id))
  if (isDreamt(store, id)) {
    for (const claim of store.claims('entry', id).filter((c) => c.what === 'placed' || c.what === 'passed')) store.moveClaim(claim, { entry: on, by: on })
    for (const claim of placed) store.moveClaim(claim, { what: 'passed' })
  }
  for (const claim of store.claims('successor', id).filter((c) => c.what === 'corrected')) store.moveClaim(claim, { by: on })
}

/**
 * Whoever knew that something had given way to it knows now to what; and to what was made of it, what is over among its sources is no news. `Hidden` is
 * what it had taken the place of when it went, `given` that and what a dream had said to have given way to it. Where the other has come to stand for two that
 * something gave way to, and only the one was known, that it gave way to the second stays news: then what is known goes on naming one that is gone.
 */
function handNews(store: Store, id: number, on: number, sources: number[], hidden: number[], given: Set<number>): void {
  const known = (source: number, by: number | null) => {
    if (by === id) return hidden.includes(source) || store.held(source)?.supersededBy !== on ? on : by
    return by === on && hidden.includes(source) ? id : by
  }
  for (const other of new Set([...given].flatMap(store.madeOf))) {
    const { metadata } = store.held(other)!, over = Object.entries(overIn(metadata)), now = over.map(([source, by]) => [source, known(Number(source), by)] as const)
    if (now.some(([, by], i) => by !== over[i]![1])) store.keepMetadata(other, { ...metadata, ...overAs(Object.fromEntries(now)) })
  }
  const ended = sources.length > 0 ? (store.sources([id]).get(id) ?? []).filter((source) => source.end) : []
  if (ended.length > 0) for (const other of store.madeOf(id)) {
    const { metadata } = store.held(other)!, own = store.sourcesOf(other), news = ended.filter((source) => !own.includes(source.id))
    store.keepMetadata(other, { ...metadata, ...overAs({ ...Object.fromEntries(news.map((source) => [source.id, source.by ?? null])), ...overIn(metadata) }) })
  }
}

/** What was made of it comes from the other, and from what it was made of itself where it holds words of these. */
function handTies(store: Store, id: number, on: number, sources: number[]): void {
  // the other was made of some of them, and is not made of itself
  const beneath = new Set([on])
  for (const left = [on]; left.length > 0;) {
    const next = left.pop()!
    for (const source of [...store.sourcesOf(next), ...store.basesOf(next)]) if (!beneath.has(source)) beneath.add(source), left.push(source)
  }
  const bases = store.basesOf(id), holding = new Set(store.dreamtOf([id]))
  for (const other of store.madeOf(id)) {
    const apart = isDreamt(store, other) && !beneath.has(other), holds = holding.has(other) || !isDreamt(store, other)
    store.moveTies(id, other, [...(apart ? [on] : []), ...(holds ? sources : [])], apart ? [on] : bases)
    if (apart) store.tie({ from: other, to: on, kind: 'builds-on', connects: false })
  }
}

/** What a dream saw between it and something else it sees between the other and that. */
function handLinks(store: Store, id: number, on: number): void {
  for (const { id: claim, dream, entry, about, by } of [...store.claims('about', id), ...store.claims('successor', id)].filter((c) => c.what === 'linked')) {
    const end = about === id ? by : about
    store.strike([claim])
    if (end === on) continue
    store.claim({ dream, entry, what: 'linked', about: Math.min(on, end), by: Math.max(on, end) })
    if (!store.held(entry)?.metadata['dream.out']) store.tieLinked(on, end)
  }
}
