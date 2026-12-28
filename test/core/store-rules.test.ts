// Rules that every store goes by: where an imported entry stands, when a log is cut, how a wrong number is taken, and whether
// an entry changed since it was judged.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { anchorPosition, anchorTime, anchorWhole } from '../../src/core/anchor.ts'
import { finiteDifficulty, finiteStability, finiteWeight, touchedStability, unsetStability } from '../../src/core/finite.ts'
import { crossesTrimBoundary, trimInterval } from '../../src/core/pacing.ts'
import { relevanceAt } from '../../src/core/relevance.ts'
import type { GraphNode } from '../../src/core/store.ts'
import { isUnchanged } from '../../src/core/unchanged.ts'

// ——— anchors ———

const head = new Date('2026-11-08T12:00:00Z')

test('an ordinary age stands that far behind the head', () => {
  assert.equal(anchorWhole(100, 5), 95)
  assert.equal(anchorWhole(100, -5), 105)
  assert.deepEqual(anchorTime(head, 2), new Date('2026-11-06T12:00:00Z'))
})

for (const age of [1e19, -1e19, Number.MAX_VALUE, -Number.MAX_VALUE]) test(`a count past the range is clamped, so that a head can still be subtracted from it: ${age}`, () => {
  const mark = anchorWhole(1000, age)
  assert.ok(Number.isSafeInteger(1000 - mark) && Number.isSafeInteger(mark - 1000))
  assert.equal(Math.sign(mark), -Math.sign(age))
})

for (const days of [-1e300, -3_000_000, -3_700_000]) test(`a negative number of days past the range is the latest time: ${days}`, () => assert.deepEqual(anchorTime(head, days), new Date('9999-12-31T23:59:59.999Z')))

for (const days of [1e300, 4_000_000]) test(`a positive number of days past the range is the earliest time: ${days}`, () => assert.deepEqual(anchorTime(head, days), new Date('0001-01-01T00:00:00Z')))

test('halves of a count are rounded away from 0, and an age that is no finite number is 0', () => {
  assert.deepEqual([2.5, -2.5, 2.4, 0.49999999999999994].map((age) => anchorWhole(0, age) + 0), [-3, 3, -2, 0])
  assert.deepEqual([NaN, Infinity, -Infinity].map((age) => [anchorWhole(7, age), anchorPosition(7.5, age), anchorTime(head, age)]), Array(3).fill([7, 7.5, head]))
  assert.equal(anchorPosition(7.5, 2.25), 5.25)
})

test('a time comes back from its distance in days to the millisecond', () => {
  for (const ms of [1, 999, 86_399_999, 123_456_789_012]) assert.equal(anchorTime(head, ms / 86_400_000).getTime(), head.getTime() - ms)
})

// ——— the log of reviews ———

test('a log is cut once in every tenth of its cap, and with every write where the cap is small', () => {
  assert.deepEqual([1000, 25, 9, 0, -5].map(trimInterval), [100, 2, 1, 1, 1])
  assert.equal(crossesTrimBoundary(95, 4, 1000), false)
  assert.equal(crossesTrimBoundary(95, 5, 1000), true)
  assert.equal(crossesTrimBoundary(100, 99, 1000), false)
  assert.equal(crossesTrimBoundary(0, 1, 3), true)
  assert.equal(crossesTrimBoundary(100, 0, 3), false)
  assert.equal(crossesTrimBoundary(100, 50, Infinity), false)
})

// ——— relevance ———

test('relevance goes by the place, and is 0 for what the query did not match', () => {
  assert.deepEqual([0, 1, 2, 3].map((index) => relevanceAt(index, 4)), [1, 0.75, 0.5, 0.25])
  assert.equal(relevanceAt(0, 1), 1)
  assert.equal(relevanceAt(0, 0, true), 1)
  assert.equal(relevanceAt(0, 1, false), 0)
})

// ——— numbers that are none ———

test('a number that is not finite is taken as one that was not stated', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    assert.deepEqual([finiteWeight(bad), finiteDifficulty(bad), finiteStability(bad), touchedStability(bad), unsetStability(bad)], [1, 5, 0, undefined, undefined])
  }
  assert.deepEqual([finiteWeight(-2), finiteDifficulty(7), finiteStability(3), touchedStability(3), unsetStability(3)], [-2, 7, 3, 3, 3])
  assert.deepEqual([finiteWeight(), finiteDifficulty(), unsetStability(), unsetStability(0), unsetStability(-1)], [1, 5, undefined, undefined, undefined])
})

// ——— unchanged ———

const ages = { ordinal: 1, volume: 2, elapsedDays: 3 }
const node: GraphNode = {
  id: 1, engine: 'e', taskKey: 't', scope: 's', headline: 'h', content: 'c', grade: 'associative', createdAt: head, recallCount: 1, stability: 20, difficulty: 5, age: 4, ages, relevance: 1, matched: true, degree: 2,
  strength: 3, strengthAge: 5, strengthAges: ages, signals: { salience: 2 }, provenanceRetrievability: 2, provenanceSalience: 1, revision: 7,
}

test('an entry that reads as it was judged is unchanged, and what the query found of it says nothing', () => {
  assert.equal(isUnchanged(node, { ...node, ages: { ...ages }, signals: { salience: 2 } }), true)
  assert.equal(isUnchanged(node, { ...node, relevance: 0, matched: false }), true)
  assert.equal(isUnchanged({ ...node, stability: NaN }, { ...node, stability: NaN }), true)
})

const changes: Partial<GraphNode>[] = [
  { id: 2 }, { revision: 8 }, { revision: undefined }, { grade: 'authoritative' }, { recallCount: 2 }, { stability: 21 }, { difficulty: 6 }, { signals: {} }, { age: 5 }, { degree: 3 }, { strength: 4 }, { strengthAge: 6 },
  ...(['ordinal', 'volume', 'elapsedDays'] as const).flatMap((name) => [{ ages: { ...ages, [name]: 9 } }, { strengthAges: { ...ages, [name]: 9 } }]),
]
test('an entry is changed by whatever a judgment of it can read', () => {
  for (const change of changes) assert.equal(isUnchanged(node, { ...node, ...change } as GraphNode), false, JSON.stringify(change))
})
