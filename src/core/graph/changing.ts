import { checkedTime } from '../time.ts'
import { isBlank, trim } from '../text/search-terms.ts'
// What can be done to an entry once it is there, besides writing it again: to end it, to confirm it, and to say how it stands to
// another. Each is a number of steps, so that it can be one of several changes in a transaction.

import { ArgumentError, UnsupportedError } from '../errors.ts'
import { fingerprint } from '../keys.ts'
import { admits, type Confirmation, type ConfirmResult, type Ending, type EndResult, type MemoryRef, type Receipt, type Relation } from '../records.ts'
import { validityOf, type GraphConfirmResult, type GraphEndResult, type GraphReceipt, type Keyed } from '../store.ts'
import { idIn, type GraphCore } from './core.ts'
import { wait, type Steps } from './steps.ts'
import { heldFor, keyOf, readOwn, receiptOf, requireTypedLinks } from './writing.ts'

type Call = ReturnType<typeof keyOf>

/** What a keyed call did, or did the first time it was made. */
const outcomeOf = <T>(core: GraphCore, { value, replayed, receipt }: Keyed<T>): { value: T; receipt?: Receipt } => ({ value, ...(receipt && { receipt: receiptOf(core, receipt, replayed) }) })
const revisionIn = ({ revision }: { revision?: number }): { revision?: string } => (revision === undefined ? {} : { revision: String(revision) })

function expectedIn(expectedRevision: string | undefined): number | undefined {
  if (expectedRevision === undefined) return undefined
  const revision = idIn(expectedRevision)
  if (revision === undefined) throw new ArgumentError('The expected revision is not one this engine issued.')
  return revision
}

export function* end(core: GraphCore, taskKey: string, entry: MemoryRef, ending: Ending): Steps<EndResult> {
  const { reason, at, successor, expectedRevision, operationKey } = ending
  const call = operationKey === undefined ? undefined
    : keyOf(core, operationKey, taskKey, 'end', fingerprint('end', core.name, taskKey, entry.engine, entry.id, trim(reason ?? ''), at, successor?.engine, successor?.id, expectedRevision))
  return yield* endWith(core, taskKey, entry, ending, call)
}

function* endWith(core: GraphCore, taskKey: string, entry: MemoryRef, { reason, at: stated, successor: named, expectedRevision }: Ending, call: Call | undefined): Steps<EndResult> {
  const { name, store } = core
  if (typeof reason !== 'string' || !trim(reason)) throw new ArgumentError('An end states why: the reason is required.')
  if (!store.end) throw new UnsupportedError(`Memory engine '${name}' cannot end an entry with a reason: its store has no \`end\`, so the end would be dropped or applied without its guard.`)
  const answered = call && (yield* heldFor(core, call))
  if (answered) return { outcome: 'already-ended', revision: String(answered.revision), receipt: receiptOf(core, answered, true) }
  const held = yield* readOwn(core, entry, taskKey), successor = named && (yield* readOwn(core, named, taskKey))
  if (successor?.id === held.id) throw new ArgumentError(`Entry '${entry.id}' cannot be its own successor.`)
  const at = stated ?? successor?.validFrom ?? core.now()
  checkedTime(at)
  if (held.validFrom && at < held.validFrom) throw new ArgumentError(`Entry '${entry.id}' began at ${held.validFrom.toISOString()}, after the ${at.toISOString()} this would end it: an entry cannot end before it started.`)
  const expected = expectedIn(expectedRevision), ending = { id: held.id, reason: trim(reason), at, ...(successor && { by: successor.id }), ...(expected !== undefined && { expectedRevision: expected }) }
  const { value: result, receipt }: { value: GraphEndResult; receipt?: Receipt } = call ? outcomeOf(core, yield* wait(call.store.endKeyed(name, ending, call.key))) : { value: yield* wait(store.end(name, ending)) }
  switch (result.outcome) {
    case 'ended': case 'already-ended': return { outcome: result.outcome, ...revisionIn(result), ...(receipt && { receipt }) }
    case 'changed': return { outcome: 'changed', ...revisionIn(result) }
    case 'refused': {
      const other = (yield* wait(store.get(name, held.id)))?.supersededBy
      throw new Error(`Entry '${entry.id}' was already superseded by entry '${other}', and an entry has one successor. End it without a successor, or end that entry instead; nothing was written.`)
    }
    case 'missing': throw new ArgumentError(`Memory engine '${name}' has no entry '${entry.id}' to end.`)
  }
}

export function* confirm(core: GraphCore, taskKey: string, entry: MemoryRef, { outcome, at: stated, note, expectedRevision, operationKey }: Confirmation): Steps<ConfirmResult> {
  const { name, store } = core
  const call = operationKey === undefined ? undefined
    : keyOf(core, operationKey, taskKey, 'confirm', fingerprint('confirm', name, taskKey, entry.engine, entry.id, outcome === 'held' ? 'Held' : 'Failed', stated, note, expectedRevision))
  if (outcome !== 'held' && outcome !== 'failed') throw new ArgumentError(`A check comes out as 'held' or 'failed', and not as '${outcome}'.`)
  if (!store.confirm) throw new UnsupportedError(`Memory engine '${name}' cannot record a confirmation: its store has no \`confirm\`.`)
  if (outcome === 'failed' && isBlank(note)) throw new ArgumentError('A failed check states why: the note is required, and becomes the entry\'s reason.')
  const at = stated ?? core.now()
  checkedTime(at)
  if (outcome === 'failed') return yield* endWith(core, taskKey, entry, { reason: note!, at, ...(expectedRevision !== undefined && { expectedRevision }) }, call)
  const held = yield* readOwn(core, entry, taskKey, 'confirms'), expected = expectedIn(expectedRevision), confirming = { id: held.id, at, ...(expected !== undefined && { expectedRevision: expected }) }
  const { value: result, receipt }: { value: GraphConfirmResult; receipt?: Receipt } = call ? outcomeOf(core, yield* wait(call.store.confirmKeyed(name, confirming, call.key))) : { value: yield* wait(store.confirm(name, confirming)) }
  switch (result.outcome) {
    case 'stamped': case 'unchanged': return { outcome: result.outcome, ...revisionIn(result), ...(receipt && { receipt }) }
    case 'ended': return { outcome: 'already-ended', ...revisionIn(result) }
    case 'changed': return { outcome: 'changed', ...revisionIn(result) }
    case 'missing': throw new ArgumentError(`Memory engine '${name}' has no entry '${entry.id}' to confirm.`)
  }
}

export function* relate(core: GraphCore, taskKey: string, from: MemoryRef, to: MemoryRef, relation: Relation, operationKey: string | undefined): Steps<Receipt | undefined> {
  const { name, store } = core
  if (relation !== 'disputes' && relation !== 'amends') throw new ArgumentError(`A relation is 'disputes' or 'amends', and not '${relation}'.`)
  const call = operationKey === undefined ? undefined
    : keyOf(core, operationKey, taskKey, 'relate', fingerprint('relate', name, taskKey, from.engine, from.id, to.engine, to.id, relation === 'disputes' ? 'Disputes' : 'Amends'))
  requireTypedLinks(core)
  const answered: GraphReceipt | undefined = call && (yield* heldFor(core, call)), targetId = answered && core.owns(to) ? idIn(to.id) : undefined
  // the one that states it may have been replaced since, and that is no reason to refuse what was done
  if (answered && targetId !== undefined && (yield* wait(store.get(name, targetId)))) return receiptOf(core, answered, true)
  const source = yield* readOwn(core, from, taskKey, 'relates'), target = yield* readOwn(core, to, taskKey, 'relates')
  if (source.id === target.id) throw new ArgumentError(`Entry '${from.id}' cannot be related to itself.`)
  const now = core.now()
  for (const node of [source, target]) if (!admits('current', validityOf(node), now)) throw new ArgumentError(`Entry '${node.id}' is not valid now, and a relation holds between two live entries.`)
  if (!call) {
    yield* wait(store.linkMany(name, [{ from: source.id, to: target.id, kind: relation }]))
    return undefined
  }
  const { receipt } = outcomeOf(core, yield* wait(call.store.linkKeyed(name, source.id, target.id, relation, 1, call.key)))
  if (!receipt) throw new Error(`An entry of the relation was removed before it was written, so nothing was recorded and key '${call.key.key}' answers nothing.`)
  return receipt
}

export function* link(core: GraphCore, from: MemoryRef, to: MemoryRef, { kind, weight = 1, symmetric = false }: { kind?: string; weight?: number; symmetric?: boolean } = {}): Steps<void> {
  const { name, store } = core
  if (core.reserves(kind)) {
    throw new ArgumentError(`Memory engine '${name}' writes edges of kind '${kind}' itself, or one of its linking policies does, so an app link may not take it: its weight rule would meet the engine's on one row, and re-linking would rewrite it. Name a kind of your own (a verb from source to target, such as 'reminds-of'), or state a relation through \`relate\`.`)
  }
  if (!core.owns(from) || !core.owns(to)) throw new ArgumentError(`Memory engine '${name}' links only its own entries; got '${from.engine}' and '${to.engine}'. A link across engines would connect whichever of this engine's nodes share those ids.`)
  const [a, b] = [idIn(from.id), idIn(to.id)]
  if (a === undefined || b === undefined) throw new ArgumentError(`Memory engine '${name}' addresses nodes by numeric id; got '${from.id}' and '${to.id}'.`)
  if (a === b) throw new ArgumentError(`Entry '${from.id}' cannot be linked to itself.`)
  const left = yield* wait(store.get(name, a))
  if (!left) throw new ArgumentError(`Memory engine '${name}' has no entry '${from.id}'.`)
  const right = yield* wait(store.get(name, b))
  if (!right) throw new ArgumentError(`Memory engine '${name}' has no entry '${to.id}'.`)
  if (left.taskKey !== right.taskKey) {
    throw new ArgumentError(`Memory engine '${name}' cannot link across tasks: '${from.id}' is in task '${left.taskKey}' and '${to.id}' is in task '${right.taskKey}'. A task is the isolation boundary of every read, so an edge across one could never be traversed. Put both facts in one task, or keep the association in your own data.`)
  }
  yield* wait(store.linkMany(name, [{ from: a, to: b, ...(kind !== undefined && { kind }), weight, symmetric }]))
}
