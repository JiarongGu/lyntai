// A reading of a journal as a graph of its own, apart from the one the originals may be in.

import { randomUUID } from 'node:crypto'
import type { MemoryEngine } from '../core/engine.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../core/errors.ts'
import { graphMemory, type GraphMemory } from '../core/graph/engine.ts'
import type { Cancel } from '../core/models.ts'
import { onlyKnown } from '../core/options.ts'
import { orderKinds, linkKinds, type Linking, type Ranked, type Ranking } from '../core/policies/contracts.ts'
import { sequenceLinking } from '../core/policies/linking.ts'
import { rankFusion } from '../core/policies/ranking.ts'
import { kindWeighted } from '../core/policies/traversal.ts'
import { limits, refKey, type Detail, type Expansion, type ItemRelation, type MemoryItem, type MemoryQuery, type MemoryRecall, type MemoryRef, type Relation } from '../core/records.ts'
import type { GraphLink, GraphStore } from '../core/store.ts'
import { matcherOf } from '../core/text/matcher.ts'
import { walkEngine, type EngineWalkOptions, type EngineWalkStep } from '../core/walk.ts'
import { memoryGraph } from '../stores/memory.ts'
import { jsonText } from './json.ts'
import { keyOf, outputsOf } from './records.ts'
import type { DreamSnapshot } from './snapshot.ts'

/**
 * What of the dreams is in a graph: nothing, the texts they wrote, the associations they drew, or both. A text opens with the
 * originals it cites in either case.
 */
export type DreamReading = 'originals' | 'refinements' | 'links' | 'both'

export interface DreamPage {
  /** The search below it, with its diagnostics. */
  original: MemoryRecall
  items: MemoryItem[]
  /** Additional originals or associations of what was opened, at most two. They have room of their own. */
  additions: MemoryItem[]
}

export interface DreamStep {
  original: EngineWalkStep
  items: MemoryItem[]
  /** Associations up to this step that the walk hasn't come to itself, at most two in all. */
  additions: MemoryItem[]
}

/** Something that a dream says two originals have to do with each other. */
export interface DreamAssociation {
  to: MemoryRef
  text: string
}

/** How a recall arranges its page. Without anything it is the ranking of the query. */
export interface DreamArrangement {
  /**
   * Give `count` places to the ranking of another lens, at the head of the page with `lead` and else at its end. An entry that both
   * have comes once, in its first place. What one of them leaves free goes to the other.
   */
  blend?: { lens: string; count: number; lead?: boolean }
}

interface Edge {
  from: MemoryRef
  to: MemoryRef
  kind: string
  relation?: ItemRelation
  text?: string
}
const isCitation = ({ kind }: Edge): boolean => kind === 'learns-from' || kind === 'groups'

/** Associations that come with an opened entry or a walk, and the characters they may take. */
const extraPlaces = 2
const extraChars = 1600
const openLens = 'dream.open'
/** Links of the dreams. They count for the ranking, and are followed only by name, so that they don't take the places of others. */
const hidden = ['dream.reminds-of', 'dream.learns-from', 'dream.groups', 'dream.builds-on', 'dream.refined-by']

const costOf = ({ content, headline, span }: MemoryItem): number => content?.length ?? headline.length + (span?.text.length ?? 0)

/** Opening a citation gives its full text. Apply the requested detail before counting characters. */
function atDetail(sources: MemoryItem[], { detail, query, spanChars = limits.spanChars }: MemoryQuery): MemoryItem[] {
  if (detail === 'full') return sources
  const matcher = detail === 'matching' ? matcherOf(query, sources.map(({ headline, content }) => ({ headline, content: content ?? headline }))) : undefined
  return sources.map(source => {
    const { content, ...brief } = source
    if (content === undefined) return source
    const item = source.grade === 'authoritative' ? source : brief
    return matcher ? { ...item, span: matcher.span(content, spanChars) } : item
  })
}

/** The order in which a model proposed something says nothing about which came first. */
function sourceSequence(): Linking {
  const sequence = sequenceLinking()
  return { kinds: sequence.kinds, links: (context, cancel) => (Object.hasOwn(context.write.metadata ?? {}, 'dream.kind') ? [] : sequence.links(context, cancel)) }
}

/** What a dream wrote comes before what it cites, if both match. The scores stay where they are. */
const refinementsFirst = (before: ReadonlyMap<number, readonly number[]>, basis: Ranking): Ranking => (candidates, context) => {
  const page = basis(candidates, context), pending = new Map(page.map((ranked) => [ranked.candidate.node.id, ranked])), result: Ranked[] = []
  function emit(id: number): void {
    const ranked = pending.get(id)
    if (!ranked) return
    pending.delete(id)
    for (const next of before.get(id) ?? []) emit(next)
    result.push({ ...ranked, score: page[result.length]!.score })
  }
  for (const { candidate } of page) emit(candidate.node.id)
  return result
}

export async function buildGraph(snapshot: DreamSnapshot, links: readonly GraphLink[], reading: DreamReading, store: GraphStore = memoryGraph(), cancel?: Cancel): Promise<DreamGraph> {
  cancel?.signal?.throwIfAborted()
  if (!store.importLinks) throw new UnsupportedError('A reading of a journal needs a store that can import links.')
  const { selection: { taskKey, scope }, active, entries } = snapshot, name = `dream-${randomUUID().replaceAll('-', '')}`, before = new Map<number, number[]>()
  const off = (kinds: readonly string[]) => Object.fromEntries(kinds.map((kind) => [kind, 0]))
  const graph = graphMemory(name, store, {}, {
    linking: [sourceSequence()],
    traversal: kindWeighted(off([...hidden, ...orderKinds]), { capTotal: true }),
    ranking: refinementsFirst(before, rankFusion()),
    rankings: { lookup: refinementsFirst(before, rankFusion({ retrievabilityWeight: 0, hopWeight: 0 })) },
    lenses: { [openLens]: { traversal: kindWeighted(off([...hidden, linkKinds.resembles])), learning: { expand: true } } },
  })
  if (!['originals', 'links', 'refinements', 'both'].includes(reading)) throw new ArgumentError(`Unknown dream reading '${reading}'.`)
  const hasRefinements = reading === 'both' || reading === 'refinements', hasLinks = reading === 'both' || reading === 'links', targets = new Map<string, MemoryRef>()
  // a graph holds a text once, so originals that say the same share an entry with all their keys
  for (const same of Map.groupBy(entries.filter((entry) => hasRefinements || !entry.change), (entry) => entry.text).values()) {
    const { text: content, change } = same[0]!, keys = same.flatMap((entry) => entry.sources)
    const { reference } = await graph.remember({
      taskKey, scope, content, grade: same.some((entry) => entry.grade === 'authoritative') ? 'authoritative' : 'associative',
      metadata: {
        'sources': jsonText(keys), 'dream.projection': name,
        ...(change && {
          'dream.id': active!.id, 'dream.kind': change.kind, 'dream.key': keyOf(change), 'dream.reason': change.reason, ...(change.intuitionAt && { 'dream.intuitionAt': roundTrip(change.intuitionAt) }),
          'dream.parents': jsonText(change.parents), 'dream.parentDates': jsonText(change.parentDates), 'dream.evidence': jsonText(change.evidence.map(({ key, createdAt, revision }) => ({ Key: key, CreatedAt: createdAt ?? null, Revision: revision ?? null }))),
        }),
      },
    }, cancel)
    for (const key of change ? [keyOf(change)] : keys) targets.set(key, reference)
  }

  const written: GraphLink[] = [], edges: Edge[] = [], ages = { ordinal: 0, volume: 0, elapsedDays: 0 }
  function connect(fromKey: string, toKey: string, forth: string, back: string, relation?: Relation, text?: string): void {
    const from = targets.get(fromKey), to = targets.get(toKey)
    if (!from || !to || from.id === to.id) return
    const [a, b] = [Number(from.id), Number(to.id)], said = text === undefined ? {} : { text }
    if (forth !== 'reminds-of') before.set(b, [...before.get(b) ?? [], a])
    const edge = (one: MemoryRef, other: MemoryRef, kind: string, isStated: boolean): Edge => ({ from: one, to: other, kind, ...(relation && { relation: { relation, other, assertedByThis: isStated } }), ...said })
    const forward = edge(from, to, forth, true)
    if (hasLinks || isCitation(forward)) edges.push(forward)
    if (!hasLinks) return
    edges.push(edge(to, from, back, false))
    written.push({ from: a, to: b, kind: `dream.${forth}`, weight: 1, age: 0, ages, connects: true }, { from: b, to: a, kind: `dream.${back}`, weight: 1, age: 0, ages, connects: true })
  }
  for (const change of active ? outputsOf(active) : []) {
    if (change.kind === 'link') {
      if (hasLinks) connect(change.evidence[0]!.key, change.evidence[1]!.key, 'reminds-of', 'reminds-of', change.relation, change.text)
      continue
    }
    for (const { key } of change.evidence) connect(keyOf(change), key, change.kind === 'rule' ? 'learns-from' : 'groups', 'refined-by')
    for (const parent of change.parents) connect(keyOf(change), parent, 'builds-on', 'refined-by')
  }
  // of the links the originals have where they are, those between two that are here
  for (const link of links) {
    const from = targets.get(`graph/${link.from}`), to = targets.get(`graph/${link.to}`)
    if (from && to && from.id !== to.id) written.push({ ...link, from: Number(from.id), to: Number(to.id) })
  }
  cancel?.signal?.throwIfAborted()
  await store.importLinks(name, written, cancel)
  return new DreamGraph(graph, edges)
}

/** With all seven digits, as .NET writes a time that is to be read back. */
const roundTrip = (time: Date): string => jsonText(time).slice(1, -1).replace(/(?:\.(\d+))?\+/, (_, fraction: string = '') => `.${fraction.padEnd(7, '0')}+`)

/** A reading of a journal to search and walk. References are good for this one alone. */
export class DreamGraph {
  /** The engine below it. */
  readonly index: GraphMemory
  readonly #edges: ReadonlyMap<string, readonly Edge[]>

  constructor(index: GraphMemory, edges: readonly Edge[]) {
    this.index = index
    this.#edges = Map.groupBy(edges, ({ from }) => refKey(from))
  }

  #of(reference: MemoryRef): readonly Edge[] {
    return this.#edges.get(refKey(reference)) ?? []
  }

  /** Search, and arrange the page if you want to. It keeps the limit and the character budget of the query. */
  async recall(query: MemoryQuery, arrangement: DreamArrangement = {}, cancel?: Cancel): Promise<DreamPage> {
    onlyKnown('arrangement', arrangement, ['blend'] satisfies (keyof DreamArrangement)[])
    const { blend } = arrangement
    if (blend) onlyKnown('blend', blend, ['lens', 'count', 'lead'])
    if (blend && (query.limit ?? 0) < 0) throw new ArgumentRangeError('A blended page cannot have a negative limit.')
    const own = await this.index.recall(query, cancel)
    const lookup = new Set(query.lens === 'lookup' ? own.items : [])
    if (!blend) return this.#page(own, own.items, lookup, query, cancel)
    const { items: other } = await this.index.recall({ ...query, lens: blend.lens }, cancel)
    if (blend.lens === 'lookup') for (const hit of other) lookup.add(hit)
    const limit = query.limit ?? Math.max(own.items.length, other.length), given = Math.min(Math.max(blend.count, 0), limit)
    const order = blend.lead ? [...other.slice(0, given), ...own.items, ...other.slice(given)] : [...own.items.slice(0, limit - given), ...other, ...own.items.slice(limit - given)]
    const seen = new Set<string>(), page: MemoryItem[] = []
    let spent = 0
    for (const item of order) {
      if (page.length === limit) break
      if (seen.has(refKey(item.reference))) continue
      // as the engine cuts: what doesn't fit is passed over, but for the first and for what is authoritative
      const cost = costOf(item)
      if (query.charBudget !== undefined && item.grade !== 'authoritative' && page.length > 0 && spent + cost > query.charBudget) continue
      seen.add(refKey(item.reference))
      spent += cost
      page.push(item)
    }
    return this.#page(own, page, lookup, query, cancel)
  }

  /** Follow each branch independently. A folded parent can be the last surviving evidence on its branch. */
  async #sources(hit: MemoryItem, taskKey: string, visited: Set<string>, cancel?: Cancel): Promise<MemoryItem[]> {
    const key = refKey(hit.reference)
    if (visited.has(key)) return []
    visited.add(key)
    const found = new Map<string, MemoryItem>()
    for (const edge of this.#of(hit.reference)) {
      if (!isCitation(edge) && edge.kind !== 'builds-on') continue
      const { items: [source] } = await this.index.expand({ reference: edge.to, taskKey, hops: 0, lens: 'lookup', detail: 'full', chosen: false }, cancel)
      if (!source) continue
      const originals = edge.kind === 'builds-on' ? await this.#sources(source, taskKey, visited, cancel) : [source]
      for (const item of originals) found.set(refKey(item.reference), item)
    }
    return found.size ? [...found.values()] : [hit]
  }

  /** Reserve each ranked hit until its replacement fits, including the dreams still to come. */
  async #page(recall: MemoryRecall, ranked: readonly MemoryItem[], lookup: Set<MemoryItem>, query: MemoryQuery, cancel?: Cancel): Promise<DreamPage> {
    const replace = (item: MemoryItem) => lookup.has(item) && Object.hasOwn(item.metadata ?? {}, 'dream.kind')
    const direct = ranked.filter(item => !replace(item))
    const seen = new Set(direct.map(item => refKey(item.reference)))
    let remaining = (query.charBudget ?? Infinity) - ranked.reduce((sum, item) => sum + costOf(item), 0)
    const items: MemoryItem[] = [], more: MemoryItem[] = []
    for (const hit of ranked) {
      if (!replace(hit)) { items.push(hit); continue }
      remaining += costOf(hit)
      const sources = await this.#sources(hit, query.taskKey, new Set(), cancel)
      const available = atDetail(sources, query).filter(source => !seen.has(refKey(source.reference)))
      if (!available.length) continue
      // Even an over-budget first hit can give its place to a shorter original.
      const room = Math.max(remaining, costOf(hit))
      const replacement = available.find(source => costOf(source) <= room || source.grade === 'authoritative')
      for (const source of available) if (source !== replacement) more.push(source)
      const item = replacement ?? hit
      if (seen.has(refKey(item.reference))) continue
      items.push(item)
      seen.add(refKey(item.reference))
      remaining -= costOf(item)
    }
    const additions: MemoryItem[] = []
    let left = extraChars
    for (const item of more) {
      const key = refKey(item.reference)
      if (seen.has(key) || costOf(item) > left) continue
      additions.push(item)
      seen.add(key)
      left -= costOf(item)
      if (additions.length === extraPlaces) break
    }
    const related = this.#related(items)
    return { original: { ...recall, items: related }, items: related, additions }
  }

  /** What dreams say an entry has to do with others. Nothing where the reading has no links. */
  associationsOf(entry: MemoryRef): DreamAssociation[] {
    return this.#of(entry).filter(({ kind }) => kind === 'reminds-of').map(({ to, text = '' }) => ({ to, text }))
  }

  /** With what a host said of two that are both on the page. As a link of their own it would change the walk. */
  #related(items: readonly MemoryItem[]): MemoryItem[] {
    const shown = new Set(items.map((item) => refKey(item.reference))), textOf = ({ relation, other, assertedByThis }: ItemRelation) => `${relation} ${assertedByThis} ${refKey(other)}`
    return items.map((item) => {
      const held = item.relations ?? [], known = new Set(held.map(textOf))
      const more = this.#of(item.reference).flatMap(({ relation, to }) => (relation && shown.has(refKey(to)) && !known.has(textOf(relation)) && known.add(textOf(relation)) ? [relation] : []))
      return more.length === 0 ? item : { ...item, relations: [...held, ...more] }
    })
  }

  /**
   * Open an entry. What a dream wrote comes with the originals it cites, under either lens and within the character budget. With
   * `lens: 'wander'` up to two associations come in addition.
   */
  async expand(request: Expansion, cancel?: Cancel): Promise<DreamPage> {
    const opened = await this.#open(request, cancel), { items } = opened, { lens, hops = 1, detail = 'headline', taskKey } = request
    const additions = lens === 'wander' && hops > 0 && items.length > 0 ? await this.#follow([items[0]!], new Set(items.map((item) => refKey(item.reference))), detail, taskKey, cancel) : []
    return { original: opened, items, additions }
  }

  async #open(request: Expansion, cancel?: Cancel): Promise<MemoryRecall> {
    const opened = await this.index.expand(request.lens === 'wander' ? { ...request, lens: openLens } : request, cancel), { hops = 1, detail = 'headline', charBudget = Infinity, taskKey } = request
    let items: readonly MemoryItem[] = opened.items
    const [seed] = items
    if (hops > 0 && seed && Object.hasOwn(seed.metadata ?? {}, 'dream.kind')) items = [seed, ...await this.#follow([seed], new Set([refKey(seed.reference)]), detail, taskKey, cancel, { citations: true, budget: charBudget - costOf(seed) })]
    return { ...opened, items: this.#related(items) }
  }

  /** The originals that some entries cite, or else at most two associations of them. */
  async #follow(seeds: Iterable<MemoryItem>, seen: Set<string>, detail: Detail, taskKey: string | undefined, cancel?: Cancel, { citations = false, budget = extraChars }: { citations?: boolean; budget?: number } = {}): Promise<MemoryItem[]> {
    const result: MemoryItem[] = []
    let left = budget
    for (const { reference, reach } of seeds) {
      for (const edge of this.#of(reference)) {
        if (isCitation(edge) !== citations || seen.has(refKey(edge.to))) continue
        seen.add(refKey(edge.to))
        const { items: [read] } = await this.index.expand({ reference: edge.to, ...(taskKey !== undefined && { taskKey }), hops: 0, chosen: false, lens: 'lookup' }, cancel)
        if (!read) continue
        const { content, ...brief } = read, target: MemoryItem = detail !== 'full' && read.grade !== 'authoritative' ? brief : read, cost = costOf(target)
        if (cost > left && !(citations && target.grade === 'authoritative')) continue
        left -= cost
        result.push({ ...target, reach: { steps: (reach?.steps ?? 0) + 1, origin: reach?.origin ?? reference, from: reference, kind: edge.kind, weight: 1 } })
        if (!citations && result.length === extraPlaces) return result
      }
    }
    return result
  }

  /** Search, and then step by step open what was found. Citations count as items of the walk. With `lens: 'wander'` it also follows two associations. */
  async* walk(query: MemoryQuery, options: EngineWalkOptions = {}, cancel?: Cancel): AsyncGenerator<DreamStep, void, undefined> {
    const { lens = query.lens, seedSelector: select, seedsPerStep = 3, hops = 1 } = options
    let seeds: MemoryItem[] = [], initial: MemoryItem[] = []
    // the walk goes over what is told, so that whoever chooses its way sees the citations too
    const told: MemoryEngine = {
      name: this.index.name, supported: [], remember: () => { throw new UnsupportedError('A reading of a journal is only read.') },
      recall: async (asked, stop) => {
        const page = await this.recall(asked, {}, stop)
        initial = page.additions
        return page.original
      },
      expand: (asked, stop) => this.#open({ ...asked, taskKey: query.taskKey }, stop),
    }
    const walk = walkEngine(told, query, select ? { ...options, seedSelector: (step) => (seeds = [...select(step)]) } : options, cancel)
    try {
      const first = await walk.next()
      if (first.done) return
      let step = first.value, additions = initial, frontier: MemoryItem[] = [], added = initial.length, isRunning = true
      const seen = new Set([...step.items, ...initial].map((item) => refKey(item.reference)))
      for (;;) {
        const items = this.#related(step.items)
        yield { original: { ...step, items }, items, additions: [...additions] }
        seeds = select ? [] : step.newItems.slice(0, Math.max(0, seedsPerStep))
        const next: IteratorResult<EngineWalkStep, void> | undefined = isRunning ? await walk.next() : undefined
        isRunning = next !== undefined && !next.done
        if (next && !next.done) {
          step = next.value
          const come = new Set(step.newItems.map((item) => refKey(item.reference)))
          for (const key of come) seen.add(key)
          additions = additions.filter((item) => !come.has(refKey(item.reference)))
        } else step = { ...step, number: step.number + 1, newItems: [], upgradedCount: 0 }
        frontier = lens === 'wander' && hops > 0 && added < extraPlaces ? await this.#follow([...seeds, ...frontier], seen, query.detail ?? 'headline', query.taskKey, cancel) : []
        if (!isRunning && frontier.length === 0) return
        additions.push(...frontier.slice(0, extraPlaces - added))
        added += frontier.length
      }
    } finally {
      await walk.return()
    }
  }
}
