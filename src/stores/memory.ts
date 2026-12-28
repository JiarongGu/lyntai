import { expiry } from '../core/time.ts'
// Stores that keep everything in this process: for tests, and for what needn't outlive it. What texts and rules mean is decided here
// for the stores in files too, which write a planned change down before they apply it.

import { rescope } from '../core/stores.ts'
import { ArgumentError } from '../core/errors.ts'
import { evicted, evictionOf } from '../core/eviction.ts'
import type { EvictionRow, EvictionRules } from '../core/eviction.ts'
import { compareUtf8, scrub, scrubMetadata, scrubQuery } from '../core/keys.ts'
import { onlyKnown, requireCount } from '../core/options.ts'
import type { Metadata } from '../core/records.ts'
import type { CuratedChange, CuratedEntry, CuratedFilter, CuratedStore, CuratedWrite, Eviction, LogEntry, WordStore } from '../core/stores.ts'
import { extractTerms, hasShortSpacelessTerms, isBlank, matchCount, substringTerms, trim } from '../core/text/search-terms.ts'
import { entryStore, GraphState, ownMetadata } from './graph-state.ts'
import type { AtOnce, EntryStoreAtOnce } from './graph-state.ts'

/** A graph in this process. `now` defaults to the time of the system. */
export function memoryGraph(options: { now?: () => Date } = {}): EntryStoreAtOnce {
  onlyKnown('memoryGraph', options, ['now'])
  const graph = new GraphState(options.now)
  return entryStore({ graph: () => graph, commit: (change) => graph.apply(change), transaction: (work) => graph.attempt(work), close: () => {} })
}

// ——— texts found by their words ———

export interface LogRow extends LogEntry, EvictionRow {}

/** For a program without types, before it stores what nothing can find. */
function requireTexts(texts: Record<string, unknown>): void {
  const missing = Object.keys(texts).find((name) => typeof texts[name] !== 'string')
  if (missing !== undefined) throw new ArgumentError(`'${missing}' must be a string. Nothing was written.`)
}

/** What a recall without a limit returns at most. */
const recallLimit = 20

/** The texts of a word store. Nothing here is altered but by `apply` and `remove`. */
export class EntryLog {
  readonly #rules: EvictionRules
  readonly #rows = new Map<number, LogRow>()
  #highest = 0

  constructor(rules: EvictionRules) {
    this.#rules = rules
  }

  get highest(): number { return this.#highest }

  /** Never give out these IDs or lower ones. */
  reserve(id: number): void {
    this.#highest = Math.max(this.#highest, id)
  }

  /** What remembering a text writes, new or with its time moved on, and which others have to go for it. */
  planRemember(task: string, inScope: string, text: string, ttl: number | undefined, now: Date): { write: LogRow; evicted: number[] } {
    requireTexts({ taskKey: task, scope: inScope, content: text })
    const [taskKey, scope, content] = [scrub(task), scrub(inScope), scrub(text)]
    const lasts = ttl ?? this.#rules.defaultTtl
    const expiresAt = expiry(now, lasts)
    const scoped = [...this.#rows.values()].filter((row) => row.taskKey === taskKey && row.scope === scope)
    const held = scoped.find((row) => row.content === content)
    const write: LogRow = { id: held?.id ?? this.#highest + 1, taskKey, scope, content, createdAt: now, lastAccessedAt: now, ...(expiresAt && { expiresAt }), length: held?.length ?? codePoints(content) }
    return { write, evicted: evicted(this.#rules, [...scoped.filter((row) => row !== held), write], now, write.id) }
  }

  apply(row: LogRow): void {
    this.#rows.set(row.id, row)
    this.reserve(row.id)
  }

  get(id: number): LogRow | undefined { return this.#rows.get(id) }
  remove(id: number): void { this.#rows.delete(id) }

  /** Those with the most words of the query first, then the newest. */
  recall(task: string, inScope: string | undefined, asked: string | undefined, limit: number = recallLimit, now: Date): LogRow[] {
    const [taskKey, scope, query] = [scrub(task), scrub(inScope), scrubQuery(asked)]
    const live = [...this.#rows.values()].filter((row) => row.taskKey === taskKey && (scope === undefined || row.scope === scope) && (!row.expiresAt || row.expiresAt > now))
    const best = (rows: { row: LogRow; count: number }[]): LogRow[] =>
      rows.sort((a, b) => b.count - a.count || b.row.createdAt.getTime() - a.row.createdAt.getTime() || b.row.id - a.row.id).slice(0, Math.max(0, limit)).map(({ row }) => row)
    if (isBlank(query)) return best(live.map((row) => ({ row, count: 0 })))
    const matching = (terms: string[]): LogRow[] => best(live.map((row) => ({ row, count: matchCount(row.content, terms, query) })).filter(({ count }) => count > 0))
    // first the terms that an index can serve, and the words of two characters only if these find nothing, so that all stores find the same
    const terms = extractTerms(query)
    const hits = matching(terms.length === 0 ? substringTerms(query) : terms)
    return hits.length === 0 && hasShortSpacelessTerms(query) ? matching(substringTerms(query)) : hits
  }

  /** Whether a recall counts as use. One of everything doesn't, or it would make every text the latest used. */
  touches(query: string | undefined): boolean {
    return this.#rules.tracksAccess && !isBlank(query)
  }

  forgetIds(task: string, inScope: string | undefined): number[] {
    const [taskKey, scope] = [scrub(task), scrub(inScope)]
    return this.#idsOf((row) => row.taskKey === taskKey && (scope === undefined || row.scope === scope))
  }

  pruneIds(task: string | undefined, olderThan: number | undefined, now: Date): number[] {
    const taskKey = scrub(task)
    const before = olderThan === undefined ? -Infinity : now.getTime() - olderThan
    return this.#idsOf((row) => (taskKey === undefined || row.taskKey === taskKey) && ((row.expiresAt !== undefined && row.expiresAt <= now) || row.createdAt.getTime() < before))
  }

  #idsOf(isWanted: (row: LogRow) => boolean): number[] {
    return [...this.#rows.values()].filter(isWanted).map((row) => row.id)
  }
}

export const codePoints = (text: string): number => {
  let count = 0
  for (const _ of text) count++
  return count
}

export const logEntryOf = ({ id, taskKey, scope, content, createdAt }: LogRow): LogEntry => ({ id, taskKey, scope, content, createdAt: new Date(createdAt) })

/** Texts in this process, found by their words. `now` defaults to the time of the system. */
export function memoryWords(options: { eviction?: Eviction; recallLimit?: number; now?: () => Date } = {}): AtOnce<WordStore> {
  onlyKnown('memoryWords', options, ['eviction', 'now', 'recallLimit'])
  requireCount(options.recallLimit ?? 20, 0, 'memoryWords', 'recallLimit', 'a recall returns whole texts')
  const { now = () => new Date() } = options
  const log = new EntryLog(evictionOf(options.eviction))
  const remove = (ids: number[]): number => {
    for (const id of ids) log.remove(id)
    return ids.length
  }
  return {
    remember(taskKey, scope, content, ttl) {
      const { write, evicted } = log.planRemember(taskKey, scope, content, ttl, new Date(now()))
      log.apply(write)
      remove(evicted)
    },
    recall(taskKey, scope, query, limit) {
      const at = new Date(now())
      const hits = log.recall(taskKey, scope, query, limit ?? options.recallLimit, at)
      if (log.touches(query)) for (const hit of hits) log.apply({ ...hit, lastAccessedAt: at })
      return hits.map(logEntryOf)
    },
    forget(taskKey, scope) { remove(log.forgetIds(taskKey, scope)) },
    prune: (taskKey, olderThan) => remove(log.pruneIds(taskKey, olderThan, new Date(now()))),
    close() {},
  }
}

// ——— rules and facts that somebody wrote down ———

/** The entries of a curated store. Nothing here is altered but by `apply` and `remove`. */
export class CuratedCatalog {
  readonly #entries = new Map<number, CuratedEntry>()
  #highest = 0

  get highest(): number { return this.#highest }

  /** Never give out these IDs or lower ones. */
  reserve(id: number): void {
    this.#highest = Math.max(this.#highest, id)
  }

  get(id: number): CuratedEntry | undefined { return this.#entries.get(id) }

  /** The entry to add, or with `dedup` the one that says the same already, which stays as it is. */
  planAdd(write: CuratedWrite, now: Date): { entry: CuratedEntry; isNew: boolean } {
    requireTexts({ kind: write.kind, content: write.content })
    const says = { kind: scrub(write.kind), content: scrub(write.content), taskKey: scrub(write.taskKey), scope: scrub(write.scope) }
    const held = write.dedup ? this.#sameAs(says) : undefined
    return held ? { entry: held, isNew: false } : { entry: entryOf({ id: this.#highest + 1, ...says, enabled: write.enabled ?? true, createdAt: now, updatedAt: now, metadata: scrubMetadata(write.metadata), revision: 1 }), isNew: true }
  }

  #sameAs({ kind, content, taskKey, scope }: Pick<CuratedEntry, 'kind' | 'content' | 'taskKey' | 'scope'>, but?: number): CuratedEntry | undefined {
    return [...this.#entries.values()].find((e) => e.id !== but && e.kind === kind && e.content === content && e.taskKey === taskKey && e.scope === scope)
  }

  /** An entry only if there is something to write. */
  planUpdate(id: number, change: CuratedChange, expectedRevision: number | undefined, now: Date): { outcome: 'updated' | 'not-found' | 'stale' | 'refused'; entry?: CuratedEntry } {
    const held = this.#entries.get(id)
    if (!held) return { outcome: 'not-found' }
    if (expectedRevision !== undefined && expectedRevision !== held.revision) return { outcome: 'stale' }
    const says = { kind: scrub(change.kind) ?? held.kind, content: scrub(change.content) ?? held.content, taskKey: rescope(scrub(change.taskKey), held.taskKey), scope: rescope(scrub(change.scope), held.scope) }
    // entries that said the same from the start can still be changed
    const moves = says.kind !== held.kind || says.content !== held.content || says.taskKey !== held.taskKey || says.scope !== held.scope
    if (moves && this.#sameAs(says, id)) return { outcome: 'refused' }
    return { outcome: 'updated', entry: entryOf({ ...held, ...says, enabled: change.enabled ?? held.enabled, metadata: change.metadata ? scrubMetadata(change.metadata) : held.metadata, updatedAt: now, revision: held.revision + 1 }) }
  }

  apply(entry: CuratedEntry): void {
    this.#entries.set(entry.id, entry)
    this.reserve(entry.id)
  }

  remove(id: number): boolean { return this.#entries.delete(id) }

  list({ limit = Infinity, ...filter }: CuratedFilter = {}): CuratedEntry[] {
    return this.#matching(filter).sort(byKind).slice(0, Math.max(0, limit))
  }

  search(asked: string, { limit = Infinity, ...filter }: CuratedFilter = {}): CuratedEntry[] {
    if (isBlank(asked)) return []
    const query = trim(scrubQuery(asked)!)
    const terms = substringTerms(query)
    return this.#matching(filter).map((entry) => ({ entry, count: matchCount(entry.content, terms, query) })).filter(({ count }) => count > 0)
      .sort((a, b) => b.count - a.count || b.entry.createdAt.getTime() - a.entry.createdAt.getTime() || b.entry.id - a.entry.id)
      .slice(0, Math.max(0, limit)).map(({ entry }) => entry)
  }

  forComposition(task: string, inScopes: readonly string[], enabledOnly = true): CuratedEntry[] {
    const taskKey = scrub(task)
    const scopes = inScopes.map((scope) => scrub(scope))
    return [...this.#entries.values()].filter((e) => (!enabledOnly || e.enabled) && appliesTo(e, taskKey, scopes)).sort(byKind)
  }

  /** Exact, so an entry that holds everywhere isn't among those of one task. */
  #matching(filter: Omit<CuratedFilter, 'limit'>): CuratedEntry[] {
    const [kind, taskKey, scope, metadata] = [scrub(filter.kind), scrub(filter.taskKey), scrub(filter.scope), Object.entries(scrubMetadata(filter.metadata) ?? {})]
    return [...this.#entries.values()].filter((e) => (kind === undefined || e.kind === kind) && (taskKey === undefined || e.taskKey === taskKey) && (scope === undefined || e.scope === scope) && (!filter.enabledOnly || e.enabled)
      && metadata.every(([key, value]) => e.metadata !== undefined && Object.hasOwn(e.metadata, key) && e.metadata[key] === value))
  }
}

/** The task or scope after an update: `''` clears it. */

const byKind = (a: CuratedEntry, b: CuratedEntry): number => compareUtf8(a.kind, b.kind) || a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id

/** Whether an entry holds in a task and any of these scopes. No scopes stand for all of them. */
const appliesTo = ({ taskKey, scope }: CuratedEntry, task: string, scopes: readonly string[]): boolean =>
  (taskKey === undefined || taskKey === task) && (scopes.length === 0 || !scope || scopes.includes(scope))

type Loose = Omit<CuratedEntry, 'taskKey' | 'scope' | 'metadata'> & { taskKey?: string | undefined; scope?: string | undefined; metadata?: Metadata | undefined }
/** An entry without the fields it has nothing in, and with metadata and times that nobody else can alter. */
export const entryOf = ({ taskKey, scope, metadata, createdAt, updatedAt, ...entry }: Loose): CuratedEntry => ({
  ...entry, createdAt: new Date(createdAt), updatedAt: new Date(updatedAt), ...(taskKey !== undefined && { taskKey }), ...(scope !== undefined && { scope }), ...(metadata && Object.keys(metadata).length > 0 && { metadata: ownMetadata(metadata) }),
})

/** Rules and facts in this process. `now` defaults to the time of the system. */
export function memoryCurated(options: { now?: () => Date } = {}): AtOnce<CuratedStore> {
  onlyKnown('memoryCurated', options, ['now'])
  const { now = () => new Date() } = options
  const catalog = new CuratedCatalog()
  return {
    add(write) {
      const { entry, isNew } = catalog.planAdd(write, now())
      if (isNew) catalog.apply(entry)
      return entry.id
    },
    update(id, change, expectedRevision) {
      const { outcome, entry } = catalog.planUpdate(id, change, expectedRevision, now())
      if (entry) catalog.apply(entry)
      return outcome
    },
    remove: (id) => catalog.remove(id),
    get(id) {
      const entry = catalog.get(id)
      return entry && entryOf(entry)
    },
    list: (filter) => catalog.list(filter).map(entryOf),
    search: (query, filter) => catalog.search(query, filter).map(entryOf),
    forComposition: (taskKey, scopes, enabledOnly) => catalog.forComposition(taskKey, scopes, enabledOnly).map(entryOf),
    close() {},
  }
}
