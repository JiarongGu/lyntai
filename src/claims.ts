// What dreams say of entries that were there before them, one claim to each: that another corrects it, betters it or stands in its place, or
// that two belong together. Whether an entry holds, what holds instead and what a dream tied it to follow from the claims whose dreams still
// stand, and from what people said. It is worked out anew where one of these changes, and never counted back from what was done: so it is
// all one in which order dreams are taken back, and whether whole or entry by entry.

import { isDeepStrictEqual } from 'node:util'
import { isDreamt, overIn } from './notes.ts'
import { timeOf, timeText, type Held, type Store } from './store.ts'
import type { Validity } from './types.ts'

export interface Claim {
  id: number
  dream: number
  /** The entry of the dream that says it. Of what is `linked`, `by` is the other one; else it is what holds instead of the one it is `about`. */
  entry: number
  what: 'corrected' | 'bettered' | 'placed' | 'linked'
  about: number
  by: number
  at?: string
  /** What people had said of the entry that stood in its place, once that stands there no longer. */
  said?: Word
}

/** That something holds no longer: what replaced it and when, or why it ended and when. */
interface Word { by?: number; at?: string; reason?: string; end?: string }

/** Why an entry is over: since when, after which entry that was written, where one can be named, and what came instead. */
interface Reason { at: string; after?: number; instead: number[] }

export interface Change {
  /** Entries that somebody replaced or ended, or that a dream now says are corrected or bettered. */
  over?: Iterable<number>
  /** Entries in whose place a dream now puts another, which says the same. */
  placed?: Iterable<number>
  /** Claims that count no longer. */
  struck?: Claim[]
  /** Entries of dreams that were found wrong, and why. They stay as history, and say no more of others. */
  wrong?: { ids: number[]; reason: string }
  /** Entries of dreams that are to be as if they had never been. Whoever asks deletes them afterwards. */
  gone?: number[]
  /** Entries of dreams that somebody has deleted by themselves: what they said stays, but for a link, which is nothing without its words. */
  dropped?: number[]
}

/** Why an entry ended that nobody found wrong, only what it was built on. */
export const retired = 'what it was built on was taken back'

/** Reads each entry's part once, as it was before anything is written. */
function once<T>(read: (id: number) => T): (id: number) => T {
  const known = new Map<number, T>()
  return (id) => {
    if (!known.has(id)) known.set(id, read(id))
    return known.get(id)!
  }
}

type Book = ReturnType<typeof bookOf>

/** What the file says of entries, of the claims about them, and of what was made of what. */
function bookOf(store: Store) {
  const held = once((id) => store.held(id)), about = once((id) => store.claims('about', id).filter((c) => c.what !== 'linked'))
  const madeBy = once((id) => store.claims('entry', id)), sources = once((id) => store.sourcesOf(id))
  const bases = once((id) => store.basesOf(id)), resting = once((id) => store.restingOn(id))
  /** What people said of an entry itself: all of its end that no claim accounts for. */
  const wordOn = once((id): Word | undefined => {
    const entry = held(id)
    if (!entry) return undefined
    const { supersededBy, supersededAt, endedReason, validTo } = entry
    const replaced = supersededBy !== undefined && !about(id).some((c) => [c, c.said].some((w) => w?.by === supersededBy && w?.at === supersededAt))
    const ended = validTo !== undefined && endedReason !== retired && !about(id).some((c) => c.said?.end === validTo && c.said?.reason === endedReason)
    return replaced || ended ? { ...(replaced ? { by: supersededBy, at: supersededAt } : {}), ...(ended ? { reason: endedReason, end: validTo } : {}) } : undefined
  })
  /** What an entry of a dream has noted of its standing: nothing where it stands. What somebody deleted by itself leaves what it said as it was. */
  const out = (id: number): string | undefined => held(id)?.metadata['dream.out']
  /** What people said of an entry in saying it of the one that stood in its place. */
  const saying = (claim: Claim): Word | undefined =>
    claim.said ?? (claim.entry === claim.by && !out(claim.entry) ? wordOn(claim.by) ?? about(claim.by).map(saying).find(Boolean) : undefined)
  /** The entries of dreams that an entry was built on, and those these were built on. */
  const beneath = once((id): Set<number> => new Set(bases(id).flatMap((base) => [base, ...beneath(base)])))
  /** What people said that an entry comes from, through whatever dreams. */
  const originals = once((id): number[] => (held(id)?.metadata['dream.id'] === undefined ? [id] : [...new Set(sources(id).flatMap(originals))]))
  return { held, about, madeBy, sources, bases, resting, wordOn, out, saying, beneath, originals }
}

/**
 * Whether people said of an entry that it holds no longer, whatever dreams say of it. Gives the claims about it as well, which somebody who says
 * otherwise after them can have struck.
 */
export function wordOf(store: Store, id: number): { over: boolean; claims: Claim[] } {
  const { about, wordOn, saying } = bookOf(store), word = wordOn(id)
  return { over: word?.by !== undefined || word?.reason !== undefined || about(id).some((c) => saying(c)), claims: about(id) }
}

/** When an entry held, had no dream said anything of it. */
export function withoutDreams(store: Store, { id, validity }: { id: number; validity?: Validity }): Validity | undefined {
  const { about, wordOn } = bookOf(store)
  if (about(id).length === 0) return validity
  const { by, at, end } = wordOn(id) ?? {}, ends = [at, end].filter((time) => time !== undefined).sort()
  return { from: validity?.from, end: timeOf(ends[0] ?? null), supersededBy: by }
}

/** Which entries of dreams may stand or fall when these fall and those may be over: what was built on them, and on what they speak of in turn. */
function touchedBy({ madeBy, resting }: Book, fallen: Iterable<number>, over: Iterable<number>): number[] {
  const touched = new Set<number>(), asked = new Set<number>(), falls = [...fallen], left = [...over]
  while (falls.length > 0 || left.length > 0) {
    if (falls.length > 0) {
      const id = falls.pop()!
      if (touched.has(id)) continue
      touched.add(id)
      falls.push(...resting(id))
      left.push(...madeBy(id).filter((c) => c.what !== 'linked').map((c) => c.about))
    } else {
      const id = left.pop()!
      if (asked.has(id)) continue
      asked.add(id)
      falls.push(...resting(id))
      // over with what took its place, though not for having its place taken
      left.push(...madeBy(id).filter((c) => c.what === 'placed').map((c) => c.about))
    }
  }
  return [...touched].sort((a, b) => a - b)
}

/** Works out which of the entries that a change touches stand, once these have fallen and those claims are struck. */
function standingOf(book: Book, touched: number[], fallen: Set<number>, strikes: Map<number, Claim>) {
  const { held, about, sources, bases, wordOn, out, saying, beneath, originals } = book, may = new Set(touched)
  const byWord = ({ by, at, end }: Word): Reason => ({ at: (at ?? end)!, after: by, instead: by === undefined ? [] : [by] })
  /**
   * Why an entry holds no longer, as one that was made of it has to see it. What people said counts, be it of what stands in its place. What dreams
   * say does where it is news to that one, and does not come from it.
   */
  function reasons(id: number, seenFrom: number, stands: (entry: number) => boolean): Reason[] {
    const known = overIn(held(seenFrom)?.metadata)[id], word = wordOn(id)
    if (known === null) return []
    return [...(word && (known === undefined || known !== word.by) ? [byWord(word)] : []), ...about(id).flatMap((c) => {
      const said = c.by === seenFrom ? undefined : saying(c)
      if (said) return [byWord(said)]
      if (c.by === known || c.by === seenFrom || beneath(c.by).has(seenFrom) || strikes.has(c.id) || !stands(c.entry)) return []
      return c.what === 'placed' ? reasons(c.by, seenFrom, stands) : [{ at: c.at!, after: c.entry, instead: originals(c.by) }]
    })]
  }
  /**
   * Why what an entry of a dream rests on is over. A link or a correction says nothing of its own that could be. What a dream put beside the entries
   * it was made from is left out where it is read, once one of those has changed; what stands in the place of some would keep them hidden, and falls.
   */
  const why = (id: number, stands: (entry: number) => boolean): Reason[] =>
    (held(id)!.metadata['dream.what'] !== 'entry' ? [] : isDreamt(held(id)!.kind) ? bases(id) : sources(id)).flatMap((base) => reasons(base, id, stands))

  const among = (those: Set<number>) => (id: number): boolean => (may.has(id) ? those.has(id) : !out(id))
  /** Those that stand if these do, when it comes to what they say of others. */
  function standing(assumed: Set<number>): Set<number> {
    const found = new Set<number>()
    for (const id of touched) {
      if (held(id) && !fallen.has(id) && out(id) !== 'for good' && bases(id).every(among(found)) && why(id, among(assumed)).length === 0) found.add(id)
    }
    return found
  }
  // Where entries speak against one another in a ring there may be no answer. None of those stands then: what they had put away is back, and
  // the next dream sees to it anew.
  let most = standing(new Set()), least = standing(most)
  while (least.size < most.size) {
    const fewer = standing(least), more = standing(fewer), settled = fewer.size === most.size && more.size === least.size
    most = fewer, least = more
    if (settled) break
  }
  const stands = among(least)
  return { stands, why: (id: number) => { const known = why(id, stands); return known.length > 0 ? known : why(id, among(most)) } }
}

/** Works out anew what follows from a change, and writes it. */
export function settle(store: Store, now: Date, { over = [], placed = [], struck = [], wrong = { ids: [], reason: '' }, gone = [], dropped = [] }: Change): void {
  const book = bookOf(store), { held, about, madeBy, sources, bases, wordOn, out, saying, originals } = book
  const time = timeText(now)!, last = store.last(), going = new Set(gone), fallen = new Set([...wrong.ids, ...gone])
  // of what was never there nothing is said, nor does it stand in the place of anything
  const never = gone.flatMap((id) => (['about', 'entry', 'successor'] as const).flatMap((which) => store.claims(which, id)))
  const strikes = new Map([...struck, ...wrong.ids.flatMap(madeBy), ...dropped.flatMap(madeBy).filter((c) => c.what === 'linked'), ...never].map((c) => [c.id, c]))
  const touched = touchedBy(book, fallen, [...over, ...[...strikes.values()].map((c) => c.about)])
  const { stands, why } = standingOf(book, touched, fallen, strikes), counts = (c: Claim) => !strikes.has(c.id) && stands(c.entry)
  const claims = [...touched.filter((id) => stands(id) === (out(id) !== undefined)).flatMap(madeBy), ...strikes.values()], stays = (id: number) => !going.has(id) && held(id) !== undefined

  // all of it is read before any of it is written
  const said = [...claims, ...dropped.flatMap(madeBy)].filter((c) => c.said === undefined && !strikes.has(c.id) && c.what !== 'linked')
    .flatMap((c) => { const word = saying(c); return word ? [[c.id, word] as const] : [] })
  const lost = new Set(fallen)
  for (const id of touched) if (out(id) === 'for good' || bases(id).some((base) => lost.has(base))) lost.add(id)
  const rest = new Map<number, Required<Reason>>(), notes = touched.filter(stays).map(noteOf).filter(([id, metadata]) => !isDeepStrictEqual(metadata, held(id)!.metadata))
  const ends = [...new Set([...over, ...placed, ...touched, ...claims.filter((c) => c.what !== 'linked').map((c) => c.about)])].filter(stays).map(endOf)
    .filter((is) => (['supersededBy', 'supersededAt', 'endedReason', 'validTo'] as const).some((part) => held(is.id)![part] !== is[part]))
  const linked = claims.filter((c) => c.what === 'linked' && stays(c.about) && stays(c.by))
    .map(({ about, by }) => ({ about, by, holds: store.claims('about', about).some((c) => c.what === 'linked' && c.by === by && counts(c)) }))
  // what came from an entry that is never to stand again came from what that was made of, and what people tied it to is tied to what it stood for
  const passed = [...lost].filter((id) => fallen.has(id) || out(id) !== 'for good')
    .map((id) => ({ id, from: under(id, sources), stoodFor: under(id, (entry) => madeBy(entry).filter((c) => c.what === 'placed').map((c) => c.about)) }))

  for (const { id, from, stoodFor } of passed) store.pass(id, from, stoodFor)
  for (const [claim, word] of said) store.keepSaid(claim, word)
  for (const [id, metadata] of notes) store.keepMetadata(id, metadata)
  for (const end of ends) store.keepHeld(end)
  for (const { about, by, holds } of linked) holds ? store.tieLinked(about, by) : store.untie(about, by, 'dreamt')
  store.strike(strikes.keys())

  /**
   * What an entry of a dream notes of its standing. One that does not stand says after which entry that was, and what its direction has to read
   * again: by what put it to rest, and not by when that was seen, which goes by the order things were taken back in.
   */
  function noteOf(id: number): [number, Record<string, string>] {
    const { metadata: { 'dream.out': was, 'dream.again': again, ...metadata }, validTo } = held(id)!
    if (stands(id)) return [id, metadata]
    if (was === 'for good') return [id, held(id)!.metadata]
    const reasons = [...bases(id).flatMap(restOf), ...why(id)].map((reason) => ({ ...reason, after: reason.after ?? againIn(again).after ?? last }))
    const first = reasons.reduce((least, next) => (next.after < least.after ? next : least), reasons[0] ?? { at: was ? validTo! : time, after: againIn(again).after ?? last, instead: [] })
    const read = [...new Set([...originals(id), ...reasons.flatMap((reason) => reason.instead)])].sort((a, b) => a - b)
    rest.set(id, { ...first, instead: read })
    return [id, { ...metadata, 'dream.out': lost.has(id) ? 'for good' : 'for now', ...(fallen.has(id) ? {} : { 'dream.again': JSON.stringify({ read, after: first.after }) }) }]
  }
  /** Why an entry does not stand that others were built on: as worked out here, else as it is noted. */
  function restOf(id: number): Reason[] {
    if (stands(id)) return []
    const { read = [], after } = againIn(held(id)!.metadata['dream.again'])
    return [rest.get(id) ?? (fallen.has(id) ? { at: time, instead: [] } : { at: held(id)!.validTo!, after, instead: read })]
  }
  /** How an entry stands now: by what people said of it, else by the first claim that counts, else by what people said of what stood in its place. */
  function endOf(id: number): Omit<Held, 'metadata'> {
    const { supersededBy, supersededAt, endedReason, validTo } = held(id)!, own = wordOn(id)
    const first = about(id).find(counts), word = first ? undefined : about(id).map(saying).find(Boolean)
    const replaced = own?.by !== undefined ? { supersededBy, supersededAt } : { supersededBy: first?.by ?? word?.by, supersededAt: first?.at ?? word?.at }
    const ended = own?.reason !== undefined ? { endedReason, validTo }
      : wrong.ids.includes(id) ? { endedReason: wrong.reason, validTo: time }
      : word?.end !== undefined ? { endedReason: word.reason, validTo: own?.end !== undefined && own.end < word.end ? own.end : word.end }
      : !stands(id) ? { endedReason: retired, validTo: rest.get(id)?.at ?? validTo }
      : { endedReason: undefined, validTo: own?.end }
    return { id, ...replaced, ...ended }
  }
  /** What lies under an entry, by a way down that goes on through what is never to stand again. */
  function under(id: number, down: (id: number) => number[]): number[] {
    return [...new Set(down(id).flatMap((next) => [...(stays(next) ? [next] : []), ...(lost.has(next) || out(next) === 'for good' ? under(next, down) : [])]))]
  }
}

/** What an entry that was put to rest notes: what is to be read again, and after which entry that was. */
const againIn = (note: string | undefined): { read?: number[]; after?: number } => (note ? JSON.parse(note) : {})
