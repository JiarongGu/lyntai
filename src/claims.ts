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
  /**
   * The entry of the dream that says it. Of what is `linked`, `by` is the other one; else it is what holds instead of the one it is `about`. One
   * that is `passed` was deleted once `by` stood in its place, and what it had stood for itself is behind `by` since.
   */
  entry: number
  what: 'corrected' | 'bettered' | 'placed' | 'linked' | 'passed'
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
  /** Entries that somebody deletes, whoever wrote them. What one of a dream said stays, but for a link, which is nothing without its words. */
  deleted?: number[]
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
  /** Whether it stands by what it was made of, and not for being all that is left of something. */
  const firm = (id: number): boolean => !out(id) && held(id)?.metadata['dream.stays'] === undefined
  /**
   * What people said of an entry in saying it of the one that stood in its place; or of one that bettered that in turn, be the one between told or not,
   * for these are all one entry, each time in better words.
   */
  const saying = (claim: Claim): Word | undefined =>
    claim.said ?? (claim.entry === claim.by ? (out(claim.entry) ? undefined : wordOn(claim.by)) ?? about(claim.by).map(saying).find(Boolean) : undefined)
  /** The entries of dreams that an entry was built on, and those these were built on. */
  const beneath = once((id): Set<number> => new Set(bases(id).flatMap((base) => [base, ...beneath(base)])))
  /** What people said that an entry comes from, through whatever dreams. */
  const originals = once((id): number[] => (held(id)?.metadata['dream.id'] === undefined ? [id] : [...new Set(sources(id).flatMap(originals))]))
  return { held, about, madeBy, sources, bases, resting, wordOn, out, firm, saying, beneath, originals }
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

/**
 * Which entries of dreams may stand or fall when these fall and those may be over: what was built on them, and on what they speak of in turn. Each
 * comes after those it was built on. And which others may be over with them, or no longer.
 */
function touchedBy({ madeBy, resting, bases }: Book, fallen: Iterable<number>, over: Iterable<number>): [touched: number[], along: Set<number>] {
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
      // over with what took its place or bettered it, though not for having its place taken
      left.push(...madeBy(id).filter((c) => c.what === 'placed' || c.what === 'bettered').map((c) => c.about))
    }
  }
  const inTurn = new Set<number>(), open = [...touched].sort((a, b) => b - a)
  while (open.length > 0) {
    const before = inTurn.has(open.at(-1)!) ? [] : bases(open.at(-1)!).filter((base) => touched.has(base) && !inTurn.has(base))
    if (before.length > 0) open.push(...before)
    else inTurn.add(open.pop()!)
  }
  return [[...inTurn], asked]
}

/**
 * Works out which of the entries that a change touches stand, once some have `fallen`, some are `unbuilt`, having lost what they were built on, and
 * some claims are struck. One that is all that is left of something, `alone`, stands whatever it was made of: nobody else says that any more.
 */
function standingOf(book: Book, touched: number[], fallen: Set<number>, unbuilt: Set<number>, strikes: Map<number, Claim>, alone: (id: number) => boolean) {
  const { held, about, sources, bases, wordOn, out, firm, saying, beneath, originals } = book, may = new Set(touched)
  const byWord = ({ by, at, end }: Word): Reason => ({ at: (at ?? end)!, after: by, instead: by === undefined ? [] : [by] })
  /**
   * Why an entry holds no longer, as one that was made of it has to see it. What people said counts, be it of what stands in its place. What dreams
   * say does where it is news to that one, and does not come from it; `asked` gathers the entries of dreams that say so.
   */
  function reasons(id: number, seenFrom: number, stands: (entry: number) => boolean, asked?: Set<number>): Reason[] {
    const known = overIn(held(seenFrom)?.metadata)[id], word = wordOn(id)
    if (known === null) return []
    return [...(word && (known === undefined || known !== word.by) ? [byWord(word)] : []), ...about(id).flatMap((c) => {
      const said = c.by === seenFrom ? undefined : saying(c)
      if (said) return [byWord(said)]
      if (c.by === known || c.by === seenFrom || beneath(c.by).has(seenFrom) || strikes.has(c.id) || !stands(c.entry)) return []
      const found = c.what === 'placed' || c.what === 'passed' ? reasons(c.by, seenFrom, stands, asked) : [{ at: c.at!, after: c.entry, instead: originals(c.by) }]
      if (found.length > 0) asked?.add(c.entry)
      return found
    })]
  }
  /**
   * Why what an entry of a dream rests on is over. A link or a correction says nothing of its own that could be. What a dream put beside the entries
   * it was made from is left out where it is read, once one of those has changed; what stands in the place of some would keep them hidden, and falls.
   */
  const why = (id: number, stands: (entry: number) => boolean, asked?: Set<number>): Reason[] => {
    const { kind, metadata, written } = held(id)!, rests = metadata['dream.what'] !== 'entry' ? [] : isDreamt(kind) ? bases(id) : sources(id)
    // one that is said to hold only from some later time on did not when this was made of it
    return rests.flatMap((base) => [...reasons(base, id, stands, asked), ...((held(base)?.validFrom ?? '') > written ? [{ at: written, instead: [base] }] : [])])
  }

  /** Those that stand, each with whether it does by what it was made of, and not only for being all that is left of something. */
  type Standing = Map<number, boolean>
  const among = (those: Standing) => (id: number): boolean => (may.has(id) ? those.has(id) : !out(id))
  /** Those that speak against one another in a ring, and why each would not stand if the others did. */
  const ring = new Map<number, Reason[]>()
  /** Those that stand if these do, when it comes to what they say of others. What was built on one that only stays falls. */
  function standing(assumed: Standing): Standing {
    const found: Standing = new Map()
    for (const id of touched) {
      if (!held(id) || fallen.has(id)) continue
      const sound = (base: number) => (may.has(base) ? found.get(base) === true : firm(base))
      const own = !ring.has(id) && out(id) !== 'for good' && !unbuilt.has(id) && bases(id).every(sound) && why(id, among(assumed)).length === 0
      if (own || alone(id)) found.set(id, own)
    }
    return found
  }
  const sizeOf = (those: Standing): number => those.size + [...those.values()].filter(Boolean).length
  /** Those that stand whatever becomes of the ones in doubt, and those that may. */
  function bounds(): [Standing, Standing] {
    let most = standing(new Map()), least = standing(most)
    while (sizeOf(least) < sizeOf(most)) {
      const fewer = standing(least), more = standing(fewer), settled = sizeOf(fewer) === sizeOf(most) && sizeOf(more) === sizeOf(least)
      most = fewer, least = more
      if (settled) break
    }
    return [least, most]
  }
  // Where entries speak against one another in a ring there may be no answer. None of those stands then: what they had put away is back, and the
  // next dream sees to it anew. What only hangs on them goes by that, as it would had they been put to rest long before.
  let [least, most] = bounds()
  for (let open: number[]; (open = touched.filter((id) => least.get(id) !== most.get(id))).length > 0; [least, most] = bounds()) {
    const hangsOn = once((id) => { const asked = new Set(bases(id)); why(id, among(most), asked); return open.filter((other) => asked.has(other)) })
    const behind = once((id) => { const all = new Set<number>(); for (const left = [id]; left.length > 0;) for (const next of hangsOn(left.pop()!)) if (!all.has(next)) all.add(next), left.push(next); return all })
    for (const id of open) if ([...behind(id)].every((other) => behind(other).has(id))) ring.set(id, why(id, among(most)))
  }
  const stands = among(least)
  return { stands, only: (id: number) => least.get(id) === false, why: (id: number) => ring.get(id) ?? why(id, stands) }
}

/**
 * Works out anew what follows from a change, and writes it. Gives the entries that would have gone with what they were built on, but stay for being
 * all that is left of something.
 */
export function settle(store: Store, now: Date, { over = [], placed = [], struck = [], wrong = { ids: [], reason: '' }, gone = [], deleted = [] }: Change): number[] {
  const book = bookOf(store), { held, about, madeBy, sources, bases, wordOn, out, saying, originals } = book
  const time = timeText(now)!, last = store.last(), going = new Set(gone), fallen = new Set([...wrong.ids, ...gone])
  // of what was never there nothing is said, nor does it stand in the place of anything
  const never = gone.flatMap((id) => (['about', 'entry', 'successor'] as const).flatMap((which) => store.claims(which, id)))
  const strikes = new Map([...struck, ...wrong.ids.flatMap((id) => [...madeBy(id), ...store.claims('successor', id).filter((c) => !held(c.entry))]), ...deleted.flatMap(madeBy).filter((c) => c.what === 'linked'), ...never].map((c) => [c.id, c]))
  // what stands in the place of one that had been deleted before was built on it all the same
  const heirs = new Set([...strikes.values()].filter((c) => c.what === 'passed' && going.has(c.about) && !fallen.has(c.entry)).map((c) => c.entry))
  const doomed = new Set(deleted), merged = (id: number) => madeBy(id).filter((c) => c.what === 'placed')
  const alone = (id: number) => merged(id).some((c) => !strikes.has(c.id) && (!held(c.about) || doomed.has(c.about)))
  const [touched, along] = touchedBy(book, [...fallen, ...heirs], [...over, ...[...strikes.values()].map((c) => c.about)])
  const { stands, only, why } = standingOf(book, touched, fallen, heirs, strikes, alone), counts = (c: Claim) => !strikes.has(c.id) && stands(c.entry)
  const claims = [...touched.filter((id) => stands(id) === (out(id) !== undefined)).flatMap(madeBy), ...strikes.values()], stays = (id: number) => !going.has(id) && held(id) !== undefined

  // all of it is read before any of it is written
  const said = [...claims, ...deleted.flatMap(madeBy)].filter((c) => c.said === undefined && !strikes.has(c.id) && c.what !== 'linked')
    .flatMap((c) => { const word = saying(c); return word ? [[c.id, word] as const] : [] })
  // those that were built on what has fallen now, through whatever others, are never to stand again, but for the ones that stay all the same
  const unbuilt = new Set<number>()
  for (const id of touched) if (!fallen.has(id) && (heirs.has(id) || bases(id).some((base) => fallen.has(base) || unbuilt.has(base)))) unbuilt.add(id)
  const lost = new Set([...fallen, ...touched.filter((id) => !stands(id) && (out(id) === 'for good' || unbuilt.has(id) || bases(id).some((base) => out(base) === 'for good')))])
  const rest = new Map<number, Required<Reason>>(), notes = touched.filter(stays).map(noteOf).filter(([id, metadata]) => !isDeepStrictEqual(metadata, held(id)!.metadata))
  const ends = [...new Set([...along, ...placed, ...touched, ...claims.filter((c) => c.what !== 'linked').map((c) => c.about)])].filter(stays).map(endOf)
    .filter((is) => (['supersededBy', 'supersededAt', 'endedReason', 'validTo'] as const).some((part) => held(is.id)![part] !== is[part]))
  const linked = claims.filter((c) => c.what === 'linked' && stays(c.about) && stays(c.by))
    .map(({ about, by }) => ({ about, by, holds: store.claims('about', about).some((c) => c.what === 'linked' && c.by === by && counts(c)) }))
  // What people wrote from an entry that is never to stand again came from what that was made of, and what they tied it to is tied to what it stood
  // for. What dreams made of one that is to be deleted holds words of what that was made of: whoever has these forgotten does not want them there.
  // An entry holds words of what an earlier dream was made of as well where it was built on that and names no source of it.
  const within = once((id): number[] => [...new Set([...sources(id), ...bases(id).filter((base) => !sources(id).includes(base)).flatMap((base) => within(base))])])
  const from = under(within), stoodFor = under((id) => merged(id).map((c) => c.about)), beneath: (id: number) => number[] = once((id) => [...new Set(within(id).flatMap((next) => (stays(next) ? [next] : beneath(next))))])
  const passed = [...lost].filter((id) => fallen.has(id) || out(id) !== 'for good').map((id) => ({ id, from: from(id), stoodFor: stoodFor(id), beneath: going.has(id) ? beneath(id) : [] }))

  for (const { id, from, stoodFor, beneath } of passed) {
    store.passFrom(id, from, false)
    store.passFrom(id, beneath, true)
    store.passTies(id, stoodFor)
  }
  for (const [claim, word] of said) store.keepSaid(claim, word)
  for (const [id, metadata] of notes) store.keepMetadata(id, metadata)
  for (const end of ends) store.keepHeld(end)
  for (const { about, by, holds } of linked) holds ? store.tieLinked(about, by) : store.untie(about, by, 'dreamt')
  store.strike(strikes.keys())
  return [...unbuilt].filter(only)

  /**
   * What an entry of a dream notes of its standing. One that does not stand says after which entry that was, and what its direction has to read
   * again: by what put it to rest, and not by when that was seen, which goes by the order things were taken back in.
   */
  function noteOf(id: number): [number, Record<string, string>] {
    const { metadata: { 'dream.out': was, 'dream.again': again, 'dream.stays': _, ...metadata }, validTo } = held(id)!
    if (stands(id) && !only(id)) return [id, metadata]
    if (was === 'for good' && !stands(id)) return [id, held(id)!.metadata]
    const reasons = [...bases(id).flatMap(restOf), ...why(id), ...(heirs.has(id) ? [{ at: time, instead: [] }] : [])]
    // where nothing names an entry it was after, it is the last there was when that was first seen
    const { at: before = validTo!, seen = last } = againIn(again), unnamed = reasons.length === 0 || reasons.some((reason) => reason.after === undefined)
    const least = <T>(all: T[], none: T): T => (all.length > 0 ? all.reduce((a, b) => (b < a ? b : a)) : none)
    const at = least(reasons.map((reason) => reason.at), was && before < time ? before : time), after = least(reasons.map((reason) => reason.after ?? seen), seen)
    const read = [...new Set([...originals(id), ...reasons.flatMap((reason) => reason.instead)])].sort((a, b) => a - b)
    rest.set(id, { at, after, instead: read })
    if (stands(id)) return [id, { ...metadata, 'dream.stays': 'true' }]
    return [id, { ...metadata, 'dream.out': lost.has(id) ? 'for good' : 'for now', ...(fallen.has(id) ? {} : { 'dream.again': JSON.stringify({ read, after, at, ...(unnamed ? { seen } : {}) }) }) }]
  }
  /** Why an entry does not stand that others were built on: as worked out here, else as it is noted. */
  function restOf(id: number): Reason[] {
    if (stands(id) && !only(id)) return []
    const { read = [], after, at = held(id)!.validTo! } = againIn(held(id)!.metadata['dream.again'])
    return [rest.get(id) ?? (fallen.has(id) || stands(id) ? { at: time, instead: [] } : { at, after, instead: read })]
  }
  /** How an entry stands now: by what people said of it, or of what stood in its place and does no longer; else by the first claim that counts. */
  function endOf(id: number): Pick<Held, 'id' | 'supersededBy' | 'supersededAt' | 'endedReason' | 'validTo'> {
    const { supersededBy, supersededAt, endedReason, validTo } = held(id)!, own = wordOn(id)
    const word = about(id).filter((c) => !counts(c)).map(saying).find(Boolean), first = word ? undefined : about(id).find(counts)
    const replaced = own?.by !== undefined ? { supersededBy, supersededAt } : { supersededBy: first?.by ?? word?.by, supersededAt: first?.at ?? word?.at }
    const ended = own?.reason !== undefined ? { endedReason, validTo }
      : wrong.ids.includes(id) ? { endedReason: wrong.reason, validTo: time }
      : word?.end !== undefined ? { endedReason: word.reason, validTo: own?.end !== undefined && own.end < word.end ? own.end : word.end }
      : !stands(id) ? { endedReason: retired, validTo: rest.get(id)?.at ?? againIn(held(id)!.metadata['dream.again']).at ?? validTo }
      : { endedReason: undefined, validTo: own?.end }
    return { id, ...replaced, ...ended }
  }
  /** What lies under each entry, by a way down that goes on through what is never to stand again. */
  function under(down: (id: number) => number[]): (id: number) => number[] {
    const found: (id: number) => number[] = once((id) => [...new Set(down(id).flatMap((next) => [...(stays(next) ? [next] : []), ...(lost.has(next) || out(next) === 'for good' ? found(next) : [])]))])
    return found
  }
}

/** What an entry that was put to rest notes: what is to be read again, after which entry that was, and when; and what the last one was when that was seen. */
const againIn = (note: string | undefined): { read?: number[]; after?: number; at?: string; seen?: number } => (note ? JSON.parse(note) : {})
