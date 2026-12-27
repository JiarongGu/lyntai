// What dreams say of entries that were there before them, one claim to each: that another corrects it, betters it or stands in its place, or
// that two belong together. Whether an entry holds, what holds instead and what a dream tied it to follow from the claims whose dreams still
// stand, and from what people said. It is worked out anew where one of these changes, and never counted back from what was done: so it is
// all one in which order dreams are taken back, and whether whole or entry by entry.
//
// Once the words of an entry are deleted for being told by what a dream put in its place, the entry is gone, but for that place: what it was tied to,
// when it held and what was made of it stay as they were written, and whoever comes upon it is told what stands there. So nothing is written over, and
// it is still known whose words an entry holds, and when it is all that is left of some.

import { isDeepStrictEqual } from 'node:util'
import { isDreamt, listIn, overIn } from './notes.ts'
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

const isSame = (one: Word, other: Word | undefined): boolean => (['by', 'at', 'reason', 'end'] as const).every((part) => one[part] === other?.[part])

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
  /**
   * Entries of dreams, whatever they say, that go by what is said otherwise now, each with the one of which it is. They count no more, nor does what they say of others, and
   * what they were made of is read again: also if that should be said once more as it was.
   */
  outdated?: Map<number, number>
  /** Entries of dreams that are to be as if they had never been. Whoever asks deletes them afterwards. */
  gone?: number[]
  /** The same, but for those that alone tell something that was deleted: these stay, without the ground they stood on. */
  undone?: number[]
  /** Entries that somebody deletes, whoever wrote them. What one of a dream said of others stays, but for a link, and for whose place it had. */
  deleted?: number[]
  /** Entries whose words go and whose place stays. */
  emptied?: number[]
}

/** Why an entry ended that nobody found wrong, only what it was built on. */
export const retired = 'what it was built on was taken back'
/** Why something gone had ended, whatever words somebody had for it. */
const forgotten = 'forgotten'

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
  const madeBy = once((id) => store.claims('entry', id)), correcting = once((id) => store.claims('successor', id).filter((c) => c.what === 'corrected')), sources = once((id) => store.sourcesOf(id))
  const bases = once((id) => store.basesOf(id)), resting = once((id) => store.restingOn(id))
  /** What people said of an entry itself: all of its end that no claim accounts for, nor what they said of an entry by which a claim has it. */
  const wordOn = once((id): Word | undefined => {
    const entry = held(id)
    if (!entry) return undefined
    const { supersededBy, supersededAt, endedReason, validTo } = entry
    const replaced = supersededBy !== undefined && !about(id).some((c) => [c, saying(c)].some((w) => w?.by === supersededBy && w?.at === supersededAt))
    const ended = validTo !== undefined && endedReason !== retired && !about(id).some((c) => { const said = saying(c); return said?.end === validTo && said.reason === endedReason })
    return replaced || ended ? { ...(replaced ? { by: supersededBy, at: supersededAt } : {}), ...(ended ? { reason: endedReason, end: validTo } : {}) } : undefined
  })
  /** What an entry of a dream has noted of its ground: nothing where that is sound. What somebody deleted by itself leaves what it said as it was. */
  const out = (id: number): string | undefined => held(id)?.metadata['dream.out']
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
  return { held, about, madeBy, correcting, sources, bases, resting, wordOn, out, saying, beneath, originals }
}

const isPlaced = (claim: Claim): boolean => claim.what === 'placed'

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

/** Of the entries that these claims speak of, those that were deleted, and through one of a dream those it had stood for that were. */
export function deletedOf(store: Store, claims: Claim[]): number[] {
  const { held, madeBy } = bookOf(store)
  const of = (all: Claim[]): number[] => all.flatMap(({ about }) => (!held(about) ? [about] : held(about)!.gone ? [about, ...of(madeBy(about).filter(isPlaced))] : []))
  return [...new Set(of(claims.filter((c) => c.what !== 'linked')))]
}

/**
 * What goes when somebody has these entries deleted. One that is not told since a dream has put another in its place is `emptied` alone, for the other
 * tells its words. Of all else the words are to be nowhere: not in what a dream wrote that is `holding` any, nor what people had said that it alone told
 * still. But where the several that a dream had replaced are `asked` for together, this clears up after it, however late: then what stood in their place
 * is to tell them, also where some are told by themselves again. Whose place it had lost, since somebody said that again, it takes `anew`. If it was one
 * alone nobody can say which is meant, and that its words are to be gone is what was promised.
 */
export function goingWith(store: Store, taskKey: string, asked: number[], named: number[]): { emptied: number[]; anew: [about: number, by: number][]; going: number[]; holding: number[] } {
  const { held, about, madeBy } = bookOf(store), isGone = (id: number) => held(id)?.gone === true
  /** What people had said that is gone, of all that an entry stands for. */
  const standsFor = (id: number): number[] => madeBy(id).filter((c) => isPlaced(c) && isGone(c.about)).flatMap((c) => (held(c.about)!.metadata['dream.id'] === undefined ? [c.about] : standsFor(c.about)))
  /** Whether an entry of a dream is there to be read, and is no mere note of others. */
  const isRead = (id: number) => {
    const entry = held(id)
    return entry !== undefined && !entry.gone && entry.metadata['dream.what'] === 'entry' && entry.endedReason === undefined && entry.supersededBy === undefined
  }
  /** The same, and what it holds besides in whose place nothing stands, where no other entry that is told holds it. */
  const alone = (id: number): number[] => {
    const isElsewhere = (other: number) => store.tellingOf([other]).some((entry) => !named.includes(entry) && isRead(entry))
    return [...standsFor(id), ...listIn(held(id)!.metadata['dream.holds']).filter((other) => isGone(other) && !about(other).some(isPlaced) && !isElsewhere(other))]
  }
  const isWrong = ({ metadata, endedReason }: Held) => metadata['dream.out'] === 'for good' && endedReason !== undefined && endedReason !== retired
  /** The entries that had taken the place of one, and are there still, where this is to clear up after their dream. */
  const cleared = Map.groupBy(store.replacedWithin(taskKey, asked).filter(([, by]) => held(by) && !isWrong(held(by)!)), ([about]) => about)
  const clearedFor = (id: number) => (cleared.get(id) ?? []).map(([, by]) => by)
  /** The entry a dream has put in the place of one, which stands there now. */
  const instead = (id: number) => about(id).find((c) => isPlaced(c) && held(id)!.supersededBy === c.by)?.by
  for (let emptied = named.filter((id) => cleared.has(id) || instead(id) !== undefined); ;) {
    const words = new Set(named.filter((id) => !emptied.includes(id)).flatMap((id) => [id, ...alone(id)]))
    const holding = store.tellingOf([...words]).filter((id) => !words.has(id)), going = new Set([...words, ...holding])
    const told = (id: number): boolean => [...clearedFor(id), instead(id)].some((entry) => entry !== undefined && !going.has(entry) && held(entry) && (!isGone(entry) || told(entry)))
    const left = emptied.filter((id) => !going.has(id) && told(id))
    if (left.length === emptied.length) return { emptied, anew: left.filter((id) => !about(id).some(isPlaced)).map((id) => [id, clearedFor(id)[0]!]), going: [...going], holding }
    emptied = left
  }
}

/**
 * Which entries of dreams may stand or fall when these fall and those may be over: what was built on them, and on what they speak of in turn. Each
 * comes after those it was built on. And which others may be over with them, or no longer.
 */
function touchedBy({ held, about, madeBy, correcting, resting, bases }: Book, fallen: Iterable<number>, over: Iterable<number>, emptied: Set<number>): [touched: number[], along: Set<number>] {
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
      // whichever others tell what is gone, and what had given way to it, for that goes by whether any does
      if (emptied.has(id) || held(id)?.gone) falls.push(...about(id).filter(isPlaced).map((c) => c.entry)), left.push(...correcting(id).map((c) => c.about))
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

/** Whether a claim says anything still, if these entries of dreams stand; `asked` gathers those it goes by. */
type Says = (claim: Claim, stands: (entry: number) => boolean, asked?: Set<number>) => boolean

/** Works out which of the entries that a change touches are sound, by what they were made of, once some have `fallen` and some are `outdated`, each for a reason. */
function standingOf(book: Book, touched: number[], fallen: Set<number>, outdated: Map<number, Reason>, says: Says, time: string) {
  const { held, about, sources, bases, wordOn, out, saying, beneath, originals } = book, may = new Set(touched)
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
      if (c.by === known || c.by === seenFrom || beneath(c.by).has(seenFrom) || !stands(c.entry) || !says(c, stands, asked)) return []
      const found = c.what === 'placed' ? reasons(c.by, seenFrom, stands, asked) : [{ at: c.at!, after: c.entry, instead: originals(c.by) }]
      if (found.length > 0) asked?.add(c.entry)
      return found
    })]
  }
  /**
   * Why what an entry of a dream rests on is over. A link or a correction says nothing of its own that could be. What a dream put beside the entries
   * it was made from is left out where it is read, once one of those has changed; what stands in the place of some would keep them hidden, and falls.
   */
  const why = (id: number, stands: (entry: number) => boolean, asked?: Set<number>): Reason[] => {
    const { kind, metadata } = held(id)!, rests = metadata['dream.what'] !== 'entry' ? [] : isDreamt(kind) ? bases(id) : sources(id)
    // one that is said to hold only from some later time on does not yet, whenever that was said
    return [...(outdated.has(id) ? [outdated.get(id)!] : []),
      ...rests.flatMap((base) => [...reasons(base, id, stands, asked), ...((held(base)?.validFrom ?? '') > time ? [{ at: time, instead: [base] }] : [])])]
  }

  const among = (those: Set<number>) => (id: number): boolean => (may.has(id) ? those.has(id) : !out(id))
  /** Those that speak against one another in a ring, and why each would not stand if the others did. */
  const ring = new Map<number, Reason[]>()
  /** Those that stand if these do, when it comes to what they say of others. */
  function standing(assumed: Set<number>): Set<number> {
    const found = new Set<number>()
    for (const id of touched) {
      if (held(id) && !fallen.has(id) && !ring.has(id) && out(id) !== 'for good' && bases(id).every(among(found)) && why(id, among(assumed)).length === 0) found.add(id)
    }
    return found
  }
  /** Those that stand whatever becomes of the ones in doubt, and those that may. */
  function bounds(): [Set<number>, Set<number>] {
    let most = standing(new Set()), least = standing(most)
    while (least.size < most.size) {
      const fewer = standing(least), more = standing(fewer), settled = fewer.size === most.size && more.size === least.size
      most = fewer, least = more
      if (settled) break
    }
    return [least, most]
  }
  // Where entries speak against one another in a ring there may be no answer. None of those stands then: what they had put away is back, and the
  // next dream sees to it anew. What only hangs on them goes by that, as it would had they been put to rest long before.
  let [least, most] = bounds()
  for (let open: number[]; (open = touched.filter((id) => least.has(id) !== most.has(id))).length > 0; [least, most] = bounds()) {
    const hangsOn = once((id) => { const asked = new Set(bases(id)); why(id, among(most), asked); return open.filter((other) => asked.has(other)) })
    const behind = once((id) => { const all = new Set<number>(); for (const left = [id]; left.length > 0;) for (const next of hangsOn(left.pop()!)) if (!all.has(next)) all.add(next), left.push(next); return all })
    for (const id of open) if ([...behind(id)].every((other) => behind(other).has(id))) ring.set(id, why(id, among(most)))
  }
  const sound = among(least)
  return { sound, why: (id: number) => ring.get(id) ?? why(id, sound) }
}

/**
 * Works out anew what follows from a change, and writes it. Gives those of the `undone` that stay, and which entries besides are `kept` from now on, or
 * for a new reason: told though what they stood on is not, for they alone tell something that was deleted.
 */
export function settle(store: Store, now: Date, { over = [], placed = [], struck = [], wrong = { ids: [], reason: '' }, outdated = new Map(), gone = [], undone = [], deleted = [], emptied = [] }: Change): { stay: number[]; kept: number[] } {
  const book = bookOf(store), { held, about, madeBy, sources, bases, wordOn, out, saying, originals } = book
  const time = timeText(now)!, last = store.last(), empty = new Set(emptied), fallen = new Set([...wrong.ids, ...gone, ...undone]), dated = new Map([...outdated].map(([id, by]): [number, Reason] => [id, { at: time, after: last, instead: [by] }]))
  const all = (id: number) => (['about', 'entry', 'successor'] as const).flatMap((which) => store.claims(which, id))
  // Of what was never there nothing is said, nor does it stand in the place of anything. Where a note is deleted, what it said goes with what that spoke for.
  const strikes = new Map([...struck, ...wrong.ids.flatMap(madeBy), ...gone.flatMap(all), ...[...fallen].flatMap((id) => store.claims('successor', id)).filter((c) => !held(c.entry)),
    ...deleted.flatMap(madeBy).filter((c) => c.what === 'linked' || c.what === 'placed')].map((c) => [c.id, c]))
  const [touched, along] = touchedBy(book, [...fallen, ...dated.keys()], [...over, ...emptied, ...[...strikes.values(), ...undone.flatMap(madeBy)].map((c) => c.about)], empty)

  const away = new Set([...gone, ...deleted])
  /** Whether an entry has its words, and goes on to. */
  const tells = (id: number) => held(id) !== undefined && !held(id)!.gone && !empty.has(id) && !away.has(id)
  const isPlace = (id: number) => held(id) !== undefined && !away.has(id) && (held(id)!.gone || empty.has(id))
  const live = (c: Claim) => !strikes.has(c.id), standsFor = (id: number) => madeBy(id).filter((c) => isPlaced(c) && live(c))
  /** The entries that tell what is gone, the first claimed first, each by the claim that leads to it. */
  const tellers = (id: number): [teller: number, claim: Claim][] =>
    about(id).filter((c) => isPlaced(c) && live(c)).flatMap((c) => (tells(c.entry) ? [[c.entry, c] as [number, Claim]] : isPlace(c.entry) ? tellers(c.entry).map(([teller]) => [teller, c] as [number, Claim]) : []))
  const isOver = (id: number) => { const word = wordOn(id); return (word && (word.by !== undefined || word.reason !== undefined || word.end! <= time)) || about(id).some((c) => saying(c)) }
  /** What people had said that is gone, and would still hold, of all that an entry stands for. */
  const left = (id: number): number[] => standsFor(id).flatMap(({ about: at }) => (tells(at) ? [] : held(at)?.metadata['dream.id'] !== undefined ? left(at) : isOver(at) ? [] : [at]))
  /**
   * What tells the words of an entry that is gone while the one that took its place is at rest: what it was made of, whoever wrote that, or what that was
   * corrected to.
   */
  const madeOf = once((id): Set<number> => {
    const all = new Set<number>()
    for (const left = [id]; left.length > 0;) {
      const { metadata = {} } = held(left.pop()!) ?? {}
      for (const at of [...listIn(metadata['dream.holds']), ...listIn(metadata['dream.through'])]) {
        if (!all.has(at)) all.add(at), left.push(...about(at).filter((c) => c.what === 'corrected' && !tells(c.by)).map((c) => c.by))
      }
    }
    return all
  })
  /**
   * Whether a claim is there to count, and if it is a correction, whether what is to hold instead is there still, or an entry that has taken its place.
   * That one may be at rest, for then its words are told by what they came from; but not where they came from the very entry that is corrected.
   */
  const says: Says = (claim, stands, asked) => {
    if (!live(claim) || claim.what !== 'corrected' || tells(claim.by)) return live(claim)
    const those = isPlace(claim.by) ? tellers(claim.by).map(([entry]) => entry) : []
    if (!madeOf(claim.by).has(claim.about)) return those.length > 0
    for (const entry of those) asked?.add(entry)
    return those.some(stands)
  }
  let { sound, why } = standingOf(book, touched, fallen, dated, says, time)
  /** The one that tells what is gone: one that is sound if any is, else the first. */
  const teller = (id: number) => { const those = tellers(id); return those.find(([entry]) => sound(entry)) ?? those[0] }

  // Of a dream that is taken back stays what alone tells something, and the places on the way there. As the rest of it goes, so may what that told.
  let stay = undone
  for (let most = -1; stay.length !== most;) {
    most = stay.length
    const needed = new Set<number>()
    for (const id of new Set(stay.flatMap(left))) for (let at = teller(id)?.[1]; at; at = tells(at.entry) ? undefined : teller(at.entry)?.[1]) needed.add(at.entry)
    for (const id of stay.filter((id) => !needed.has(id))) away.add(id)
    stay = stay.filter((id) => needed.has(id))
    if (stay.length < most) ({ sound, why } = standingOf(book, touched, fallen, dated, says, time))
  }
  for (const id of undone) for (const c of stay.includes(id) ? madeBy(id).filter((c) => !isPlaced(c) || tells(c.about)) : all(id)) strikes.set(c.id, c)

  // Where nothing stands in a place any more, it goes as well, and with it what it had stood for. But that of what people said stays while an entry is there
  // that holds the words: whether these are over is seen by it.
  const idle = new Set<number>(), isOfDream = (id: number) => held(id)?.metadata['dream.id'] !== undefined
  const wordsOf = (id: number) => [...listIn(held(id)?.metadata['dream.holds']), ...madeBy(id).filter(isPlaced).map((c) => c.about)]
  const open = new Set([...along, ...touched, ...[...away].flatMap(wordsOf)])
  for (const id of open) {
    if (idle.has(id) || !isPlace(id) || about(id).some((c) => isPlaced(c) && live(c)) || (!isOfDream(id) && store.tellingOf([id]).some((other) => !away.has(other)))) continue
    idle.add(id), away.add(id)
    for (const c of madeBy(id).filter(isPlaced)) strikes.set(c.id, c)
    // to be looked at once more
    for (const other of wordsOf(id)) open.delete(other), open.add(other)
  }

  const counts = (c: Claim): boolean => says(c, sound) && sound(c.entry) && (!isPlaced(c) || tells(c.entry) || about(c.entry).some((o) => isPlaced(o) && counts(o)))
  /** Whether an entry is told though it is not sound, being the one to tell what is gone. */
  const kept = once((id) => !sound(id) && tells(id) && left(id).some((at) => teller(at)?.[0] === id))
  const claims = [...touched.filter((id) => sound(id) === (out(id) !== undefined)).flatMap(madeBy), ...strikes.values()], stays = (id: number) => !away.has(id) && held(id) !== undefined

  // all of it is read before any of it is written
  const said = [...claims, ...deleted.flatMap(madeBy)].filter((c) => c.said === undefined && live(c) && c.what !== 'linked')
    .flatMap((c) => { const word = saying(c); return word ? [[c.id, word] as const] : [] })
  // those that go by what is said otherwise, and those built on what has fallen now, through whatever others, are never to be sound again
  const unbuilt = new Set<number>()
  for (const id of touched) if (!fallen.has(id) && (dated.has(id) || bases(id).some((base) => fallen.has(base) || unbuilt.has(base)))) unbuilt.add(id)
  const lost = new Set([...fallen, ...touched.filter((id) => !sound(id) && (out(id) === 'for good' || unbuilt.has(id) || bases(id).some((base) => out(base) === 'for good')))])
  const rest = new Map<number, Required<Reason>>(), notes = touched.filter(stays).map(noteOf).filter(([id, metadata]) => !isDeepStrictEqual(metadata, held(id)!.metadata))
  const ends = [...new Set([...along, ...placed, ...touched, ...claims.filter((c) => c.what !== 'linked').map((c) => c.about)])].filter(stays).map(endOf)
    .filter((is) => (['supersededBy', 'supersededAt', 'endedReason', 'validTo'] as const).some((part) => held(is.id)![part] !== is[part]))
  const linked = claims.filter((c) => c.what === 'linked' && stays(c.about) && stays(c.by))
    .map(({ about, by }) => ({ about, by, holds: store.claims('about', about).some((c) => c.what === 'linked' && c.by === by && counts(c)) }))
  // What people wrote from an entry that is never to stand again came from what that was made of, and what they tied it to is tied to what it stood for.
  const isPast = (id: number) => lost.has(id) || (idle.has(id) && isOfDream(id)) || out(id) === 'for good'
  const from = under(sources, isPast), stoodFor = under((id) => madeBy(id).filter(isPlaced).map((c) => c.about), isPast)
  // What a dream made of one that is deleted came from the nearest that are there still; where they stay as history they tell what they came from themselves.
  const nearest = under(sources, (id) => !stays(id))
  const passed = [...new Set([...lost].filter((id) => fallen.has(id) || out(id) !== 'for good').concat([...idle].filter(isOfDream)))].map((id) => ({ id, from: from(id), nearest: stays(id) ? [] : nearest(id), stoodFor: stoodFor(id) }))

  for (const { id, from, nearest, stoodFor } of passed) {
    store.passFrom(id, from, 'people')
    store.passFrom(id, nearest, 'dreams')
    store.passTies(id, stoodFor)
  }
  for (const [claim, word] of said) store.keepSaid(claim, word)
  for (const [id, metadata] of notes) store.keepMetadata(id, metadata)
  for (const end of ends) store.keepHeld(end)
  for (const { about, by, holds } of linked) holds ? store.tieLinked(about, by) : store.untie(about, by, 'dreamt')
  store.strike(strikes.keys())
  store.remove([...idle])
  return { stay, kept: touched.filter((id) => !fallen.has(id) && kept(id) && (unbuilt.has(id) || held(id)!.metadata['dream.kept'] === undefined)) }

  /**
   * What an entry of a dream notes of its ground. Where that is not sound it says after which entry that was, and what its direction has to read again:
   * by what put it to rest, and not by when that was seen, which goes by the order things were taken back in.
   */
  function noteOf(id: number): [number, Record<string, string>] {
    const { metadata: { 'dream.kept': _, ...noted }, validTo } = held(id)!, { 'dream.out': was, 'dream.again': again, ...metadata } = noted
    const told: Record<string, string> = { ...(kept(id) ? { 'dream.kept': 'true' } : {}), ...(outdated.has(id) ? { 'dream.anew': JSON.stringify([...new Set([...listIn(noted['dream.anew']), outdated.get(id)!])]) } : {}) }
    if (sound(id)) return [id, metadata]
    if (was === 'for good') return [id, { ...noted, ...told }]
    const reasons = [...bases(id).flatMap(restOf), ...why(id)]
    // where nothing names an entry it was after, it is the last there was when that was first seen
    const { at: before = validTo ?? time, seen = last } = againIn(again), unnamed = reasons.length === 0 || reasons.some((reason) => reason.after === undefined)
    const least = <T>(all: T[], none: T): T => (all.length > 0 ? all.reduce((a, b) => (b < a ? b : a)) : none)
    const at = least(reasons.map((reason) => reason.at), was && before < time ? before : time), after = least(reasons.map((reason) => reason.after ?? seen), seen)
    const read = [...new Set([...originals(id), ...reasons.flatMap((reason) => reason.instead)])].sort((a, b) => a - b)
    rest.set(id, { at, after, instead: read })
    return [id, { ...metadata, ...told, 'dream.out': lost.has(id) ? 'for good' : 'for now', ...(fallen.has(id) ? {} : { 'dream.again': JSON.stringify({ read, after, at, ...(unnamed ? { seen } : {}) }) }) }]
  }
  /** Why an entry is not sound that others were built on: as worked out here, else as it is noted. */
  function restOf(id: number): Reason[] {
    if (sound(id)) return []
    const { read = [], after, at = held(id)?.validTo ?? time } = againIn(held(id)?.metadata['dream.again'])
    return [rest.get(id) ?? (fallen.has(id) ? { at: time, instead: [] } : { at, after, instead: read })]
  }
  /**
   * How an entry stands now: by what people said of it, or of what stood in its place and does no longer; else by the first claim that counts. One that is
   * gone says which way its teller is, and only that it is over where somebody said so.
   */
  function endOf(id: number): Pick<Held, 'id' | 'supersededBy' | 'supersededAt' | 'endedReason' | 'validTo'> {
    const { supersededBy, supersededAt, endedReason, validTo, metadata } = held(id)!, own = wordOn(id)
    const others = about(id).filter(counts), word = about(id).filter((c) => !counts(c)).map(saying).find((said) => said && !others.some((c) => isSame(said, saying(c)))), first = word ? undefined : others[0]
    const atRest = () => ({ endedReason: retired, validTo: rest.get(id)?.at ?? againIn(metadata['dream.again']).at ?? validTo ?? time })
    if (isPlace(id)) {
      const way = teller(id)?.[1], over = own?.reason !== undefined ? own.end : own?.by !== undefined ? own.at : word && (word.end ?? word.at)
      return { id, supersededBy: way?.by, supersededAt: way?.at, ...(over !== undefined ? { endedReason: forgotten, validTo: over } : !sound(id) ? atRest() : { endedReason: undefined, validTo: own?.end }) }
    }
    const replaced = own?.by !== undefined ? { supersededBy, supersededAt } : { supersededBy: first?.by ?? word?.by, supersededAt: first?.at ?? word?.at }
    const ended = own?.reason !== undefined ? { endedReason, validTo }
      : wrong.ids.includes(id) ? { endedReason: wrong.reason, validTo: time }
      : word?.end !== undefined ? { endedReason: word.reason, validTo: own?.end !== undefined && own.end < word.end ? own.end : word.end }
      : !sound(id) && !kept(id) ? atRest()
      : { endedReason: undefined, validTo: own?.end }
    return { id, ...replaced, ...ended }
  }
  /** What is there under each entry, by a way down that goes on through some. */
  function under(down: (id: number) => number[], goesOn: (id: number) => boolean): (id: number) => number[] {
    const found: (id: number) => number[] = once((id) => [...new Set(down(id).flatMap((next) => [...(stays(next) ? [next] : []), ...(goesOn(next) ? found(next) : [])]))])
    return found
  }
}

/** What an entry that was put to rest notes: what is to be read again, after which entry that was, and when; and what the last one was when that was seen. */
const againIn = (note: string | undefined): { read?: number[]; after?: number; at?: string; seen?: number } => (note ? JSON.parse(note) : {})
