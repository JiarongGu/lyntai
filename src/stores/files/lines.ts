// The lines of a graph's journals, one JSON object each. A line states the whole state of one record, so the last line of a record
// counts. A number that is not finite is written as a string.
//
// The .NET library reads and writes the same lines, except `said` and `note`. It skips these and doesn't rewrite a journal that has
// one, so nothing of them is lost there. They are written only for what it doesn't have.

import { finiteDifficulty, finiteStability, finiteWeight } from '../../core/finite.ts'
import { compareOrdinal } from '../../core/keys.ts'
import type { OperationKind, OperationOutcome, Signals } from '../../core/records.ts'
import type { GraphReceipt, Review, TypedLink } from '../../core/store.ts'
import { ownSignals } from '../graph-state.ts'
import type { Edge, EntryRecord, EntryState, TaskNote, Totals } from '../graph-state.ts'
import { timeOf, timeText, Unreadable } from './record.ts'

/** 2 added the ends and confirmations of calls with a key, which 1 would misread. A journal of version 1 is read as it is. */
export const journalVersion = 2

/** What a link has that the .NET library doesn't keep. */
export type Said = TypedLink & Pick<Edge, 'note' | 'seen' | 'derived'>
/** Fields that end an entry, and the revision they came with, for a file that wasn't written yet. */
export type Ended = Pick<EntryRecord, 'id' | 'revision' | 'endedReason' | 'supersededBy' | 'supersededAt' | 'validTo'>
export type Confirmed = Required<Pick<EntryRecord, 'id' | 'revision' | 'confirmedAt'>>

export type GraphLine =
  | { is: 'header'; version: number; engine?: string; highest: number }
  | { is: 'totals'; engine: string; totals: Totals }
  | { is: 'node'; id: number; state: EntryState }
  | { is: 'edge'; edge: Edge }
  | { is: 'unedge'; link: TypedLink }
  | { is: 'said'; said: Said }
  | { is: 'subjects'; engine: string; nodeId: number; subjects: string[] }
  | { is: 'review'; review: Review }
  | { is: 'receipt'; engine: string; receipt: GraphReceipt }
  | { is: 'ended'; ended: Ended }
  | { is: 'confirmed'; confirmed: Confirmed }
  | { is: 'note'; note: TaskNote }
  /** Lines that count all together or not at all. */
  | { is: 'commit'; lines: { line: GraphLine; text: string }[] }

// ——— writing ———

const kinds: OperationKind[] = ['remember', 'relate', 'confirm', 'end', 'supersede']
const outcomes: OperationOutcome[] = ['created', 'refreshed', 'applied']

// .NET doesn't read a line with half of a surrogate pair
const encode = (fields: unknown): string => JSON.stringify(fields, (_, value: unknown) => {
  // Node 24 can emit the original integer token without a round trip through a double.
  if (typeof value === 'bigint') return (JSON as JSON & { rawJSON(text: string): unknown }).rawJSON(value.toString())
  return typeof value === 'string' ? value.toWellFormed() : value
})
const number = (value: number): number | string => (Number.isFinite(value) ? value : String(value))
const marks = ({ position, ordinal, chars, at }: Totals): Record<string, unknown> => ({ position: number(position), ordinal, chars, at: timeText(at) })
const signalsOf = (signals: Signals): Record<string, unknown> | null => {
  const names = Object.keys(signals)
  return names.length === 0 ? null : Object.fromEntries(names.sort(compareOrdinal).map((name) => [name, number(signals[name]!)]))
}

export const lineOf = {
  header: (engine: string, highest: number): string => encode({ lyntai: journalVersion, engine, ids: highest }),
  totals: (engine: string, totals: Totals): string => encode({ totals: engine, ...marks(totals) }),
  node: (id: number, state: EntryState): string => encode({
    node: id, recalls: state.recallCount, stability: number(state.stability), difficulty: number(state.difficulty), ...marks(state), signals: signalsOf(state.signals),
    provenance: { retrievability: state.provenanceRetrievability, salience: state.provenanceSalience },
  }),
  edge: (edge: Edge): string => encode({ edge: [edge.from, edge.to, edge.kind], weight: number(edge.weight), ...marks(edge), ...(!edge.connects && { connects: false }) }),
  unedge: ({ from, to, kind }: TypedLink): string => encode({ unedge: [from, to, kind] }),
  said: ({ from, to, kind, note, seen, derived }: Said): string => encode({ said: [from, to, kind], note, seen, derived }),
  subjects: (engine: string, nodeId: number, subjects: readonly string[]): string => encode({ subjects: nodeId, engine, list: subjects }),
  receipt: (engine: string, r: GraphReceipt): string => encode({
    receipt: r.key, engine, task: r.taskKey, kind: kinds.indexOf(r.kind), fingerprint: r.fingerprint, entry: r.nodeId, revision: r.revision, outcome: outcomes.indexOf(r.outcome), at: timeText(r.at.getTime()), expires: timeText(r.expiresAt.getTime()),
  }),
  ended: ({ id, endedReason, supersededBy, supersededAt, revision, validTo }: Ended): string => encode({
    ended: id, reason: endedReason ?? null, by: supersededBy ?? null, at: supersededAt === undefined ? null : timeText(supersededAt), revision, ...(validTo !== undefined && { validTo: timeText(validTo) }),
  }),
  confirmed: ({ id, confirmedAt, revision }: Confirmed): string => encode({ confirmed: id, at: timeText(confirmedAt), revision }),
  note: ({ engine, taskKey, name, value }: TaskNote): string => encode({ note: name, engine, task: taskKey, value: value ?? null }),
  commit: (lines: readonly string[]): string => `{"commit":[${lines.join(',')}]}`,
  review: (r: Review): string => encode({
    review: r.id, engine: r.engine, node: r.nodeId, batch: r.batchId, at: timeText(r.createdAt.getTime()), preAge: number(r.preAge), preStability: number(r.preStability), preDifficulty: number(r.preDifficulty), preStrength: number(r.preStrength),
    preStrengthAge: number(r.preStrengthAge), grade: r.reviewGrade === undefined ? null : number(r.reviewGrade), postStability: number(r.postStability), postDifficulty: number(r.postDifficulty), retrievability: r.provenanceRetrievability, verified: r.verified ?? null,
  }),
}

// ——— reading ———

type Fields = Record<string, unknown>

/** What a line holds. Throws `Unreadable` for anything else. */
export function parseLine(value: unknown): GraphLine {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Unreadable('a line of a graph is a JSON object')
  const o = value as Fields
  const has = (name: string): boolean => Object.hasOwn(o, name)
  // by the first of these that it has: a line of one kind can have a field that is named like another
  if (has('lyntai')) return { is: 'header', version: whole(o, 'lyntai'), ...(typeof o.engine === 'string' && { engine: o.engine }), highest: has('ids') ? whole(o, 'ids') : 0 }
  if (has('commit')) return { is: 'commit', lines: list(o, 'commit').map((inner) => ({ line: parseLine(inner), text: encode(inner) })) }
  if (has('ended')) {
    const reason = orNull(o, 'reason', string)
    const by = orNull(o, 'by', whole)
    const at = orNull(o, 'at', time)
    return { is: 'ended', ended: { id: whole(o, 'ended'), revision: whole(o, 'revision'), ...(reason !== undefined && { endedReason: reason }), ...(by !== undefined && { supersededBy: by }), ...(at !== undefined && { supersededAt: at }), ...(has('validTo') && { validTo: time(o, 'validTo') }) } }
  }
  if (has('confirmed')) return { is: 'confirmed', confirmed: { id: whole(o, 'confirmed'), confirmedAt: time(o, 'at'), revision: whole(o, 'revision') } }
  if (has('receipt')) {
    return {
      is: 'receipt', engine: string(o, 'engine'),
      receipt: {
        key: string(o, 'receipt'), taskKey: string(o, 'task'), kind: named(kinds, o, 'kind'), fingerprint: string(o, 'fingerprint'), nodeId: whole(o, 'entry'), revision: whole(o, 'revision'), outcome: named(outcomes, o, 'outcome'),
        at: new Date(time(o, 'at')), expiresAt: new Date(time(o, 'expires')),
      },
    }
  }
  if (has('totals')) return { is: 'totals', engine: string(o, 'totals'), totals: marksOf(o) }
  if (has('unedge')) return { is: 'unedge', link: link(o, 'unedge') }
  if (has('edge')) return { is: 'edge', edge: { ...link(o, 'edge'), weight: finiteWeight(double(o, 'weight')), ...marksOf(o), connects: has('connects') ? boolean(o, 'connects') : true } }
  if (has('subjects')) return { is: 'subjects', engine: string(o, 'engine'), nodeId: whole(o, 'subjects'), subjects: strings(o, 'list') }
  // before `node`, which a review has too
  if (has('review')) {
    const grade = orNull(o, 'grade', double)
    const verified = orNull(o, 'verified', boolean)
    return {
      is: 'review',
      review: {
        id: whole(o, 'review'), engine: string(o, 'engine'), nodeId: whole(o, 'node'), batchId: string(o, 'batch'), createdAt: new Date(time(o, 'at')), preAge: double(o, 'preAge'), preStability: finiteStability(double(o, 'preStability')),
        preDifficulty: finiteDifficulty(double(o, 'preDifficulty')), preStrength: double(o, 'preStrength'), preStrengthAge: double(o, 'preStrengthAge'), postStability: finiteStability(double(o, 'postStability')),
        postDifficulty: finiteDifficulty(double(o, 'postDifficulty')), provenanceRetrievability: bits(o, 'retrievability'), ...(grade !== undefined && { reviewGrade: grade }), ...(verified !== undefined && { verified }),
      },
    }
  }
  if (has('node')) {
    const provenance = object(o, 'provenance')
    const signals = orNull(o, 'signals', object) ?? {}
    return {
      is: 'node', id: whole(o, 'node'),
      state: {
        recallCount: whole(o, 'recalls'), stability: finiteStability(double(o, 'stability')), difficulty: finiteDifficulty(double(o, 'difficulty')), ...marksOf(o), signals: ownSignals(Object.fromEntries(Object.keys(signals).map((name) => [name, double(signals, name)]))),
        provenanceRetrievability: bits(provenance, 'retrievability'), provenanceSalience: bits(provenance, 'salience'),
      },
    }
  }
  if (has('said')) return { is: 'said', said: { ...link(o, 'said'), ...(has('note') && { note: string(o, 'note') }), ...(has('seen') && { seen: string(o, 'seen') }), ...(has('derived') && boolean(o, 'derived') && { derived: true }) } }
  if (has('note')) {
    const text = orNull(o, 'value', string)
    return { is: 'note', note: { engine: string(o, 'engine'), taskKey: string(o, 'task'), name: string(o, 'note'), ...(text !== undefined && { value: text }) } }
  }
  throw new Unreadable('the line holds no record of a graph')
}

function field<T>(what: string, is: (value: unknown) => value is T): (o: Fields, name: string) => T {
  return (o, name) => {
    const value = Object.hasOwn(o, name) ? o[name] : undefined
    if (!is(value)) throw new Unreadable(`'${name}' of a line must be ${what}`)
    return value
  }
}
const string = field('a string', (value) => typeof value === 'string')
const boolean = field('true or false', (value) => typeof value === 'boolean')
const bits = field('an integer', (value): value is number | bigint => typeof value === 'bigint' || Number.isSafeInteger(value))
const whole = field('an integer', (value): value is number => Number.isInteger(value))
const list = field('a list', (value): value is unknown[] => Array.isArray(value))
const strings = field('a list of strings', (value): value is string[] => Array.isArray(value) && value.every((text) => typeof text === 'string'))
const object = field('an object', (value): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value))
const doubleText = field('a number', (value): value is number | string => typeof value === 'number' || value === 'NaN' || value === 'Infinity' || value === '-Infinity')
const double = (o: Fields, name: string): number => Number(doubleText(o, name))
const time = (o: Fields, name: string): number => timeOf(string(o, name))

/** A field that has to be there and can be `null`. */
const orNull = <T>(o: Fields, name: string, read: (o: Fields, name: string) => T): T | undefined => (Object.hasOwn(o, name) && o[name] === null ? undefined : read(o, name))

function named<T>(names: readonly T[], o: Fields, name: string): T {
  const value = names[whole(o, name)]
  if (value === undefined) throw new Unreadable(`'${name}' of a line is unknown`)
  return value
}

const marksOf = (o: Fields): Totals => ({ position: double(o, 'position'), ordinal: whole(o, 'ordinal'), chars: whole(o, 'chars'), at: time(o, 'at') })

function link(o: Fields, name: string): TypedLink {
  const ends = list(o, name) as unknown as Fields
  return { from: whole(ends, '0'), to: whole(ends, '1'), kind: string(ends, '2') }
}
