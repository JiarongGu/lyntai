// The memory itself: it keeps what is said, finds it again, and knows what has to do with what. How it does each of these is in `policies/`, where it keeps it in `sqlite/`, and what
// can be made of it, such as dreams or a story, stands on `Memory` from outside, as anything of yours can.

import { admits, daysWith, headlineOf, inTime, isOtherwise, occurrenceOf, overlaps, standOf, startOf, whenOf, dayOf, within } from './entries.ts'
import { names, onlyKnown } from './known.ts'
import { matcherOf } from './matching.ts'
import { Originals, type Original } from './originals.ts'
import { inBursts, type Aging } from './policies/aging.ts'
import { named, type Annotate } from './policies/annotation.ts'
import { usualChannels, type Channel } from './policies/channels.ts'
import { novelty, powerLaw, type DecayState, type Forgetting, type Salience } from './policies/forgetting.ts'
import { lookup, wander, type Learning, type Lens } from './policies/lenses.ts'
import { orderKinds, usualLinking, type Linking, type LinkingReader, type Written } from './policies/linking.ts'
import { placesOf, usualRanking, type Candidate, type Ranking } from './policies/ranking.ts'
import { sizesOf, type Sizes } from './policies/sizes.ts'
import { associations, byKind, type Traversal } from './policies/traversal.ts'
import type { Verify } from './policies/verification.ts'
import type { MemoryStore, Neighbour, Node, Source, Tie } from './store.ts'
import type {
  Amendment, AroundOptions, DueQuery, Earlier, Embedder, EntriesQuery, ExpandOptions, Grade, MemoryCounts, MemoryEntry, MemoryItem, MemoryLink, MemoryQuery, MemoryRecall, MemorySource, MemoryText,
  MemoryTie, MemoryWrite, Reach, RecallCandidate, UpdateCandidate, WalkOptions, WalkStep, Where, WriteResult,
} from './types.ts'
import { walk } from './walk.ts'

/** Ties the memory makes for what it is told: what an entry came from, and what was found together. */
const statedKinds = ['comes-from', 'led-to', 'recalled-with']

/** Optional settings for `openMemory`. Omit individual policies to use the built-in defaults. */
export interface MemoryOptions {
  /** SQLite engine name. Defaults to `'memory'`. Each engine has its own entries in the file. */
  engine?: string
  /** Enable vector search and similarity ties. No embedding model runs by default. */
  embedder?: Embedder
  /** Label entries with subjects and optionally a grade. Use `subjectsBy(ask)` for a model-backed annotator. */
  annotate?: Annotate
  /** Metadata key identifying a conversation for `around` and thread links. Unset by default. */
  threadKey?: string
  /**
   * Set `true` to isolate a kind from ordinary search and automatic linking. Set `false` to restore it. Existing
   * file settings persist when omitted.
   */
  apart?: Record<string, boolean>
  /** Candidate sources. Replaces `usualChannels()` (words, meaning and subjects). */
  channels?: Channel[]
  /** Default candidate order. Defaults to `usualRanking()`. Built-in lookup supplies its own ranking. */
  ranking?: Ranking
  /** Named alternatives for `MemoryQuery.ranking`. A named ranking overrides the lens ranking. */
  rankings?: Record<string, Ranking>
  /** Select and order ties to follow. Defaults to `associations()`. */
  traversal?: Traversal
  /** Automatic link policies for writes. Replaces `usualLinking(threadKey)`. Use `relink` for existing entries. */
  linking?: Linking[]
  /** Define elapsed age. Defaults to `inBursts(perWrite())`. */
  aging?: Aging
  /** Convert age and retention state to retrievability. Defaults to `powerLaw()`. */
  forgetting?: Forgetting
  /** Slow fading for unusual entries. Defaults to `novelty()`. Set `false` to disable. */
  salience?: Salience | false
  /**
   * Maximum authoritative slots. By default direct ordinary matches can keep half the page. Use 0 to exclude
   * authoritative results or `Infinity` to let them fill the page.
   */
  reserve?: number
  /**
   * Configure refresh and tie strengthening. By default recall refreshes eligible results and links the first five.
   * Chosen opens refresh their target.
   */
  learning?: Partial<Learning>
  /** Add a named lens or replace `lookup` or `wander` by using that name. */
  lenses?: Record<string, Lens>
  /** Optional judge for ranked results. A text query waits for the verdict. */
  verify?: Verify
  /** Override individual limits in `usualSizes`. Default page size is 10. */
  sizes?: Partial<Sizes>
  /**
   * Observe reads that trigger learning. Record these externally to fit a retention curve. The memory keeps no
   * usage log. Built-in lookup skips learning.
   */
  onUsed?: (used: Used[], by: 'recall' | 'expand') => void
  /** Report recoverable failures in optional steps. Defaults to a process warning. */
  onModelError?: (error: unknown, during: During) => void
  /** Clock used by the memory. Defaults to the system clock. */
  now?: () => Date
}

/** Usage observation passed to `onUsed`. */
export interface Used {
  id: number
  /** Retention immediately before use, from 0 to 1. */
  retrievability: number
  before: DecayState
  /** State after a refresh. Absent when the entry was skipped or the judge passed it over. */
  after?: Pick<DecayState, 'stability' | 'difficulty'>
  /** Whether the judge selected this entry. */
  verified?: boolean
}

/** End an entry with a reason and an optional existing replacement. */
export interface Ending {
  taskKey: string
  /** Nonblank explanation stored with the ended entry. */
  reason: string
  /** First invalid instant. Defaults to now or the replacement's start. A future end is recorded immediately. */
  at?: Date
  /** ID of an existing replacement. Its `earlier` list will include this entry and reason. */
  by?: number
}

/** Synchronous operations available only inside a `change` callback. Throw to roll back the transaction. */
export interface Changes {
  /** Insert or refresh an entry and return its numeric ID immediately. */
  remember(write: MemoryWrite): number
  amend(id: number, stated: Amendment): void
  link(from: number, to: number, how: Omit<MemoryLink, 'to'> & { weight?: number }): void
  unlink(from: number, to: number, how: Pick<MemoryLink, 'kind' | 'symmetric'>): void
  end(id: number, how: Ending): boolean
  reopen(id: number, how: { taskKey: string }): void
  confirm(id: number, how: { taskKey: string; at?: Date }): void
  forget(taskKey: string, what?: string | number[]): number
  note(taskKey: string, name: string, value: unknown): void
  /** Read the entry including changes already made in this transaction. Missing IDs return `undefined`. */
  entry(id: number): MemoryEntry | undefined
  /** List entries as `memory.entries` does, including changes already made in this transaction. */
  entries(query: EntriesQuery): MemoryItem[]
  /** List entries to review as `memory.due` does, including changes already made in this transaction. */
  due(query: DueQuery): MemoryItem[]
  ties(ids: number[], kinds?: string[]): MemoryTie[]
  notes<T = unknown>(taskKey: string, prefix?: string): { name: string; value: T }[]
  /** IDs of entries derived directly from the supplied IDs. */
  derivedFrom(ids: number[]): number[]
}

export class Memory {
  readonly #store: MemoryStore
  readonly #options: MemoryOptions
  readonly #sizes: Sizes
  readonly #parts: Required<Pick<MemoryOptions, 'channels' | 'ranking' | 'traversal' | 'linking' | 'aging' | 'forgetting' | 'lenses'>> & { salience?: Salience; learning: Learning }
  /** Kinds of tie that no application states. */
  readonly #reserved: Set<string>

  constructor(store: MemoryStore, options: MemoryOptions = {}) {
    onlyKnown('openMemory', options, names.options), onlyKnown('learning', options.learning, names.learning)
    const { channels = usualChannels(), ranking = usualRanking(), traversal = associations(), linking = usualLinking(options.threadKey), aging = inBursts(), forgetting = powerLaw(), salience = novelty(), learning, lenses } = options
    const claimed = [...linking.flatMap((policy) => policy.kinds), ...statedKinds], twice = claimed.find((kind, i) => claimed.indexOf(kind) !== i)
    if (twice !== undefined) throw new RangeError(`linking: ties of kind '${twice}' are written by more than one`)
    const called = channels.map((channel) => channel.name), same = called.find((name, i) => called.indexOf(name) !== i)
    if (same !== undefined) throw new RangeError(`channels: there are two named '${same}'`)
    if (!(options.reserve === undefined || options.reserve >= 0)) throw new RangeError('reserve says how many places, 0 or more')
    this.#store = store
    this.#options = options
    this.#sizes = sizesOf(options.sizes)
    // it costs a call for every write, and nobody would see that it brings nothing
    if (options.embedder && !channels.some((c) => c.embeds)) process.emitWarning('lyntai: there is an embedder, and none of the channels finds by meaning; add meaning() to them, or what is embedded only ties entries that are alike')
    this.#reserved = new Set([...claimed, ...orderKinds, 'resembles', 'shares-subject'])
    this.#parts = { channels, ranking, traversal, linking, aging, forgetting, salience: salience || undefined, learning: { recall: true, expand: true, most: Infinity, together: 5, weight: 1, walked: false, ...learning }, lenses: { lookup: lookup(), wander: wander(), ...lenses } }
    for (const [kind, apart] of Object.entries(options.apart ?? {})) store.arrange(kind, apart)
  }

  /** Close the underlying store. Wait for pending operations before closing. */
  close(): void {
    this.#store.close()
  }

  /**
   * Insert or refresh an entry and return its ID and model status. Validation is atomic. The write commits before
   * model calls, and the promise waits for their results.
   */
  async remember(write: MemoryWrite): Promise<WriteResult> {
    const fresh: Fresh[] = [], id = this.#store.transaction(() => this.#remember(write, fresh)), [understood] = await this.#understand(fresh)
    return { id, ...understood! }
  }

  /**
   * Update supplied fields without changing the content, refreshing the entry or reopening it. Rejects changes that
   * would duplicate an event identity.
   */
  async amend(id: number, stated: Amendment): Promise<void> {
    await this.change((change) => change.amend(id, stated))
  }

  /**
   * Commit synchronous operations together. Throwing or returning a promise rolls them back. The callback's result
   * resolves after post-commit model work.
   */
  async change<T>(work: (change: Changes) => T): Promise<T> {
    const fresh: Fresh[] = []
    let result: T, isOver = false
    // whoever holds on to it, and goes on after waiting for something, would write what was refused, or beside what was made whole
    const changes = Object.fromEntries(Object.entries(this.#changes(fresh)).map(([name, make]) => [name, (...given: unknown[]) => {
      if (isOver) throw new Error('this change is over: all of it is made at once, and nothing can be added to it')
      return (make as (...given: unknown[]) => unknown)(...given)
    }])) as unknown as Changes
    try {
      result = this.#store.transaction(() => {
        const done = work(changes)
        if (typeof (done as { then?: unknown } | undefined)?.then !== 'function') return done
        // it goes on by itself, and what it fails at from now on is told here already
        Promise.resolve(done).catch(() => {})
        throw new TypeError('a change is made at once, and cannot wait for a promise')
      })
    } finally {
      isOver = true
    }
    await this.#understand(fresh)
    return result
  }

  #changes(fresh: Fresh[]): Changes {
    return {
      remember: (write) => this.#remember(write, fresh),
      amend: (id, stated) => this.#amend(id, stated, fresh),
      link: (from, to, how) => { onlyKnown('link', how, names.link); this.#link(from, { ...how, to }, true) },
      unlink: (from, to, how) => {
        onlyKnown('unlink', how, names.unlink)
        const { kind, symmetric } = how
        this.#mayState(kind)
        this.#store.untie(from, to, [kind])
        if (symmetric) this.#store.untie(to, from, [kind])
      },
      end: (id, how) => this.#end(id, how),
      confirm: (id, how) => { onlyKnown('confirm', how, names.confirm); this.#store.confirm(this.#own(id, how.taskKey).id, how.at ?? this.#now()) },
      forget: (taskKey, what) => this.#forget(taskKey, what),
      note: (taskKey, name, value) => this.#store.note(taskKey, name, value === undefined ? undefined : JSON.stringify(value)),
      reopen: (id, how) => { onlyKnown('reopen', how, names.reopen); this.#store.reopen(this.#own(id, how.taskKey).id) },
      entry: (id) => this.#entry(id),
      entries: (query) => this.#entries(query),
      due: (query) => this.#due(query),
      ties: (ids, kinds) => this.#store.ties(ids, kinds).map(tieOf),
      notes: <T>(taskKey: string, prefix = '') => this.#notes<T>(taskKey, prefix),
      derivedFrom: (ids) => this.#store.derivedFrom(ids),
    }
  }

  /**
   * Return a ranked page of current entries. Defaults to 10 headlines. Use `lens: 'lookup'` to search without
   * learning.
   */
  async recall(query: MemoryQuery): Promise<MemoryRecall> {
    onlyKnown('recall', query, names.query)
    const missing = query.channels?.find((name) => !this.#parts.channels.some((c) => c.name === name))
    if (missing !== undefined) throw new RangeError(`there is no channel '${missing}'`)
    const lens = this.#lens(query.lens ?? (query.kind === undefined ? undefined : 'lookup')), said = query.query?.trim() || undefined
    if (query.ranking !== undefined && !Object.hasOwn(this.#options.rankings ?? {}, query.ranking)) throw new RangeError(`there is no ranking '${query.ranking}'`)
    if (query.derived !== undefined && !['itself', 'sources', 'nothing'].includes(query.derived)) throw new RangeError(`derived: '${query.derived}' is neither 'itself' nor 'sources' nor 'nothing'`)
    if ((query.limit ?? this.#sizes.page) <= 0) return { items: [] }
    const channels = this.#parts.channels.filter((channel) => (query.channels ? query.channels.includes(channel.name) : lens.channels?.(channel) ?? true))
    const failed = new Set<string>(), prepare = async (c: Channel) => { try { return await c.prepare!(said!) } catch (error) { failed.add(c.name), this.#tell(error, 'find') } }
    const asked: Prepared = {
      said, channels, failed, vector: said === undefined || !channels.some((c) => c.embeds) ? undefined : await this.#embed(said, 'query'),
      prepared: said === undefined ? new Map() : new Map(await Promise.all(channels.filter((c) => c.prepare).map(async (c) => [c, await prepare(c)] as const))),
    }
    const verdict = this.#options.verify && said !== undefined ? await this.#judged(query, lens, asked) : undefined
    const { recall, used, passed } = this.#store.reading(() => this.#read(query, lens, asked, verdict))
    // what was found is worth having, though another process should keep the file from learning that it was used
    const learns = this.#learns(lens)
    if (learns.recall) this.#tellUsed(this.#store.attempt(() => this.#learn(used, learns, verdict && passed), 100), 'recall')
    return recall
  }

  /**
   * Open an entry in full, even if it ended, plus one hop of related headlines by default. Unknown IDs return an
   * empty page.
   */
  async expand(id: number, options: ExpandOptions = {}): Promise<MemoryRecall> {
    onlyKnown('expand', options, names.expand)
    return this.#expand(id, options, options.chosen !== false && this.#learns(this.#lens(options.lens)).expand)
  }

  /** Yield the initial recall, then expand selected entries until no new information appears or you stop iterating. */
  walk(query: MemoryQuery, options: WalkOptions = {}): AsyncGenerator<WalkStep, void> {
    onlyKnown('recall', query, names.query), onlyKnown('walk', options, names.walk)
    // what the walk opens of itself is not remembered better for it; what you choose is
    const learns = options.choose !== undefined && this.#learns(this.#lens(query.lens)).expand, { taskKey, validity, lens, detail, kind, where } = query
    return walk(() => this.recall(query), ({ id, reach }) => this.#expand(id, { taskKey, validity, lens, where, kind, via: reach, hops: options.hops, detail: detail === 'full' ? 'full' : 'headline' }, learns, query.derived === 'nothing'), options)
  }

  /** List full entries in event order without searching. Includes history and isolated kinds by default. */
  async entries(query: EntriesQuery): Promise<MemoryItem[]> {
    return this.#store.reading(() => this.#entries(query))
  }

  #entries(query: EntriesQuery): MemoryItem[] {
    onlyKnown('entries', query, names.entries)
    const { where, validity = 'history', ...which } = query, now = this.#now(), here = this.#here(now)
    return this.#items(inTime(this.#store.list(which).filter((n) => admits(validity, n.validity, now) && isWanted(where, n))).map((node) => ({ node })), { full: true, where, now, here })
  }

  /**
   * Return the entry and up to three visible neighbors on each side. Prefer a shared thread, then source, then
   * scope.
   */
  async around(id: number, options: AroundOptions = {}): Promise<MemoryItem[]> {
    onlyKnown('around', options, names.around)
    const { before = 3, after = 3, where, taskKey } = options
    return this.#store.reading(() => {
      const [node] = this.#store.get([id]), { threadKey } = this.#options, now = this.#now()
      if (!node || (taskKey !== undefined && taskKey !== node.taskKey)) return []
      const thread = threadKey === undefined ? undefined : node.metadata?.[threadKey], own = { taskKey: node.taskKey }, isSaid = (n: Node) => n.id === id || (!n.apart && !n.derived)
      // a source that holds nothing else is the message itself, and says nothing of what was around it
      const places = [...(thread === undefined ? [] : [{ ...own, metadata: { [threadKey!]: thread } }]), ...(node.source === undefined ? [] : [{ ...own, source: node.source }])]
      const said = places.map((place) => this.#store.list(place).filter(isSaid)).find((all) => all.some((n) => n.id !== id)) ?? this.#store.list({ ...own, scope: node.scope }).filter(isSaid)
      const order = inTime(said), at = order.findIndex((n) => n.id === id), seen = (nodes: Node[]) => nodes.filter((n) => isWanted(where, n))
      const earlier = seen(order.slice(0, at)), shown = [...earlier.slice(Math.max(earlier.length - before, 0)), ...seen([node]), ...seen(order.slice(at + 1)).slice(0, after)]
      return this.#items(shown.map((node) => ({ node })), { full: true, where, now, here: this.#here(now) })
    })
  }

  /** List incoming and outgoing ties for these IDs. Optionally restrict the tie kinds. */
  async ties(ids: number[], kinds?: string[]): Promise<MemoryTie[]> {
    return this.#store.reading(() => this.#store.ties(ids, kinds).map(tieOf))
  }

  /**
   * Read the texts that find these entries, each with its stored vector. An entry's own content comes first, then its
   * `foundBy` phrases in order. Never calls a model.
   */
  async texts(ids: number[]): Promise<MemoryText[]> {
    return this.#store.reading(() => this.#store.texts(ids))
  }

  /**
   * Group current non-isolated originals by scope and source, newest group first. Expired entries and those that
   * have yet to begin don't count.
   */
  async sources(taskKey: string, scope?: string): Promise<MemorySource[]> {
    return this.#store.reading(() => this.#store.origins(taskKey, scope, this.#now()))
  }

  /** List current entries with `recheck`. Never-confirmed items come first, then the oldest confirmations. */
  async due(query: DueQuery): Promise<MemoryItem[]> {
    return this.#store.reading(() => this.#due(query))
  }

  #due(query: DueQuery): MemoryItem[] {
    onlyKnown('due', query, names.due)
    const { taskKey, scope, since, where, limit } = query, now = this.#now(), seen = (n: Node) => n.confirmed?.getTime() ?? -Infinity
    const due = this.#store.list({ taskKey, scope, rechecked: true }).filter((n) => admits('current', n.validity, now) && !(since && n.confirmed && n.confirmed >= since) && isWanted(where, n))
    return this.#items(due.sort((a, b) => seen(a) - seen(b) || a.id - b.id).slice(0, limit).map((node) => ({ node })), { full: true, where, now, here: this.#here(now) })
  }

  /** Record a review without refreshing the entry. Use `end` or `remember` if the fact changed. */
  async confirm(id: number, how: { taskKey: string; at?: Date }): Promise<void> {
    await this.change((change) => change.confirm(id, how))
  }

  /** Connect two distinct entries in one task. Repeating a link adds weight (default 1). */
  async link(from: number, to: number, how: Omit<MemoryLink, 'to'> & { weight?: number }): Promise<void> {
    await this.change((change) => change.link(from, to, how))
  }

  /**
   * Record an end and reason, optionally naming an existing successor. Returns false if an end reason already
   * exists.
   */
  async end(id: number, how: Ending): Promise<boolean> {
    return this.change((change) => change.end(id, how))
  }

  /** Undo an explicit end or replacement. The successor remains in memory. */
  async reopen(id: number, how: { taskKey: string }): Promise<void> {
    await this.change((change) => change.reopen(id, how))
  }

  /** Suggest likely current predecessors in this scope without changing them. Defaults to `sizes.page` (10). */
  async findUpdates(write: MemoryWrite, limit = this.#sizes.page): Promise<UpdateCandidate[]> {
    onlyKnown('remember', write, names.write)
    const vector = await this.#embed(write.content, 'document')
    return this.#store.reading(() => {
      const { taskKey, scope, content, kind, derived } = write, among = { taskKey, scope, kind }, now = this.#now(), window = Math.max(limit * 5, 20)
      const self = this.#store.inWords({ taskKey, scope, content, kind, derived, occurrence: occurrenceOf(write) }).find((n) => overlaps(n.validity, now, undefined))?.id
      const byWords = this.#store.search(content, among, window), places = new Map(byWords.map((h, i) => [h.id, 1 - i / byWords.length]))
      const near = new Map((vector ? this.#store.nearest(vector, this.#options.embedder!.model, among, window) : []).filter((h) => h.score >= this.#sizes.alike).map((h) => [h.id, h.score]))
      const found = this.#store.get(new Set([...places.keys(), ...near.keys()])).filter((n) => n.id !== self && !n.derived && admits('current', n.validity, now))
        .map((node) => ({ node, relevance: Math.max(near.get(node.id) ?? 0, places.get(node.id) ?? 0) }))
        .sort((a, b) => Number(near.has(b.node.id)) - Number(near.has(a.node.id)) || b.relevance - a.relevance || b.node.id - a.node.id).slice(0, limit)
      return this.#items(found, { full: true, now, here: this.#here(now) }).map((item) => ({ item, byWords: places.has(item.id), byMeaning: near.has(item.id) }))
    })
  }

  /**
   * Delete IDs, a scope or the entire task when `what` is omitted. Returns the count including dependent derived
   * entries. Independent statements survive. See `scrub` for removing fragments.
   */
  async forget(taskKey: string, what?: string | number[]): Promise<number> {
    return this.change((change) => change.forget(taskKey, what))
  }

  /**
   * Rebuild the SQLite file and truncate the write-ahead log. Blocks the calling thread for roughly one second per
   * 100 MB. Retry later on false.
   */
  async scrub(): Promise<boolean> {
    return this.#store.scrub()
  }

  /**
   * Delete eligible entries surely below the retention threshold (default 0.05) or last written before the supplied
   * date. An entry stays while ties or novelty could have kept one of its age above the threshold, so this deletes
   * fewer than `count` calls faded. Protects history, authoritative and isolated entries, rechecks and source entries.
   */
  async prune(taskKey: string, options: { scope?: string; below?: number; before?: Date } = {}): Promise<number> {
    onlyKnown('prune', options, names.prune)
    const { scope, below = this.#sizes.faded, before } = options
    if (!(below >= 0 && below <= 1)) throw new RangeError('below lies between 0 and 1')
    return this.#store.transaction(() => {
      const here = this.#here(this.#now()), old = new Set(before ? this.#store.fading(taskKey, scope, { position: here, past: Infinity, before }) : [])
      const faded = this.#store.get(this.#store.fading(taskKey, scope, { position: here, past: this.#parts.forgetting.past(below), before })).filter((n) => old.has(n.id) || this.#remembered(n, here) < below)
      return this.#store.remove(taskKey, faded.map((n) => n.id))
    })
  }

  /**
   * Count entries, authoritative entries, faded entries, ties and subjects. The default retention threshold is
   * 0.05.
   */
  async count(taskKey: string, scope?: string, below = this.#sizes.faded): Promise<MemoryCounts> {
    return this.#store.reading(() => {
      const nodes = this.#store.list({ taskKey, scope }), here = this.#here(this.#now())
      return {
        entries: nodes.length,
        authoritative: nodes.filter((n) => n.grade === 'authoritative').length,
        faded: nodes.filter((n) => !n.validity?.end && !n.apart && this.#remembered(n, here) < below).length,
        ...this.#store.counts(taskKey, scope),
      }
    })
  }

  /**
   * Embed missing texts with the current model. Returns counts of successes and failures. Rerun to resume. Requires
   * an embedder.
   */
  async reindex(taskKey?: string, scope?: string): Promise<{ embedded: number; failed: number }> {
    const { embedder } = this.#options
    if (!embedder) throw new Error('there is no embedder to reindex with')
    const done = { embedded: 0, failed: 0 }
    for (let after = 0; ;) {
      const batch = this.#store.unembedded(embedder.model, { taskKey, scope }, after, this.#sizes.batch)
      if (batch.length === 0) return done
      const vectors = await this.#vectors(batch.map((e) => e.content), 'document')
      if (vectors) this.#store.transaction(() => batch.forEach((e, i) => this.#store.keepVector(e.id, embedder.model, vectors[i]!)))
      done[vectors ? 'embedded' : 'failed'] += batch.length
      after = batch.at(-1)!.id
    }
  }

  /**
   * Rebuild automatic ties using current policies and stored vectors. Never calls a model. Vector comparisons can
   * cost about one search per entry.
   */
  async relink(taskKey: string, options: { scope?: string; kinds?: string[] } = {}): Promise<void> {
    onlyKnown('relink', options, names.relink)
    const { scope, kinds = this.#parts.linking.flatMap((policy) => policy.kinds) } = options
    const policies = this.#parts.linking.filter((policy) => policy.kinds.some((kind) => kinds.includes(kind))), owned = policies.flatMap((policy) => policy.kinds)
    const unknown = kinds.find((kind) => !owned.includes(kind))
    if (unknown !== undefined) throw new RangeError(`no policy writes ties of kind '${unknown}'`)
    const ids = this.#store.transaction(() => {
      const nodes = this.#store.list({ taskKey, scope }), own = new Set(nodes.map((n) => n.id))
      // what ties one of a scope to one of another is as much the other's
      for (const { from, to, kind } of this.#store.ties(own, owned)) if (own.has(from) && own.has(to)) this.#store.untie(from, to, [kind])
      return nodes.filter((n) => !n.apart && !n.derived).map((n) => n.id)
    })
    const model = this.#options.embedder?.model, { batch } = this.#sizes
    for (let at = 0; at < ids.length; at += batch) {
      this.#store.transaction(() => {
        const here = this.#here(this.#now())
        for (const entry of this.#store.get(ids.slice(at, at + batch))) {
          const vector = model === undefined ? undefined : this.#store.vectorOf(entry.id, model), written = { entry, nearest: this.#nearest(entry, vector), subjects: this.#store.subjectsOf(entry.id) }
          for (const policy of policies) this.#linkBy(policy, written, here)
        }
      })
      // so that whoever waits for the thread gets it in between
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  /** Read JSON task notes by name prefix. Omit the prefix to read all. Recall never searches task notes. */
  async notes<T = unknown>(taskKey: string, prefix = ''): Promise<{ name: string; value: T }[]> {
    return this.#store.reading(() => this.#notes<T>(taskKey, prefix))
  }

  #notes<T>(taskKey: string, prefix: string): { name: string; value: T }[] {
    return this.#store.notes(taskKey, prefix).map(({ name, value }) => ({ name, value: JSON.parse(value) as T }))
  }

  /** Set a JSON task note. Omit the value to delete it. */
  async note(taskKey: string, name: string, value?: unknown): Promise<void> {
    await this.change((change) => change.note(taskKey, name, value))
  }

  // ——— writing ———

  #remember(write: MemoryWrite, fresh: Fresh[]): number {
    onlyKnown('remember', write, names.write), onlyKnown('ifNew', write.ifNew, names.ifNew)
    for (const link of write.links ?? []) onlyKnown('links', link, names.linkOfWrite)
    const { taskKey, scope, content, kind, validFrom, validTo, derived } = write, now = this.#now()
    if (!content.trim()) throw new TypeError('content is blank')
    if (content.length > this.#sizes.longest) throw new RangeError(`content has ${content.length} characters, and ${this.#sizes.longest} are the most that is taken; \`inPieces\` cuts it where a reader would stop`)
    notBlank(write, ['occurrence', 'kind', 'by', 'source', 'story', 'recheck', 'reason'])
    if (validFrom && validTo && validTo < validFrom) throw new RangeError('validTo is before validFrom')
    const replaced = [...new Set(write.supersedes)], from = [...new Set(write.from)]
    if (write.reason !== undefined && replaced.length === 0) throw new TypeError('reason says why others are replaced, so it goes with `supersedes`; what you want to say of the entry itself is a `note`')
    if (derived && from.length === 0) throw new TypeError('what is derived says from which entries it is')
    const start = startOf(write, now, this.#store.get(replaced)), sources = from.map((id) => this.#own(id, taskKey))
    if (derived && replaced.length > 0) this.#mayReplace(sources, replaced, taskKey)
    const identity = { taskKey, scope, content, kind, derived, occurrence: occurrenceOf(write) }, same = this.#store.inWords(identity), held = same.find((n) => overlaps(n.validity, start, validTo))
    if (held && from.includes(held.id)) throw new RangeError(`entry ${held.id} cannot come from itself`)
    // what stands apart, or is made of what is there, buries nothing that was known, and is tied to nothing by itself
    const apart = this.#store.isApart(kind) || undefined, isQuiet = apart === true || derived === true, among = { taskKey, scope }
    const context = isQuiet || !this.#options.annotate ? undefined : { known: this.#store.subjects(among, this.#sizes.known), recent: this.#store.get(this.#store.latest(among, this.#sizes.recent).slice(0, this.#sizes.recent).map((h) => h.id)).reverse().map((n) => n.content) }

    const { at, moved } = this.#store.position(), tick = isQuiet ? undefined : this.#parts.aging.tick(write, now, moved), here = tick ? at + tick.advance : this.#here(now)
    if (tick) this.#store.moveTo(here, now)
    // what is said for new words alone gives way to what is said of them in any case
    const { by, at: when, source, story, note, recheck, grade, metadata, headline, internal } = held || !write.ifNew ? write : { ...write.ifNew, ...Object.fromEntries(Object.entries(write).filter(([, value]) => value !== undefined)) } as MemoryWrite
    const stated = {
      by, at: when, source, story, note, recheck, grade, metadata, internal, validTo, days: daysWith(write, sources, held, now),
      // what replaces another, or comes back after it had ended, does not reach back before it
      validFrom: validFrom ?? ((replaced.length > 0 || (same.length > 0 && !held)) && !held?.validity?.from ? start : undefined),
    }
    const id = held?.id ?? this.#store.insert({
      ...identity, ...stated, apart, headline: headline ?? (grade === 'authoritative' ? content : headlineOf(content, this.#sizes.headline)), position: here, stability: this.#parts.forgetting.initialStability * (tick?.firmness ?? 1), now,
    })
    if (held) this.#store.state(id, { ...stated, headline }, { now, used: here })
    if (replaced.length > 0) {
      const own = this.#entry(id)!, { validity } = own
      if (hasOwnEnd(own) || (validity?.end && validity.end <= (validity.from ?? now))) throw new Error(`entry ${id} has an end of its own by then, so it can replace nothing`)
      this.#supersede(id, replaced, write.reason?.trim(), taskKey, now)
    }
    for (const node of sources) {
      this.#store.tie({ from: id, to: node.id, kind: 'comes-from', position: here, connects: !isQuiet, seen: standOf(node, now) })
      this.#store.tie({ from: node.id, to: id, kind: 'led-to', position: here, connects: !isQuiet })
    }
    for (const link of write.links ?? []) this.#link(id, link)
    // told once more, it is tied by what is said this time: what that leaves out was tied when it was said
    const written = { ...this.#entry(id)!, ...(held && metadata === undefined ? { metadata: undefined } : {}) }
    if (!isQuiet) for (const policy of this.#parts.linking) if (!policy.waits) this.#linkBy(policy, { entry: written, nearest: [], subjects: [] }, here)
    fresh.push({ id, content, isQuiet, context, headline, isUngraded: !held && grade === undefined, wordings: write.foundBy ? this.#store.keepWordings(id, wordingsOf(write.foundBy), now) : [] })
    return id
  }

  #amend(id: number, amendment: Amendment, fresh: Fresh[]): void {
    onlyKnown('amend', amendment, names.amendment)
    const { taskKey, foundBy, ...stated } = amendment
    notBlank(stated, ['by', 'source', 'story'])
    const node = this.#own(id, taskKey), now = this.#now(), { scope, content, kind, derived } = node
    // the day it was written stood for the day it was said, for as long as nobody told that
    const days = stated.at && [...new Set([...node.days.filter((day) => day !== dayOf(node.said.at ?? node.written)), dayOf(stated.at)])].sort()
    // worked out as it was before, from what was stated as such, or by a sample of the .NET library from all there is
    const how = [node.said, node].find((way) => happeningOf(way) === node.occurrence), { by = how?.by, at = how?.at, story = how?.story, source = how?.source } = stated
    const occurrence = how ? happeningOf({ by, at, story, source }) : node.occurrence
    const identity = occurrence === node.occurrence ? undefined : { taskKey, scope, content, kind, derived, occurrence }, [same] = identity ? this.#store.inWords(identity) : []
    if (same) throw new RangeError(`entry ${same.id} says this already, in the same words`)
    this.#store.state(id, { ...stated, days }, { now, identity })
    if (foundBy) fresh.push({ id, isQuiet: true, wordings: this.#store.keepWordings(id, wordingsOf(foundBy), now) })
  }

  /**
   * What is derived is told for as long as all it was made of holds: one that took the place of any of these would be gone, and they with it. Nor does it take the place of anything else that
   * somebody said, which is over when they say so.
   */
  #mayReplace(sources: Node[], replaced: number[], taskKey: string): void {
    const back = new Originals(this.#store, () => false), made = new Set([...sources.map((n) => n.id), ...sources.filter((n) => n.derived).flatMap((n) => back.of(n)!.map((o) => o.node.id))]), own = replaced.find((id) => made.has(id))
    if (own !== undefined) throw new RangeError(`what is derived is made of entry ${own}, and cannot replace it; both can stand, or name in \`from\` what that one was made of itself`)
    const said = this.#store.get(replaced).find((n) => !n.derived && n.taskKey === taskKey)
    if (said) throw new RangeError(`entry ${said.id} is somebody's own word, and what is derived cannot replace it; both can stand, or \`end\` that one with the reason why it holds no longer`)
  }

  #supersede(by: number, replaced: number[], reason: string | undefined, taskKey: string, now: Date, at?: Date): void {
    const { validity } = this.#entry(by)!, start = at ?? validity?.from ?? now
    const after = new Set<number>()
    for (let next = validity?.supersededBy; next !== undefined && !after.has(next); next = this.#entry(next)?.validity?.supersededBy) after.add(next)
    for (const id of replaced) {
      if (id === by) throw new RangeError(`entry ${id} cannot replace itself`)
      if (after.has(id)) throw new Error(`entry ${id} replaces entry ${by}, and cannot be replaced by it; end it, or give the other a later start`)
      const node = this.#own(id, taskKey), { validity: held } = node
      this.#hasNoOther(node, by)
      if (held?.from && start < held.from) throw new RangeError(`entry ${id} began after the entry that would replace it`)
      if (reason !== undefined && hasOwnEnd(node)) throw new Error(`entry ${id} had been ended already, with a reason of its own, which another would take the place of; replace it without one, or \`reopen\` it first`)
      this.#store.supersede(id, by, start, reason)
    }
  }

  /** An entry gives way to one other, for as long as that one is there. */
  #hasNoOther({ id, validity }: Node, by: number): void {
    const other = validity?.supersededBy
    if (other !== undefined && other !== by && this.#entry(other)) throw new Error(`entry ${id} was already replaced by entry ${other}; replace that one instead`)
  }

  #end(id: number, ending: Ending): boolean {
    onlyKnown('end', ending, names.ending)
    const { taskKey, reason, by, at: when } = ending
    if (!reason.trim()) throw new TypeError('reason is blank')
    const node = this.#own(id, taskKey), other = by === undefined ? undefined : this.#own(by, taskKey), { validity } = node, now = this.#now(), at = when ?? other?.validity?.from ?? now
    if (other?.id === id) throw new RangeError(`entry ${id} cannot replace itself`)
    if (validity?.from && at < validity.from) throw new RangeError(`entry ${id} had not begun by then`)
    if (!other) return this.#store.end(id, reason.trim(), at)
    this.#hasNoOther(node, other.id)
    if (validity?.endedReason !== undefined) return false
    if (other.derived) this.#mayReplace(this.#store.sources([other.id]).get(other.id)?.map((s) => s.node) ?? [], [id], taskKey)
    this.#supersede(other.id, [id], reason.trim(), taskKey, now, when)
    return true
  }

  #forget(taskKey: string, what?: string | number[]): number {
    if (what === undefined) return this.#store.remove(taskKey)
    const going = new Set((Array.isArray(what) ? this.#store.get(what).filter((n) => n.taskKey === taskKey) : this.#store.list({ taskKey, scope: what })).map((n) => n.id))
    // what was made of one that goes says what that said, and so does what was made of that
    for (let some = [...going]; some.length > 0;) {
      some = this.#store.derivedFrom(some).filter((id) => !going.has(id))
      for (const id of some) going.add(id)
    }
    return going.size === 0 ? 0 : this.#store.remove(taskKey, [...going])
  }

  #link(from: number, { to, kind, symmetric, note, weight, derived: isSeen }: MemoryLink & { weight?: number }, adds = false): void {
    this.#mayState(kind)
    const node = this.#entry(from)
    if (!node) throw new RangeError(`there is no entry ${from}`)
    if (this.#own(to, node.taskKey).id === from) throw new RangeError(`entry ${to} cannot be linked to itself`)
    const position = this.#here(this.#now()), derived = isSeen === true
    this.#store.tie({ from, to, kind, weight, adds, derived, note, position })
    if (symmetric) this.#store.tie({ from: to, to: from, kind, weight, adds, derived, note, position })
  }

  #mayState(kind: string): void {
    if (this.#reserved.has(kind)) throw new RangeError(`ties of kind '${kind}' are written by the memory itself; name a kind of your own`)
  }

  /** Has a policy tie a new entry. One that fails costs its own ties alone. */
  #linkBy(policy: Linking, written: Written, position: number): void {
    const { id, taskKey, scope } = written.entry
    const read: LinkingReader = {
      before: (by) => this.#store.before(id, taskKey, by),
      about: (subject, limit) => this.#store.about(subject, { taskKey, scope }, limit + 1).filter((other) => other !== id).slice(0, limit),
      entry: (other) => { const [node] = this.#store.get([other]); return node?.taskKey === taskKey ? node : undefined },
      ties: (ids, kinds) => this.#store.ties(ids, kinds).map(tieOf),
      near: (other, limit) => {
        const node = read.entry(other), model = this.#options.embedder?.model
        return node && model !== undefined ? this.#nearest(node, this.#store.vectorOf(other, model), limit) : []
      },
    }
    try {
      const links = policy.links(written, read), other = links.flatMap((l) => [l.kind ?? [], l.back ?? []].flat()).find((kind) => !policy.kinds.includes(kind))
      if (other !== undefined) throw new RangeError(`a linking policy wrote a tie of kind '${other}', which is not one of its own`)
      for (const { to, kind, back, weight, connects } of links) {
        if (to === id) continue
        if (kind !== undefined) this.#store.tie({ from: id, to, kind, weight, connects, position })
        if (back !== undefined) this.#store.tie({ from: to, to: id, kind: back, weight, connects, position })
      }
    } catch (error) {
      this.#tell(error, 'link')
    }
  }

  /** Asks the models about what was written, and adds what they say, with the ties that follow. Entries that were forgotten meanwhile are left alone. */
  async #understand(fresh: Fresh[]): Promise<Omit<WriteResult, 'id'>[]> {
    const texts = fresh.flatMap(({ id, content, wordings }) => [...(content === undefined ? [] : [{ id, content }]), ...wordings]), vectors = new Map<number, Float32Array>()
    const embedding = (async () => {
      for (let at = 0; at < texts.length; at += this.#sizes.batch) {
        const batch = texts.slice(at, at + this.#sizes.batch)
        for (const [i, vector] of (await this.#vectors(batch.map((t) => t.content), 'document') ?? []).entries()) vectors.set(batch[i]!.id, vector)
      }
    })()
    const [annotations] = await Promise.all([Promise.all(fresh.map(({ content, context }) => (context && this.#without('annotate', async () => {
      const said = await this.#options.annotate!({ content: content!, ...context }), { subjects, grade }: { subjects: string[]; grade?: Grade } = Array.isArray(said) ? { subjects: said } : said
      return { subjects: named(subjects), grade }
    })))), embedding])
    const isAnything = vectors.size > 0 || annotations.some((s) => s !== undefined)
    const added = isAnything ? this.#store.attempt(() => {
      const here = this.#here(this.#now())
      for (const { wordings } of fresh) for (const { id } of wordings) if (vectors.has(id)) this.#store.keepVector(id, this.#options.embedder!.model, vectors.get(id)!)
      return fresh.map((entry, i) => this.#understood(entry, vectors.get(entry.id), annotations[i], here))
    }) : undefined
    return fresh.map(({ id }, i) => ({ embedded: added?.[i] === true && vectors.has(id), annotated: added?.[i] === true && annotations[i] !== undefined }))
  }

  #understood({ id, isQuiet, content, headline, isUngraded }: Fresh, vector: Float32Array | undefined, { subjects = [], grade }: { subjects?: string[]; grade?: Grade } = {}, here: number): boolean {
    const entry = this.#entry(id)
    if (!entry) return false
    // a model may say what must not be forgotten where nobody has said anything of that, and never otherwise
    if (grade === 'authoritative' && isUngraded && entry.revision === 0) this.#store.state(id, { grade, headline: headline ?? content }, { now: this.#now() })
    const nearest = isQuiet ? [] : this.#nearest(entry, vector)
    if (vector) this.#store.keepVector(id, this.#options.embedder!.model, vector, isQuiet ? undefined : this.#parts.salience?.({ entry, nearest: nearest.map((n) => n.score) }))
    if (subjects.length > 0) this.#store.keepSubjects(id, subjects)
    if (!isQuiet) for (const policy of this.#parts.linking) if (policy.waits) this.#linkBy(policy, { entry, nearest, subjects }, here)
    return true
  }

  /** What is nearest to an entry in its scope. What was derived is not counted among these, or it would be missed once it goes. */
  #nearest({ id, taskKey, scope }: MemoryEntry, vector: Float32Array | undefined, most = this.#sizes.nearest): { id: number; score: number }[] {
    if (!vector || most === 0) return []
    const near = this.#store.nearest(vector, this.#options.embedder!.model, { taskKey, scope }, most * 2), derived = new Set(this.#store.get(near.map((n) => n.id)).filter((n) => n.derived).map((n) => n.id))
    return near.filter((n) => n.id !== id && !derived.has(n.id)).slice(0, most)
  }

  // ——— reading ———

  /** What the way of reading finds, put in order; what is authoritative apart, for it has places of its own. */
  #ordered({ taskKey, scope, kind, where, validity = 'current', limit = this.#sizes.page, ranking: name, derived: asked }: MemoryQuery, lens: Lens, { said, vector, channels, prepared, failed }: Prepared, now: Date) {
    const as = asked ?? lens.derived ?? 'itself', here = this.#here(now), wanted = limit * this.#sizes.candidates, among = { taskKey, scope, kind }, known = new Map<number, Node>(), judged = new Map<number, boolean>()
    let broke: { error: unknown } | undefined
    const wants = (n: Node): boolean => {
      if (!judged.has(n.id)) try { judged.set(n.id, isWanted(where, n)) } catch (error) { broke = { error }; throw error }
      return judged.get(n.id)!
    }
    const reads = (n: Node): boolean => admits(validity, n.validity, now) && (kind === undefined ? !n.apart : n.kind === kind) && wants(n)
    const originals = new Originals(this.#store, (sources) => validity !== 'history' && this.#isLoose(sources, now))
    /** What is told where an entry is found: that one, or in its place what it was made of. That `where` hides the one it was found by bars no way to these. */
    const tells = (n: Node): Told[] => {
      const own = reads(n) ? [{ node: n }] : []
      if (!n.derived || as === 'itself') return own
      const made = as === 'sources' && admits(validity, n.validity, now) ? originals.of(n) : undefined
      if (!made) return []
      const told = made.filter(({ node }) => (scope === undefined || node.scope === scope) && reads(node))
      // it speaks for its sources where none can be told here, and as well where it must not be forgotten; but not of one that is hidden
      return (told.length === 0 || n.grade === 'authoritative') && made.every(({ node }) => wants(node)) ? [...own, ...told] : told
    }
    const tellsItself = (n: Node): boolean => tells(n).some((o) => o.node.id === n.id), saidOnly = as === 'nothing', leadsOn = (n: Node): boolean => !(saidOnly && n.derived)
    const load = (ids: number[]): Node[] => {
      const missing = ids.filter((id) => !known.has(id))
      if (missing.length > 0) for (const node of this.#store.get(missing)) known.set(node.id, node)
      return ids.flatMap((id) => known.get(id) ?? [])
    }
    const found = new Map<number, Found>(), add = (node: Node, hop: number, relevance: number, reach?: Way) => found.set(node.id, { entry: node, places: {}, measures: {}, relevance, retrievability: this.#remembered(node, here), hop, salience: node.salience, degree: node.degree, madeOf: [], reach })

    for (const channel of channels) {
      const most = Math.min(channel.most ?? Infinity, wanted)
      /**
       * Take matches, best first, until they lead to `most` visible entries. Keep the ended and hidden ones passed on the way, since ties are followed through them. The pool has this size
       * however far the channel had to read. Otherwise a single ended entry would let in extra candidates and change the ranking of the others. The store returns up to the limit for each grade,
       * so when a channel returns more than it was asked for, each grade is counted by itself.
       */
      const poolOf = (ids: number[]) => {
        const nodes = load(ids), told = new Set<number>(), room = new Map<string, number>(), looked: { by: Node; all: Told[]; left: Told[] }[] = [], gradeOf = (n: Node) => (isByGrade ? n.grade : 'any')
        if (as === 'sources') originals.load(nodes)
        for (const by of nodes) {
          const taken = room.get(gradeOf(by)) ?? 0
          if (taken >= most) continue
          const all = tells(by), left = all.filter(({ node }) => !told.has(node.id))
          for (const { node } of left) told.add(node.id)
          room.set(gradeOf(by), taken + left.length)
          looked.push({ by, all, left })
        }
        return { looked, told, isFull: (window: number) => [...Map.groupBy(nodes, gradeOf)].every(([grade, all]) => (room.get(grade) ?? 0) >= most || all.length < window) }
      }
      let isByGrade = false, window = most
      const leading = (ids: number[]): Set<number> => {
        if (window === most) isByGrade = ids.length > most
        return new Set(poolOf(ids).looked.filter(({ all }) => all.length > 0).map(({ by }) => by.id))
      }
      const find = (limit: number, isOrderAlone = false): { id: number; relevance?: number }[] => {
        try {
          return channel.find({ query: said, vector, model: this.#options.embedder?.model, among, limit, ...(isOrderAlone ? {} : { told: leading }), prepared: prepared.get(channel), store: this.#store })
        } catch (error) {
          // a channel asks what may be told, and that is for the application to say: where it fails at it there is no answer, and not an empty one
          if (broke) throw broke.error
          failed.add(channel.name)
          this.#tell(error, 'find')
          return []
        }
      }
      let hits: { id: number; relevance?: number }[] = [], pool: ReturnType<typeof poolOf>
      // it is read further for as long as entries that are not to be told fill the places of those that are
      for (; ; window *= 4) {
        hits = find(window)
        // nor is that for a channel of anybody's to keep to itself
        if (broke) throw broke.error
        if (window === most) isByGrade = hits.length > most
        pool = poolOf(hits.map((h) => h.id))
        if (pool.isFull(window)) break
      }
      const { looked, told } = pool, relevance = new Map(hits.map((h) => [h.id, h.relevance]))
      let at = new Map(hits.map((h, i) => [h.id, i]))
      // the sources of one entry stand by how well each answers itself, however far down that is
      if (looked.some(({ all }) => all.length > 1 && all.filter(({ node }) => !at.has(node.id)).length > 1)) at = new Map(find(Infinity, true).map((h, i) => [h.id, i]))
      const own = ({ node }: Told): number => at.get(node.id) ?? Infinity
      // each stands where it was found first, by itself or by what was made of it; and those that do not match themselves at all are alike
      const rows = looked.flatMap(({ by, left }) => left.map((o) => ({ node: o.node, by, after: left.filter((other) => own(other) < own(o)).length, reach: o.way && { ...o.way, origin: by.id, kind: 'comes-from', weight: 1 } })))
      for (const { node, by, reach } of rows) {
        if (!found.has(node.id)) add(node, 0, relevance.get(by.id) ?? 0, reach)
        // one channel finds by itself what another came to sooner by something else
        else if (!reach) found.get(node.id)!.reach = undefined
      }
      // what is not to be told bars no way: what it is tied to is found through it
      for (const { by: node } of looked.filter(({ by }) => !told.has(by.id) && leadsOn(by)).slice(0, wanted)) if (!found.has(node.id)) add(node, 0, relevance.get(node.id) ?? 0)
      const matched = rows.filter((row) => relevance.get(row.by.id) !== undefined)
      for (const { node, by } of matched) found.get(node.id)!.measures[channel.name] = relevance.get(by.id)!
      const byMatch = placesOf(matched.map((row) => -relevance.get(row.by.id)!)), places = placesOf(byMatch.map((place, i) => place + matched[i]!.after))
      // a channel that finds all of them alike has no opinion of their order
      if (new Set(matched.map((row) => row.by)).size === 1 || new Set(byMatch).size > 1) for (const [i, { node }] of matched.entries()) found.get(node.id)!.places[channel.name] = places[i]!
    }
    // authoritative entries are candidates whether or not they match. Read further when ended ones take up the places
    for (let many = wanted; ; many *= 4) {
      const all = load(this.#store.authoritative(among, many)), [holding, others] = [true, false].map((is) => all.filter((n) => tellsItself(n) === is)) as [Node[], Node[]]
      if (all.length === many && holding.length < wanted) continue
      for (const node of [...holding.slice(0, wanted), ...others.slice(0, wanted)]) if (!found.has(node.id) && leadsOn(node)) add(node, 0, 0)
      break
    }

    let frontier = [...found.keys()]
    for (let hop = 1; hop <= (lens.recallHops ?? this.#sizes.hops) && frontier.length > 0; hop++) {
      const traversal = lens.traversal ?? this.#parts.traversal, reached = this.#step(frontier, taskKey, traversal, wanted, here, { saidOnly }).filter((n) => !found.has(n.id))
      load(reached.map((n) => n.id))
      frontier = []
      for (const next of reached) {
        if (found.has(next.id) || !known.has(next.id) || !this.#follows(traversal, known.get(next.id)!, here)) continue
        const node = known.get(next.id)!, reach = reachOf(next, hop, found.get(next.from)!.reach?.origin ?? next.from)
        add(node, hop, 0, reach)
        frontier.push(next.id)
        for (const { node: other, way } of tells(node)) if (way && !found.has(other.id)) add(other, hop, 0, { steps: hop + way.steps, origin: reach.origin, from: way.from, kind: 'comes-from', weight: 1 })
      }
    }
    const admitted = [...found.values()].filter((c) => tellsItself(c.entry as Node)), derived = this.#store.sources(admitted.filter((c) => c.entry.derived).map((c) => c.entry.id))
    originals.load(admitted.map((c) => c.entry as Node))
    const stands = admitted.filter((c) => !c.entry.derived || originals.of(c.entry as Node) !== undefined)
    for (const c of stands) c.madeOf = derived.get(c.entry.id)?.map((s) => s.node.id) ?? []
    const ranked = (name === undefined ? lens.ranking ?? this.#parts.ranking : this.#options.rankings![name]!)(stands, { limit, channels: this.#parts.channels.map((c) => c.name) }) as Found[]
    const leading = channels.filter((c) => c.leads).flatMap(({ name }) => ranked.filter((c) => c.places[name] !== undefined).sort((a, b) => a.places[name]! - b.places[name]!))
    const order = [...new Set([...leading, ...ranked])], isExact = (c: Found) => c.entry.grade === 'authoritative', kept = new Set(order)
    return {
      all: [...found.values()], stands, here, limit,
      /** Whether what an entry was made of was told in its place. */
      isStoodFor: (c: Found) => as === 'sources' && c.entry.derived === true && !tellsItself(c.entry as Node) && tells(c.entry as Node).length > 0,
      /** Whether it is not even to be named: `where` hides it, or some of what it was made of, which is told in its place. */
      isHidden: (c: Found) => !wants(c.entry as Node) || (where !== undefined && as === 'sources' && c.entry.derived === true && !originals.of(c.entry as Node)?.every(({ node }) => wants(node))),
      others: order.filter((c) => !isExact(c)),
      // a ranking may drop what it holds too weak, but not what must not be forgotten
      authoritative: [...order.filter(isExact), ...stands.filter((c) => isExact(c) && !kept.has(c))],
    }
  }

  /** Has whoever is to look at it say which of what was found answers. */
  async #judged(query: MemoryQuery, lens: Lens, asked: Prepared): Promise<Verdict | undefined> {
    const { judge, depth = 4 } = this.#options.verify!
    const { others, limit } = this.#store.reading(() => this.#ordered(query, lens, asked, this.#now())), shown = others.slice(0, limit * depth)
    if (shown.length === 0) return undefined
    return this.#without('verify', async () => {
      const said = await judge({ query: asked.said!, found: shown.map(({ entry: { id, headline, content }, relevance }) => ({ id, headline, content, relevance })) }), ids = new Set(shown.map((c) => c.entry.id))
      return said && { named: [...new Set(said)].filter((id) => ids.has(id)), shown: ids }
    })
  }

  #read(query: MemoryQuery, lens: Lens, asked: Prepared, verdict: Verdict | undefined): { recall: MemoryRecall; used: Node[]; passed: Node[] } {
    const { detail, passageLength = this.#sizes.passage, charBudget, where } = query, now = this.#now(), ordered = this.#ordered(query, lens, asked, now), { stands, all, limit, here, authoritative, isStoodFor, isHidden } = ordered
    const { verdict: worth = 'first' } = this.#options.verify ?? {}, chosen = (verdict?.named ?? []).flatMap((id) => ordered.others.find((c) => c.entry.id === id) ?? [])
    const others = !verdict ? ordered.others : worth === 'only' ? chosen : worth === 'first' ? [...new Set([...chosen, ...ordered.others])] : voted(ordered.others, chosen)
    // authoritative entries have places kept for them, after the others, and leave room for what else was found unless they are told otherwise
    const { reserve } = this.#options, found = authoritative.some((c) => Object.keys(c.places).length > 0)
    const reserved = reserve === undefined ? placesReserved(authoritative.length, others.filter((c) => c.hop === 0).length, limit, found) : Math.min(authoritative.length, limit, reserve)
    const page = [...others.slice(0, limit - reserved), ...authoritative.slice(0, reserved)], matcher = asked.said === undefined ? undefined : matcherOf(asked.said, stands.map((c) => c.entry))
    const rows = page.map((c) => ({ node: c.entry as Node, relevance: c.relevance, reach: c.reach, score: matcher?.score(c.entry), passage: detail === 'matching' ? matcher?.passage(c.entry.content, passageLength) : undefined }))
    const items = within(charBudget, this.#items(rows, { full: detail === 'full', where, now, here })), told = new Set(items.map((i) => i.id)), kept = new Set([...others, ...authoritative])
    const onPage = new Set(page), ranked = new Set(ordered.others), judged = (id: number) => (verdict?.shown.has(id) ? { verified: verdict.named.includes(id) } : {})
    const outcomeOf = (c: Found): RecallCandidate['outcome'] => (told.has(c.entry.id) ? 'returned' : isStoodFor(c) ? 'sources' : !stands.includes(c) ? 'outside' : onPage.has(c) ? 'budget' : kept.has(c) ? 'cut' : ranked.has(c) ? 'unanswering' : 'dropped')
    const shown = page.map((c) => c.entry as Node).filter((n) => told.has(n.id)), channels = asked.channels.filter((c) => !(c.embeds && !asked.vector) && !asked.failed.has(c.name)).map((c) => c.name)
    return {
      recall: {
        items, channels, ...(verdict ? { answered: verdict.named.length > 0 } : {}),
        ...(query.explain ? {
          candidates: [...new Set([...page, ...others, ...authoritative, ...all])].filter((c) => !isHidden(c)).map((c) => ({ id: c.entry.id, headline: c.entry.headline, places: c.places, measures: c.measures, hop: c.hop, outcome: outcomeOf(c), ...judged(c.entry.id) })),
        } : {}),
      },
      used: shown.filter((n) => !verdict || verdict.named.includes(n.id)), passed: shown.filter((n) => verdict && !verdict.named.includes(n.id)),
    }
  }

  #expand(id: number, options: ExpandOptions & { kind?: string }, learns: boolean, saidOnly = false): MemoryRecall {
    const lens = this.#lens(options.lens), { validity = 'current', kinds, where, kind, detail, hops = 1, taskKey } = options
    // one that is of another kind is not asked for, but it is no secret either: only what `where` hides goes unnamed
    const wants = (n: Node) => (kind === undefined || n.kind === kind) && isWanted(where, n)
    const { items, opened } = this.#store.reading(() => {
      const [node] = this.#store.get([id]), now = this.#now(), here = this.#here(now)
      if (!node || (taskKey !== undefined && taskKey !== node.taskKey)) return { items: [], opened: [] }
      const rows: Row[] = wants(node) ? [{ node, relevance: 1, full: true }] : [], seen = new Set([id]), traversal = kinds ? byKind() : lens.traversal ?? this.#parts.traversal
      const reads = (n: Node) => admits(validity, n.validity, now) && !n.apart && wants(n), originals = new Originals(this.#store, (sources) => validity !== 'history' && this.#isLoose(sources, now))
      // what was derived opens with all it was made of, by any lens and whether or not that still holds
      if (node.derived && !kinds && hops > 0) {
        for (const { node: source } of this.#store.sources([id]).get(id) ?? []) {
          seen.add(source.id)
          if (wants(source)) rows.push({ node: source, reach: { steps: 1, origin: id, from: id, kind: 'comes-from', weight: 1 } })
        }
      }
      let frontier = [id]
      for (let steps = 1; steps <= Math.min(hops, lens.expandHops ?? this.#sizes.hops) && frontier.length > 0; steps++) {
        const found = this.#step(frontier, node.taskKey, traversal, this.#sizes.page, here, { kinds, saidOnly }).filter((n) => !seen.has(n.id) && seen.add(n.id)), nodes = new Map(this.#store.get(found.map((n) => n.id)).map((n) => [n.id, n]))
        const reached = found.filter((n) => this.#follows(traversal, nodes.get(n.id)!, here))
        originals.load([...nodes.values()])
        for (const next of reached) {
          const other = nodes.get(next.id)!
          if (reads(other) && !(other.derived && originals.of(other) === undefined)) rows.push({ node: other, reach: reachOf(next, steps, id) })
        }
        frontier = reached.map((n) => n.id)
      }
      return { items: within(options.charBudget ?? this.#sizes.expand, this.#items(rows, { full: detail === 'full', where, now, here })), opened: [node] }
    })
    const { via } = options, isWalked = this.#learns(lens).walked && via !== undefined
    if (learns && opened.length > 0) {
      this.#tellUsed(this.#store.attempt(() => {
        const used = this.#learn(opened, { most: 1, together: 0, weight: 1 })
        // a tie that is there, and none is made by this
        const way = isWalked ? this.#store.ties([id], [via.kind]).find((t) => t.from === via.from && t.to === id) : undefined
        if (way) this.#store.tie({ from: way.from, to: id, kind: way.kind, adds: true, position: this.#here(this.#now()) })
        return used
      }, 100), 'expand')
    }
    return { items }
  }

  /** What the entries are tied to, by what a way of following ties makes of each, the heaviest first. Where two are tied in several ways, the one is told that somebody gave a reason for. */
  #step(from: number[], taskKey: string, traversal: Traversal, limit: number, here: number, { kinds, saidOnly }: { kinds?: string[]; saidOnly?: boolean } = {}): Neighbour[] {
    const reads = traversal.reads(limit), weighed = this.#store.neighbours(from, taskKey, { ...(kinds ? { kinds, perKind: reads.perKind, total: reads.total } : reads), saidOnly })
      .map((n) => ({ n, weight: traversal.weigh({ from: n.from, to: n.id, kind: n.kind, weight: n.weight, age: Math.max(0, here - n.position) }) }))
    const order = weighed.filter(({ weight }) => weight > 0).sort((a, b) => b.weight - a.weight || b.n.id - a.n.id).map(({ n }) => n), between = (n: Neighbour) => `${n.from} ${n.id}`
    // which entries come, and in which order, is no matter of that
    const reasons = new Map(order.filter((n) => n.note !== undefined).reverse().map((n) => [between(n), n]))
    return order.map((n) => (n.note === undefined ? reasons.get(between(n)) ?? n : n))
  }

  #follows(traversal: Traversal, node: Node, here: number): boolean {
    return traversal.follows?.(node, this.#remembered(node, here)) ?? true
  }

  /** Whether what an entry was made of is no longer as it was. */
  #isLoose(sources: { node: Node; seen?: string }[] = [], now: Date): boolean {
    return sources.length === 0 || sources.some(({ node, seen }) => isOtherwise(node, seen, now))
  }

  /** Entries as they are told: with what they came from and what has become of that, what stood in their place before, and how somebody tied them to one another. */
  #items(rows: Row[], { full, where, now, here }: { full: boolean; where?: Where; now: Date; here: number }): MemoryItem[] {
    const ids = rows.map((row) => row.node.id), among = new Set(ids)
    const ties = ids.length > 1 ? this.#store.ties(ids).filter((t) => among.has(t.from) && among.has(t.to) && !this.#reserved.has(t.kind)) : [], stated = Map.groupBy(ties, (t) => t.from)
    const toEach = Map.groupBy(ties.filter((t) => !stated.get(t.to)?.some((back) => back.to === t.from && back.kind === t.kind)), (t) => t.to)
    const sources = this.#store.sources(ids), earlier = this.#store.earlier(ids), isWhole = (row: Row) => full || row.full === true || row.node.grade === 'authoritative', wordings = this.#store.wordings(rows.filter(isWhole).map((row) => row.node.id))
    // an entry that `where` hides is not so much as named beside another
    const beside = rows.flatMap(({ node, reach }) => [node.validity?.supersededBy, reach?.from, reach?.origin].filter((id) => id !== undefined)), hidden = new Set(where ? this.#store.get(new Set(beside)).filter((n) => !isWanted(where, n)).map((n) => n.id) : [])
    return rows.map((row) => {
      const { node, relevance = 0, score, passage } = row, whole = isWhole(row), { position: _, stability: _s, difficulty: _d, salience: _u, strength: _w, tiedAt: _t, said: _i, ends: _e, restated: _r, content, internal, ...entry } = node
      const all = sources.get(node.id) ?? [], from = all.filter((s) => isWanted(where, s.node)), isChanged = (s: Source) => isOtherwise(s.node, s.seen, now), changed = all.some(isChanged) ? from.filter(isChanged).map((s) => s.node.id) : undefined
      const reach = row.reach && wayTold(row.reach, hidden)
      if (entry.validity?.supersededBy !== undefined && hidden.has(entry.validity.supersededBy)) { const { supersededBy: _b, ...validity } = entry.validity; entry.validity = validity }
      const before = (earlier.get(node.id) ?? []).filter((n) => n.validity?.end && n.taskKey === node.taskKey && isWanted(where, n)).map((n): Earlier => ({ id: n.id, headline: n.headline, content: whole ? n.content : undefined, at: whenOf(n), end: n.validity!.end!, ...(n.validity!.endedReason === undefined ? {} : { reason: n.validity!.endedReason }) }))
      return {
        // whom that names nobody knows but the part that wrote it
        ...entry, ...(internal === undefined || where ? {} : { internal }), content: whole ? content : undefined, passage, score, relevance, retrievability: this.#remembered(node, here), reach,
        from: from.length > 0 ? from.map((s) => s.node.id) : undefined, changed, earlier: before.length > 0 ? before : undefined,
        foundBy: whole ? wordings.get(node.id) : undefined, links: stated.get(node.id)?.map(({ to, kind, note }) => ({ to, kind, ...(note === undefined ? {} : { note }) })),
        ...(toEach.has(node.id) ? { linkedBy: toEach.get(node.id)!.map(({ from, kind, note }) => ({ from, kind, ...(note === undefined ? {} : { note }) })) } : {}),
      }
    })
  }

  /** The first `most` that were used are fresh again, and so many of what was found `together` are tied to one another. History is read without being brought back. What was `passed` over by whoever looked is only told of. */
  #learn(nodes: Node[], { most, together: tied, weight }: Pick<Learning, 'most' | 'together' | 'weight'>, passed?: Node[]): Used[] {
    const isLiving = (n: Node) => !n.validity?.end, living = nodes.filter(isLiving), here = this.#here(this.#now()), together = living.slice(0, tied), used: Used[] = []
    for (const [i, node] of [...living, ...(passed ?? []).filter(isLiving)].entries()) {
      if (node.grade !== 'associative') continue
      const before = this.#state(node, here), isFresh = i < Math.min(living.length, most), held = isFresh ? this.#parts.forgetting.reinforce?.(before, node) : undefined
      used.push({ id: node.id, retrievability: this.#remembered(node, here), before, ...(isFresh ? { after: { stability: before.stability, difficulty: before.difficulty, ...held } } : {}), ...(passed ? { verified: i < living.length } : {}) })
      if (isFresh) this.#store.touch(node.id, here, held)
    }
    for (const [i, a] of together.entries()) {
      for (const b of together.slice(i + 1)) for (const [from, to] of [[a.id, b.id], [b.id, a.id]] as const) this.#store.tie({ from, to, kind: 'recalled-with', weight, adds: true, position: here })
    }
    return used
  }

  /** Nothing where another process kept the memory from learning it. */
  #tellUsed(used: Used[] | undefined, by: 'recall' | 'expand'): void {
    if (!used || used.length === 0) return
    try { this.#options.onUsed?.(used, by) } catch (error) { this.#tell(error, 'learn') }
  }

  /** How well an entry is still remembered. */
  #remembered(node: Node, here: number): number {
    return node.grade === 'authoritative' ? 1 : this.#parts.forgetting.retrievability(this.#state(node, here), node)
  }

  #state({ position, stability, difficulty, salience, strength, tiedAt }: Node, here: number): DecayState {
    return { age: Math.max(0, here - position), stability, difficulty, salience, strength, strengthAge: strength > 0 ? Math.max(0, here - tiedAt) : 0 }
  }

  /** Where the memory stands now: where it was last written to, and as far on as it moves by itself. */
  #here(now: Date): number {
    const { at, moved } = this.#store.position()
    return at + (moved ? this.#parts.aging.idle?.(moved, now) ?? 0 : 0)
  }

  #entry(id: number): Node | undefined {
    return this.#store.get([id])[0]
  }

  #own(id: number, taskKey: string): Node {
    const node = this.#entry(id)
    if (node?.taskKey !== taskKey) throw new RangeError(`there is no entry ${id} in task '${taskKey}'`)
    return node
  }

  #lens(name: string | undefined): Lens {
    if (name === undefined) return {}
    if (!Object.hasOwn(this.#parts.lenses, name)) throw new RangeError(`there is no lens '${name}'`)
    return this.#parts.lenses[name]!
  }

  /** A lens may leave behind less than the memory is told to, and never more. */
  #learns({ learns }: Lens): Learning {
    const { recall, expand, walked, ...much } = this.#parts.learning, less = (name: keyof typeof much) => Math.min(much[name], learns?.[name] ?? Infinity)
    return { recall: recall && (learns?.recall ?? true), expand: expand && (learns?.expand ?? true), most: less('most'), together: less('together'), weight: less('weight'), walked: walked && (learns?.walked ?? true) }
  }

  // ——— models ———

  async #embed(text: string, role: 'document' | 'query'): Promise<Float32Array | undefined> {
    return (await this.#vectors([text], role))?.[0]
  }

  /** Nothing when there is no embedder, or it failed: a memory without its model still remembers and finds by words. */
  async #vectors(texts: string[], role: 'document' | 'query'): Promise<Float32Array[] | undefined> {
    const { embedder } = this.#options
    return embedder && this.#without('embed', async () => {
      const vectors = (await embedder.embed(texts, role)).map((v) => Float32Array.from(v))
      if (vectors.length !== texts.length || !vectors.every((v) => v.length > 0 && v.every(Number.isFinite))) throw new Error(`the embedder did not give ${texts.length} vectors of finite numbers`)
      return vectors
    })
  }

  async #without<T>(during: During, call: () => Promise<T>): Promise<T | undefined> {
    try {
      return await call()
    } catch (error) {
      this.#tell(error, during)
      return undefined
    }
  }

  #tell(error: unknown, during: During): void {
    const { onModelError = (e) => process.emitWarning(`lyntai went on without a part of it: ${during} failed: ${e}`) } = this.#options
    try { onModelError(error, during) } catch (failed) { process.emitWarning(`lyntai: onModelError itself failed: ${failed}`) }
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date()
  }
}

type During = 'embed' | 'annotate' | 'verify' | 'link' | 'find' | 'learn'

/** What whoever looked at the best that was found said of it: which answer, the best first, and which there were to look at. */
interface Verdict { named: number[]; shown: Set<number> }

/** What was written, for the models to be asked about: its words, and the other wordings that are new. */
interface Fresh {
  id: number
  content?: string
  headline?: string
  isQuiet: boolean
  /** It is new, and its writer says of no grade that it has it. */
  isUngraded?: boolean
  context?: { known: string[]; recent: string[] }
  wordings: { id: number; content: string }[]
}

/** What a recall has at hand before the memory is read. */
interface Prepared {
  said?: string
  vector?: Float32Array
  channels: Channel[]
  prepared: Map<Channel, unknown>
  /** The channels that could not look. */
  failed: Set<string>
}

/** What is told, and how one comes to it from what was found, where that is another. */
type Told = Pick<Original, 'node'> & Partial<Original>

/** The way to an entry as it was gone, whatever of it may be told. */
type Way = Reach & { from: number; origin: number }

interface Found extends Candidate {
  reach?: Way
}

interface Row {
  node: Node
  relevance?: number
  reach?: Way
  score?: number
  passage?: MemoryItem['passage']
  full?: boolean
}

/** A tie as it is told: how it is kept is nobody's business. */
const tieOf = ({ from, to, kind, weight, note, derived }: Tie): MemoryTie => ({ from, to, kind, weight, ...(note === undefined ? {} : { note }), ...(derived ? { derived } : {}) })

/** Whether somebody has ended it as such, whatever may have taken its place besides. */
const hasOwnEnd = ({ validity, ends }: Node): boolean => validity?.endedReason !== undefined && !ends.reasonCame

const reachOf = ({ from, kind, weight, note }: Neighbour, steps: number, origin: number): Way => ({ steps, origin, from, kind, weight, ...(note === undefined ? {} : { note }) })

/** The way as it is told: that it leads through one that is hidden, and not which, nor what somebody said of the tie to that one. */
function wayTold({ from, origin, note, ...way }: Way, hidden: Set<number>): Reach {
  const isKnown = !hidden.has(from)
  return { ...way, ...(hidden.has(origin) ? {} : { origin }), ...(isKnown ? { from } : {}), ...(isKnown && note !== undefined ? { note } : {}) }
}

/** The happening an entry is by what is said of it. */
const happeningOf = ({ by, at, story, source }: Pick<MemoryEntry, 'by' | 'at' | 'story' | 'source'>): string | undefined => occurrenceOf({ by, at, story, source })

/** The other words an entry is to be found by, each once. */
const wordingsOf = (foundBy: string[]): string[] => [...new Set(foundBy.map((w) => w.trim()).filter(Boolean))]

/** What is stated has to say something. */
function notBlank<K extends string>(stated: Partial<Record<K, string>>, names: K[]): void {
  for (const name of names) if (stated[name]?.trim() === '') throw new TypeError(`${name} is blank`)
}

/** An answer given at once. A promise is always true, and would let everything through. */
function isWanted(where: Where | undefined, entry: MemoryEntry): boolean {
  const answer: unknown = where ? where(entry) : true
  if (typeof (answer as { then?: unknown } | undefined)?.then === 'function') throw new TypeError('where gave a promise; it has to answer at once')
  return Boolean(answer)
}

/** One more signal beside the order there is: whom somebody named goes up by its place there, and whom nobody named stands last in that. */
function voted<T>(order: T[], chosen: T[]): T[] {
  const scores = new Map(order.map((c, i) => [c, 1 / (61 + i) + 1 / (61 + (chosen.includes(c) ? chosen.indexOf(c) : order.length))]))
  return [...order].sort((a, b) => scores.get(b)! - scores.get(a)!)
}

/**
 * How many of `most` places go to authoritative entries: all they need, but never the half that others found can fill, nor the only one when none of them was found itself.
 */
const placesReserved = (authoritative: number, others: number, most: number, found: boolean): number =>
  Math.min(authoritative, most - Math.min(others, Math.max(Math.floor(most / 2), found ? 0 : 1)))
