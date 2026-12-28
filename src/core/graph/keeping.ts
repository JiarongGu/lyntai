import { isBlank } from '../text/search-terms.ts'
// What is done to a whole task: deleting, counting, embedding and linking anew, and carrying it elsewhere.

import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../errors.ts'
import { minimumStability } from '../finite.ts'
import type { Pruning } from '../engine.ts'
import type { Cancel } from '../models.ts'
import { orderKinds, type VectorMatch } from '../policies/contracts.ts'
import { graphLines, hasConfirmation, isTimed, readGraphLines, readPortable } from '../portable.ts'
import type { ExportResult, GraphCounts, ImportResult, MemoryWrite, ReindexResult } from '../records.ts'
import type { GraphEdgeWrite, GraphLink, GraphNode, GraphStore, GraphSupersession } from '../store.ts'
import { everything, present, statesEnd, type GraphCore } from './core.ts'
import { edgeOf, holdsNoOccurrence, readerOf, retractIfRemoved } from './writing.ts'

const all = async ({ name, store }: GraphCore, taskKey: string, scope: string | undefined): Promise<GraphNode[]> => store.seed(name, taskKey, scope, undefined, everything)
const byId = (nodes: readonly GraphNode[]): GraphNode[] => [...nodes].sort((a, b) => a.id - b.id)

function* chunks<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let at = 0; at < items.length; at += size) yield items.slice(at, at + size)
}

// ——— deleting ———

/** Longest age to prune past, in milliseconds: before that no entry was written. */
const oldest = 100_000 * 86_400_000

/** What whoever stands on the engine can add: what stays whatever its age, and to be told what was deleted. */
export interface PruneExtra {
  keeps(node: GraphNode): boolean
  removed(nodes: readonly GraphNode[]): void
}

export function prune(core: GraphCore, taskKey: string, { scope, minRetrievability, olderThan }: Pruning = {}, cancel?: Cancel, extra?: PruneExtra): Promise<number> {
  cancel?.signal?.throwIfAborted()
  return core.removals.hold(async () => {
    const { name, store, vectors, ages } = core, floor = minRetrievability ?? core.options.minRetrievability
    if (!(floor >= 0 && floor <= 1)) throw new ArgumentRangeError(`A retrievability floor lies between 0 (never prune on retrievability) and 1; got ${floor}.`)
    if (olderThan !== undefined && !(olderThan >= 0)) throw new ArgumentRangeError(`An age to prune past cannot be negative; got ${olderThan}.`)
    const past = olderThan === undefined ? undefined : Math.min(olderThan, oldest)
    if (!ages.anyDerivable && !extra) return pruneInStore(core, taskKey, scope, floor, past, cancel)
    const before = past === undefined ? undefined : new Date(core.now().getTime() - past), doomed: GraphNode[] = []
    // the same rule as a store's, where only the position is known
    const cutoff = core.forgetting.candidateCutoff(floor), unset = core.forgetting.initialStability, isPast = ({ age, stability }: GraphNode) => age / (stability > 0 ? Math.max(stability, minimumStability) : unset) > cutoff
    const isFaded = (node: GraphNode) => floor > 0 && (ages.anyDerivable ? core.retrievability(node) < floor : isPast(node))
    const isDue = (node: GraphNode) => node.grade !== 'authoritative' && !statesEnd(node) && (isFaded(node) || (before !== undefined && node.createdAt < before)) && !extra?.keeps(node)
    try {
      for (const candidate of (await all(core, taskKey, scope)).filter(isDue)) {
        // it may have been used since the list was read, and what is deleted doesn't come back
        const now = await store.get(name, candidate.id)
        if (now?.taskKey !== taskKey || !isDue(now)) continue
        const deleted = store.deleteIfUnchanged ? (await store.deleteIfUnchanged(name, [now])).length : await store.delete(name, [now.id])
        if (deleted > 0) doomed.push(now)
      }
    } finally {
      extra?.removed(doomed)
      if (doomed.length > 0 && vectors.isWired) await vectors.remove(doomed, await core.cleanup.seed(name, taskKey, scope, undefined, everything))
    }
    cancel?.signal?.throwIfAborted()
    return doomed.length
  }, cancel)
}

/** Where only the store knows an entry's age, it is the one to say which are past it. */
async function pruneInStore(core: GraphCore, taskKey: string, scope: string | undefined, floor: number, olderThan: number | undefined, cancel?: Cancel): Promise<number> {
  const { name, store, vectors, forgetting } = core, cutoff = floor > 0 ? forgetting.candidateCutoff(floor) : undefined
  const work = async () => store.prune(name, taskKey, scope, cutoff, olderThan, forgetting.initialStability)
  if (!vectors.isWired) return work()
  const before = await all(core, taskKey, scope), count = await work()
  if (count === 0) return 0
  const surviving = await core.cleanup.seed(name, taskKey, scope, undefined, everything), ids = new Set(surviving.map((node) => node.id))
  await vectors.remove(before.filter((node) => !ids.has(node.id)), surviving)
  cancel?.signal?.throwIfAborted()
  return count
}

export function forget(core: GraphCore, taskKey: string, scope: string | undefined, cancel?: Cancel): Promise<void> {
  return core.removals.hold(async () => {
    const { name, store, vectors } = core, scopes = new Set<string>(), readScopes = async () => {
      for (const node of await all(core, taskKey, undefined)) scopes.add(node.scope)
      return scopes
    }
    await vectors.forget(taskKey, scope, readScopes, cancel)
    if (scope === undefined && vectors.isWired) await readScopes()
    await store.forget(name, taskKey, scope)
    // Finish the second sweep even if cancellation arrived during the deletion.
    await vectors.forget(taskKey, scope, async () => scopes)
    cancel?.signal?.throwIfAborted()
  }, cancel)
}

export async function count(core: GraphCore, taskKey: string, { scope, minRetrievability }: { scope?: string; minRetrievability?: number } = {}): Promise<GraphCounts | undefined> {
  const { name, store, options } = core, counts = await store.count?.(name, taskKey, scope), floor = minRetrievability ?? options.minRetrievability
  if (!counts) return undefined
  if (!(floor > 0)) return { ...counts, buried: 0 }
  return { ...counts, buried: (await all(core, taskKey, scope)).filter((node) => node.grade !== 'authoritative' && !statesEnd(node) && core.retrievability(node) < floor).length }
}

// ——— embedding anew ———

export async function reindex(core: GraphCore, taskKey: string, scope: string | undefined, cancel?: Cancel): Promise<ReindexResult> {
  const { name, vectors, options } = core
  if (!vectors.isWired) throw new Error(`Memory engine '${name}' has no vector index to re-embed into; give it \`vectors\`.`)
  if (!vectors.enriches) throw new Error(`Memory engine '${name}' has nothing to embed with; give it an \`embedder\`.`)
  let nodes = await all(core, taskKey, scope)
  const resumeAfter = new Map<string, number>()
  await vectors.beginMove(nodes, resumeAfter)
  if (resumeAfter.size > 0) {
    // what was written before a collection was marked is still in the old model
    nodes = await all(core, taskKey, scope)
    await vectors.beginMove(nodes, resumeAfter)
  }
  const isMoved = (node: GraphNode) => node.id <= (resumeAfter.get(vectors.collectionOf(node)) ?? -Infinity), pending = byId(nodes).filter((node) => !isMoved(node))
  /** Collections of which some entries keep their old vectors, so that the next run comes back to them. */
  const held = new Set<string>()
  let indexed = 0, failed = 0
  for (const batch of chunks(pending, options.reindexBatchSize)) {
    cancel?.signal?.throwIfAborted()
    const collections = [...new Set(batch.map((node) => vectors.collectionOf(node)))]
    let made: Float32Array[]
    try {
      made = await vectors.embed(batch.map((node) => node.content), cancel, false)
    } catch (error) {
      core.goOn(`re-embedding a batch of ${batch.length} failed; they keep their old vectors`, error, cancel)
      failed += batch.length
      for (const collection of collections) held.add(collection)
      continue
    }
    indexed += await indexBatch(core, batch, made, cancel)
    for (const collection of collections) if (resumeAfter.has(collection) && !held.has(collection)) await vectors.movedThrough(collection, batch.at(-1)!.id)
  }
  for (const collection of resumeAfter.keys()) if (!held.has(collection)) await vectors.claimSpace(collection)
  return { indexed, failed, skipped: [], resumed: nodes.length - pending.length }
}

/** Keeps the vectors of those that are still there, and says how many that is. */
const indexBatch = (core: GraphCore, batch: readonly GraphNode[], made: readonly Float32Array[], cancel?: Cancel): Promise<number> =>
  core.removals.hold(async () => {
    let done = 0
    for (const [i, node] of batch.entries()) {
      if (!await core.store.get(core.name, node.id)) continue
      await core.vectors.upsert(node, made[i]!, cancel)
      if (!await retractIfRemoved(core, node.id, node.taskKey, node.scope, cancel)) done++
    }
    return done
  }, cancel)

// ——— linking anew ———

/** `isLinked` says which entries take part, all of them if it is left out. */
export async function relink(core: GraphCore, taskKey: string, { scope, kinds }: { scope?: string; kinds?: readonly string[] } = {}, cancel?: Cancel, isLinked: (node: GraphNode) => boolean = () => true): Promise<number> {
  cancel?.signal?.throwIfAborted()
  const { name, store, vectors, linking, options } = core, owned = new Set(linking.flatMap((policy) => policy.kinds)), relinked = new Set(kinds ?? owned)
  for (const kind of relinked) if (!owned.has(kind)) throw new ArgumentError(`No linking policy of memory engine '${name}' writes edges of kind '${kind}', so re-linking it would remove edges nothing writes again. An app's own links and a write's declared ones are never re-linked.`)
  if (relinked.size === 0) return 0
  if (scope !== undefined && orderKinds.some((kind) => relinked.has(kind))) throw new ArgumentError(`Memory engine '${name}' re-links the write-order kinds (${orderKinds.join(', ')}) for the whole task only, since their pairs can cross scopes. Leave the scope out, or name only kinds that stay within one.`)
  const isCompared = vectors.isWired && options.similarityK > 0
  if (isCompared && relinked.has('resembles') && !vectors.isReadable) throw new UnsupportedError(`Memory engine '${name}' cannot re-link 'resembles': its vector store has no \`get\`, so a stored vector cannot be read back to find its neighbours. Nothing was removed.`)

  // all that is needed is read before anything is removed
  const nodes = (await all(core, taskKey, scope)).filter(isLinked), subjectsOf = new Map<number, string[]>(), nearestOf = new Map<number, VectorMatch[]>()
  for (const subject of await store.knownSubjects(name, taskKey, scope, everything)) {
    for (const id of await store.nodesBySubject(name, taskKey, scope, subject, everything)) subjectsOf.set(id, [...subjectsOf.get(id) ?? [], subject])
  }
  if (isCompared && vectors.isReadable) for (const node of nodes) nearestOf.set(node.id, (await vectors.neighboursOfStored(node, options.similarityK, cancel)).filter((match) => match.id !== String(node.id)))
  await store.removeEdges(name, taskKey, scope, [...relinked])
  const policies = linking.filter((policy) => policy.kinds.some((kind) => relinked.has(kind)))
  let written = 0
  for (const { id, headline, content, metadata, occurrence, ...node } of byId(nodes)) {
    cancel?.signal?.throwIfAborted()
    const write: MemoryWrite = present({ taskKey: node.taskKey, scope: node.scope, content, headline, metadata, occurrence }), edges: GraphEdgeWrite[] = []
    const context = { engine: name, id, write, nearest: nearestOf.get(id) ?? [], subjects: subjectsOf.get(id) ?? [], reader: readerOf(core, write, cancel) }
    for (const policy of policies) {
      for (const link of await policy.links(context, cancel)) if (link.to !== id && relinked.has(link.kind) && policy.kinds.includes(link.kind)) edges.push(edgeOf(id, link))
    }
    if (edges.length > 0) await store.linkMany(name, edges)
    written += edges.length
  }
  return written
}

// ——— carrying ———

type PortableStore = GraphStore & Required<Pick<GraphStore, 'exportTask' | 'importNodes' | 'importLinks'>>
export const carries = ({ exportTask, importNodes, importLinks }: GraphStore): boolean => Boolean(exportTask && importNodes && importLinks)

function portableIn({ name, store }: GraphCore): PortableStore {
  if (!carries(store)) throw new UnsupportedError(`Memory engine '${name}' cannot carry its memory: its store has no \`exportTask\`, \`importNodes\` and \`importLinks\`, so an entry would travel without its decay state.`)
  return store as PortableStore
}

const checkTask = (taskKey: string): void => { if (isBlank(taskKey)) throw new ArgumentError('taskKey is blank') }

export async function exportTo(core: GraphCore, taskKey: string, scope: string | undefined, write: (line: string) => void | Promise<void>, cancel?: Cancel): Promise<ExportResult> {
  checkTask(taskKey)
  const kept = await portableIn(core).exportTask(core.name, taskKey, scope)
  for (const line of graphLines(core.name, kept)) {
    cancel?.signal?.throwIfAborted()
    await write(line)
  }
  return { exported: kept.nodes.length, links: kept.links.length, skipped: [] }
}

/** Every line is checked before the first entry is written. */
export async function importFrom(core: GraphCore, taskKey: string, scope: string | undefined, lines: Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<ImportResult> {
  checkTask(taskKey)
  if (scope !== undefined && isBlank(scope)) throw new ArgumentError('scope is blank')
  const { name } = core, store = portableIn(core), { nodes, links } = readGraphLines(await readPortable(lines, cancel), name, scope)
  if (!store.supersede && nodes.some(isTimed)) throw new UnsupportedError(`Memory engine '${name}' cannot import valid time: its store has no \`supersede\`, so the file's entries would arrive without it. Nothing was imported.`)
  if (!store.confirm && nodes.some(hasConfirmation)) throw new UnsupportedError(`Memory engine '${name}' cannot import re-checks: its store has no \`confirm\`, so the file's entries would arrive without them. Nothing was imported.`)
  if (!store.find && nodes.some(({ node }) => node.occurrence !== undefined)) throw holdsNoOccurrence(core, 'the file\'s entries in the same words would arrive as one. Nothing was imported')
  const results = await store.importNodes(name, taskKey, nodes.map(({ node }) => node)), here = new Map(nodes.map(({ id }, i) => [id, results[i]!.id]))
  if (store.supersede) {
    const named: GraphSupersession[] = []
    for (const [i, { node, supersededBy }] of nodes.entries()) {
      const by = supersededBy === undefined ? undefined : here.get(supersededBy), { id, inserted } = results[i]!
      if (by === undefined) continue
      if (inserted) { named.push({ superseded: id, by, at: node.supersededAt! }); continue }
      // it was there already: of an earlier import, before what took its place had come
      const held = await store.get(name, id)
      if (held && held.supersededBy === undefined && held.supersededAt?.getTime() === node.supersededAt!.getTime()) named.push({ superseded: held.id, by, at: held.supersededAt })
    }
    if (named.length > 0) await store.supersede(name, named)
  }
  const remapped = links.flatMap((link): GraphLink[] => { const [from, to] = [here.get(link.from), here.get(link.to)]; return from === undefined || to === undefined ? [] : [{ ...link, from, to }] })
  const linked = remapped.length === 0 ? 0 : await store.importLinks(name, remapped), inserted = results.filter((result) => result.inserted).map((result) => result.id)
  if (inserted.length > 0 && core.vectors.enriches) await indexImported(core, inserted, cancel)
  return { imported: inserted.length, alreadyPresent: results.length - inserted.length, links: linked, linksDropped: links.length - remapped.length }
}

async function indexImported(core: GraphCore, ids: readonly number[], cancel?: Cancel): Promise<void> {
  const { name, store } = core
  for (const batch of chunks(ids, core.options.reindexBatchSize)) {
    try {
      const nodes: GraphNode[] = []
      for (const id of batch) { const node = await store.get(name, id); if (node) nodes.push(node) }
      await indexBatch(core, nodes, await core.vectors.embed(nodes.map((node) => node.content), cancel), cancel)
    } catch (error) {
      core.goOn(`indexing ${batch.length} imported entries failed; they are stored without their vectors until a re-embed`, error, cancel)
    }
  }
}
