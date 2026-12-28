// Ending what holds needs somebody's word. A proposal, such as a model's, is put to those who decide, and applied to nothing but the
// entry as it was read.

import type { MemoryEngine, MemoryView } from './engine.ts'
import { ArgumentError, isCallerMistake, KeyConflictError, UnsupportedError } from './errors.ts'
import { isStopped, type Cancel } from './models.ts'
import { hasEndedBy, refKey, type MemoryRef, type MemoryWrite, type ViewItem } from './records.ts'
import { isBlank, trim } from './text/search-terms.ts'

/** An entry to end. `revision` is the one that was read, and it ends only while it is at that. */
export interface ChangeTarget {
  reference: MemoryRef
  revision: string
}

/** What somebody has to decide on, as it would be applied. */
export interface ChangeRequest {
  kind: 'supersede' | 'end'
  taskKey: string
  targets: readonly ChangeTarget[]
  /** Text of the new entry, for `'supersede'`. */
  claim?: string
  reason: string
  evidence?: string
  /** The entry that takes their place. For `'supersede'` it is stored by now, and replaces nothing until this is approved. */
  successor?: MemoryRef
  /** When they ended, if that was stated. Otherwise the start of the successor, or now. */
  at?: Date
  /** The write of the new entry, for `'supersede'`. */
  write?: MemoryWrite
}

/** `reason` is read by whoever proposed it, so say what to do about it. */
export interface ChangeDecision {
  approved: boolean
  reason?: string
}

/** Decides on a proposal. Answering nothing or throwing refuses. */
export type Approver = (request: ChangeRequest, cancel?: Cancel) => Promise<ChangeDecision | undefined>

/**
 * `changed` means that an entry isn't as it was read, `already-ended` that nothing was left to do, and `refused` that it can't be
 * applied, whoever approves. An entry ends only with `applied`; of several, some may have ended before one was refused or had
 * changed, and `message` says so.
 */
export type ChangeStatus = 'applied' | 'denied' | 'no-approver' | 'changed' | 'already-ended' | 'refused'

export interface ChangeResult {
  status: ChangeStatus
  /** Why, in words a model can act on. */
  message: string
  /** The new entry, stored whatever was decided, or the one named in `by`. */
  successor?: MemoryRef
  /** The current revision of each entry that isn't as it was read. */
  revisions?: { reference: MemoryRef; revision: string }[]
}

export interface EndProposal {
  taskKey: string
  entry: MemoryRef
  /** As it was read. */
  revision: string
  /** Stored with the entry. */
  reason: string
  /** For those who decide. It isn't stored. */
  evidence?: string
  /** The entry that took its place. */
  by?: MemoryRef
  /** Defaults to the start of `by`, or now. */
  at?: Date
}

export interface SupersedeProposal {
  /** Stored in any case. Names what it replaces in `targets`, and not in `supersedes`. */
  write: MemoryWrite
  targets: readonly ChangeTarget[]
  reason: string
  evidence?: string
}

export interface ChangeGate {
  end(engine: MemoryEngine, proposal: EndProposal, cancel?: Cancel): Promise<ChangeResult>
  supersede(engine: MemoryEngine, proposal: SupersedeProposal, cancel?: Cancel): Promise<ChangeResult>
}

/** Whether an engine said no, rather than failed: such an error has words for the caller, and no code of a system or a database. */
export const isRefusal = (error: unknown): error is Error =>
  isCallerMistake(error) || error instanceof UnsupportedError || error instanceof KeyConflictError
  || (error instanceof Error && Object.getPrototypeOf(error) === Error.prototype && !('code' in error))

const kept = 'new entry is stored, live, and replaces nothing.'

/** Puts changes to all approvers in turn. All have to approve, and the first refusal decides. Without approvers nothing ends. */
export function changeGate(approvers: Iterable<Approver>): ChangeGate {
  const all = [...approvers]

  async function run(engine: MemoryEngine, { targets, reason: stated, successor: named, ...rest }: Omit<ChangeRequest, 'claim'>, cancel?: Cancel): Promise<ChangeResult> {
    cancel?.signal?.throwIfAborted()
    if (targets.length === 0) return { status: 'refused', message: 'Name the entry to end.' }
    if (isBlank(stated)) return { status: 'refused', message: 'Say why: a reason is required.' }
    if (targets.some(({ revision }) => isBlank(revision))) return { status: 'refused', message: 'Pass the revision you read for each entry, from the recall that returned it: an approval is bound to it.' }
    const { taskKey, write, at } = rest, reason = trim(stated)
    // that somebody observed something doesn't depend on what it ends
    const successor = write ? (await engine.remember(write, cancel)).reference : named, about = { ...(successor && { successor }) }
    const refused = await refusal(engine, taskKey, targets, successor, write !== undefined, at, cancel)
    if (refused !== undefined) return { status: 'refused', message: refused, ...about }

    if (all.length === 0) return { status: 'no-approver', message: `No approver is registered, so nothing was ended${write ? `; the ${kept}` : '.'}`, ...about }
    const request: ChangeRequest = { ...rest, targets, reason, ...about, ...(write && { claim: write.content }) }
    for (const approve of all) {
      let decision: ChangeDecision | undefined
      try {
        decision = await approve(request, cancel)
        cancel?.signal?.throwIfAborted()
      } catch (error) {
        // whoever can't answer hasn't approved
        cancel?.signal?.throwIfAborted()
      }
      if (decision?.approved !== true) return { status: 'denied', message: `Not approved: ${decision?.reason || 'the approver gave no answer.'}${write ? ` The ${kept}` : ''}`, ...about }
    }
    return { ...await apply(engine, taskKey, targets, successor, reason, at, cancel), ...about }
  }

  return {
    end: (engine, { taskKey, entry, revision, reason, evidence, by, at }, cancel) =>
      run(engine, { kind: 'end', taskKey, targets: [{ reference: entry, revision }], reason, ...(evidence !== undefined && { evidence }), ...(by && { successor: by }), ...(at && { at }) }, cancel),
    async supersede(engine, { write, targets, reason, evidence }, cancel) {
      if (write.supersedes && write.supersedes.length > 0) throw new ArgumentError('A write put to the gate names its predecessors as targets, not as `supersedes`.')
      return run(engine, { kind: 'supersede', taskKey: write.taskKey, targets, reason, write, ...(evidence !== undefined && { evidence }) }, cancel)
    },
  }
}

/** Why the engine would refuse it after all, so that nobody is asked about what can't be applied. An engine without a view says so itself, later. */
async function refusal(engine: MemoryEngine, taskKey: string, targets: readonly ChangeTarget[], successor: MemoryRef | undefined, isStored: boolean, at: Date | undefined, cancel?: Cancel): Promise<string | undefined> {
  if (!engine.holdsView || !engine.viewOf) return undefined
  const view = engine.viewOf(taskKey), next = successor && await readIn(view, successor, cancel), validity = next?.item.validity
  // the same words again are the entry that was there, and that one may have ended. One that is yet to begin can take a place
  if (isStored && validity && (next!.standing === 'ended' || (validity.from ? hasEndedBy(validity, validity.from) : validity.endedReason !== undefined))) {
    return `The new claim is entry '${successor!.id}', already held, and it has ended${validity.endedReason !== undefined ? ` ("${validity.endedReason}")` : ''}, so it cannot replace anything. Nothing was ended and no approver was asked. An ended entry stays ended: state the claim in other words.`
  }
  const instant = at ?? validity?.from
  for (const { reference } of targets) {
    const held = await readIn(view, reference, cancel), began = held?.item.validity?.from
    if (!held || !began) continue
    if (instant ? instant < began : held.standing === 'not-yet-valid') {
      return `Entry '${reference.id}' began at ${roundTrip(began)}, after the ${instant ? roundTrip(instant) : 'now'} this would end it: an entry cannot end before it started. Nothing was ended and no approver was asked.`
    }
  }
  return undefined
}

/** One entry, whether or not it holds, and nothing is learned from that. */
const readIn = async (view: MemoryView, reference: MemoryRef, cancel?: Cancel): Promise<ViewItem | undefined> => (await view.expand(reference, { hops: 0, validity: 'history' }, cancel)).items[0]

/** A time to the last digit, as .NET has it: `2026-11-15T09:30:00.0000000+00:00`. */
export const roundTrip = (at: Date): string => at.toISOString().replace('Z', '0000+00:00')

async function apply(engine: MemoryEngine, taskKey: string, targets: readonly ChangeTarget[], successor: MemoryRef | undefined, reason: string, at: Date | undefined, cancel?: Cancel): Promise<ChangeResult> {
  if (!engine.end) return { status: 'refused', message: `Memory '${engine.name}' cannot end an entry, so nothing was ended.` }
  const changed = new Map<string, { reference: MemoryRef; revision: string }>()
  let ended = 0, already = 0
  for (const { reference, revision } of targets) {
    try {
      const result = await engine.end(taskKey, reference, { reason, expectedRevision: revision, ...(successor && { successor }), ...(at && { at }) }, cancel)
      if (result.outcome === 'ended') ended++
      else if (result.outcome === 'already-ended') already++
      else changed.set(refKey(reference), { reference, revision: result.revision ?? '' })
    } catch (error) {
      if (isStopped(cancel) || !isRefusal(error)) throw error
      return { status: 'refused', message: `Refused: ${error.message}${ended > 0 ? ` (${ended} earlier end(s) in this proposal had already applied.)` : ''}`, ...(changed.size > 0 && { revisions: [...changed.values()] }) }
    }
  }
  if (changed.size > 0) {
    const isOne = changed.size === 1
    return {
      status: 'changed', revisions: [...changed.values()],
      message: `${changed.size} entr${isOne ? 'y has' : 'ies have'} changed since you read ${isOne ? 'it' : 'them'}, so ${isOne ? 'it was' : 'they were'} not ended; read again and propose again.${ended > 0 ? ` ${ended} other end(s) applied.` : ''}`,
    }
  }
  return ended === 0 && already > 0 ? { status: 'already-ended', message: 'Already ended; nothing changed.' } : { status: 'applied', message: `Ended ${ended}.` }
}
