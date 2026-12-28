// Dreams over originals that your application keeps wherever it likes. The journal holds what was approved, and the originals stay
// as they are.

import { randomUUID } from 'node:crypto'
import { CompositeMemory } from '../core/composite.ts'
import type { MemoryEngine } from '../core/engine.ts'
import { ArgumentError, InvalidDataError, UnsupportedError } from '../core/errors.ts'
import { coreOf, GraphMemory } from '../core/graph/engine.ts'
import { contentKey, vectorCollection } from '../core/keys.ts'
import type { Awaitable, Cancel } from '../core/models.ts'
import type { DreamAsk } from './records.ts'
import { onlyKnown } from '../core/options.ts'
import type { Grade } from '../core/records.ts'
import type { GraphLink, GraphNode, GraphStore } from '../core/store.ts'
import type { CuratedEntry, CuratedStore, LogEntry, VectorStore, WordStore } from '../core/stores.ts'
import { isBlank } from '../core/text/search-terms.ts'
import { plan } from './planner.ts'
import { displayText, keyOf, outputsOf, planOptions, type DreamChange, type DreamGeneration, type DreamOptions, type DreamRebuild, type DreamSource } from './records.ts'
import type { Model, Models } from './replies.ts'
import { DreamPlan, DreamSnapshot, insidesOf } from './snapshot.ts'
import { Fingerprints, stateFrom, stateText, type DreamScope, type DreamState } from './state.ts'

/** A message of a conversation. */
export interface DreamMessage {
  id: string
  /** Defaults to the conversation that was asked for. A message of another one is left out. */
  threadId?: string
  /** Place in the conversation. */
  seq: number
  /** Who or what it is from, such as `user` or `tool-result`. */
  kind: string
  payload: string
  /** Fields of your own, also as JSON. */
  metadata?: string | Readonly<Record<string, unknown>>
  createdAt: Date
}

/** Which entries are originals beyond what the journal knows itself, and how they can be dealt with. Return false to leave one out. */
export interface DreamSourcePolicy {
  /** Grade of a note. Without one it is authoritative, so that it is never merged or folded away. */
  grade?(note: CuratedEntry): Grade | undefined
  isOriginalNote?(note: CuratedEntry): boolean
  isOriginalEvent?(message: DreamMessage): boolean
  isOriginalNode?(node: GraphNode): boolean
  isOriginalLogEntry?(entry: LogEntry): boolean
  /** Delete one original for good after a fold, with all that is made of it. Has to do nothing for one that is gone. Needed for messages and texts of the log. */
  removeOriginal?(source: DreamSource, cancel?: Cancel): Awaitable<void>
  /** Keys of what your application relates to a source. The model is told of it, and nothing goes by it. */
  related?(source: DreamSource): Iterable<string>
  /**
   * A short text of a long original, for the model that proposes. Nothing for one that is to be read whole, or shortened by
   * `jobs.shorten`. Checks, reviews, folds and evidence go by the original.
   */
  headline?(source: DreamSource): string | undefined
  /**
   * Keep what `jobs.shorten` picked from an original, to return it as its `headline` later. The journal itself remembers it only as
   * long as it is open. It comes whether or not the dream is applied.
   */
  keepHeadline?(source: DreamSource, headline: string): Awaitable<void>
}

export interface DreamJournalOptions {
  /**
   * Once an original is changed or removed, put away only the dreams that cite it and read the others they cited again. Defaults to
   * false, where the whole generation is stale.
   */
  selectiveInvalidation?: boolean
  /** Keeps the journals, each in a disabled entry of kind `dream.journal`, and the notes to dream over. */
  notes: CuratedStore
  ask?: DreamAsk
  clients?: Readonly<Record<string, DreamAsk>>
  /** The engine with the entries to read, or a composite that has it as a member. */
  engine?: MemoryEngine
  /** The store of that engine. Defaults to the one of a `graphMemory`. */
  graph?: GraphStore
  /** The texts to read with `includeLog`. */
  log?: WordStore
  /** The messages of a conversation in their order, to read with `threadId`. */
  conversations?(threadId: string, cancel?: Cancel): Awaitable<readonly DreamMessage[]>
  policy?: DreamSourcePolicy
  /** The vectors of that engine, for a fold to delete. */
  vectors?: VectorStore
  /** Defaults to the time of the system. */
  now?: () => Date
}
const optionNames = ['notes', 'ask', 'clients', 'engine', 'graph', 'log', 'conversations', 'policy', 'vectors', 'now', 'selectiveInvalidation'] as const satisfies (keyof DreamJournalOptions)[]
const policyNames = ['grade', 'isOriginalNote', 'isOriginalEvent', 'isOriginalNode', 'isOriginalLogEntry', 'removeOriginal', 'related', 'headline', 'keepHeadline'] as const satisfies (keyof DreamSourcePolicy)[]

/** Most rules in the context. */
const mostInContext = 3
const journalKind = 'dream.journal'

// ——— what is an original ———

const isSummary = (kind: string): boolean => /^(?:.*\.)?summary$/is.test(kind)
/** Whether a field says that something was made of others. */
const saysDerived = (name: string, value: string): boolean => {
  const field = name.toLowerCase()
  return field.startsWith('dream.') || (field === 'cache' && value.trim().toLowerCase() === 'true') || (field === 'kind' && isSummary(value))
}
const isDerived = (metadata: Readonly<Record<string, unknown>> = {}): boolean => Object.entries(metadata).some(([name, value]) => saysDerived(name, String(value)))

/** An early export marked a copy of an original by the keys of its sources alone. */
function isCopy(metadata: Readonly<Record<string, string>> = {}): boolean {
  if (!Object.hasOwn(metadata, 'sources')) return false
  try {
    const keys: unknown = JSON.parse(metadata.sources!)
    return Array.isArray(keys) && keys.length > 0 && keys.every((key) => typeof key === 'string' && /^(?:event|note|graph|log)\//.test(key))
  } catch {
    return false
  }
}

function isOriginalMessage(message: DreamMessage, { isOriginalEvent }: DreamSourcePolicy): boolean {
  if (isSummary(message.kind) || isOriginalEvent?.(message) === false) return false
  try {
    const metadata: unknown = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata
    return typeof metadata !== 'object' || metadata === null || Array.isArray(metadata) || !isDerived(metadata as Record<string, unknown>)
  } catch {
    // what can't be read could say that it is none
    return false
  }
}

/** The proposals under way for a journal. */
interface Underway {
  stop: AbortController
  count: number
  isClearing: boolean
  drained: PromiseWithResolvers<void>
}

export type DreamJournal = ReturnType<typeof dreamJournal>

/**
 * Keep dreams over notes, a conversation, a graph and a log beside them. Nothing dreams by itself: call `dream`, look through what
 * it proposes, and `apply` it. Don't change originals while something is applied. The state of a journal is the one the .NET
 * library keeps, so both can go on with it.
 */
export function dreamJournal(options: DreamJournalOptions) {
  onlyKnown('dreamJournal', options, optionNames)
  const { selectiveInvalidation = false } = options
  if (typeof selectiveInvalidation !== 'boolean') throw new ArgumentError('selectiveInvalidation must be a boolean.')
  const { notes, ask, clients = {}, engine, graph, log, conversations, policy = {}, vectors, now = () => new Date() } = options
  onlyKnown('policy', policy, policyNames)
  const underway = new Map<number, Underway>()
  /** What was picked from long originals, by their text, so that an edit needs another one. */
  const headlines = new Map<string, string>()
  const headlineOf = (source: DreamSource): string | undefined => policy.headline?.(source) ?? headlines.get(contentKey(source.text))
  async function keepHeadline(source: DreamSource, headline: string): Promise<void> {
    headlines.set(contentKey(source.text), headline)
    await policy.keepHeadline?.(source, headline)
  }

  function underwayOf(book: number): Underway {
    const held = underway.get(book) ?? { stop: new AbortController(), count: 0, isClearing: false, drained: Promise.withResolvers<void>() }
    underway.set(book, held)
    return held
  }

  // ——— reading ———

  /** The engine of this name with its store, to read and to delete from. */
  function memberOf(name: string, among = engine): { member: MemoryEngine; store: GraphStore | undefined } | undefined {
    if (!among) return undefined
    if (among.name === name) return { member: among, store: graph ?? (among instanceof GraphMemory ? coreOf(among).store : undefined) }
    if (!(among instanceof CompositeMemory)) return undefined
    for (const one of among.members) {
      const found = memberOf(name, one)
      if (found) return found
    }
    return undefined
  }

  async function graphSources({ taskKey, scope }: DreamScope, name: string, cancel?: Cancel): Promise<{ sources: DreamSource[]; links: GraphLink[] }> {
    const { member, store } = memberOf(name) ?? {}
    if (!member?.viewOf) throw new UnsupportedError('Select a graph member with export and a read-only view.')
    const view = member.viewOf(taskKey)
    if (!view.engines.includes(name)) throw new UnsupportedError(`Select a graph member of '${name}' such as '${view.engines[0] ?? ''}'.`)
    if (!store?.exportTask) throw new UnsupportedError('Select a graph member with export and a read-only view.')
    const { nodes, links } = await store.exportTask(name, taskKey, scope, cancel), sources: DreamSource[] = []
    for (const node of nodes) {
      cancel?.signal?.throwIfAborted()
      if (node.engine !== name || node.scope !== scope || node.taskKey !== taskKey || isDerived(node.metadata) || isCopy(node.metadata) || policy.isOriginalNode?.(node) === false) continue
      const id = String(node.id), { items: [read] } = await view.expand({ engine: name, id }, { hops: 0 }, cancel)
      if (read?.item.reference.id !== id || read.item.content !== node.content || read.item.revision !== (node.revision === undefined ? undefined : String(node.revision))) throw new Error('A source changed while the graph was read.')
      if (read.standing === 'current') sources.push({ key: `graph/${id}`, kind: 'graph', text: node.content, createdAt: node.createdAt, ...(node.revision !== undefined && { revision: node.revision }), grade: node.grade })
    }
    return { sources, links }
  }

  async function sourcesOf(selection: DreamScope, cancel?: Cancel): Promise<{ sources: DreamSource[]; links: GraphLink[] }> {
    const { taskKey, scope, threadId, graphEngine, includeLog } = selection, sources: DreamSource[] = []
    let links: GraphLink[] = []
    if (threadId !== undefined) {
      if (!conversations) throw new UnsupportedError('This journal reads a conversation, and there is no `conversations` to ask for it.')
      for (const message of await conversations(threadId, cancel)) {
        const { id, kind, payload, createdAt, seq } = message
        if ((message.threadId ?? threadId) === threadId && !isBlank(payload) && isOriginalMessage(message, policy)) sources.push({ key: `event/${id}`, kind, text: payload, createdAt, grade: 'associative', sequence: seq })
      }
    }
    if (includeLog) {
      if (!log) throw new UnsupportedError('This journal reads a log, and there is no `log`.')
      for (const entry of [...await log.recall(taskKey, scope, undefined, Infinity, cancel)].sort((a, b) => a.id - b.id)) {
        if (entry.taskKey === taskKey && entry.scope === scope && !isBlank(entry.content) && policy.isOriginalLogEntry?.(entry) !== false) sources.push({ key: `log/${entry.id}`, kind: 'log', text: entry.content, createdAt: entry.createdAt, grade: 'associative' })
      }
    }
    if (graphEngine !== undefined) {
      const read = await graphSources(selection, graphEngine, cancel)
      sources.push(...read.sources)
      links = read.links
    }
    cancel?.signal?.throwIfAborted()
    for (const note of [...await notes.list({ enabledOnly: true, taskKey, scope }, cancel)].sort((a, b) => a.id - b.id)) {
      const { id, kind, content, createdAt, revision } = note
      if (kind === journalKind || !note.enabled || note.taskKey !== taskKey || note.scope !== scope || isBlank(content) || isSummary(kind) || isDerived(note.metadata) || policy.isOriginalNote?.(note) === false) continue
      sources.push({ key: `note/${id}`, kind, text: content, createdAt, revision, grade: policy.grade?.(note) ?? 'authoritative' })
    }
    return { sources, links }
  }

  async function load(book: number, cancel?: Cancel): Promise<DreamState> {
    cancel?.signal?.throwIfAborted()
    const row = await notes.get(book, cancel)
    cancel?.signal?.throwIfAborted()
    if (row?.kind !== journalKind || row.enabled) throw new InvalidDataError('Missing or externally edited dream journal.')
    const state = stateFrom(row.content), { taskKey, scope } = state.selection
    if (taskKey !== row.taskKey || scope !== row.scope || state.revision !== row.revision) throw new InvalidDataError('Missing or externally edited dream journal.')
    return state
  }

  async function read(book: number, cancel?: Cancel): Promise<DreamSnapshot> {
    cancel?.signal?.throwIfAborted()
    const state = await load(book, cancel)
    if (state.pending) throw new Error(`Resume deletion of generation ${state.history.at(-1)?.id} first.`)
    return new DreamSnapshot({ book, state, now, selectiveInvalidation, ...await sourcesOf(state.selection, cancel) })
  }

  /** Write the next state, unless somebody else has written since this one was read. */
  async function select(book: number, { pending: _, ...state }: DreamState, history: readonly DreamGeneration[], cancel?: Cancel, pending?: DreamState['pending']): Promise<boolean> {
    const head = history.at(-1), next: DreamState = { ...state, revision: state.revision + 1, history, ...(pending && { pending }) }
    cancel?.signal?.throwIfAborted()
    return await notes.update(book, { content: stateText(next), metadata: head ? { 'dream.id': head.id } : {} }, state.revision, cancel) === 'updated'
  }

  // ——— publishing ———

  async function publish({ before, after }: DreamPlan, cancel?: Cancel): Promise<boolean> {
    const current = await read(before.book, cancel), { state, sources } = insidesOf(current)
    if (state.journal !== insidesOf(before).state.journal || current.revision !== before.revision || current.stale) return false
    const fingerprints = insidesOf(current).fingerprints.all()
    if (fingerprints.size !== Object.keys(after.inputs).length || !Object.entries(after.inputs).every(([key, hash]) => fingerprints.get(key) === hash)) return false
    const generation = carriedForward(current, after)
    if (outputsOf(generation).filter(({ accepted }) => accepted).length > mostInContext) throw new ArgumentError(`Accept at most ${mostInContext} short rules.`)
    if (!generation.deleteOriginals) return select(current.book, state, [...state.history, generation], cancel)

    const keys = new Set(generation.changes.flatMap(({ evidence }) => evidence.map(({ key }) => key))), pending = Object.fromEntries([...fingerprints].filter(([key]) => keys.has(key)))
    if (sources.some(({ key, grade }) => Object.hasOwn(pending, key) && grade === 'authoritative')) throw new Error('A fold cannot remove an authoritative source.')
    if (!policy.removeOriginal && Object.keys(pending).some((key) => !key.startsWith('note/') && !key.startsWith('graph/'))) throw new UnsupportedError('Give the policy a `removeOriginal` for messages and entries of the log.')
    const compacted: DreamGeneration = {
      ...generation, inputs: Object.fromEntries(Object.entries(generation.inputs).filter(([key]) => !keys.has(key))), changes: generation.changes.map((change) => ({ ...change, evidence: change.evidence.map((e) => ({ ...e, quote: '' })) })),
    }
    // what takes their place and what is to go are written down before the first is deleted
    return await select(current.book, state, [compacted], cancel, pending) && resumeDeletion(current.book, generation.id, cancel)
  }

  /**
   * Finish a fold that was interrupted, with the same policy. Returns false if none was. An original that changed meanwhile is never
   * deleted: then this throws.
   */
  async function resumeDeletion(book: number, generation: string, cancel?: Cancel): Promise<boolean> {
    const state = await load(book, cancel), { pending, history, selection } = state
    if (!pending || history.at(-1)?.id !== generation) return false
    const { sources } = await sourcesOf(selection, cancel), fingerprints = new Fingerprints(sources, state), isGoing = ({ key }: DreamSource) => Object.hasOwn(pending, key), going = sources.filter(isGoing)
    if (going.some(({ key, grade }) => fingerprints.of(key) !== pending[key] || grade === 'authoritative')) throw new Error('A folded source changed.')
    for (const source of going) {
      cancel?.signal?.throwIfAborted()
      const [place, id] = [source.key.slice(0, source.key.indexOf('/')), source.key.slice(source.key.indexOf('/') + 1)], store = selection.graphEngine === undefined ? undefined : memberOf(selection.graphEngine)?.store
      if (policy.removeOriginal) await policy.removeOriginal(source, cancel)
      else if (place === 'note') await notes.remove(Number(id), cancel)
      else if (place === 'graph' && store) {
        // the vector first: as long as the entry is there, another try can still find what it belongs to
        await vectors?.delete(vectorCollection(selection.graphEngine!, selection.taskKey, selection.scope), id, cancel)
        await store.delete(selection.graphEngine!, [Number(id)], cancel)
      } else throw new UnsupportedError('Give the policy the `removeOriginal` again that it had.')
    }
    if ((await sourcesOf(selection, cancel)).sources.some(isGoing)) throw new Error('A folded source remains.')
    return select(book, state, history, cancel)
  }

  return {
    /** Start a journal and return its ID in `notes`. Keep it: a journal isn't found by its scope. */
    async create(selection: DreamScope, cancel?: Cancel): Promise<number> {
      cancel?.signal?.throwIfAborted()
      onlyKnown('create', selection, ['taskKey', 'scope', 'threadId', 'graphEngine', 'includeLog'] satisfies (keyof DreamScope)[])
      const { taskKey, scope } = selection
      if (isBlank(taskKey) || isBlank(scope)) throw new ArgumentError('A journal needs a taskKey and a scope that aren\'t blank.')
      return notes.add({ kind: journalKind, content: stateText({ journal: randomUUID(), selection, revision: 1, history: [] }), enabled: false, taskKey, scope }, cancel)
    },

    /** Read the originals and what holds of the dreams over them. */
    read,

    /**
     * Prepare a dream to be looked through. **Without `options` no model is asked** and only identical texts are merged. Pass `{}` for
     * the defaults. An error or an unusable reply of the model is noted in `after.calls`, and what was read for it stays unread.
     */
    async dream(book: number, options?: DreamOptions, cancel?: Cancel): Promise<DreamPlan> {
      const resolved = options && planOptions(options), client = options?.client
      const modelOf = (name = client): Model => ({ client: name, ask: name === undefined ? ask : Object.hasOwn(clients, name) ? clients[name] : undefined })
      const { shorten, connect, check, review } = resolved?.jobs ?? {}, models: Models = { shorten: modelOf(shorten), connect: modelOf(connect), check: modelOf(check), review: modelOf(review || undefined) }
      const under = underwayOf(book)
      if (under.isClearing) throw new Error('This journal is being cleared.')
      under.count++
      try {
        const own: Cancel = { signal: cancel?.signal ? AbortSignal.any([cancel.signal, under.stop.signal]) : under.stop.signal }, before = await read(book, own)
        if (before.stale) throw new Error('Undo or clear the stale generation before dreaming again.')
        const { state: { selection }, fingerprints, unread, links, sources } = insidesOf(before), { graphEngine: name } = selection, store = name === undefined ? undefined : memberOf(name)?.store
        const { generation, rejected } = await plan({
          sources, fingerprints: fingerprints.all(), links: links.map(({ from, to, kind }) => ({ from: `graph/${from}`, to: `graph/${to}`, kind })), ...(before.active && { active: before.active }), unread: unread(),
          corrected: before.intuitions.filter(({ correctedAt }) => correctedAt).flatMap(({ claim }) => [claim.text, displayText(claim)]), ...(policy.related && { related: (source) => policy.related!(source) }), ...((policy.headline || resolved?.jobs.shorten !== undefined) && { headline: headlineOf, keepHeadline }),
          // by the index of words alone, for anything else could ask an embedder
          ...(store && { matching: async (text, limit) => (await store.seed(name!, selection.taskKey, selection.scope, text, limit, own)).filter(({ matched }) => matched === true).map(({ id }) => `graph/${id}`) }),
        }, models, resolved, { now, cancel: own })
        return new DreamPlan(before, generation, resolved?.explainRejections ? rejected : undefined)
      } finally {
        if (--under.count === 0) {
          under.drained.resolve()
          if (!under.isClearing) underway.delete(book)
        }
      }
    },

    /**
     * Approve a plan, or what you selected of it. Returns false if it has no changes, was applied before, or if the journal or an
     * original changed since. With `deleteOriginals` the summarized originals are deleted here.
     */
    async apply(dream: DreamPlan, cancel?: Cancel): Promise<boolean> {
      cancel?.signal?.throwIfAborted()
      return dream.after.changes.length > 0 && publish(dream, cancel)
    },

    /**
     * Note what a dream has read and approve nothing of it, so that the next one reads on. `undo` takes that back too. Returns false
     * for a dream without a model, for a fold, and where `apply` would.
     */
    async keepProgress(dream: DreamPlan, cancel?: Cancel): Promise<boolean> {
      cancel?.signal?.throwIfAborted()
      return dream.after.calls.length > 0 && !dream.after.deleteOriginals && publish(dream.select([]), cancel)
    },

    /** Choose anew which approved rules are in the context, at most three, by their keys. `[]` clears it. */
    async setContext(book: number, revision: number, keys: Iterable<string>, cancel?: Cancel): Promise<boolean> {
      const current = await read(book, cancel), { active } = current, keep = new Set(keys)
      if (current.revision !== revision || !active) return false
      const { state } = insidesOf(current), choose = (change: DreamChange): DreamChange => ({ ...change, accepted: keep.has(keyOf(change)) })
      // a folded dream that came back is stored with the next generation, and can be chosen from then on
      const original = state.history.at(-1)!, stored = new Set(outputsOf(original).map(keyOf))
      const rules = new Set(outputsOf(active).filter(({ promote }) => promote).map(keyOf).filter((key) => stored.has(key)))
      if (keep.size > mostInContext || ![...keep].every((key) => rules.has(key))) throw new ArgumentError(`Select up to ${mostInContext} proposed rules.`)
      return select(book, state, [...state.history.slice(0, -1), { ...original, changes: original.changes.map(choose), retained: original.retained.map(choose) }], cancel)
    },

    resumeDeletion,

    /** Take back the latest generation, by its ID and the revision you read. A stale one goes with all before it that no longer hold. A fold can't be undone. */
    async undo(book: number, generation: string, revision: number, cancel?: Cancel): Promise<boolean> {
      const current = await read(book, cancel), { history, stale, active, headId } = current
      if (current.revision !== revision || headId !== generation || history.length === 0 || active?.deleteOriginals) return false
      const { state } = insidesOf(current)
      return select(book, state, selectiveInvalidation ? state.history.slice(0, -1) : stale ? history : history.slice(0, -1), cancel)
    },

    /** Stop what is being dreamt here for this journal, wait for it, and erase the history. Other processes have to stop theirs first. */
    async clear(book: number, revision: number, cancel?: Cancel): Promise<boolean> {
      const state = await load(book, cancel)
      if (state.revision !== revision || state.pending) return false
      const under = underwayOf(book)
      if (under.isClearing) return false
      under.isClearing = true
      try {
        under.stop.abort()
        if (under.count > 0) await under.drained.promise
        return await select(book, state, [], cancel)
      } finally {
        underway.delete(book)
      }
    },
  }
}

/** What the generation before told and this one leaves standing, with what has to be made anew. */
function carriedForward({ active }: DreamSnapshot, next: DreamGeneration): DreamGeneration {
  if (!active) return next
  const keysOf = ({ evidence }: DreamChange) => new Set(evidence.map(({ key }) => key)), replaced = new Map(next.changes.filter((change) => change.revises !== undefined).map((change) => [change.revises!, keysOf(change)]))
  const rebuilds: DreamRebuild[] = active.rebuilds.filter(({ key }) => !next.changes.some((change) => change.rebuilds === key)), folded = next.deleteOriginals ? new Set(next.changes.flatMap((change) => [...keysOf(change)])) : new Set<string>()
  const again = new Set(outputsOf(next).map(keyOf)), retained: DreamChange[] = []
  for (const change of outputsOf(active)) {
    const key = keyOf(change), keys = keysOf(change)
    if (replaced.has(key)) continue
    if (change.parents.some((parent) => replaced.has(parent))) {
      for (const parent of change.parents) for (const more of replaced.get(parent) ?? []) keys.add(more)
      replaced.set(key, keys)
      rebuilds.push({ key, sources: [...keys] })
    } else if ([...keys].some((source) => folded.has(source)) || again.has(key)) replaced.set(key, new Set())
    else retained.push({ ...change, origin: change.origin ?? active.id, originDate: change.originDate ?? active.proposedAt })
  }
  return { ...next, retained, rebuilds: rebuilds.filter(({ sources }) => !sources.some((source) => folded.has(source))) }
}
