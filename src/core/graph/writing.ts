import { propagateStop } from '../models.ts'
import { checkedTime } from '../time.ts'
import { isBlank, trim } from '../text/search-terms.ts'
// Writing an entry, in three parts: a look at it with the models, before anything is written; the writing itself, step by step, so
// that it can be one of several changes in a transaction; and what is made of the entry once it is there.

import { ArgumentError, KeyConflictError, UnsupportedError } from '../errors.ts'
import { bagText, fingerprint, occurrenceProblem } from '../keys.ts'
import type { Cancel } from '../models.ts'
import { noAnnotation, type Annotation, type LinkingReader, type VectorMatch } from '../policies/contracts.ts'
import { packProvenance, type Provenance } from '../provenance.ts'
import { admits, hasEndedBy, limits, ranOf, type Grade, type MemoryRef, type MemoryWrite, type MemoryWriteResult, type OperationKind, type Receipt, type Signals, type Supersession, type SupersessionResult } from '../records.ts'
import { validityOf, type GraphEdgeWrite, type GraphNode, type GraphNodeWrite, type GraphPredecessorResult, type GraphReceipt, type GraphStore, type OperationKey } from '../store.ts'
import { deriveHeadline } from '../text/headline.ts'
import { canonicalSubjects } from '../text/subject.ts'
import { idIn, ordinary, present, revisionOf, type GraphCore } from './core.ts'
import type { Near } from './projection.ts'
import { run, wait, type Steps } from './steps.ts'

/** A link that a write states, with its target checked. */
export interface Declared {
  to: number
  kind: string
  symmetric: boolean
}

/** What the models say of a write before it is stored. */
export interface Looked {
  near?: Near
  annotation: Annotation
  /** Whether the annotator gave an answer. */
  isAnnotated: boolean
}
/** For a write that is stored before any model has seen it. */
export const unlooked: Looked = { annotation: noAnnotation, isAnnotated: false }

/** What a write names, checked before anything is written. */
export interface Resolved {
  predecessors: number[]
  relations: { other: number; kind: string }[]
  declared: Declared[]
}

export interface Stored {
  id: number
  receipt?: Receipt
  /** The key of the call had already answered, and nothing was written. */
  isReplay?: true
}

type KeyedStore = GraphStore & Required<Pick<GraphStore, 'receipt' | 'upsertKeyed' | 'linkKeyed' | 'confirmKeyed' | 'endKeyed'>>
type AtomicStore = KeyedStore & Required<Pick<GraphStore, 'supersedeWith'>>
export const keyedIn = ({ store }: GraphCore): KeyedStore | undefined => (store.receipt && store.upsertKeyed && store.linkKeyed && store.confirmKeyed && store.endKeyed ? store as KeyedStore : undefined)
export const atomicIn = ({ store }: GraphCore): AtomicStore | undefined => (store.supersedeWith ? store as AtomicStore : undefined)

const when = (date: Date): string => date.toISOString()
/** The farthest instant a receipt is kept until, the last that both libraries can write. */
const farthest = Date.UTC(9999, 11, 31, 23, 59, 59, 999)

/** Whether an entry is the one that this write would refresh. */
export const isThisWrite = (node: GraphNode, write: Pick<MemoryWrite, 'taskKey' | 'scope' | 'content' | 'occurrence' | 'metadata'>): boolean =>
  node.taskKey === write.taskKey && node.scope === write.scope && node.content === write.content && node.occurrence === write.occurrence

// ——— the whole of it ———

export async function remember(core: GraphCore, write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
  const resolved = await run(resolveWrite(core, write)), { declared } = resolved
  const call = await run(keyedRemember(core, write, declared))
  if (call?.held) return replayed(core, call.held, write.taskKey, declared)
  const start = resolved.predecessors.length > 0 ? core.now() : undefined
  const looked = await look(core, write, cancel)
  const stored = await run(storeWrite(core, write, resolved, nodeOf(core, write, start, looked), start, call?.key))
  if (stored.isReplay) return replayed(core, stored, write.taskKey, declared)
  const { isIndexed, isRecorded } = await settle(core, stored.id, write, looked, declared, cancel)
  return { reference: core.refOf(stored.id), ran: ranOf('graph', isIndexed && 'similarity', looked.isAnnotated && isRecorded && 'annotation'), ...(stored.receipt && { receipt: stored.receipt }) }
}

/** What a repeated call left out, its links, may have been lost with the answer, so they are looked after. */
async function replayed(core: GraphCore, { id, receipt }: Pick<Stored, 'id' | 'receipt'>, taskKey: string, declared: readonly Declared[]): Promise<MemoryWriteResult> {
  await run(writeMissingDeclared(core, id, taskKey, declared))
  return { reference: core.refOf(id), ran: ['graph'], ...(receipt && { receipt }) }
}

// ——— before it is written ———

/** Checks a write, and what it names. */
export function* resolveWrite(core: GraphCore, write: MemoryWrite): Steps<Resolved> {
  if (typeof write.content !== 'string' || isBlank(write.content)) throw new ArgumentError('content is blank')
  if (write.validFrom) checkedTime(write.validFrom)
  if (write.validTo) checkedTime(write.validTo)
  checkLength(core, write)
  const predecessors = yield* resolvePredecessors(core, write), relations = yield* resolveRelations(core, write), declared = yield* resolveDeclared(core, write)
  checkRecheck(core, write)
  checkOccurrence(core, write)
  return { predecessors, relations, declared }
}

function checkLength({ name, options: { maxContentChars } }: GraphCore, { content }: MemoryWrite): void {
  if (maxContentChars !== undefined && content.length > maxContentChars) throw new ArgumentError(`Content is ${content.length} characters and engine '${name}' keeps entries of at most ${maxContentChars}; split it with \`splitChunks\` and write each part.`)
}

function checkRecheck({ name, store }: GraphCore, { recheck }: MemoryWrite): void {
  if (recheck === undefined) return
  if (recheck.length > limits.recheckChars) throw new ArgumentError(`Recheck is ${recheck.length} characters and at most ${limits.recheckChars} are kept; it is opaque text the host reads back, so keep an identifier rather than a procedure.`)
  if (!store.confirm) throw new UnsupportedError(`Memory engine '${name}' cannot hold a re-check: its store has no \`confirm\`, so the text would be dropped.`)
}

export const holdsNoOccurrence = ({ name }: GraphCore, consequence: string): UnsupportedError => new UnsupportedError(`Memory engine '${name}' cannot hold an occurrence: its store has no \`find\`, so ${consequence}.`)

function checkOccurrence(core: GraphCore, { occurrence }: MemoryWrite): void {
  if (occurrence === undefined) return
  const problem = occurrenceProblem(occurrence)
  if (problem !== undefined) throw new ArgumentError(`Nothing was written: ${problem}.`)
  if (!core.store.find) throw holdsNoOccurrence(core, 'the write would refresh the entry already in those words')
}

function* resolvePredecessors(core: GraphCore, write: MemoryWrite): Steps<number[]> {
  const { name, store } = core, { validFrom: start, validTo, supersedes = [], taskKey } = write
  if (!start && !validTo && supersedes.length === 0) return []
  if (!store.supersede) throw new UnsupportedError(`Memory engine '${name}' cannot hold valid time: its store has no \`supersede\`, so the write would be stored without it and an ended fact would be returned as current.`)
  if (start && validTo && validTo < start) throw new ArgumentError(`validTo (${when(validTo)}) precedes validFrom (${when(start)}).`)
  const ids: number[] = []
  for (const reference of supersedes) {
    if (!core.owns(reference)) throw new ArgumentError(`Memory engine '${name}' supersedes only its own entries; got one of '${reference.engine}'. An id means a node only in the engine that wrote it.`)
    const id = idIn(reference.id)
    if (id === undefined) throw new ArgumentError(`Memory engine '${name}' addresses nodes by numeric id; got '${reference.id}'.`)
    if (ids.includes(id)) continue
    const held = yield* wait(store.get(name, id))
    if (held?.taskKey !== taskKey) throw new ArgumentError(`Memory engine '${name}' has no entry '${reference.id}' in task '${taskKey}' to supersede.`)
    if (isThisWrite(held, write)) throw new ArgumentError(`Entry '${reference.id}' cannot supersede itself.`)
    if (start && held.validFrom && start < held.validFrom) {
      throw new ArgumentError(`Entry '${reference.id}' began at ${when(held.validFrom)}, after the ${when(start)} this write would end it: an entry cannot be superseded before it started. Correct its validFrom first, or this write's.`)
    }
    const other = held.supersededBy === undefined ? undefined : yield* wait(store.get(name, held.supersededBy))
    if (other && !isThisWrite(other, write)) {
      throw new Error(`Entry '${reference.id}' was already superseded by entry '${other.id}' ("${other.headline}"), and an entry has one successor. Supersede that entry instead, or bound this one with validTo; nothing was written.`)
    }
    ids.push(id)
  }
  return ids
}

function* resolveRelations(core: GraphCore, write: MemoryWrite): Steps<Resolved['relations']> {
  const { disputes = [], amends = [] } = write, resolved: Resolved['relations'] = []
  if (disputes.length === 0 && amends.length === 0) return resolved
  requireTypedLinks(core)
  const now = core.now()
  for (const [named, kind] of [[disputes, 'disputes'], [amends, 'amends']] as const) {
    for (const reference of named) {
      const node = yield* readOwn(core, reference, write.taskKey, 'relates')
      if (isThisWrite(node, write)) throw new ArgumentError(`Entry '${reference.id}' cannot be related to itself.`)
      if (!admits('current', validityOf(node), now)) throw new ArgumentError(`Entry '${reference.id}' is not valid now, and a relation holds between two live entries.`)
      if (!resolved.some((one) => one.other === node.id && one.kind === kind)) resolved.push({ other: node.id, kind })
    }
  }
  return resolved
}

function* resolveDeclared(core: GraphCore, write: MemoryWrite): Steps<Declared[]> {
  const resolved: Declared[] = []
  for (const link of write.links ?? []) {
    if (typeof link.kind !== 'string') throw new ArgumentError('A declared link names its kind; use \'\' for an untyped one.')
    if (core.reserves(link.kind)) {
      throw new ArgumentError(`Memory engine '${core.name}' writes edges of kind '${link.kind}' itself, or one of its linking policies does, so a write may not declare one. Name a kind of your own, a verb from the write to its target (such as 'reminds-of'). Nothing was written.`)
    }
    const node = yield* readOwn(core, link.to, write.taskKey, 'links')
    if (isThisWrite(node, write)) throw new ArgumentError(`Entry '${link.to.id}' cannot be linked to itself.`)
    resolved.push({ to: node.id, kind: link.kind, symmetric: link.symmetric === true })
  }
  return resolved
}

/** An entry of this engine in this task. `verb` says what it is wanted for. */
export function* readOwn(core: GraphCore, reference: MemoryRef, taskKey: string, verb = 'ends'): Steps<GraphNode> {
  if (!core.owns(reference)) throw new ArgumentError(`Memory engine '${core.name}' ${verb} only its own entries; got one of '${reference.engine}'. An id means a node only in the engine that wrote it.`)
  const id = idIn(reference.id)
  if (id === undefined) throw new ArgumentError(`Memory engine '${core.name}' addresses nodes by numeric id; got '${reference.id}'.`)
  const node = yield* wait(core.store.get(core.name, id))
  if (node?.taskKey !== taskKey) throw new ArgumentError(`Memory engine '${core.name}' has no entry '${reference.id}' in task '${taskKey}'.`)
  return node
}

export function requireTypedLinks({ name, store }: GraphCore): void {
  if (!store.linksAmong) throw new UnsupportedError(`Memory engine '${name}' cannot hold a relation: its store has no \`linksAmong\`, so the relation could be written and never read back.`)
}

/** Asks the models about a write. One that fails is told of, and the entry is stored without what it would have said. */
export async function look(core: GraphCore, write: MemoryWrite, cancel?: Cancel): Promise<Looked> {
  const { options, vectors } = core, near = await withoutItself(core, write, await vectors.search(write, options.similarityK, cancel))
  // left out along with the vector, so that both can be made up for at once by writing it again
  const isSkipped = options.skipAnnotationWithoutVector && !near && options.similarityK > 0 && vectors.expectsVector
  return { ...(near && { near }), ...(isSkipped ? unlooked : await annotated(core, write, cancel)) }
}

/** An entry that is written again is no neighbor of itself. */
async function withoutItself({ name, store }: GraphCore, write: MemoryWrite, found: Near | undefined): Promise<Near | undefined> {
  if (!found) return undefined
  const near: VectorMatch[] = []
  for (const match of found.near) {
    if (match.payload === write.content) {
      const id = store.find && idIn(match.id), node = id === undefined ? undefined : await store.get(name, id)
      if (!node || node.content !== write.content || isThisWrite(node, write)) continue
    }
    near.push(match)
  }
  return { vector: found.vector, near }
}

async function annotated(core: GraphCore, write: MemoryWrite, cancel?: Cancel): Promise<Omit<Looked, 'near'>> {
  const { name, store, annotate, options: { annotationContext, annotationKnownSubjects } } = core, { taskKey, scope } = write
  if (!annotate) return unlooked
  try {
    const recent = annotationContext <= 0 ? [] : (await store.seed(name, taskKey, scope, undefined, annotationContext)).map((node) => node.content)
    const known = annotationKnownSubjects <= 0 ? [] : await store.knownSubjects(name, taskKey, scope, annotationKnownSubjects)
    const annotation = await annotate({ write, recent, known }, cancel)
    return annotation && annotation.answered !== false ? { annotation, isAnnotated: true } : unlooked
  } catch (error) {
    propagateStop(error, cancel)
    core.log({ level: 'warning', message: `memory annotation failed for ${core.name}; storing without it`, error })
    return unlooked
  }
}

/** What is out of the ordinary in a write, by what is nearest to it, and which policies said so. */
export function signalsOf(core: GraphCore, write: MemoryWrite, near: readonly VectorMatch[] = []): { signals: Signals; provenance: Provenance } {
  const context = {
    engine: core.name, novelty: near.length > 0 ? Math.min(Math.max(1 - near[0]!.score, 0), 1) : 0, comparableCount: near.length,
    similarCount: near.filter((match) => match.score >= core.options.similarCountFloor).length,
  }
  const results: Signals[] = [], contributions: Provenance[] = []
  for (const policy of core.salience) {
    let signals: Signals = {}
    try { signals = policy.signals(write, context) } catch (error) { core.goOn('a salience policy failed; storing without signals from it', error) }
    results.push(signals)
    if (Object.keys(signals).length > 0) contributions.push(policy.provenance)
  }
  try {
    return { signals: core.salienceComposition(results), provenance: packProvenance(contributions) }
  } catch (error) {
    core.goOn('salience composition failed; storing without signals', error)
    return { signals: {}, provenance: 0 }
  }
}

/**
 * The entry as it is to be stored. `start` is when it begins if neither it nor the stored entry says so. Moves the engine's age on,
 * unless the entry `isQuiet`: such a one buries nothing that was known.
 */
export function nodeOf(core: GraphCore, write: MemoryWrite, start: Date | undefined, { near, annotation }: Looked, isQuiet = false): GraphNodeWrite {
  const { name: engine, options, ages, forgetting } = core, { taskKey, scope, content, metadata, validFrom, validTo, recheck, occurrence } = write
  const grade: Grade = write.grade ?? annotation.grade ?? 'associative', tick = isQuiet ? { position: 0, encoding: 1 } : ages.advance(write, engine), { signals, provenance } = isQuiet ? { signals: {}, provenance: 0 } : signalsOf(core, write, near?.near)
  return {
    engine, taskKey, scope, content, grade, headline: write.headline ?? (grade === 'authoritative' ? content : deriveHeadline(content, options.headlineChars)),
    initialStability: core.storedStability(tick.encoding), advance: ordinary(tick.position), signals, provenanceRetrievability: forgetting.provenance, provenanceSalience: provenance,
    gradeStated: write.grade !== undefined && !write.keepStoredGrade, headlineStated: write.headline !== undefined, keepStoredMetadata: write.keepStoredMetadata === true,
    ...(metadata && { metadata }), ...(validFrom && { validFrom }), ...(validTo && { validTo }), ...(start && { validFromIfUnset: start }), ...(recheck !== undefined && { recheck }), ...(occurrence !== undefined && { occurrence }),
  }
}

// ——— the writing ———

/** Stores the entry, ends what it takes the place of, and relates it to what it disputes or amends. Links it declares are for `settle`. */
export function* storeWrite(core: GraphCore, write: MemoryWrite, { predecessors, relations }: Resolved, node: GraphNodeWrite, start: Date | undefined, key?: OperationKey): Steps<Stored> {
  const { name, store } = core, atomic = atomicIn(core)
  let stored: Stored
  if (predecessors.length > 0 && atomic) stored = { id: yield* supersedeInOne(core, atomic, node, predecessors, write.validFrom ?? start!) }
  else if (key) {
    const keyed = yield* wait(keyedIn(core)!.upsertKeyed(node, key))
    if (keyed.replayed) return { id: keyed.receipt!.nodeId, receipt: receiptOf(core, keyed.receipt!, true), isReplay: true }
    stored = { id: keyed.value, receipt: receiptOf(core, keyed.receipt!, false) }
  } else stored = { id: yield* wait(store.upsert(node)) }
  if (predecessors.length > 0 && !atomic) yield* endPredecessors(core, stored.id, predecessors, write.validFrom !== undefined)
  for (const { other, kind } of relations) yield* wait(store.linkMany(name, [{ from: stored.id, to: other, kind }]))
  return stored
}

function* supersedeInOne(core: GraphCore, store: AtomicStore, node: GraphNodeWrite, predecessors: readonly number[], at: Date): Steps<number> {
  const applied = yield* wait(store.supersedeWith(node, predecessors.map((id) => ({ id })), undefined, at, undefined))
  if (applied.applied) return applied.successorId!
  throw new Error(`${yield* refusalOf(core, node, applied.predecessors, at)} The write was not stored, so nothing was ended.`)
}

const staysEnded = 'An ended entry stays ended: state the claim in other words or as another occurrence (`occurrence`), or end the entries without a successor.'
const because = (reason: string | undefined): string => (reason === undefined ? '' : ` ("${reason}")`)

function* refusalOf({ name, store }: GraphCore, node: GraphNodeWrite, results: readonly GraphPredecessorResult[], at: Date): Steps<string> {
  const { taskKey, scope, content, occurrence } = node
  const own = store.find ? yield* wait(store.find(name, taskKey, scope, content, occurrence)) : (yield* wait(store.seed(name, taskKey, scope, content, 20))).find((other) => other.content === content)
  const start = (own?.endedReason === undefined ? node.validFrom : undefined) ?? own?.validFrom ?? at, validity = own && validityOf(own)
  if (own && validity && hasEndedBy(validity, start)) return `This write's content is entry '${own.id}', which has ended${because(validity.endedReason)}, so it cannot supersede anything. ${staysEnded}`
  const causes: string[] = []
  for (const { id, standing } of results) {
    if (standing === 'unmoved') continue
    const held = standing === 'missing' ? undefined : yield* wait(store.get(name, id))
    if (!held) { causes.push(`Entry '${id}' was removed.`); continue }
    const by = held.supersededBy, other = by === undefined || by === own?.id ? undefined : yield* wait(store.get(name, by))
    if (other) causes.push(`Entry '${id}' was already superseded by entry '${by}' ("${other.headline}"), and an entry has one successor.`)
    else if (held.validFrom && start < held.validFrom) causes.push(`Entry '${id}' began at ${when(held.validFrom)}, after the ${when(start)} this write would start, so it cannot be superseded by it.`)
    else causes.push(`Entry '${id}' could not be ended (${standing}).`)
  }
  return causes.join(' ')
}

/** For a store that can't do both in one step: the entry is there by now, whatever comes of the others. */
function* endPredecessors(core: GraphCore, successor: number, predecessors: readonly number[], isStartStated: boolean): Steps<void> {
  const { name, store } = core, stored = yield* wait(store.get(name, successor)), at = stored?.validFrom ?? core.now(), validity = stored && validityOf(stored)
  if (validity && hasEndedBy(validity, at)) throw new Error(`This write's content is entry '${successor}', which has ended${because(validity.endedReason)}, so it cannot supersede anything; nothing was ended. ${staysEnded}`)
  if (!isStartStated) {
    for (const id of predecessors) {
      const began = (yield* wait(store.get(name, id)))?.validFrom
      if (began && at < began) throw new Error(`Entry '${successor}' was stored, but starts at ${when(at)}, before the ${when(began)} entry '${id}' began, so it cannot supersede it; nothing was ended. Correct the start of one of them.`)
    }
  }
  const written = yield* wait(store.supersede!(name, predecessors.map((superseded) => ({ superseded, by: successor, at }))))
  if (written !== predecessors.length) throw new Error(`Entry '${successor}' was stored, but only ${written} of the ${predecessors.length} entries it supersedes were ended: another write superseded the rest first.`)
}

// ——— calls with a key ———

const kindNames: Record<OperationKind, string> = { remember: 'Remember', relate: 'Relate', confirm: 'Confirm', end: 'End', supersede: 'Supersede' }

export function checkKey(key: string): void {
  if (typeof key !== 'string' || isBlank(key) || key.length > limits.operationKeyChars) {
    throw new ArgumentError(`An operation key is between 1 and ${limits.operationKeyChars} characters and not blank; got ${typeof key === 'string' ? `${key.length} characters` : 'none'}.`)
  }
}

/** The key of a call, with what it says, for as long as its receipt is to be kept. */
export function keyOf(core: GraphCore, key: string, taskKey: string, kind: OperationKind, print: string): { store: KeyedStore; key: OperationKey } {
  checkKey(key)
  const store = keyedIn(core)
  if (!store) throw new UnsupportedError(`Memory engine '${core.name}' cannot hold a receipt: its store has no keyed calls, so a keyed call could not be settled after a lost answer. Send it without a key.`)
  const at = core.now()
  return { store, key: { key, taskKey, kind, fingerprint: print, at, expiresAt: new Date(Math.min(at.getTime() + core.options.receiptRetention, farthest)) } }
}

/** What the key already answered, if it did. The same key for another call is refused. */
export function* heldFor(core: GraphCore, { store, key }: { store: KeyedStore; key: OperationKey }): Steps<GraphReceipt | undefined> {
  const held = yield* wait(store.receipt(core.name, key.taskKey, key.key, key.at))
  if (held && (held.kind !== key.kind || held.fingerprint !== key.fingerprint)) throw new KeyConflictError(key.key, key.taskKey, kindNames[held.kind])
  return held
}

export const receiptOf = (core: GraphCore, { key, kind, nodeId, revision, outcome, at, expiresAt }: GraphReceipt, replayed: boolean): Receipt =>
  ({ key, kind, reference: core.refOf(nodeId), revision: String(revision), outcome, at, expiresAt, replayed })

const gradeNames: Record<Grade | 'inherit', string> = { inherit: 'Inherit', associative: 'Associative', authoritative: 'Authoritative' }

/** What a write says, in the order and words of the .NET library, so that a receipt it wrote is known here too. */
function statedBy(core: GraphCore, write: MemoryWrite, declared: readonly Declared[], between: readonly string[] = []): (string | Date | undefined)[] {
  const { grade = 'inherit', keepStoredGrade, keepStoredMetadata, metadata, occurrence } = write, bag = bagText(metadata)
  const links = declared.map(({ to, kind, symmetric }) => fingerprint('remember', to, kind, symmetric)).sort()
  return [
    core.name, write.taskKey, write.scope, write.content, write.headline, gradeNames[grade] + (keepStoredGrade ? '/new-only' : ''), keepStoredMetadata ? `${bag ?? ''}/new-only` : bag, write.validFrom, write.validTo, write.recheck, ...between,
    ...(links.length > 0 ? [links.join(',')] : []), ...(occurrence === undefined ? [] : [`occurrence:${occurrence}`]),
  ]
}

export function* keyedRemember(core: GraphCore, write: MemoryWrite, declared: readonly Declared[]): Steps<{ key: OperationKey; held?: Stored } | undefined> {
  const { operationKey, supersedes, disputes, amends } = write
  if (operationKey === undefined) return undefined
  if (supersedes?.length || disputes?.length || amends?.length) throw new ArgumentError('A keyed write states no supersession or relation: each is its own call with its own receipt — `supersede` and `relate`. Nothing was written.')
  const call = keyOf(core, operationKey, write.taskKey, 'remember', fingerprint('remember', ...statedBy(core, write, declared))), held = yield* heldFor(core, call)
  return { key: call.key, ...(held && { held: { id: held.nodeId, receipt: receiptOf(core, held, true) } }) }
}

// ——— once it is there ———

/** Indexes a new entry, notes its subjects and links it. What fails here is told, and the entry stays. */
export async function settle(core: GraphCore, id: number, write: MemoryWrite, { near, annotation }: Looked, declared: readonly Declared[], cancel?: Cancel): Promise<{ isIndexed: boolean; isRecorded: boolean }> {
  const isIndexed = near !== undefined && await indexUnlessRemoved(core, id, write, near.vector, cancel)
  const { isRecorded, subjects } = await recordSubjects(core, id, annotation, cancel)
  await run(writeDeclared(core, id, declared))
  await linkWrite(core, id, write, near?.near ?? [], subjects, cancel)
  return { isIndexed, isRecorded }
}

const indexUnlessRemoved = (core: GraphCore, id: number, write: MemoryWrite, vector: Float32Array, cancel?: Cancel): Promise<boolean> =>
  core.removals.hold(async () => {
    try {
      if (!await core.store.get(core.name, id)) return false
    } catch (error) {
      core.goOn('re-reading a new entry failed; it is stored without its vector', error, cancel)
      return false
    }
    return await core.vectors.index(id, write, vector, cancel) && !await retractIfRemoved(core, id, write.taskKey, write.scope, cancel)
  }, cancel)

/** Another process can delete an entry between the look and the indexing. */
export async function retractIfRemoved(core: GraphCore, id: number, taskKey: string, scope: string, cancel?: Cancel): Promise<boolean> {
  try {
    if (await core.cleanup.get(core.name, id)) return false
  } catch (error) {
    core.goOn(`re-reading entry ${id} after indexing failed; its vector is taken back`, error, cancel)
  }
  await core.vectors.retract(id, taskKey, scope, cancel)
  return true
}

async function recordSubjects(core: GraphCore, id: number, annotation: Annotation, cancel?: Cancel): Promise<{ isRecorded: boolean; subjects: string[] }> {
  const subjects = canonicalSubjects(annotation.subjects)
  if (subjects.length === 0) return { isRecorded: true, subjects }
  try {
    await core.store.recordSubjects(core.name, id, subjects)
    return { isRecorded: true, subjects }
  } catch (error) {
    core.goOn('subject recording failed; the entry is stored without its subjects', error, cancel)
    return { isRecorded: false, subjects: [] }
  }
}

export function* writeDeclared({ name, store }: GraphCore, id: number, declared: readonly Declared[]): Steps<void> {
  if (declared.length > 0) yield* wait(store.linkMany(name, declared.map(({ to, kind, symmetric }): GraphEdgeWrite => ({ from: id, to, kind, symmetric, accumulate: false }))))
}

export function* writeMissingDeclared(core: GraphCore, id: number, taskKey: string, declared: readonly Declared[]): Steps<void> {
  const { name, store } = core
  if (declared.length === 0 || !store.linksAmong) return
  const held = yield* wait(store.linksAmong(name, taskKey, [id, ...declared.map((link) => link.to)], [...new Set(declared.map((link) => link.kind))]))
  const isThere = (from: number, to: number, kind: string) => held.some((link) => link.from === from && link.to === to && link.kind === kind)
  yield* writeDeclared(core, id, declared.filter(({ to, kind, symmetric }) => !isThere(id, to, kind) || (symmetric && !isThere(to, id, kind))))
}

/** Has each policy link a new entry. One that fails costs its own links alone. */
export async function linkWrite(core: GraphCore, id: number, given: MemoryWrite, near: readonly VectorMatch[], subjects: readonly string[], cancel?: Cancel): Promise<void> {
  const { name, store, linking } = core
  if (linking.length === 0) return
  const stored = given.keepStoredMetadata ? await store.get(name, id) : undefined, write = stored ? present({ ...given, metadata: stored.metadata }) : given
  const context = { engine: name, id, write, nearest: near.filter((match) => match.id !== String(id)), subjects, reader: readerOf(core, write, cancel) }, edges: GraphEdgeWrite[] = []
  for (const policy of linking) {
    try {
      for (const link of await policy.links(context, cancel)) {
        if (link.to === id) continue
        if (policy.kinds.includes(link.kind)) edges.push(edgeOf(id, link))
        else core.log({ level: 'warning', message: `a linking policy asked for an edge of kind '${link.kind}' it does not own on ${name}; dropped` })
      }
    } catch (error) {
      core.goOn('a linking policy failed; the entry is stored without its links', error, cancel)
    }
  }
  if (edges.length === 0) return
  try { await store.linkMany(name, edges) } catch (error) { core.goOn('linking failed; the entry is stored with fewer links', error, cancel) }
}

export const edgeOf = (id: number, { to, kind, weight = 1, symmetric = false, connects = true, inbound = false }: { to: number; kind: string; weight?: number; symmetric?: boolean; connects?: boolean; inbound?: boolean }): GraphEdgeWrite =>
  ({ from: inbound ? to : id, to: inbound ? id : to, kind, weight, symmetric, connects, accumulate: false })

export function readerOf({ name, store, vectors }: GraphCore, { taskKey, scope }: Pick<MemoryWrite, 'taskKey' | 'scope'>, cancel?: Cancel): LinkingReader {
  const going = () => cancel?.signal?.throwIfAborted()
  return {
    async neighbours(request) { going(); return store.neighbours(name, taskKey, request) },
    async preceding(request) { going(); return store.preceding(name, taskKey, request) },
    async bySubject(subject, limit) { going(); return store.nodesBySubject(name, taskKey, scope, subject, limit) },
    async nearest(id, k) {
      going()
      const node = vectors.isReadable ? await store.get(name, id) : undefined
      return node?.taskKey === taskKey ? (await vectors.neighboursOfStored(node, k)).filter((match) => match.id !== String(id)).slice(0, k) : undefined
    },
  }
}

// ——— taking the place of others as they were read ———

export async function supersede(core: GraphCore, supersession: Supersession, cancel?: Cancel): Promise<SupersessionResult> {
  return run(supersedeSteps(core, supersession, false, cancel))
}

/** In a batch, write declared links in the transaction and never call external models or indexes. */
export function* supersedeSteps(core: GraphCore, supersession: Supersession, inBatch: boolean, cancel?: Cancel): Steps<SupersessionResult> {
  const { successor: write, predecessors: named, operationKey } = supersession, { name } = core, reason = trim(supersession.reason ?? ''), atomic = atomicIn(core)
  if (!atomic) throw new UnsupportedError(`Memory engine '${name}' cannot apply a supersession as one change: its store has no \`supersedeWith\`, and storing the successor then ending the predecessors would leave a window in which both are current. Nothing was written.`)
  if (!reason) throw new ArgumentError('A supersession states why: the reason is required.')
  if (named.length === 0) throw new ArgumentError('A supersession names at least one predecessor.')
  if (write.supersedes || write.disputes || write.amends || write.operationKey !== undefined) throw new ArgumentError('The successor states no supersession, relation or key of its own: the predecessors and the key belong to the supersession. Nothing was written.')
  const declared = yield* resolveDeclared(core, write), expected = new Map<number, number>()
  for (const { entry, expectedRevision } of named) {
    const revision = idIn(expectedRevision), id = idIn(entry.id)
    if (revision === undefined) throw new ArgumentError('The expected revision is not one this engine issued.')
    if (!core.owns(entry) || id === undefined) throw new ArgumentError(`Memory engine '${name}' supersedes only its own entries, which it addresses by numeric id; got '${entry.engine}' '${entry.id}'.`)
    expected.set(id, revision)
  }
  const ids = [...expected.keys()]
  if (write.validFrom) checkedTime(write.validFrom)
  if (write.validTo) checkedTime(write.validTo)
  checkLength(core, write)
  checkRecheck(core, write)
  checkOccurrence(core, write)
  let key: OperationKey | undefined
  if (operationKey !== undefined) {
    const between = [reason, ids.map((id) => `${id}@${expected.get(id)}`).join(',')]
    const call = keyOf(core, operationKey, write.taskKey, 'supersede', fingerprint('supersede', ...statedBy(core, write, declared, between))), held = yield* heldFor(core, call)
    key = call.key
    if (held) {
      yield* writeMissingDeclared(core, held.nodeId, write.taskKey, declared)
      return yield* replayedSupersession(core, held, ids)
    }
  }
  yield* resolvePredecessors(core, { ...write, supersedes: named.map(({ entry }) => entry) })
  const standing: SupersessionResult['predecessors'] = []
  for (const id of ids) {
    const current = yield* wait(core.store.get(name, id)), revision = current && revisionOf(current)
    standing.push({ entry: core.refOf(id), outcome: current && (current.revision !== expected.get(id) || current.endedReason !== undefined) ? 'changed' : 'unmoved', ...(revision !== undefined && { revision }) })
  }
  if (standing.some(({ outcome }) => outcome === 'changed')) return { applied: false, predecessors: standing, ran: [] }
  const start = write.validFrom ?? core.now(), looked = inBatch ? unlooked : yield* wait(look(core, write, cancel))
  const applied = yield* wait(atomic.supersedeWith(nodeOf(core, write, start, looked), ids.map((id) => ({ id, expectedRevision: expected.get(id)! })), reason, start, key))
  const predecessors = applied.predecessors.map(({ id, standing: outcome, revision }) => ({ entry: core.refOf(id), outcome, ...(revision !== undefined && { revision: String(revision) }) }))
  if (!applied.applied) return { applied: false, predecessors, ran: [] }
  const id = applied.successorId!
  const result: SupersessionResult = {
    applied: true, successor: core.refOf(id), ...(applied.successorRevision !== undefined && { revision: String(applied.successorRevision) }), predecessors, ran: [],
    ...(applied.receipt && { receipt: receiptOf(core, applied.receipt, applied.replayed) }),
  }
  if (applied.replayed) {
    yield* writeMissingDeclared(core, id, write.taskKey, declared)
    return result
  }
  if (inBatch) {
    yield* writeDeclared(core, id, declared)
    return { ...result, ran: ['graph'] }
  }
  const { isIndexed, isRecorded } = yield* wait(settle(core, id, write, looked, declared, cancel))
  return { ...result, ran: ranOf('graph', isIndexed && 'similarity', looked.isAnnotated && isRecorded && 'annotation') }
}

function* replayedSupersession(core: GraphCore, held: GraphReceipt, ids: readonly number[]): Steps<SupersessionResult> {
  const predecessors: SupersessionResult['predecessors'] = []
  for (const id of ids) {
    const now = yield* wait(core.store.get(core.name, id)), revision = now && revisionOf(now)
    predecessors.push({ entry: core.refOf(id), outcome: !now ? 'missing' : now.supersededBy === held.nodeId ? 'ended' : 'changed', ...(revision !== undefined && { revision }) })
  }
  return { applied: true, successor: core.refOf(held.nodeId), revision: String(held.revision), predecessors, ran: [], receipt: receiptOf(core, held, true) }
}
