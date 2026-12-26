import { randomUUID } from 'node:crypto'
import { agePast, continued, faded, salienceOf, tickOf, type Burst } from './decay.ts'
import { checked, correctable, dreamPrompt, findingsIn, nextReading } from './dream.ts'
import { admits, changedOf, headlineOf, isCandidate, itemOf, remembered, within, withTies } from './items.ts'
import { matcherOf } from './matching.ts'
import { dayOf, followUpIn, listIn, markOf, metadataOf, occurrenceOf } from './notes.ts'
import { placesOf, placesReserved, rank, type Candidate } from './ranking.ts'
import { retrace, storyNames, whenOf } from './retrace.ts'
import { pairsIn } from './search-terms.ts'
import { Store, type Neighbour, type Node, type Seed } from './store.ts'
import { names, subjectPrompt, subjectsIn } from './subjects.ts'
import type {
  Ask, Dream, DreamFinding, DreamOptions, DreamResult, Embedder, ExpandOptions, FollowUpQuery, Lens, MemoryCounts, MemoryItem, MemoryQuery,
  MemoryRecall, MemorySource, MemoryWrite, Reach, RetraceQuery, Story, StoryName, UpdateCandidate, Validity, WalkOptions, WalkStep, WriteResult,
} from './types.ts'
import { walk } from './walk.ts'

const defaultLimit = 10
const defaultPassage = 400
const maxHops = 2
/** Below this an entry counts as faded. */
const fadedFloor = 0.05
/** Candidates read for each entry asked for, and the most read when entries that no longer hold crowd out those that do. */
const candidatesPerItem = 4
const maxCandidates = 1000
/**
 * Asked in spaceless text, an entry that holds less of the question than this share of what the best one holds is not ranked by
 * it. The words of asking cannot be told from the others there, and so many entries hold one that they would bury the best.
 */
const leastShare = 0.25
/** How many of a recall's entries are tied to one another for having been found together. */
const recalledTogether = 5
/** How near in meaning two entries are to be tied, how many neighbours a write looks at, and a recall. */
const resembling = 0.6
const nearestToWrite = 6
const nearestToQuery = 20
/** Of one subject: how many entries a write is tied to, and how many a query that names it brings. */
const tiedBySubject = 3
const broughtBySubject = 5
const embeddedAtOnce = 32
/** How many feelings and how many dreams go with a recall. */
const besideItems = 3
const day = 24 * 60 * 60 * 1000

/** The kinds of tie written here. Only `wander` follows the order of writing, and what a dream connected. */
const wanderedOnly = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread', 'dreamt']
const ownKinds = [...wanderedOnly, 'recalled-with', 'resembles', 'shares-subject', 'comes-from', 'led-to']

interface Way {
  /** How many ties away a recall itself goes, and an expansion may go. */
  recallHops: number
  expandHops: number
  without: string[]
  /** Whether one step takes the strongest ties of all kinds together, or of each kind. */
  together: boolean
  /** Whether a subject the query names brings what is about it. */
  subjects: boolean
  ages: boolean
  learns: { recall: boolean; expand: boolean }
}
const plain: Way = {
  recallHops: maxHops, expandHops: maxHops, without: wanderedOnly, together: true, subjects: true, ages: true,
  learns: { recall: true, expand: true },
}
const lenses: Record<Lens, Way> = {
  lookup: { ...plain, recallHops: 0, expandHops: 0, subjects: false, ages: false, learns: { recall: false, expand: false } },
  wander: { ...plain, recallHops: 0, without: ['resembles'], together: false, subjects: false, learns: { recall: false, expand: true } },
}

export interface MemoryOptions {
  /** Which memory of the file to use: several can share one file, and none sees another's entries. `memory` when left out. */
  engine?: string
  /** Finds entries by meaning, and ties those that resemble one another. */
  embedder?: Embedder
  /** Says what each entry is about, and ties those about the same thing. Asked once for every write. */
  ask?: Ask
  /** The metadata key that names a conversation, so that `wander` can follow one. What was ended in it is only passed in `history`. */
  threadKey?: string
  /** Told when a model function failed, and the memory went on without it. A warning of the process when left out. */
  onModelError?: (error: unknown, during: 'embed' | 'ask') => void
  /** What time it is, for tests. */
  now?: () => Date
}

/** Opens the memory kept in a SQLite file, which may be your application's own, and makes what is missing. */
export function openMemory(path: string, options: MemoryOptions = {}): Memory {
  return new Memory(new Store(path, options.engine ?? 'memory'), options)
}

export class Memory {
  readonly #store: Store
  readonly #options: MemoryOptions
  #burst: Burst | undefined

  constructor(store: Store, options: MemoryOptions) {
    this.#store = store
    this.#options = options
  }

  close(): void {
    this.#store.close()
  }

  /**
   * Stores an entry, or refreshes the one already in these words. What is refused is refused whole: nothing is written.
   *
   * The entry is in the file before a model is asked. This resolves when the models have answered, and what they say was added.
   */
  async remember(write: MemoryWrite): Promise<WriteResult> {
    const { taskKey, scope, content, kind, validFrom, validTo } = write
    if (!content.trim()) throw new TypeError('content is blank')
    for (const name of ['occurrence', 'by', 'source', 'story'] as const) if (write[name]?.trim() === '') throw new TypeError(`${name} is blank`)
    if (kind !== undefined && kind !== 'feeling' && kind !== 'self') throw new RangeError(`there is no kind '${kind}' to write`)
    if (kind && write.followUp) throw new TypeError(`a '${kind}' is nothing to follow up; write that as an entry of its own`)
    if (validFrom && validTo && validTo < validFrom) throw new RangeError('validTo is before validFrom')
    const { ask } = this.#options
    const prompt = ask && !kind && this.#promptFor(write)
    const now = this.#now()
    const replaced = [...new Set(write.supersedes)], from = [...new Set(write.from)]
    // a feeling, or what somebody finds of themselves, buries nothing that was known
    const burst = kind ? this.#burst : continued(this.#burst, now)
    const { id, cues } = this.#store.transaction(() => {
      const start = startOf(write, now)
      const sources = from.map((source) => this.#own(source, taskKey))
      const open = write.followUp ? this.#sameMatter(write, from, now) : undefined
      const identity = { taskKey, scope, content, occurrence: open?.occurrence ?? occurrenceOf(write) }
      const same = this.#store.inWords(identity)
      const held = same.find((n) => overlaps(n.validity, start, validTo))
      if (write.followUp && !open && same.length > 0) throw new Error(`the follow-up '${write.occurrence}' is over; under another occurrence it is open again`)
      if (held && from.includes(held.id)) throw new RangeError(`entry ${held.id} cannot come from itself`)
      const id = this.#store.keep({
        ...write,
        ...identity,
        entryKind: kind,
        // said again without a day, it waits for the day it had
        recheck: write.followUp && !(open && write.followUp === true) ? markOf(write.followUp) : undefined,
        metadata: metadataOf(write, held?.metadata, {
          ...overIn(sources, held, now),
          ...(kind === 'self' ? { 'self.seen': daysOf(write, sources, held, now) } : {}),
        }),
        derivedHeadline: write.grade === 'authoritative' ? content : headlineOf(content),
        // what replaces another, or comes back after it had ended, does not reach back before it
        validFromIfUnset: replaced.length > 0 || (same.length > 0 && held === undefined) ? start : undefined,
        now,
        tick: kind || !burst ? apart : tickOf(burst),
      }, held?.id)
      if (replaced.length > 0) this.#supersede(id, replaced, taskKey, now)
      this.#derive(id, from, !kind)
      for (const { to, kind, symmetric } of write.links ?? []) this.#link(this.#own(id, taskKey), to, { kind, symmetric })
      if (!kind) {
        this.#order(id, this.#store.before(id, taskKey, { scope }), 'follows', 'precedes')
        const key = this.#options.threadKey, value = key && write.metadata?.[key]
        if (value) this.#order(id, this.#store.before(id, taskKey, { key, value }), 'follows-in-thread', 'precedes-in-thread')
      }
      const wordings = write.foundBy && [...new Set(write.foundBy.map((w) => w.trim()).filter(Boolean))]
      return { id, cues: wordings ? this.#store.keepCues({ ...identity, id }, wordings, now) : [] }
    })
    this.#burst = burst

    const [vector, subjects, wordings] = await Promise.all([
      this.#embed(content, 'document'),
      prompt ? this.#orWithout('ask', async () => subjectsIn(await ask!(prompt))) : undefined,
      cues.length > 0 ? this.#vectors(cues.map((c) => c.content), 'document') : undefined,
    ])
    const added = (vector || subjects) && this.#store.attempt(() => {
      wordings?.forEach((v, i) => this.#store.keepVector(cues[i]!.id, this.#options.embedder!.model, v))
      return this.#add(id, vector, subjects)
    })
    return { id, embedded: added === true && vector !== undefined, annotated: added === true && subjects !== undefined }
  }

  /** Finds what the query matches and what is tied to it, best first, as headlines unless asked for more. */
  async recall(query: MemoryQuery): Promise<MemoryRecall> {
    const way = query.kind ? lenses.lookup : wayOf(query.lens)
    if ((query.limit ?? defaultLimit) <= 0) return { items: [], feelings: [], dreams: [] }
    const vector = query.query?.trim() ? await this.#embed(query.query, 'query') : undefined
    const { recall, used } = this.#store.reading(() => this.#read(query, way, vector))
    // what was found is worth having, though another process should keep the file from learning that it was used
    if (way.learns.recall) this.#store.attempt(() => this.#learn(used), 100)
    return recall
  }

  #read(query: MemoryQuery, way: Way, vector: Float32Array | undefined): { recall: MemoryRecall; used: Node[] } {
    const { taskKey, validity = 'current', limit = defaultLimit, detail, query: said = '' } = query
    const now = this.#now(), kinds = this.#store.kinds(taskKey)
    const found = this.#gather(query, way, limit, now, vector, kinds).filter((c) => admits(validity, c.node.validity, now))
    const ranked = rank(found, way.ages)
    // what somebody found of themselves often enough stands before what is still a candidate
    if (query.kind === 'self') ranked.sort((a, b) => Number(isCandidate(a.node)) - Number(isCandidate(b.node)))
    // authoritative entries have places kept for them, after the others, and leave room for what else was found
    const [authoritative, others] = [true, false].map((exact) => ranked.filter((c) => (c.node.grade === 'authoritative') === exact)) as [Found[], Found[]]
    const reserved = placesReserved(authoritative.length, others.filter((c) => c.hop === 0).length, limit, authoritative.some((c) => c.places.length > 0))
    const page = [...others.slice(0, limit - reserved), ...authoritative.slice(0, reserved)]
    const beside = query.kind ? [] : this.#beside(query, page.map((c) => c.node), vector, kinds, now)
    const matcher = matcherOf(said, [...found.map((c) => c.node), ...beside])
    const itemsOf = (all: { node: Node; relevance?: number; reach?: Reach }[]) => all.map(({ node, relevance, reach }) => ({
      ...itemOf(node, { full: detail === 'full', relevance, reach }),
      score: matcher ? matcher.score(node) : undefined,
      passage: matcher && detail === 'matching' ? matcher.passage(node.content, query.passageLength ?? defaultPassage) : undefined,
    }))
    const recall = this.#told(itemsOf([...page, ...beside.map((node) => ({ node }))]), query.charBudget, [...page.map((c) => c.node), ...beside], page.length, now)
    return { recall, used: page.map((c) => c.node).filter((n) => recall.items.some((i) => i.id === n.id)) }
  }

  /** The first `own` of the items, and beside them the feelings and the dreams, which have only the room that is left. */
  #told(items: MemoryItem[], budget: number | undefined, nodes: Node[], own: number, now: Date): MemoryRecall {
    const main = new Set(items.slice(0, own).map((i) => i.id))
    const told = withTies(this.#store, within(budget, items), new Map(nodes.map((n) => [n.id, n])), now, ownKinds)
    const beside = (kind: string) => told.filter((i) => !main.has(i.id) && i.kind === kind)
    return { items: told.filter((i) => main.has(i.id)), feelings: beside('feeling'), dreams: beside('dream') }
  }

  /** The feelings and the dreams that came from these entries or match the query. */
  #beside(query: Pick<MemoryQuery, 'taskKey' | 'scope' | 'query' | 'validity' | 'lens'>, items: Node[], vector: Float32Array | undefined, kinds: Set<string>, now: Date): Node[] {
    const { taskKey, scope, query: said, validity = 'current', lens } = query
    return ['feeling', 'dream'].filter((kind) => kinds.has(kind)).flatMap((kind) => {
      const matched = said?.trim() ? this.#byWords(taskKey, scope, said, defaultLimit, kinds, kind).filter((s) => s.matched) : []
      const best = Math.max(...matched.map((s) => s.wordWeight!))
      const near = vector ? this.#alike(vector, taskKey, scope, defaultLimit, kinds, kind).filter((s) => s.relevance >= resembling) : []
      const tied = this.#store.neighbours(items.map((n) => n.id), taskKey, { kinds: ['led-to'], perKind: defaultLimit, total: defaultLimit, entryKind: kind })
      const found = [...new Map([...matched.filter((s) => s.wordWeight! >= best / 2), ...near, ...tied].map((n) => [n.id, n])).values()]
        .filter((n) => admits(validity, n.validity, now) && (lens !== 'lookup' || scope === undefined || n.scope === scope))
      if (kind === 'feeling') return found.sort((a, b) => whenOf(b).getTime() - whenOf(a).getTime() || b.id - a.id).slice(0, besideItems)
      const sources = this.#store.sources(found.map((n) => n.id))
      return found.filter((n) => n.metadata?.['dream.what'] !== 'correction' && changedOf(sources.get(n.id) ?? [], n, now).length === 0).slice(0, besideItems)
    })
  }

  /** Opens one entry in full, whether or not it still holds, followed by what it is tied to. Nothing when there is no such entry. */
  async expand(id: number, options: ExpandOptions = {}): Promise<MemoryRecall> {
    return this.#expand(id, options, wayOf(options.lens).learns.expand)
  }

  /**
   * Looks back on what went on: the whole of each story a topic or an entry belongs to, in the order it happened, the best match's
   * first. An entry that names no story comes with what it came from and what it led to. Changes nothing.
   */
  async retrace(query: RetraceQuery): Promise<Story[]> {
    const { taskKey } = query
    const vector = query.id === undefined && query.query?.trim() ? await this.#embed(query.query, 'query') : undefined
    return this.#store.reading(() => {
      const now = this.#now(), alike = () => (vector ? this.#nearest(vector, taskKey, undefined, maxCandidates) : []).filter((n) => n.score >= resembling).map((n) => n.id)
      return retrace(this.#store, query, alike).map(({ name, nodes, more }) => ({ name, items: this.#whole(nodes, now), more }))
    })
  }

  /** The names stories have, the one last added to first: the name to use again for the same one. */
  async stories(taskKey: string): Promise<StoryName[]> {
    return storyNames(this.#store, taskKey)
  }

  /**
   * The follow-ups whose day has come, without a question. One that was never brought up is first, by its day; then the one left alone the
   * longest. Changes nothing: say with `raised` that one was really brought up.
   */
  async followUps({ taskKey, scope, limit = defaultLimit, quietDays = 3, all = false }: FollowUpQuery): Promise<MemoryItem[]> {
    const now = this.#now(), quiet = now.getTime() - quietDays * day
    return this.#store.reading(() => {
      const due = this.#openMatters(taskKey, scope, now)
        .map((node) => ({ node, from: followUpIn(node.recheck)!.from?.getTime(), raised: node.raised?.getTime() }))
        .filter(({ from, raised }) => all || (!(from! > now.getTime()) && !(raised! > quiet)))
        .sort((a, b) => Number(a.raised !== undefined) - Number(b.raised !== undefined)
          || (a.raised ?? a.from ?? Infinity) - (b.raised ?? b.from ?? Infinity) || a.node.id - b.node.id)
      return this.#whole(due.slice(0, limit).map((d) => d.node), now)
    })
  }

  /** Notes that a follow-up was brought up, so that it is left alone for a while. False when it is over, or was never one. */
  async raised(id: number, { taskKey }: { taskKey: string }): Promise<boolean> {
    const now = this.#now()
    return this.#store.transaction(() => {
      const node = this.#own(id, taskKey)
      const open = followUpIn(node.recheck) !== undefined && admits('current', node.validity, now)
      if (open) this.#store.raise(id, now)
      return open
    })
  }

  /** Where the entries that hold now come from, by scope and by `source`, and when the latest of each was said: how recent an answer can be. */
  async sources(taskKey: string, scope?: string): Promise<MemorySource[]> {
    return this.#store.origins(taskKey, scope, this.#now())
  }

  /**
   * Has a model read what was written since the last dream of this direction, beside what is nearest to it, and says what it hands back.
   * It reads one part and asks once or twice; dream again until `read` is empty. Changes nothing, and fails when the model does.
   */
  async dream(options: DreamOptions): Promise<Dream> {
    const { taskKey, scope, direction = 'default', wants, ask = this.#options.ask, characters = 32_000 } = options
    if (!ask) throw new Error('there is no model to dream with')
    if (!direction.trim()) throw new TypeError('direction is blank')
    if (options.entries !== undefined && !(options.entries >= 2)) throw new RangeError('a dream reads two entries at least')
    const reading = this.#store.reading(() => nextReading(this.#store, options, this.#now()))
    const prompt = dreamPrompt(reading, wants)
    const found = prompt ? await checked(ask, findingsIn(await ask(prompt), reading), reading, characters) : []
    return { id: randomUUID(), taskKey, ...(scope === undefined ? {} : { scope }), direction, found, read: reading.read, unread: reading.unread }
  }

  /**
   * Writes what a dream found, as entries of their own, and notes what it read, so that the next one reads on. With nothing left in
   * `found` it notes that alone. A correction ends the entry it overturns, as `supersedes` does; every other entry stays as it is.
   */
  async acceptDream({ id: key, taskKey, scope, direction, found, read }: Dream): Promise<DreamResult> {
    const now = this.#now()
    const { id, written } = this.#store.transaction(() => {
      const record = { taskKey, scope: scope ?? '', content: direction, occurrence: `dream/${key}`, derivedHeadline: '', now, tick: apart }
      if (this.#store.inWords(record).length > 0) throw new Error('this dream was accepted before')
      const id = this.#store.keep({ ...record, entryKind: 'dreaming', metadata: { 'dream.read': JSON.stringify(read) } }, undefined)
      const holds = (entry: number) => {
        const node = this.#store.node(entry)
        return node?.taskKey === taskKey && !node.entryKind && admits('current', node.validity, now) ? node : undefined
      }
      const standing = found.filter((f) => f.from.length > 1 && f.from.every(holds) && (f.kind !== 'correction' || correctable(holds(f.from[0]!)!)))
      // first, so that what else rests on an entry that is overturned here is known to rest on it
      const overturned = standing.filter((f) => f.kind === 'correction')
        .sort((a, b) => whenOf(holds(a.from[1]!)!).getTime() - whenOf(holds(b.from[1]!)!).getTime())
        .filter(({ from: [older, newer] }) => this.#overturn(this.#store.node(older!)!, this.#store.node(newer!)!))
      const written = standing.filter((f) => f.kind !== 'correction' || overturned.includes(f)).map((finding, i) => {
        const { kind, text, from, hunch, replaces } = finding
        const metadata = {
          'dream.id': String(id), 'dream.direction': direction, 'dream.what': kind, ...(hunch ? { 'dream.hunch': 'true' } : {}),
          ...overIn(this.#store.some(from), undefined, now),
        }
        const entry = this.#store.keep({
          taskKey, scope: this.#store.node(from[0]!)!.scope, content: text, occurrence: `dream/${key}/${i}`, entryKind: 'dream', metadata,
          derivedHeadline: headlineOf(text), now, tick: apart,
        }, undefined)
        this.#derive(entry, from, false)
        if (kind === 'link') this.#tieBothWays(from[0]!, from[1]!, 'dreamt', { connects: false })
        const earlier = replaces === undefined ? undefined : this.#store.node(replaces)
        if (earlier?.taskKey === taskKey && earlier.entryKind === 'dream' && !earlier.validity?.end) this.#store.supersede(earlier.id, entry, now)
        return { id: entry, text }
      })
      return { id, written }
    })
    const vectors = written.length > 0 ? await this.#vectors(written.map((w) => w.text), 'document') : undefined
    if (vectors) this.#store.attempt(() => vectors.forEach((v, i) => this.#store.keepVector(written[i]!.id, this.#options.embedder!.model, v)))
    return { id, entries: written.map((w) => w.id) }
  }

  /** Takes back all that accepting a dream did, what it read included, so that this is read again. False when there is no such dream. */
  async undoDream(id: number, { taskKey }: { taskKey: string }): Promise<boolean> {
    return this.#store.transaction(() => {
      const record = this.#store.node(id)
      if (record?.entryKind !== 'dreaming' || record.taskKey !== taskKey) return false
      const written = this.#store.writtenBy(id), sources = this.#store.sources(written.map((n) => n.id))
      for (const node of written) {
        const from = sources.get(node.id)?.map((s) => s.id) ?? [], what = node.metadata!['dream.what'] as DreamFinding['kind']
        if (from.length === 2 && what === 'correction') for (const [a, b] of [from, from.toReversed()]) this.#store.restore(a!, b!)
        if (from.length === 2 && what === 'link' && !this.#linked(from[0]!, from[1]!, node.id)) this.#store.untie(from[0]!, from[1]!, 'dreamt')
        for (const { other } of this.#store.versions([node.id])) this.#store.restore(other, node.id)
      }
      this.#store.remove([...written.map((n) => n.id), id])
      return true
    })
  }

  /** Whether another dream connected these two as well. */
  #linked(a: number, b: number, but: number): boolean {
    const others = this.#store.neighbours([a], this.#store.node(a)!.taskKey, { kinds: ['led-to'], perKind: maxCandidates, total: maxCandidates, entryKind: 'dream' })
      .filter((n) => n.id !== but && n.metadata?.['dream.what'] === 'link')
    return [...this.#store.sources(others.map((n) => n.id)).values()].some((from) => from.some((s) => s.id === b))
  }

  /** Ends an entry when the later one began to hold, or was said. False when one of them was replaced meanwhile, or the times do not fit. */
  #overturn(older: Node, newer: Node): boolean {
    const begun = older.validity?.from, said = whenOf(newer), { from, end, supersededBy } = newer.validity ?? {}
    const start = from ?? (begun && begun > said ? begun : said)
    if (older.validity?.supersededBy !== undefined || supersededBy !== undefined || (begun && start < begun) || (end && end <= start)) return false
    this.#supersede(newer.id, [older.id], newer.taskKey, start)
    return true
  }

  /** Recalls, then opens what each step found and goes on from what that brings, until nothing new comes or you stop. */
  walk(query: MemoryQuery, options: WalkOptions = {}): AsyncGenerator<WalkStep, void> {
    // what the walk opens of itself is not remembered better for it; what you choose is
    const learns = options.choose !== undefined && wayOf(query.lens).learns.expand
    const { taskKey, validity, lens, detail } = query
    const { hops } = options
    return walk(() => this.recall(query), (id) =>
      this.#expand(id, { taskKey, validity, lens, hops, detail: detail === 'full' ? 'full' : 'headline' }, learns), options)
  }

  /** States what one entry has to do with another. Stated again, the tie weighs more. */
  async link(from: number, to: number, how: { kind: string; weight?: number; symmetric?: boolean }): Promise<void> {
    const node = this.#store.node(from)
    if (!node || inside(node)) throw new RangeError(`there is no entry ${from}`)
    this.#store.transaction(() => this.#link(node, to, { ...how, adds: true }))
  }

  /** Ends an entry nothing replaces, such as a follow-up that is let go, now or at another time. It stays as history. False when it had been ended before. */
  async end(id: number, { taskKey, reason, at = this.#now() }: { taskKey: string; reason: string; at?: Date }): Promise<boolean> {
    if (!reason.trim()) throw new TypeError('reason is blank')
    const { validity } = this.#own(id, taskKey)
    if (validity?.from && at < validity.from) throw new RangeError(`entry ${id} had not begun by then`)
    return this.#store.end(id, reason.trim(), at)
  }

  /** The entries that hold now and may be what this write is a new version of, the likeliest first. Changes nothing. */
  async findUpdates(write: MemoryWrite, limit = defaultLimit): Promise<UpdateCandidate[]> {
    const vector = await this.#embed(write.content, 'document')
    return this.#store.reading(() => this.#updatesOf(write, limit, vector))
  }

  #updatesOf(write: MemoryWrite, limit: number, vector: Float32Array | undefined): UpdateCandidate[] {
    const { taskKey, scope, content, kind } = write
    const now = this.#now(), kinds = this.#store.kinds(taskKey)
    const window = Math.max(limit * 5, 20)
    const self = this.#store.inWords({ taskKey, scope, content, occurrence: occurrenceOf(write) }).find((n) => overlaps(n.validity, now, undefined))?.id
    const found = new Map<number, { node: Node; score: number; byWords: boolean; byMeaning: boolean }>()
    for (const seed of this.#byWords(taskKey, scope, content, window, kinds, kind)) {
      if (seed.matched) found.set(seed.id, { node: seed, score: seed.relevance, byWords: true, byMeaning: false })
    }
    for (const { id, score } of vector ? this.#nearest(vector, taskKey, scope, window + 1, kind) : []) {
      if (score < resembling) continue
      const words = found.get(id)
      found.set(id, { node: words?.node ?? this.#store.node(id)!, score: Math.max(score, words?.score ?? 0), byWords: !!words, byMeaning: true })
    }
    return [...found.values()]
      .filter(({ node }) => node.id !== self && admits('current', node.validity, now))
      .sort((a, b) => Number(b.byMeaning) - Number(a.byMeaning) || b.score - a.score || b.node.id - a.node.id)
      .slice(0, limit)
      .map(({ node, score, byWords, byMeaning }) => ({ item: itemOf(node, { full: true, relevance: score }), byWords, byMeaning }))
  }

  /**
   * Deletes a scope, or the whole task without one: entries, history, ties and vectors, and what a dream wrote from any of them. Says
   * how many entries went. While the file is open their words may still stand in it, or in the `-wal` file beside it.
   */
  async forget(taskKey: string, scope?: string): Promise<number> {
    return this.#store.transaction(() => this.#store.forget(taskKey, scope))
  }

  /**
   * Deletes what has surely faded below a retrievability, 0.05 when left out, and what was last written before a date. Only ordinary
   * entries, and never what is authoritative, history, a follow-up, or what another entry came from. It keeps an entry as
   * long as strong ties could still hold it, so `count` may call more faded.
   */
  async prune(taskKey: string, { scope, below = fadedFloor, before }: { scope?: string; below?: number; before?: Date } = {}): Promise<number> {
    if (!(below >= 0 && below <= 1)) throw new RangeError('below lies between 0 and 1')
    return this.#store.prune(taskKey, scope, agePast(below), before)
  }

  async count(taskKey: string, scope?: string): Promise<MemoryCounts> {
    const nodes = this.#store.nodes(taskKey, scope)
    return {
      entries: nodes.length,
      authoritative: nodes.filter((n) => n.grade === 'authoritative').length,
      faded: nodes.filter((n) => !n.validity?.end && !n.entryKind && remembered(n) < fadedFloor).length,
      ...this.#store.counts(taskKey, scope),
    }
  }

  /** Embeds what has no vector of the present model: after the model changed, or failed, or came later than the entries. */
  async reindex(taskKey?: string): Promise<{ embedded: number; failed: number }> {
    const { embedder } = this.#options
    if (!embedder) throw new Error('there is no embedder to reindex with')
    const done = { embedded: 0, failed: 0 }
    for (let after = 0; ;) {
      const batch = this.#store.unembedded(embedder.model, taskKey, after, embeddedAtOnce)
      if (batch.length === 0) return done
      const vectors = await this.#vectors(batch.map((e) => e.content), 'document')
      if (vectors) this.#store.transaction(() => batch.forEach((e, i) => this.#store.keepVector(e.id, embedder.model, vectors[i]!)))
      done[vectors ? 'embedded' : 'failed'] += batch.length
      after = batch.at(-1)!.id
    }
  }

  #expand(id: number, options: ExpandOptions, learns: boolean): MemoryRecall {
    const way = wayOf(options.lens)
    const { validity = 'current', kinds } = options
    const node = this.#store.node(id)
    if (!node || inside(node) || (options.taskKey !== undefined && options.taskKey !== node.taskKey)) return { items: [], feelings: [], dreams: [] }
    const now = this.#now(), full = options.detail === 'full'
    const items = [itemOf(node, { full: true, relevance: 1 })], nodes = [node]
    const seen = new Set([id])
    let frontier = [id]
    for (let steps = 1; steps <= Math.min(options.hops ?? 1, way.expandHops) && frontier.length > 0; steps++) {
      const reached = this.#step(frontier, node.taskKey, way, defaultLimit, kinds).filter((n) => !seen.has(n.id) && seen.add(n.id))
      for (const next of reached.filter((n) => admits(validity, n.validity, now))) {
        items.push(itemOf(next, { full, reach: reachOf(next, steps, id) }))
        nodes.push(next)
      }
      frontier = reached.map((n) => n.id)
    }
    if (learns && !node.entryKind) this.#store.attempt(() => this.#learn([node]), 100)
    const beside = kinds ? [] : this.#beside({ taskKey: node.taskKey, validity }, [node], undefined, this.#store.kinds(node.taskKey), now)
    return this.#told([...items, ...beside.map((n) => itemOf(n, { full }))], options.charBudget, [...nodes, ...beside], items.length, now)
  }

  #whole(nodes: Node[], now: Date): MemoryItem[] {
    return withTies(this.#store, nodes.map((n) => itemOf(n, { full: true })), new Map(nodes.map((n) => [n.id, n])), now, ownKinds)
  }

  #openMatters(taskKey: string, scope: string | undefined, now: Date): Node[] {
    return this.#store.matters(taskKey, scope).filter((n) => followUpIn(n.recheck) && admits('current', n.validity, now))
  }

  /**
   * The open follow-up a write tells again: the one with its occurrence, else one in the same words that came from the same entries or
   * from none, the one last brought up, or else written last.
   */
  #sameMatter({ taskKey, scope, content, occurrence }: MemoryWrite, from: number[], now: Date): Node | undefined {
    const open = this.#openMatters(taskKey, scope, now).filter((n) => n.content === content)
      .sort((a, b) => (b.raised?.getTime() ?? 0) - (a.raised?.getTime() ?? 0) || b.id - a.id)
    if (occurrence !== undefined) return open.find((n) => n.occurrence === `open-matter/${occurrence}`)
    if (from.length === 0) return open[0]
    const sources = Map.groupBy(this.#store.ties(open.map((n) => n.id), ['comes-from', 'left-open-by']), (t) => t.id)
    return open.find((n) => from.every((id) => sources.get(n.id)?.some((t) => t.other === id))) ?? open.find((n) => !sources.has(n.id))
  }

  /** Ties an entry to what it came from. `connects` is whether the tie helps to keep them remembered. */
  #derive(id: number, from: number[], connects: boolean): void {
    for (const source of from) {
      this.#store.tie({ from: id, to: source, kind: 'comes-from', connects })
      this.#store.tie({ from: source, to: id, kind: 'led-to', connects })
    }
  }

  #supersede(by: number, replaced: number[], taskKey: string, now: Date): void {
    const { validity } = this.#store.node(by)!
    const start = validity?.from ?? now
    if (validity?.endedReason !== undefined || (validity?.end && validity.end <= start)) {
      throw new Error(`entry ${by} has an end of its own by then, so it can replace nothing`)
    }
    const after = new Set<number>()
    for (let next = validity?.supersededBy; next !== undefined && !after.has(next); next = this.#store.node(next)?.validity?.supersededBy) after.add(next)
    for (const id of replaced) {
      if (id === by) throw new RangeError(`entry ${id} cannot replace itself`)
      if (after.has(id)) throw new Error(`entry ${id} replaces entry ${by}, and cannot be replaced by it; end it, or give the other a later start`)
      const { validity: held, recheck } = this.#own(id, taskKey)
      if (held?.supersededBy !== undefined && held.supersededBy !== by && this.#store.node(held.supersededBy)) {
        throw new Error(`entry ${id} was already replaced by entry ${held.supersededBy}; replace that one instead`)
      }
      if (held?.from && start < held.from) throw new RangeError(`entry ${id} began after the entry that would replace it`)
      this.#store.supersede(id, by, start)
      // so that what left it open still leads to how it ended
      if (followUpIn(recheck)) this.#tieBothWays(by, id, 'settles')
    }
  }

  #own(id: number, taskKey: string): Node {
    const node = this.#store.node(id)
    if (node?.taskKey !== taskKey || inside(node)) throw new RangeError(`there is no entry ${id} in task '${taskKey}'`)
    return node
  }

  #link(from: Node, to: number, { kind, weight, symmetric, adds }: { kind: string; weight?: number; symmetric?: boolean; adds?: boolean }): void {
    if (ownKinds.includes(kind)) throw new RangeError(`ties of kind '${kind}' are written by the memory itself; name a kind of your own`)
    if (this.#own(to, from.taskKey).id === from.id) throw new RangeError(`entry ${to} cannot be linked to itself`)
    this.#store.tie({ from: from.id, to, kind, weight, adds })
    if (symmetric) this.#store.tie({ from: to, to: from.id, kind, weight, adds })
  }

  #tieBothWays(a: number, b: number, kind: string, how: { adds?: boolean; connects?: boolean } = {}): void {
    this.#store.tie({ from: a, to: b, kind, ...how })
    this.#store.tie({ from: b, to: a, kind, ...how })
  }

  /** Ties an entry to the one before it. The order of writing says nothing of either, so it does not keep them remembered. */
  #order(id: number, before: number | undefined, follows: string, precedes: string): void {
    if (before === undefined) return
    this.#store.tie({ from: id, to: before, kind: follows, connects: false })
    this.#store.tie({ from: before, to: id, kind: precedes, connects: false })
  }

  /** Reads more candidates for as long as entries outside the reading fill the places of those inside it. */
  #gather(query: MemoryQuery, way: Way, limit: number, now: Date, vector: Float32Array | undefined, kinds: Set<string>): Found[] {
    const { taskKey, scope, kind, validity = 'current' } = query
    const wanted = limit * candidatesPerItem
    const read = (seeds: Seed[]) => seeds.filter((s) => admits(validity, s.validity, now))
    for (let window = wanted; ;) {
      const channels = [this.#byWords(taskKey, scope, query.query, window, kinds, kind)]
      if (way.subjects && query.query) channels.push(this.#named(query.query, taskKey, scope).slice(0, window))
      if (vector) channels.push(this.#alike(vector, taskKey, scope, Math.min(nearestToQuery, window), kinds, kind))
      const wider = Math.min(window * 4, maxCandidates)
      const crowded = channels.some((c) => c.length >= window && read(c).length < Math.min(c.length, wanted))
      if (!crowded || wider <= window) {
        const share = query.query && pairsIn(query.query).length > 0 ? leastShare : 0
        return this.#follow(channels, read, share, taskKey, way, wanted)
      }
      window = wider
    }
  }

  /** What is about a subject the query names. */
  #named(query: string, taskKey: string, scope: string | undefined): Seed[] {
    const about = this.#store.subjects(taskKey, scope, 256).filter((s) => names(query, s))
      .flatMap((s) => this.#store.about(s, taskKey, scope, broughtBySubject))
    return [...new Set(about)].map((id) => ({ ...this.#store.node(id)!, relevance: 0, matched: false }))
  }

  /** What the words of the query match, by an entry's own words or by a wording it is found by, whichever holds more of them. */
  #byWords(taskKey: string, scope: string | undefined, query: string | undefined, limit: number, kinds: Set<string>, kind: string | undefined): Seed[] {
    const seeds = this.#store.seed(taskKey, scope, query, limit, kind)
    if (!query?.trim() || !kinds.has('cue')) return seeds
    const found = new Map(seeds.map((s) => [s.id, s]))
    for (const cue of this.#store.seed(taskKey, scope, query, limit, 'cue')) {
      const id = ownerOf(cue), held = found.get(id), node = held ?? this.#store.node(id)
      if (!node || node.entryKind !== kind || !cue.matched || (held?.matched && held.wordWeight! >= cue.wordWeight!)) continue
      found.set(id, { ...node, matched: true, relevance: 0, wordWeight: cue.wordWeight })
    }
    const exact = (s: Seed) => Number(s.grade === 'authoritative')
    const matched = [...found.values()].filter((s) => s.matched).sort((a, b) => exact(b) - exact(a) || b.wordWeight! - a.wordWeight!)
    return [...matched.map((s, i) => ({ ...s, relevance: 1 - i / matched.length })), ...seeds.filter((s) => !found.get(s.id)!.matched)]
  }

  /** What is near the query in meaning, by its own words or by a wording it is found by. */
  #alike(vector: Float32Array, taskKey: string, scope: string | undefined, limit: number, kinds: Set<string>, kind: string | undefined): Seed[] {
    const near = this.#nearest(vector, taskKey, scope, limit, kind).map(({ id, score }) => ({ node: this.#store.node(id)!, score }))
    for (const { id, score } of kinds.has('cue') ? this.#nearest(vector, taskKey, scope, limit, 'cue') : []) {
      const node = this.#store.node(ownerOf(this.#store.node(id)!))
      if (node && node.entryKind === kind) near.push({ node, score })
    }
    const best = new Map(near.sort((a, b) => a.score - b.score).map((n) => [n.node.id, n]))
    return [...best.values()].sort((a, b) => b.score - a.score || b.node.id - a.node.id).slice(0, limit)
      .map(({ node, score }) => ({ ...node, relevance: Math.min(Math.max(score, 0), 1), matched: true }))
  }

  /** The seeds, with their places in each channel among those the reading admits, and what the way brings from them. */
  #follow(channels: Seed[][], read: (seeds: Seed[]) => Seed[], share: number, taskKey: string, way: Way, wanted: number): Found[] {
    const found = new Map<number, Found>()
    for (const seeds of channels) {
      for (const s of seeds) if (!found.has(s.id)) found.set(s.id, foundOf(s, 0, s.relevance))
      const least = share * Math.max(...read(seeds).map((s) => s.wordWeight ?? 0))
      const matched = read(seeds).filter((s) => s.matched && (s.wordWeight ?? least) >= least)
      const places = placesOf(matched.map((s) => -s.relevance))
      // a channel that finds all of them alike has no opinion of their order
      if (matched.length === 1 || new Set(places).size > 1) matched.forEach((s, i) => found.get(s.id)!.places.push(places[i]!))
    }
    let frontier = [...found.keys()]
    for (let hop = 1; hop <= way.recallHops && frontier.length > 0; hop++) {
      const reached = this.#step(frontier, taskKey, way, wanted)
      frontier = []
      for (const next of reached) {
        if (found.has(next.id)) continue
        const origin = found.get(next.from)!.reach?.origin ?? next.from
        found.set(next.id, { ...foundOf(next, hop, 0), reach: reachOf(next, hop, origin) })
        frontier.push(next.id)
      }
    }
    return [...found.values()]
  }

  /** What the entries are tied to, the ties that still weigh most first. */
  #step(from: number[], taskKey: string, way: Way, limit: number, kinds?: string[]): Neighbour[] {
    const limits = { kinds, without: kinds ? [] : way.without, perKind: limit, total: way.together ? limit : limit * 8 }
    return this.#store.neighbours(from, taskKey, limits)
      .sort((a, b) => faded(b.weight, b.tieAge) - faded(a.weight, a.tieAge) || b.id - a.id)
  }

  /** What was used is fresh again, and what was found together is tied. History is read without being brought back. */
  #learn(nodes: Node[]): void {
    const living = nodes.filter((n) => !n.validity?.end)
    const together = living.slice(0, recalledTogether)
    for (const node of living) if (node.grade === 'associative') this.#store.touch(node.id)
    for (const [i, a] of together.entries()) {
      for (const b of together.slice(i + 1)) this.#tieBothWays(a.id, b.id, 'recalled-with', { adds: true })
    }
  }

  /** Adds to an entry what the models said of it, and ties it to what they say it is like. False when it was forgotten meanwhile. */
  #add(id: number, vector: Float32Array | undefined, subjects: string[] = []): boolean {
    const node = this.#store.node(id)
    if (!node) return false
    const { taskKey, scope } = node
    if (vector && node.entryKind) this.#store.keepVector(id, this.#options.embedder!.model, vector)
    else if (vector) {
      const near = this.#nearest(vector, taskKey, scope, nearestToWrite).filter((n) => n.id !== id)
      this.#store.keepVector(id, this.#options.embedder!.model, vector, salienceOf(near.map((n) => n.score)))
      for (const { id: to, score } of near) if (score >= resembling) this.#tieBothWays(id, to, 'resembles')
    }
    if (subjects.length > 0) this.#store.keepSubjects(id, subjects)
    const sharing = subjects.flatMap((s) => this.#store.about(s, taskKey, scope, tiedBySubject + 1).filter((to) => to !== id).slice(0, tiedBySubject))
    for (const to of new Set(sharing)) this.#tieBothWays(id, to, 'shares-subject')
    return true
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date()
  }

  #nearest(vector: Float32Array, taskKey: string, scope: string | undefined, limit: number, kind?: string): { id: number; score: number }[] {
    return this.#store.nearest(vector, this.#options.embedder!.model, taskKey, scope, limit, kind)
  }

  async #embed(text: string, role: 'document' | 'query'): Promise<Float32Array | undefined> {
    return (await this.#vectors([text], role))?.[0]
  }

  /** Nothing when there is no embedder, or it failed: a memory without its model still remembers and finds by words. */
  async #vectors(texts: string[], role: 'document' | 'query'): Promise<Float32Array[] | undefined> {
    const { embedder } = this.#options
    return embedder && this.#orWithout('embed', async () => {
      const vectors = (await embedder.embed(texts, role)).map((v) => Float32Array.from(v))
      if (vectors.length !== texts.length || !vectors.every((v) => v.length > 0 && v.every(Number.isFinite))) {
        throw new Error(`the embedder did not give ${texts.length} vectors of finite numbers`)
      }
      return vectors
    })
  }

  /** Asks what a write is about, given what was written before it. */
  #promptFor({ taskKey, scope, content }: MemoryWrite): { system: string; user: string } {
    const recent = this.#store.seed(taskKey, scope, undefined, 8).map((s) => s.content)
    return subjectPrompt(content, this.#store.subjects(taskKey, scope, 24), recent)
  }

  async #orWithout<T>(during: 'embed' | 'ask', call: () => Promise<T>): Promise<T | undefined> {
    try {
      return await call()
    } catch (error) {
      const { onModelError = (e) => process.emitWarning(`lyntai went on without its model: ${during} failed: ${e}`) } = this.#options
      try { onModelError(error, during) } catch (failed) { process.emitWarning(`lyntai: onModelError itself failed: ${failed}`) }
      return undefined
    }
  }
}

interface Found extends Candidate {
  node: Node
  reach?: Reach
}

const foundOf = (node: Node, hop: number, relevance: number): Found =>
  ({ id: node.id, node, hop, relevance, places: [], retrievability: remembered(node) })

/** Neither moves the memory on, nor is held by its age. */
const apart = { advance: 0, stability: 20 }

/** Kept for the memory itself, and no entry to anybody else. */
const inside = (node: Node): boolean => node.entryKind === 'cue' || node.entryKind === 'dreaming'

/** The entry a wording finds. */
const ownerOf = (cue: Node): number => Number(cue.occurrence!.split('/')[1])

/** Which sources had ended when an entry was written from them, so that this is no news to it. */
function overIn(sources: Node[], held: Node | undefined, now: Date): Record<string, string> {
  const over = [...listIn(held?.metadata?.['from.over']), ...sources.filter((n) => n.validity?.end && n.validity.end <= now).map((n) => n.id)]
  return over.length > 0 ? { 'from.over': JSON.stringify([...new Set(over)]) } : {}
}

/** The days on which somebody found something of themselves: those of the entries it shows in, else the day it is said. */
function daysOf(write: MemoryWrite, sources: Node[], held: Node | undefined, now: Date): string {
  const said = write.at ? [write.at] : sources.length > 0 ? [] : [now]
  const days = [...said, ...sources.map(whenOf)].map(dayOf)
  return [...new Set([...(held?.metadata?.['self.seen']?.split(' ') ?? []), ...days])].sort().join(' ')
}

const reachOf = (next: Neighbour, steps: number, origin: number): Reach =>
  ({ steps, origin, from: next.from, kind: next.kind, weight: next.weight })

function wayOf(lens: Lens | undefined): Way {
  const way = lens === undefined ? plain : lenses[lens]
  if (!way) throw new RangeError(`there is no lens '${lens}'`)
  return way
}

/** Since when a write says it holds: now, unless it says so or speaks of a time that is over. */
const startOf = ({ validFrom, validTo }: MemoryWrite, now: Date): Date | undefined =>
  validFrom ?? (validTo && validTo <= now ? undefined : now)

/** Whether an entry held at some time from `from` to `to`. The same words about another time are another entry. */
const overlaps = (held: Validity | undefined, from: Date | undefined, to: Date | undefined): boolean =>
  !(held?.end && from && held.end <= from) && !(held?.from && to && to <= held.from)
