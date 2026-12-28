// The lines of a journal and the file they are in: each kind of line round trips, a torn end is kept if it can be read and put
// aside if not, and a line that can't be read keeps the file from being rewritten.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { InvalidDataError } from '../../src/core/errors.ts'
import type { Review } from '../../src/core/store.ts'
import type { Edge, EntryState, Totals } from '../../src/stores/graph-state.ts'
import { Journal } from '../../src/stores/files/journal.ts'
import { journalVersion, lineOf, parseLine } from '../../src/stores/files/lines.ts'
import type { GraphLine } from '../../src/stores/files/lines.ts'
import { Unreadable } from '../../src/stores/files/record.ts'
import type { FileRoot } from '../../src/stores/files/root.ts'
import { linesIn, read, TestFolder } from './folder.ts'

const when = Date.parse('2026-09-23T10:30:00+08:00')
const day = 86_400_000

function roundTrip(line: string): GraphLine {
  assert.ok(!line.includes('\n'))
  return parseLine(JSON.parse(line))
}

// ——— lines ———

const state: EntryState = { recallCount: 3, stability: 7, difficulty: 5, position: 12.5, ordinal: 7, chars: 900, at: when, signals: {}, provenanceRetrievability: 1, provenanceSalience: 2 }

for (const awkward of [0.1 + 0.2, Number.MIN_VALUE, 1e308, NaN, Infinity, -Infinity]) {
  test(`the state of an entry round trips exactly, but a signal that isn't finite is dropped and a stability is unset: ${awkward}`, () => {
    const back = roundTrip(lineOf.node(42, { ...state, stability: awkward, signals: { salience: awkward } }))

    const isFinite = Number.isFinite(awkward)
    assert.deepEqual(back, { is: 'node', id: 42, state: { ...state, stability: isFinite ? awkward : 0, signals: isFinite ? { salience: awkward } : {} } })
  })
}

const edge: Edge = { from: 3, to: 9, kind: '', weight: 2.5, position: 11, ordinal: 4, chars: 99, at: when, connects: true }

test('a weight or a difficulty that isn\'t finite loads as none', () => {
  assert.deepEqual(roundTrip(lineOf.edge({ ...edge, weight: NaN })), { is: 'edge', edge: { ...edge, weight: 1 } })
  assert.deepEqual(roundTrip(lineOf.node(42, { ...state, difficulty: Infinity })), { is: 'node', id: 42, state })
})

test('an end round trips with and without a successor and as an older version wrote it, and so does a confirmation', () => {
  const alone = { id: 42, endedReason: 'moved', revision: 7, validTo: when }
  const replaced = { id: 42, supersededBy: 43, supersededAt: when, revision: 8, validTo: when + day }

  assert.deepEqual(roundTrip(lineOf.ended(alone)), { is: 'ended', ended: alone })
  assert.deepEqual(roundTrip(lineOf.ended(replaced)), { is: 'ended', ended: replaced })
  assert.deepEqual(roundTrip('{"ended":42,"reason":"moved","by":43,"at":"2026-09-23T10:30:00.0000000+08:00","revision":6}'),
    { is: 'ended', ended: { id: 42, endedReason: 'moved', supersededBy: 43, supersededAt: when, revision: 6 } })
  assert.deepEqual(roundTrip(lineOf.confirmed({ id: 42, confirmedAt: when, revision: 9 })), { is: 'confirmed', confirmed: { id: 42, confirmedAt: when, revision: 9 } })
})

const review: Review = {
  id: 5, engine: 'e', nodeId: 3, batchId: randomUUID(), createdAt: new Date(when), preAge: 1.5, preStability: 2, preDifficulty: 5, preStrength: 0.5, preStrengthAge: 0.25, postStability: 3, postDifficulty: 4.5, provenanceRetrievability: 1, verified: false,
}

test('a difficulty or a stability of a review that isn\'t finite loads as none', () => {
  const back = roundTrip(lineOf.review({ ...review, preStability: -Infinity, preDifficulty: NaN, postStability: NaN, postDifficulty: Infinity }))

  assert.deepEqual(back, { is: 'review', review: { ...review, preStability: 0, preDifficulty: 5, postStability: 0, postDifficulty: 5 } })
})

test('every other kind of line round trips', () => {
  const totals: Totals = { position: 40.25, ordinal: 12, chars: 3456, at: when }
  assert.deepEqual(roundTrip(lineOf.totals('灵台', totals)), { is: 'totals', engine: '灵台', totals })
  assert.deepEqual(roundTrip(lineOf.edge(edge)), { is: 'edge', edge })
  assert.deepEqual(roundTrip(lineOf.edge({ ...edge, connects: false })), { is: 'edge', edge: { ...edge, connects: false } })
  assert.deepEqual(roundTrip(lineOf.unedge(edge)), { is: 'unedge', link: { from: 3, to: 9, kind: '' } })
  assert.deepEqual(roundTrip(lineOf.subjects('e', 3, ['me', '部署'])), { is: 'subjects', engine: 'e', nodeId: 3, subjects: ['me', '部署'] })
  assert.deepEqual(roundTrip(lineOf.review(review)), { is: 'review', review })
  const { verified: _, ...unjudged } = { ...review, reviewGrade: 3 }
  assert.deepEqual(roundTrip(lineOf.review(unjudged)), { is: 'review', review: unjudged })
  const receipt = { key: 'k', taskKey: 't', kind: 'end' as const, fingerprint: 'f', nodeId: 3, revision: 2, outcome: 'applied' as const, at: new Date(when), expiresAt: new Date(when + day) }
  assert.deepEqual(roundTrip(lineOf.receipt('e', receipt)), { is: 'receipt', engine: 'e', receipt })
})

test('what a link says and a note round trip, and are gone if nothing is said', () => {
  const said = { from: 3, to: 9, kind: 'answers', note: 'why', seen: 'r4', derived: true as const }
  assert.deepEqual(roundTrip(lineOf.said(said)), { is: 'said', said })
  assert.deepEqual(roundTrip(lineOf.said({ from: 3, to: 9, kind: '' })), { is: 'said', said: { from: 3, to: 9, kind: '' } })
  const note = { engine: 'e', taskKey: 't', name: 'seen', value: '' }
  assert.deepEqual(roundTrip(lineOf.note(note)), { is: 'note', note })
  assert.deepEqual(roundTrip(lineOf.note({ engine: 'e', taskKey: 't', name: 'seen' })), { is: 'note', note: { engine: 'e', taskKey: 't', name: 'seen' } })
})

test('a line that is no known record, or lacks a part, is unreadable', () => {
  for (const line of ['{"something":1}', '[]', 'null', '{"node":1}', '{"edge":[1,2],"weight":1}', '{"receipt":"k","engine":"e","kind":9}', '{"commit":[{"something":1}]}']) assert.throws(() => roundTrip(line), Unreadable)
})

// ——— the file ———

const totalsAt = (ordinal: number): string => lineOf.totals('e', { position: ordinal, ordinal, chars: ordinal, at: when })
const pathIn = (root: FileRoot): string => root.join('graph', 'e', 'state', 'journal.jsonl')

/** A journal with one line in it. */
function journalOf(root: FileRoot, highest = 0): Journal {
  const journal = new Journal(root, pathIn(root), 4096)
  journal.append([totalsAt(1)], 'e', highest)
  return journal
}

function reload(root: FileRoot, floor = 4096): { journal: Journal; ordinals: number[] } {
  const journal = new Journal(root, pathIn(root), floor)
  const ordinals: number[] = []
  journal.load((line) => { if (line.is === 'totals') ordinals.push(line.totals.ordinal) })
  return { journal, ordinals }
}

test('a journal that its first append creates starts with its header, and loads', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root, 7)

  assert.ok(read(pathIn(root)).startsWith(`{"lyntai":${journalVersion},"engine":"e","ids":7}\n`))
  const { journal, ordinals } = reload(root)
  assert.deepEqual([journal.engine, journal.highest, journal.lines, ordinals], ['e', 7, 1, [1]])
})

test('a torn end is put aside and then cut, and appends go on after it', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root)
  appendFileSync(pathIn(root), '{"node":1,"stabi')

  const { journal } = reload(root)
  journal.append([totalsAt(2)], 'e', 0)

  assert.equal(journal.unreadable, 0)
  assert.ok(!read(pathIn(root)).includes('stabi'))
  assert.ok(read(pathIn(root)).endsWith('\n'))
  assert.equal(read(`${pathIn(root)}.torn`), '{"node":1,"stabi\n')
})

test('what a rewrite left behind is deleted on loading', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root)
  writeFileSync(`${pathIn(root)}.tmp`, 'half of a refused rewrite')

  reload(root)

  assert.ok(!existsSync(`${pathIn(root)}.tmp`))
})

test('a line that lacks only its newline is kept and not cut', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root)
  appendFileSync(pathIn(root), totalsAt(2))

  const { journal, ordinals } = reload(root)
  journal.append([totalsAt(3)], 'e', 0)

  assert.deepEqual(ordinals, [1, 2])
  assert.equal(linesIn(pathIn(root)).length - 1, 3)
  assert.ok(!existsSync(`${pathIn(root)}.torn`))
})

test('a note typed at the end without a newline is put aside byte for byte before it is cut', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root)
  const note = Buffer.from('备注: check the vault key')
  appendFileSync(pathIn(root), note)

  reload(root)

  assert.ok(!read(pathIn(root)).includes('vault'))
  assert.deepEqual(readFileSync(`${pathIn(root)}.torn`), Buffer.concat([note, Buffer.from('\n')]))
})

test('a line that can\'t be read is skipped, and nothing is rewritten while it is there', (t) => {
  const { root } = new TestFolder(t)
  journalOf(root)
  appendFileSync(pathIn(root), 'a person\'s note\n')
  const before = readFileSync(pathIn(root))

  const { journal, ordinals } = reload(root)

  assert.deepEqual([ordinals.length, journal.unreadable], [1, 1])
  assert.equal(journal.rewrite([totalsAt(3)], 'e', 0), false)
  assert.deepEqual(readFileSync(pathIn(root)), before)
})

test('a journal of a newer version is refused', (t) => {
  const { root } = new TestFolder(t)
  mkdirSync(dirname(pathIn(root)), { recursive: true })
  writeFileSync(join(pathIn(root)), `{"lyntai":${journalVersion + 1},"engine":"e","ids":0}\n`)

  assert.throws(() => reload(root), InvalidDataError)
})

test('a rewrite is due once the file has doubled and passed its floor', (t) => {
  const { root } = new TestFolder(t)
  const journal = new Journal(root, pathIn(root), 2)
  journal.append([totalsAt(0)], 'e', 0)
  journal.baseline = 1
  assert.equal(journal.needsRewrite, false) // 1 line <= 2 * 1 + 2

  journal.append(Array(4).fill(totalsAt(0)), 'e', 0)
  assert.equal(journal.needsRewrite, true) // 5 lines > 2 * 1 + 2

  assert.equal(journal.rewrite([totalsAt(0)], 'e', 0), true)
  assert.deepEqual([journal.lines, journal.baseline, journal.needsRewrite], [1, 1, false])
})

test('a commit counts as the records in it, as it is appended and as it is loaded', (t) => {
  const { root } = new TestFolder(t)
  const journal = new Journal(root, pathIn(root), 2)
  journal.appendAsOne([totalsAt(1), totalsAt(1), totalsAt(1)], 'e', 0)

  assert.deepEqual([journal.lines, reload(root, 2).journal.lines], [3, 3])
  assert.equal(linesIn(pathIn(root)).length, 2)
})
