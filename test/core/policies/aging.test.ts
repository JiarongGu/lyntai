// What a write ages the memory by, how a burst of writes is dampened, and how several agings are combined.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { resolveAges } from '../../../src/core/policies/aging.ts'
import { burstDampened, contentSize, elapsed, perWrite, summedAges, type AgeComposition, type Aging } from '../../../src/core/policies/index.ts'
import { agingContract } from './contracts.ts'
import { clockAt, close, within, writeOf } from './helpers.ts'

const one = { position: 1, encoding: 1 }, write = writeOf()
const dampened = (inner: Aging = perWrite()) => {
  const clock = clockAt('2026-01-01T00:00:00Z')
  return { ...clock, aging: burstDampened({ inner, window: 5000, now: clock.now }) }
}

agingContract('perWrite', () => perWrite())
agingContract('contentSize', () => contentSize())
agingContract('elapsed', () => elapsed({ now: () => new Date('2026-08-15T00:00:00Z') }))
agingContract('burstDampened', () => burstDampened({ inner: perWrite() }))

test('perWrite counts every write as one', () => assert.deepEqual(perWrite().advance(write, 'e'), one))

test('contentSize makes a long document count for more than a note', () => {
  const aging = contentSize(10)
  assert.ok(aging.advance(writeOf('x'.repeat(100)), 'e').position > aging.advance(writeOf('short'), 'e').position)
})

test('elapsed counts nothing for the first write', () => assert.equal(elapsed({ now: () => new Date('2026-01-01T00:00:00Z') }).advance(write, 'e').position, 0))

test('elapsed counts the time between writes', () => {
  const clock = clockAt('2026-01-01T00:00:00Z'), aging = elapsed({ now: clock.now })
  aging.advance(write, 'e')
  clock.advance({ days: 3 })
  close(aging.advance(write, 'e').position, 3, 6)
})

test('elapsed measures each engine by itself where they share one', () => {
  const clock = clockAt('2026-01-01T00:00:00Z'), aging = elapsed({ now: clock.now })
  aging.advance(write, 'a')
  clock.advance({ hours: 1 })
  aging.advance(write, 'b')
  clock.advance({ days: 3 })
  close(aging.advance(write, 'a').position, 3 + 1 / 24, 6)
})

test('elapsed is measured from the last write of the same engine', () => {
  const clock = clockAt('2026-08-15T00:00:00Z'), aging = elapsed({ now: clock.now })
  aging.advance(write, 'engine-a')
  clock.advance({ days: 1 })
  for (let i = 0; i < 5; i++) aging.advance(write, 'engine-b')
  clock.advance({ days: 1 })
  close(aging.advance(write, 'engine-a').position, 2, 9)
})

test('a burst advances far less than its volume', () => {
  const { aging } = dampened()
  let total = 0
  for (let i = 0; i < 200; i++) total += aging.advance(write, 'e').position
  within(total, 4, 8)
})

test('a burst is itself weakly encoded', () => {
  const { aging } = dampened(), encodings = Array.from({ length: 100 }, () => aging.advance(write, 'e').encoding)
  close(encodings[0]!, 1, 6)
  close(encodings[99]!, 0.1, 6)
})

test('a gap longer than the window starts a new burst', () => {
  const { aging, advance } = dampened()
  for (let i = 0; i < 50; i++) aging.advance(write, 'e')
  advance({ minutes: 1 })
  assert.deepEqual(aging.advance(write, 'e'), one)
})

test('engines older than the window are let go, and every tick stays the same', () => {
  const { aging, advance } = dampened()
  for (let i = 0; i < 10_000; i++) {
    assert.deepEqual(aging.advance(write, `tenant-${i}`), one)
    advance({ seconds: 10 })
  }
  within(aging.trackedEngines, 1, 100)
  assert.deepEqual(aging.advance(write, 'tenant-0'), one)
})

test('a burst that goes on is never let go', () => {
  const { aging, advance } = dampened()
  for (let i = 0; i < 1_000; i++) aging.advance(write, `tenant-${i}`)
  assert.equal(aging.trackedEngines, 1_000)
  advance({ seconds: 2 })
  close(aging.advance(write, 'tenant-0').position, 0.5, 6)
})

test('dampening works over whichever aging was chosen', () => {
  const { aging } = dampened(contentSize(10)), long = writeOf('x'.repeat(100))
  close(aging.advance(long, 'e').position, 10, 6)
  close(aging.advance(long, 'e').position, 5, 6)
})

test('dampening follows each engine by itself where they share one', () => {
  const { aging } = dampened()
  close(aging.advance(write, 'a').position, 1, 6)
  aging.advance(write, 'b')
  close(aging.advance(write, 'a').position, 0.5, 6)
})

test('each reads its own part of a sample', () => {
  close(perWrite().age({ ordinal: 7, volume: 999, elapsedDays: 999 }), 7, 9)
  close(contentSize(10).age({ ordinal: 999, volume: 250, elapsedDays: 999 }), 25, 9)
  close(elapsed().age({ ordinal: 999, volume: 999, elapsedDays: 3.5 }), 3.5, 9)
})

test('a dampened one reads a sample as the one within it', () => {
  const sample = { ordinal: 7, volume: 250, elapsedDays: 3.5 }
  close(burstDampened({ inner: perWrite() }).age(sample), perWrite().age(sample), 9)
  close(burstDampened({ inner: contentSize(10) }).age(sample), contentSize(10).age(sample), 9)
})

for (const perUnit of [0, -1, NaN, Infinity, -Infinity]) test(`contentSize refuses ${perUnit}`, () => assert.throws(() => contentSize(perUnit), ArgumentRangeError))

test('summedAges adds positions and ages and multiplies encodings, and none of them is an ordinary write', () => {
  assert.deepEqual(summedAges.advance([]), one)
  assert.equal(summedAges.age([]), 0)
  assert.deepEqual(summedAges.advance([{ position: 3, encoding: 0.7 }]), { position: 3, encoding: 0.7 })
  close(summedAges.age([5]), 5, 9)
  assert.deepEqual(summedAges.advance([{ position: 3, encoding: 0.5 }, { position: 4, encoding: 0.25 }]), { position: 7, encoding: 0.125 })
  close(summedAges.age([2, 3, 5]), 10, 9)
})

test('no aging, or an empty list, is a dampened count of writes', () => {
  for (const ages of [resolveAges(), resolveAges([])]) {
    assert.equal(ages.anyDerivable, false)
    assert.deepEqual([ages.advance(write, 'e'), ages.advance(write, 'e')], [one, { position: 0.5, encoding: 1 / Math.sqrt(2) }])
    assert.equal(ages.compose({ ordinal: 7, volume: 7, elapsedDays: 7 }, 1.5), 1.5)
  }
})

test('another composition changes how old an entry is', () => {
  const highest: AgeComposition = { advance: (ticks) => ticks[0] ?? one, age: (ages) => Math.max(0, ...ages) }, sample = { ordinal: 5, volume: 1000, elapsedDays: 0 }, both = [perWrite(), contentSize(1)]
  assert.equal(resolveAges(both).compose(sample, 0), 1005)
  assert.equal(resolveAges(both, highest).compose(sample, 0), 1000)
})

test('what can be worked out from the sample counts once beside an accumulating one', () => {
  const clock = clockAt('2026-01-01T00:00:00Z'), ages = resolveAges([burstDampened({ now: clock.now }), elapsed({ now: clock.now })])
  ages.advance(write, 'mixed')
  let position = 0
  for (let i = 0; i < 2; i++) {
    clock.advance({ days: 10 })
    position += ages.advance(write, 'mixed').position
  }
  close(position, 2, 9)
  close(ages.compose({ ordinal: 2, volume: 20, elapsedDays: 20 }, position), 22, 9)
})

test('two accumulating agings are refused', () => assert.throws(() => resolveAges([burstDampened(), burstDampened()]), (error) => error instanceof ArgumentError && error.message.includes('accumulating')))

test('one accumulating aging beside any number of the others is taken', () => assert.ok(resolveAges([burstDampened(), perWrite(), elapsed()]).anyDerivable))
