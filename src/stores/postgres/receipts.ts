// Calls with a key, whose receipt is written in the transaction of what they do, and supersessions, which do all or nothing.

import { ArgumentError, KeyConflictError } from '../../core/errors.ts'
import type { OperationKind, OperationOutcome } from '../../core/records.ts'
import type { GraphEndResult, GraphNodeWrite, GraphPredecessor, GraphPredecessorResult, GraphReceipt, GraphSupersedeResult, Keyed, OperationKey } from '../../core/store.ts'
import { numberOrNone, present, timeOf, timeOrNone } from './client.ts'
import type { Database, Row, Sql } from './client.ts'
import * as statements from './graph-sql.ts'

// as the .NET library numbers them
const kinds: OperationKind[] = ['remember', 'relate', 'confirm', 'end', 'supersede']
const outcomes: OperationOutcome[] = ['created', 'refreshed', 'applied']

/** What a call wrote: the entry it is about, where that stands now, and how it came there. */
export interface Landed {
  nodeId: number
  revision: number
  outcome: OperationOutcome
}

export async function readReceipt(sql: Sql, engine: string, taskKey: string, key: string, now: Date): Promise<GraphReceipt | undefined> {
  const [row] = await sql.all(statements.receiptByKey, { engine, taskKey, key, now })
  return row && {
    key, taskKey, kind: kinds[Number(row.kind)]!, fingerprint: row.fingerprint as string, at: timeOf(row.created_at), expiresAt: timeOf(row.expires_at),
    nodeId: Number(row.node_id), revision: Number(row.revision), outcome: outcomes[Number(row.outcome)]!,
  }
}

/** The receipt of the same call. Throws if the key belongs to another one. */
async function replayOf(sql: Sql, engine: string, { key, taskKey, kind, fingerprint, at }: OperationKey): Promise<GraphReceipt | undefined> {
  const held = await readReceipt(sql, engine, taskKey, key, at)
  if (held && (held.kind !== kind || held.fingerprint !== fingerprint)) throw new KeyConflictError(key, taskKey, held.kind)
  return held
}

/** `undefined` if another call wrote one for this key in the meantime. */
async function writeReceipt(sql: Sql, engine: string, key: OperationKey, { nodeId, revision, outcome }: Landed): Promise<GraphReceipt | undefined> {
  const written = await sql.run(statements.insertReceipt, {
    engine, taskKey: key.taskKey, key: key.key, operation: kinds.indexOf(key.kind), fingerprint: key.fingerprint, nodeId, revision, outcome: outcomes.indexOf(outcome), at: key.at, expiresAt: key.expiresAt,
  })
  return written === 0 ? undefined : { key: key.key, taskKey: key.taskKey, kind: key.kind, fingerprint: key.fingerprint, at: new Date(key.at), expiresAt: new Date(key.expiresAt), nodeId, revision, outcome }
}

async function winnerOf(sql: Sql, engine: string, key: OperationKey): Promise<GraphReceipt> {
  const winner = await replayOf(sql, engine, key)
  if (!winner) throw new Error(`The operation key '${key.key}' was written by another call and expired before it could be read; repeat the call.`)
  return winner
}

/** Do the work once for a key. A repeated call gets `replay` of the receipt, and so does the later of two at the same time, whose work is undone. */
export const keyed = <T>(db: Database, engine: string, key: OperationKey, replay: (held: GraphReceipt) => T, work: (sql: Sql) => Promise<{ value: T; landed?: Landed }>): Promise<Keyed<T>> =>
  db.transaction(async (within) => {
    const replayed = (receipt: GraphReceipt): Keyed<T> => ({ value: replay(receipt), replayed: true, receipt })
    await within.run(statements.purgeReceipts, { engine, now: key.at })
    const held = await replayOf(within, engine, key)
    if (held) return replayed(held)
    const { value, landed } = await work(within)
    if (!landed) {
      // it may have done nothing because the same call had just done it
      const won = await replayOf(within, engine, key)
      return won ? replayed(won) : { value, replayed: false }
    }
    const receipt = await writeReceipt(within, engine, key, landed)
    if (receipt) return { value, replayed: false, receipt }
    await within.rollback()
    return replayed(await winnerOf(within, engine, key))
  })

const lives = (state: Row): boolean => Number(state.successor_lives) === 1
/** Where the end of an entry stands. */
export const stateOf = async (sql: Sql, engine: string, id: number): Promise<Row | undefined> => (await sql.all(statements.endState, { id, engine }))[0]

/** Why an end wrote nothing. */
export async function refusalOf(sql: Sql, engine: string, id: number, expected: number | undefined, by: number | undefined): Promise<GraphEndResult> {
  const state = await stateOf(sql, engine, id)
  if (!state) return { outcome: 'missing' }
  const revision = Number(state.revision)
  const successor = numberOrNone(state.superseded_by)
  if (expected !== undefined && expected !== revision) return { outcome: 'changed', revision }
  if (by !== undefined && successor !== undefined && successor !== by && lives(state)) return { outcome: 'refused', revision }
  return { outcome: state.ended_reason === null ? 'changed' : 'already-ended', revision }
}

/** `upsert` stores the successor, and tells its ID and revision. */
export async function supersedeWith(db: Database, successor: GraphNodeWrite, predecessors: readonly GraphPredecessor[], reason: string | undefined, at: Date, key: OperationKey | undefined,
  upsert: (sql: Sql) => Promise<{ id: number; revision: number }>): Promise<GraphSupersedeResult> {
  const { engine } = successor
  if (predecessors.length === 0 || new Set(predecessors.map((p) => p.id)).size !== predecessors.length) throw new ArgumentError('A supersession names at least one predecessor, and each only once.')
  return db.transaction(async (within) => {
    if (key) {
      await within.run(statements.purgeReceipts, { engine, now: key.at })
      const held = await replayOf(within, engine, key)
      if (held) return replayedSupersession(within, engine, held, predecessors)
    }

    const { id, revision } = await upsert(within)
    const stored = await stateOf(within, engine, id)
    const start = timeOrNone(stored?.valid_from ?? null) ?? at
    const isOver = stored !== undefined && hasEndedBy(stored, start)
    const results: GraphPredecessorResult[] = []
    for (const predecessor of predecessors) results.push(await endOne(within, engine, id, predecessor, reason, start, isOver))

    if (results.some((result) => result.standing !== 'ended')) {
      await within.rollback()
      const won = key && await replayOf(within, engine, key)
      if (won) return replayedSupersession(within, engine, won, predecessors)
      return {
        applied: false, replayed: false,
        predecessors: results.map((result, i) => (result.standing === 'ended' ? { id: result.id, standing: 'unmoved', revision: predecessors[i]!.expectedRevision ?? result.revision! - 1 } : result)),
      }
    }

    const receipt = key && await writeReceipt(within, engine, key, { nodeId: id, revision, outcome: 'applied' })
    if (key && !receipt) {
      await within.rollback()
      return replayedSupersession(within, engine, await winnerOf(within, engine, key), predecessors)
    }
    return present({ applied: true, successorId: id, successorRevision: revision, predecessors: results, replayed: false, receipt })
  })
}

function hasEndedBy(state: Row, start: Date): boolean {
  const [supersededAt, validTo] = [timeOrNone(state.superseded_at), timeOrNone(state.valid_to)]
  return state.ended_reason !== null || (supersededAt !== undefined && supersededAt <= start) || (validTo !== undefined && validTo <= start)
}

async function endOne(sql: Sql, engine: string, successor: number, { id, expectedRevision }: GraphPredecessor, reason: string | undefined, start: Date, isSuccessorOver: boolean): Promise<GraphPredecessorResult> {
  const state = await stateOf(sql, engine, id)
  if (!state) return { id, standing: 'missing' }
  const revision = Number(state.revision)
  if (id === successor || isSuccessorOver) return { id, standing: 'refused', revision }
  if ((expectedRevision !== undefined && expectedRevision !== revision) || (reason !== undefined && state.ended_reason !== null)) return { id, standing: 'changed', revision }
  const other = numberOrNone(state.superseded_by)
  const began = timeOrNone(state.valid_from)
  if ((other !== undefined && other !== successor && lives(state)) || (began && start < began)) return { id, standing: 'refused', revision }
  const [landed] = await sql.all(reason === undefined ? statements.supersedePredecessor : statements.endNode, { id, engine, reason, by: successor, at: start, expected: expectedRevision })
  if (landed) return { id, standing: 'ended', revision: Number(landed.revision) }
  // somebody wrote between the look at it and the end
  const { outcome, ...now } = await refusalOf(sql, engine, id, expectedRevision, successor)
  return { id, standing: outcome === 'refused' || outcome === 'missing' ? outcome : 'changed', ...now }
}

async function replayedSupersession(sql: Sql, engine: string, held: GraphReceipt, predecessors: readonly GraphPredecessor[]): Promise<GraphSupersedeResult> {
  const results: GraphPredecessorResult[] = []
  for (const { id } of predecessors) {
    const state = await stateOf(sql, engine, id)
    results.push(state ? { id, standing: numberOrNone(state.superseded_by) === held.nodeId ? 'ended' : 'changed', revision: Number(state.revision) } : { id, standing: 'missing' })
  }
  return { applied: true, successorId: held.nodeId, successorRevision: held.revision, predecessors: results, replayed: true, receipt: held }
}
