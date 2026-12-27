// An entry as it is told to the application.

import { dayOf, followUpIn, partsIn, saidIn, statedIn, theirsIn } from './notes.ts'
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
    ...(metadata['dream.parts'] ? { parts: partsIn(metadata) } : {}),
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
    if (!known.has(node.id)) known.set(node.id, answered(where(entryOf(node, now))))
    return known.get(node.id)!
  }
}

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
 * What an entry says of others, for whoever is told of it, be that who asked or who is to decide what comes first: one that is not `wanted` is named nowhere, neither
 * as what replaced it nor with what it had said beside its words.
 */
export function withoutHidden<T extends Pick<MemoryEntry, 'validity' | 'parts'>>(store: Store, entries: T[], nodes: Map<number, Node>, wanted: (node: Node) => boolean): T[] {
  const tellers = store.tellers(entries.flatMap((e) => e.validity?.supersededBy ?? []))
  const told = namedTo(store, [...entries.flatMap((e) => [e.validity?.supersededBy, ...(e.parts ?? []).map((p) => p.id)]), ...tellers.values()], nodes, wanted)
  return entries.map((entry) => {
    const { validity } = entry, parts = entry.parts?.filter((p) => told(p.id) !== undefined)
    // where the words of what replaced it are gone, what tells these did
    const by = validity?.supersededBy, successor = by !== undefined && tellers.has(by) ? tellers.get(by) : by
    return { ...entry, ...(parts ? { parts: parts.length > 0 ? parts : undefined } : {}), validity: validity && { ...validity, supersededBy: told(successor) } }
  })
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
