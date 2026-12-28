// Host-approved graph changes. Each step must finish in the store's transaction.
import { ArgumentError, UnsupportedError } from '../errors.ts'
import type { Cancel } from '../models.ts'
import { onlyKnown } from '../options.ts'
import { admits, type Confirmation, type Ending, type MemoryRef, type MemoryWrite, type Receipt, type Relation, type Supersession } from '../records.ts'
import { validityOf } from '../store.ts'
import { isBlank } from '../text/search-terms.ts'
import { confirm, end, link, relate } from './changing.ts'
import { present, revisionOf, type GraphCore } from './core.ts'
import type { Steps } from './steps.ts'
import { keyedRemember, nodeOf, readOwn, resolveWrite, storeWrite, supersedeSteps, unlooked, writeDeclared, writeMissingDeclared } from './writing.ts'

export type BatchWrite = Omit<MemoryWrite, 'taskKey' | 'supersedes'>
export type BatchRef = MemoryRef | { result: number }
export type BatchChange =
  | { kind: 'remember'; write: BatchWrite; requireCurrent?: boolean }
  | ({ kind: 'supersede'; successor: Omit<BatchWrite, 'operationKey' | 'disputes' | 'amends'> } & Omit<Supersession, 'successor'>)
  | { kind: 'end'; entry: MemoryRef; ending: Ending & { expectedRevision: string } }
  | { kind: 'confirm'; entry: MemoryRef; confirmation: Confirmation & { expectedRevision: string } }
  | { kind: 'link'; from: BatchRef; to: BatchRef; how?: { kind?: string; weight?: number; symmetric?: boolean } }
  | { kind: 'relate'; from: BatchRef; to: BatchRef; relation: Relation; operationKey?: string }

/** For a link or relation the reference is its starting point. Revisions are those at this step. */
export interface BatchResult {
  reference: MemoryRef
  revision?: string
  receipt?: Receipt
}

type Names = { [K in BatchChange['kind']]: readonly (keyof Extract<BatchChange, { kind: K }>)[] }
const names = {
  remember: ['kind', 'write', 'requireCurrent'], supersede: ['kind', 'successor', 'predecessors', 'reason', 'operationKey'],
  end: ['kind', 'entry', 'ending'], confirm: ['kind', 'entry', 'confirmation'],
  link: ['kind', 'from', 'to', 'how'], relate: ['kind', 'from', 'to', 'relation', 'operationKey'],
} satisfies Names

function scoped(taskKey: string, write: BatchWrite): MemoryWrite {
  onlyKnown('batch write', write, [
    'scope', 'content', 'headline', 'grade', 'metadata', 'validFrom', 'validTo', 'disputes', 'amends', 'links', 'recheck',
    'operationKey', 'keepStoredGrade', 'keepStoredMetadata', 'occurrence',
  ] satisfies (keyof BatchWrite)[])
  if (typeof write.content !== 'string' || isBlank(write.content)) throw new ArgumentError('content is blank')
  return { ...write, taskKey }
}

function* apply(core: GraphCore, taskKey: string, change: BatchChange, done: BatchResult[], cancel?: Cancel): Steps<BatchResult> {
  if (!Object.hasOwn(names, change.kind)) throw new ArgumentError('Unknown batch change.')
  onlyKnown('batch change', change, names[change.kind])
  const changed = () => new Error(`Batch change ${done.length} refused. Check the revision and standing of the entry.`)
  switch (change.kind) {
    case 'remember': {
      if (change.requireCurrent !== undefined && typeof change.requireCurrent !== 'boolean') throw new ArgumentError('requireCurrent must be a boolean.')
      const write = scoped(taskKey, change.write), resolved = yield* resolveWrite(core, write)
      const call = yield* keyedRemember(core, write, resolved.declared)
      const stored = call?.held ?? (yield* storeWrite(core, write, resolved, nodeOf(core, write, undefined, unlooked), undefined, call?.key))
      const { id, receipt } = stored, reference = core.refOf(id)
      if (call?.held || stored.isReplay) yield* writeMissingDeclared(core, id, taskKey, resolved.declared)
      else yield* writeDeclared(core, id, resolved.declared)
      const node = yield* readOwn(core, reference, taskKey, 'reads')
      if (change.requireCurrent && !admits('current', validityOf(node), core.now())) throw changed()
      return present({ reference, revision: receipt?.revision ?? revisionOf(node), receipt })
    }
    case 'supersede': {
      const result = yield* supersedeSteps(core, { ...change, successor: scoped(taskKey, change.successor) }, true, cancel)
      if (!result.applied || !result.successor) throw changed()
      return present({ reference: result.successor, revision: result.revision, receipt: result.receipt })
    }
    case 'end': {
      onlyKnown('ending', change.ending, ['reason', 'at', 'successor', 'expectedRevision', 'operationKey'] satisfies (keyof Ending)[])
      if (typeof change.ending.expectedRevision !== 'string') throw changed()
      const { outcome, revision, receipt } = yield* end(core, taskKey, change.entry, change.ending)
      if (outcome !== 'ended' && !receipt?.replayed) throw changed()
      return present({ reference: change.entry, revision, receipt })
    }
    case 'confirm': {
      onlyKnown('confirmation', change.confirmation, ['outcome', 'at', 'note', 'expectedRevision', 'operationKey'] satisfies (keyof Confirmation)[])
      if (typeof change.confirmation.expectedRevision !== 'string') throw changed()
      const { outcome, revision, receipt } = yield* confirm(core, taskKey, change.entry, change.confirmation)
      if ((outcome === 'changed' || outcome === 'already-ended') && !receipt?.replayed) throw changed()
      return present({ reference: change.entry, revision, receipt })
    }
    case 'link':
    case 'relate': {
      const resolve = (ref: BatchRef) => {
        if (!('result' in ref)) return ref
        if (!Number.isInteger(ref.result) || !done[ref.result]) throw new ArgumentError('Expected the index of an earlier batch result.')
        return done[ref.result]!.reference
      }
      const from = resolve(change.from), to = resolve(change.to)
      if (change.kind === 'relate') return present({ reference: from, receipt: yield* relate(core, taskKey, from, to, change.relation, change.operationKey) })
      onlyKnown('how', change.how, ['kind', 'weight', 'symmetric'] satisfies (keyof NonNullable<typeof change.how>)[])
      yield* readOwn(core, from, taskKey, 'links')
      yield* link(core, from, to, change.how)
      return { reference: from }
    }
  }
}

export async function batch(base: GraphCore, taskKey: string, changes: readonly BatchChange[], cancel?: Cancel): Promise<BatchResult[]> {
  cancel?.signal?.throwIfAborted()
  if (isBlank(taskKey)) throw new ArgumentError('taskKey is blank')
  if (!base.store.atomic) throw new UnsupportedError('A batch needs an atomic graph store.')
  const pending = structuredClone(changes), done: BatchResult[] = []
  await base.store.atomic(function* (store) {
    const within: GraphCore = Object.create(base, { store: { value: store }, cleanup: { value: store } })
    const core = within.forCall(cancel)
    for (const change of pending) {
      cancel?.signal?.throwIfAborted()
      done.push(yield* apply(core, taskKey, change, done, cancel))
    }
    cancel?.signal?.throwIfAborted()
  }, cancel)
  return done
}
