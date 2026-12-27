// An entry as it is told to the application.

import { dayOf, followUpIn, metadataFor, ownIn, partsIn, partsTold, saidIn, statedIn, statements, theirsIn, type Kept, type Own, type Said } from './notes.ts'
import type { Node, Source, Store } from './store.ts'
import type { DreamFinding, Earlier, MemoryEntry, MemoryItem, Reach, Reading, Validity, Where } from './types.ts'

const headlineLength = 120

/** What is known of an entry, for the application to go by. */
export function entryOf(node: Node, now: Date): MemoryEntry {
  const { metadata = {}, validity } = node
  // what is to take its place some day has not yet
  const followUp = validity?.end && validity.end <= now ? undefined : followUpIn(node.recheck)
  const dreamt = metadata['dream.id']
  return {
    id: node.id,
    headline: node.headline,
    content: node.content,
    grade: node.grade,
    kind: node.kind,
    metadata: theirsIn(node.metadata),
    occurrence: dreamt === undefined ? statedIn(node.occurrence) : undefined,
    scope: node.scope,
    written: node.written,
    days: daysOf(node),
    ...saidIn(node.metadata),
    ...(metadata['dream.parts'] ? { parts: partsTold(metadata) } : {}),
    followUp: followUp && { ...followUp, raised: node.raised },
    dream: dreamt === undefined ? undefined
      : { id: Number(dreamt), direction: metadata['dream.direction']!, what: metadata['dream.what'] as DreamFinding['what'], hunch: metadata['dream.hunch'] === undefined ? undefined : true,
        ...(metadata['dream.kept'] ? { kept: true as const } : {}),
        ...(metadata['dream.form'] ? { form: metadata['dream.form'] as DreamFinding['form'] } : {}), ...(metadata['dream.general'] ? { general: true as const } : {}),
        ...(metadata['dream.reason'] ? { reason: metadata['dream.reason'] } : {}) },
    validity,
    revision: node.revision,
  }
}

export interface Telling {
  full: boolean
  relevance?: number
  reach?: Reach
}

export const itemOf = (node: Node, retrievability: number, now: Date, { full, relevance = 0, reach }: Telling): MemoryItem => ({
  ...entryOf(node, now),
  content: full || node.grade === 'authoritative' ? node.content : undefined,
  relevance,
  retrievability,
  degree: node.degree,
  reach,
})

/** When it was said, or written where nobody says. */
export const whenOf = (node: Pick<Node, 'metadata' | 'written'>): Date => saidIn(node.metadata).at ?? node.written

/** The days it came up. An entry of the .NET library has none noted, and then it is the one it was said. */
export const daysOf = (node: Node): string[] => node.days ?? [dayOf(whenOf(node))]

/** An answer given at once. A promise is always true, and would let everything through. */
function answered(answer: unknown): boolean {
  if (typeof (answer as { then?: unknown } | undefined)?.then === 'function') throw new TypeError('where gave a promise; it has to answer at once')
  return Boolean(answer)
}

const every = (): boolean => true

/** Whether an entry is one the application wants, asked once of each. */
export function wantedBy(where: Where | undefined, now: Date): (node: Node) => boolean {
  if (!where) return every
  const known = new Map<number, boolean>()
  return (node) => {
    if (!known.has(node.id)) known.set(node.id, node.standing === 'gone' ? wantsWhatIsGone(where, entryOf(node, now)) : answered(where(entryOf(node, now))))
    return known.get(node.id)!
  }
}

/** Whether an entry is wanted whose words are gone, by what is still known of it. A condition that asks for the words has no answer, and then it is not. */
function wantsWhatIsGone(where: Where, entry: MemoryEntry): boolean {
  let isKnown = true
  const unknown = { headline: '', content: '', occurrence: '', ...(entry.written === never ? { written: never, validity: undefined } : {}) }
  for (const [name, value] of Object.entries(unknown)) Object.defineProperty(entry, name, { enumerable: true, get: () => { isKnown = false; return value } })
  return answered(where(entry)) && isKnown
}

const never = new Date(NaN)
/** What is left to be known of an entry whose very place is no longer there: not even when it was written, or whether it held. */
const nowhere = { headline: '', content: '', grade: 'associative', stability: 0, salience: 0, age: 0, degree: 0, strength: 0, strengthAge: 0, revision: 0, written: never } as const

/** A part of what an entry tells, as the entry it was, by its `place`: when it was written and how long it held are its own, and never those of the one that tells it. */
const asItWas = (part: Kept, { taskKey, scope, kind }: Node, place: Node | undefined): Node =>
  ({ ...nowhere, ...place, id: part.id, taskKey, scope, kind, standing: 'gone', metadata: metadataFor(part), days: part.days })

/** Says of each item what stood in its place before it, the latest first, and whole where the item is. */
export function withEarlier(store: Store, items: MemoryItem[], wanted: (node: Node) => boolean): MemoryItem[] {
  const before = store.earlier(items.map((i) => i.id))
  return before.size === 0 ? items : items.map((item) => {
    const told = (n: Node): Earlier => ({ id: n.id, headline: n.headline, content: item.content === undefined ? undefined : n.content, at: whenOf(n), end: n.validity!.end! })
    const earlier = before.get(item.id)?.filter(wanted).map(told)
    return { ...item, earlier: earlier?.length ? earlier : undefined }
  })
}

/** The number of another entry, for whoever may see that one. One that was deleted is no secret, and tells that something was there. */
function namedTo(store: Store, others: (number | undefined)[], nodes: Map<number, Node>, wanted: (node: Node) => boolean): (id: number | undefined) => number | undefined {
  if (wanted === every) return (id) => id
  const known = new Map([...store.some(new Set(others.filter((id) => id !== undefined && !nodes.has(id)) as number[])), ...nodes.values()].map((n) => [n.id, n]))
  return (id) => (id !== undefined && known.has(id) && !wanted(known.get(id)!) ? undefined : id)
}

/**
 * What an entry says of others, for whoever is told of it, be that who asked, who is to decide what comes first, or a model that dreams: one that is not `wanted` is named nowhere,
 * neither as what replaced it nor with what it had said beside its words, whether it is still there or not.
 */
export function withoutHidden<T extends Pick<MemoryEntry, 'id' | 'validity' | 'parts' | 'metadata'>>(store: Store, entries: T[], nodes: Map<number, Node>, wanted: (node: Node) => boolean): T[] {
  const tellers = store.tellers(entries.flatMap((e) => e.validity?.supersededBy ?? []))
  const told = namedTo(store, [...entries.map((e) => e.validity?.supersededBy), ...tellers.values()], nodes, wanted)
  return entries.map((entry) => {
    const { validity } = entry, node = nodes.get(entry.id)
    // where the words of what replaced it are gone, what tells these did
    const by = validity?.supersededBy, successor = by !== undefined && tellers.has(by) ? tellers.get(by) : by
    const all = wanted === every || !node ? [] : partsIn(node.metadata), ids = all.map((p) => p.id), known = new Map(all.length > 0 ? [...store.some(ids), ...store.places(ids)].map((n) => [n.id, n]) : [])
    const isShown = (p: Kept) => { const its = known.get(p.id); return wanted(its && its.standing !== 'gone' ? its : asItWas(p, node!, its)) }, shown = new Set(all.filter(isShown).map((p) => p.id))
    if (shown.size < all.length) entry = withoutTheirs(entry, all, shown, ownIn(node!.metadata))
    return { ...entry, validity: validity && { ...validity, supersededBy: told(successor) } }
  })
}

type Saying = Said & Pick<Own, 'metadata'>

/**
 * An entry that stands for these parts, told by those of them alone that are `shown`, and by what somebody has said of it itself. What only one that is hidden had said is said by nothing
 * else: not of the whole, nor by a part that stands for that one in its turn, which has it from there.
 */
function withoutTheirs<T extends Partial<Said> & Pick<MemoryEntry, 'parts' | 'metadata'>>(entry: T, all: Kept[], shown: Set<number>, own: Own): T {
  /** Whether one that is shown says this, and has it from itself. */
  const isShown = (says: (one: Saying) => boolean) => { const sayers = all.filter((p) => says(p) && (says(p.own ?? {}) || !all.some((q) => q.under === p.id && says(q)))); return sayers.length === 0 || sayers.some((p) => shown.has(p.id)) }
  const left = <P extends Partial<Said> & Pick<MemoryEntry, 'metadata'>>(one: P, itself: Own = {}): P => {
    const isLeft = (says: (one: Saying) => boolean) => says(itself) || isShown(says)
    const gone = statements.filter((name) => one[name] !== undefined && !isLeft((p) => p[name]?.valueOf() === one[name]!.valueOf())), theirs = Object.entries(one.metadata ?? {}).filter(([key, value]) => isLeft((p) => p.metadata?.[key] === value))
    return Object.fromEntries(Object.entries({ ...one, metadata: theirs.length > 0 ? Object.fromEntries(theirs) : undefined }).filter(([key, value]) => !(gone as string[]).includes(key) && (value !== undefined || key !== 'metadata'))) as P
  }
  const parts = entry.parts?.filter((p) => shown.has(p.id)).map((p) => left(p)).filter((p) => Object.keys(p).length > 1), whole = left(entry, own)
  return { ...whole, metadata: whole.metadata, parts: parts?.length ? parts : undefined }
}

/**
 * Says of each item what it came from, which of that has changed since, and how a writer tied it to the others. An entry that is not `wanted` is
 * named nowhere, neither there nor as what replaced an item or led to it.
 */
export function withTies(store: Store, items: MemoryItem[], nodes: Map<number, Node>, now: Date, unsaid: string[], wanted: (node: Node) => boolean): MemoryItem[] {
  const ids = items.map((i) => i.id), stated = store.among(ids, unsaid), sources = store.sources(ids)
  const told = namedTo(store, items.flatMap((i) => [i.reach?.from, i.reach?.origin, ...(sources.get(i.id) ?? []).map((s) => s.id)]), nodes, wanted)
  return withoutHidden(store, items, nodes, wanted).map((item) => {
    const { reach } = item, links = stated.filter((l) => l.from === item.id).map(({ to, kind }) => ({ to, kind }))
    const sound = sources.get(item.id)?.filter((s) => told(s.id) !== undefined), from = [...new Set(sound?.map((s) => s.id))], changed = sound && changedOf(sound, now)
    return {
      ...item, links: links.length > 0 ? links : undefined, from: from.length > 0 ? from : undefined, changed: changed?.length ? changed : undefined,
      reach: reach && { ...reach, from: told(reach.from), origin: told(reach.origin) },
    }
  })
}

/**
 * The sources that ended after an entry was written. How one had ended before then is known to it. What a dream wrote was made of what held then, so
 * there one counts as well that is now said to hold from some later time on, or to have been said by another than it read.
 */
export const changedOf = (sources: Source[], now: Date): number[] => [...new Set(sources.filter((s) => s.anew || (s.dreamt && s.from && s.from > now)
  || (s.end && s.end <= now && s.known !== null && !(s.by !== undefined && s.known === s.by))).map((s) => s.id))]

/** Leaves out what does not fit, though never the first or an authoritative one. A later, shorter one may still fit. */
export function within(budget: number | undefined, items: MemoryItem[]): MemoryItem[] {
  if (budget === undefined) return items
  let spent = 0
  return items.filter((item, i) => {
    const cost = (item.content?.length ?? item.headline.length + (item.passage?.text.length ?? 0))
      + (item.earlier ?? []).reduce((sum, e) => sum + (e.content ?? e.headline).length, 0)
    const fits = i === 0 || item.grade === 'authoritative' || spent + cost <= budget
    if (fits) spent += cost
    return fits
  })
}

export function admits(reading: Reading, validity: Validity | undefined, now: Date): boolean {
  if (reading === 'history' || !validity) return true
  const at = reading === 'current' ? now : reading
  return (!validity.from || validity.from <= at) && (!validity.end || at < validity.end)
}

/** The start of the content on one line, cut at a space where there is one near enough, and never inside a character. */
export function headlineOf(content: string): string {
  const line = content.replace(/\r\n|[\n\r\f\v\x1c-\x1e\x85\u2028\u2029]/g, ' ').trim()
  if (line.length <= headlineLength) return line
  let cut = line.lastIndexOf(' ', headlineLength)
  if (cut < headlineLength / 2) {
    cut = 0
    for (const { segment } of new Intl.Segmenter().segment(line)) {
      if (cut + segment.length > headlineLength) break
      cut += segment.length
    }
  }
  return `${line.slice(0, cut || headlineLength).trimEnd()}…`
}
