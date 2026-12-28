// How walks are measured and compared: what counts as far, when an option is worth proposing, and what a report says.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { close } from '../core/policies/helpers.ts'
import {
  compareArms, compareRuns, comparisonsIn, isTaught, keepsToCaps, leftAlone, linksLess, movesFirstPages, poolRuns, strengthens, walkMetrics, walksResemblance, wanders, type WalkArm, type WalkRun, type WalkStore,
} from './walk-comparison.ts'
import { slicesReport, walkReport, walkSheet } from './walk-report.ts'
import { cosineLift, walkSpace, type WalkReading } from './walks.ts'

const at = (degrees: number): number[] => [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)]
const many = <T>(count: number, make: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i))
const readingOf = (i: number, { hit = true, overlap = 0.5, hubs = 0.5 } = {}): WalkReading => ({ question: `q${i}`, firstPageHit: hit, reached: 10, meanCosine: 0.5 + (i % 5) * 0.01, storeCosine: 0.4, nearOverlap: overlap, groundPerStep: 1, hubShare: hubs, groundPerEntry: 0.1 })
const armOf = (name: string, of: (i: number) => WalkReading = (i) => readingOf(i), count = 40, off?: string): WalkArm => ({ name, ...(off !== undefined && { off }), readings: many(count, of) })
const walked = (name: string, of: (i: number) => [first: number[], then: number[], along: string], store?: WalkStore): WalkArm => ({ ...armOf(name, (i) => { const [first, then, along] = of(i); return { ...readingOf(i), path: [first, then], along: { [along]: then.length } } }), ...(store && { store }) })
const storeOf = (resembles: number, { follows = 10, taught = 0, untouched = true } = {}): WalkStore => ({ edges: { resembles, follows: 10 }, weights: { resembles, follows }, taught, untouched })
const runOf = (arms: WalkArm[], run: Partial<WalkRun> = {}): WalkRun => ({ model: 'm', corpus: 'c', settings: 's', isEvidence: true, arms, ...run })

// ——— one walk ———

test('a walk is scored by what comes after its first page', () => {
  const reading = walkSpace([at(0), at(10), at(60), at(90)], ['a', 'a', 'b', 'c'], { hubNeighbours: 1 }).measure({ question: 'q', firstPage: [0], steps: [[1, 2], [3]] }, at(0), new Set([0]), 2), near = Math.cos(Math.PI / 18)
  assert.equal(reading.firstPageHit, true)
  assert.equal(reading.reached, 3)
  close(reading.meanCosine!, (near + 0.5) / 3, 5)
  close(reading.storeCosine, (1 + near + 0.5) / 4, 5)
  close(reading.nearOverlap!, 1 / 3, 5)
  close(reading.groundPerStep, 1, 5)
  close(reading.groundPerEntry!, 2 / 3, 5)
  assert.deepEqual(reading.path, [[0], [1, 2], [3]])
})

test('new sources are counted by entry, so a walk that fills up sooner gains nothing', () => {
  const space = walkSpace([at(0), at(10), at(60), at(90)], ['a', 'b', 'c', 'd'], { hubNeighbours: 1 }), measured = (steps: number[][]) => space.measure({ question: 'q', firstPage: [0], steps }, at(0), undefined, 2), slow = measured([[1], [2, 3]]), fast = measured([[1, 2, 3]])
  close(fast.groundPerStep / slow.groundPerStep, 2, 5)
  assert.equal(fast.groundPerEntry, slow.groundPerEntry)
  assert.equal(walkMetrics.find(({ name }) => name === 'new ground per entry')!.of(fast), fast.groundPerEntry)
})

test('a walk that went nowhere has no distance and no new source', () => {
  const reading = walkSpace([at(0), at(90)], ['a', 'b'], { hubNeighbours: 1 }).measure({ question: 'q', firstPage: [0], steps: [] }, at(0), undefined, 1)
  assert.deepEqual([reading.firstPageHit, reading.meanCosine, cosineLift(reading), reading.hubShare], [undefined, undefined, undefined, undefined])
  assert.equal(reading.groundPerStep, 0)
})

test('a hub is what the others are near to, whatever is linked', () => {
  const spoke = (axis: number) => many(7, (i) => Number(i === 0 || i === axis)), space = walkSpace(many(7, spoke), many(7, (i) => `r${i}`), { hubNeighbours: 1 })
  assert.deepEqual([...space.hubs], [0])
  assert.equal(space.occurrences[0], 6)
})

// ——— two ways to walk ———

test('an option that goes further and keeps the first page is proposed', () => {
  const further = (i: number) => readingOf(i, { hubs: 0.2 + (i % 3) * 0.01 }), comparison = compareArms(armOf('off', undefined, 120), armOf('on', further, 120))
  assert.equal(comparison.changes.find(({ metric }) => metric === 'share landing on hubs')!.move, 'further')
  assert.equal(comparison.verdict, 'propose-on')
  // on a few questions nothing was lost either, and that much could have been
  const small = compareArms(armOf('off'), armOf('on', further))
  assert.deepEqual([small.onlyOff, small.onlyOn], [0, 0])
  assert.ok(small.firstPageLow >= -0.05 && small.firstPageLow <= -0.04, `${small.firstPageLow}`)
  assert.equal(small.verdict, 'undecided')
})

test('answers lost from the first page outweigh any distance', () => {
  const comparison = compareArms(armOf('off'), armOf('on', (i) => readingOf(i, { hit: i >= 12, hubs: 0.1 })))
  assert.equal(comparison.onlyOff, 12)
  assert.equal(comparison.verdict, 'first-page-dropped')
})

test('without a difference an option stays off, and metrics that disagree decide nothing', () => {
  assert.equal(compareArms(armOf('off'), armOf('on')).verdict, 'keep-off')
  assert.equal(compareArms(armOf('off'), armOf('on', (i) => readingOf(i, { overlap: 0.8, hubs: 0.1 }))).verdict, 'undecided')
})

test('too few pairs resolve nothing, however large the difference', () => {
  const { changes, verdict } = compareArms(armOf('off', undefined, 5), armOf('on', (i) => readingOf(i, { hubs: 0 }), 5))
  assert.ok(changes.every(({ move }) => move === 'unresolved'))
  assert.equal(verdict, 'undecided')
})

test('an option that wasn\'t seen to act gets no verdict, and the report says why', () => {
  const ways = (then: number) => (i: number): [number[], number[], string] => [[i], [i + then], 'follows'], off = walked('off', ways(1))
  const same = compareArms(off, walked('on', ways(1))), moved = compareArms(off, walked('on', ways(2))), broken = compareArms({ ...off, unmet: 'its store moved' }, walked('on', ways(2)))
  assert.deepEqual([same.verdict, same.walksChanged], ['unmeasured', 0])
  assert.deepEqual([moved.verdict, moved.walksChanged], ['keep-off', 40])
  assert.deepEqual([broken.verdict, broken.unmet], ['unmeasured', 'its store moved'])
  assert.ok(walkReport('t', runOf([off]), [broken]).includes('its store moved'))
})

test('every arm has to be seen doing what it is named for', () => {
  const follows = walked('w', (i) => [[i], [i + 1, i + 2], 'follows'], storeOf(20)), near = walked('e', (i) => [[i], [i + 1, i + 2], 'resembles'], storeOf(20)), holds = (...checks: (string | undefined)[]) => assert.deepEqual(checks.filter((why) => why !== undefined), []), fails = (...checks: (string | undefined)[]) => assert.ok(checks.every((why) => why !== undefined), checks.join('\n'))
  holds(wanders(follows), walksResemblance(near))
  fails(wanders(near), walksResemblance(follows))
  holds(movesFirstPages(follows, walked('h', (i) => [[i + i % 2], [i + 1], 'follows'])))
  fails(movesFirstPages(follows, follows))
  holds(keepsToCaps(follows, walked('k', (i) => [[i], [i + 1], 'follows']), { follows: 1 }))
  fails(keepsToCaps(follows, follows, { follows: 1 }), keepsToCaps(follows, follows, { follows: 9 }))
  holds(linksLess(follows, { ...follows, store: storeOf(12) }))
  fails(linksLess(follows, follows), linksLess(follows, { ...follows, store: storeOf(0) }))
  holds(strengthens(follows, { ...follows, store: storeOf(20, { follows: 14 }) }), isTaught({ ...follows, store: storeOf(20, { taught: 3 }) }))
  fails(strengthens(follows, follows), isTaught(follows), leftAlone({ ...follows, store: storeOf(20, { untouched: false }) }))
})

// ——— runs ———

test('a saved run reads back whole, and one saved without its walks can still be compared', () => {
  const run = runOf([{ ...walked('w', (i) => [[i], [i + 1], 'follows'], storeOf(20)), unmet: 'x' }])
  assert.deepEqual(JSON.parse(JSON.stringify(run)), run)
  const old: WalkRun = JSON.parse('{"model":"m","corpus":"c","settings":"s","isEvidence":true,"arms":[{"name":"w","readings":[{"question":"q","firstPageHit":true,"reached":3,"meanCosine":0.5,"storeCosine":0.4,"nearOverlap":0.1,"groundPerStep":1,"hubShare":0}]}]}')
  assert.deepEqual(compareRuns(old, old).map(({ walksChanged }) => walksChanged), [undefined])
})

test('runs over different texts aren\'t compared', () => {
  const run = runOf([armOf('wander')], { corpus: 'aaa' })
  assert.throws(() => compareRuns(run, { ...run, corpus: 'bbb' }), /differ in corpus/)
  assert.equal(compareRuns(run, run).length, 1)
})

test('slices of one plan make one run, and anything else is refused', () => {
  const slice = (corpus: string, prefix: string): WalkRun => { const of = (i: number) => ({ ...readingOf(i), question: `${prefix}${i}` }); return runOf([armOf('wander', of), armOf('wander+x', of, 40, 'wander')], { corpus, commit: 'c' }) }
  const a = slice('aaa', 'a'), b = slice('bbb', 'b'), [comparison, ...more] = comparisonsIn(poolRuns([a, b]))
  assert.deepEqual(more, [])
  assert.equal(comparison!.questions, a.arms[0]!.readings.length + b.arms[0]!.readings.length)
  assert.equal(slicesReport([a, b]).split('\n').filter((line) => /^\| (aaa|bbb)/.test(line)).length, 2)
  const idle: WalkRun = { ...b, arms: [b.arms[0]!, { ...b.arms[1]!, unmet: 'it never acted' }] }
  assert.ok(comparisonsIn(poolRuns([a, idle]))[0]!.unmet!.includes('slice 2'))
  for (const other of [{ ...a, settings: 'other' }, slice('aaa', 'b'), slice('bbb', 'a')]) assert.throws(() => poolRuns([a, other]))
})

// ——— what is written of them ———

test('a report leaves its conclusion blank, and says when nothing was measured', () => {
  const run = runOf([armOf('off'), armOf('on', undefined, 40, 'off')], { corpus: 'aaa', isEvidence: false }), report = walkReport('t', run, comparisonsIn(run))
  for (const part of ['Not evidence', '`on` against `off`', 'Left blank']) assert.ok(report.includes(part), part)
})

test('the tables of a report line up, and a share has no gap before its sign', () => {
  const run = runOf([armOf('off'), armOf('a-much-longer-arm', undefined, 40, 'off')], { corpus: 'aaa' }), report = walkReport('t', run, comparisonsIn(run)), tables = report.match(/(^\|.*\n)+/gm)!.map((table) => table.trimEnd().split('\n'))
  assert.equal(tables.length, 2)
  for (const lines of tables) assert.equal(new Set(lines.map((line) => line.length)).size, 1)
  assert.ok(tables[0]!.at(-1)!.includes('50.0%'))
  assert.ok(!report.includes(' %'))
})

test('a sheet to read names no arm before its key, which has every row', () => {
  const run = runOf([walked('near-arm', (i) => [[i], [i + 1, i + 2], 'follows']), walked('far-arm', (i) => [[i], [i + 2, i + 3], 'cites'])]), questions = Object.fromEntries(run.arms[0]!.readings.map(({ question }) => [question, `asks ${question}`])), entries = many(200, (i) => `entry ${i} | with\na bar`)
  const sheet = walkSheet(run, questions, entries, 3), [before, after] = sheet.split('## Key') as [string, string], rows = before.split('\n').filter((line) => /^\| \d/.test(line)), key = after.split('\n').filter((line) => line.startsWith('- '))
  assert.ok(!before.includes('-arm'))
  assert.equal(rows.length, 9)
  assert.equal(key.length, 9)
  assert.equal(key.filter((line) => line.includes('near-arm, far-arm')).length, 3)
  assert.ok(rows.every((line) => line.includes('\\| with a bar')))
  assert.equal(walkSheet(run, questions, entries, 3), sheet)
})
