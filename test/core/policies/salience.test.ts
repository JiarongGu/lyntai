// What is taken for out of the ordinary, and how several opinions of it are combined.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { maximalSalience, neutralSalience, salienceRetention, structuralSalience, type SalienceOptions } from '../../../src/core/policies/index.ts'
import { isNeutral } from '../../../src/core/policies/salience.ts'
import { salienceContract } from './contracts.ts'
import { within, writeOf } from './helpers.ts'

const judge = (novelty: number, comparableCount = 50, options?: SalienceOptions) => structuralSalience(options).signals(writeOf('a fact'), { engine: 'e', novelty, comparableCount, similarCount: 0 })

salienceContract('structuralSalience', () => structuralSalience())
salienceContract('neutralSalience', () => neutralSalience())

test('novel material is more salient than familiar material', () => assert.ok((judge(1).salience ?? 0) > (judge(0).salience ?? 0)))

test('the salience stays in range for a novelty that is out of it or no number', () => {
  for (const novelty of [-5, 0, 0.5, 1, 5, NaN, Infinity]) within(judge(novelty).salience ?? 1, 1, 4)
})

test('a negative noveltyWeight gives nothing rather than turning it around', () => {
  for (const novelty of [0.01, 0.5, 1]) {
    assert.deepEqual(judge(novelty, 50, { noveltyWeight: -1.5 }), {})
    assert.deepEqual(Object.keys(judge(novelty, 50, { noveltyWeight: 1.5 })), ['salience'])
  }
})

test('with too few entries to compare with there is no judgement', () => assert.deepEqual(judge(1, 2), {}))

test('at exactly the least number to compare with there is one', () => assert.ok(judge(1, 3).salience! > 1))

test('a ceiling below the neutral value is refused, and the neutral one is taken', () => {
  assert.throws(() => structuralSalience({ maxSalience: 0.5 }), ArgumentRangeError)
  assert.throws(() => salienceRetention({ maxSalience: 0.5 }), ArgumentRangeError)
  assert.throws(() => structuralSalience({ maxSalience: Infinity }), ArgumentRangeError)
  assert.throws(() => structuralSalience({ maxSalience: NaN }), ArgumentRangeError)
  assert.equal(salienceRetention({ maxSalience: 1 }).maxStabilityFactor, 1)
})

test('fewer than one entry to compare with is refused', () => {
  assert.throws(() => structuralSalience({ minimumComparables: 0 }), ArgumentRangeError)
  assert.throws(() => structuralSalience({ minimumComparables: -1 }), ArgumentRangeError)
})

test('a noveltyWeight that is not finite, and an option that is not there, are refused', () => {
  for (const noveltyWeight of [NaN, Infinity, -Infinity]) assert.throws(() => structuralSalience({ noveltyWeight }), ArgumentRangeError)
  assert.throws(() => structuralSalience({ ceiling: 2 } as SalienceOptions), ArgumentError)
})

// an engine compares a write with its 5 nearest entries by default, and one more for the entry itself
test('a least number above what an engine can compare with turns it off', () => assert.deepEqual(judge(1, 5 + 1, { minimumComparables: 10 }), {}))

test('neutralSalience can be told from the others', () => {
  assert.ok(isNeutral(neutralSalience()))
  assert.ok(!isNeutral(structuralSalience()))
})

test('maximalSalience takes the highest of each signal, and one alone as it is', () => {
  const only = { salience: 2 }
  assert.deepEqual(maximalSalience([]), {})
  assert.deepEqual(maximalSalience([only]), only)
  assert.equal(maximalSalience([only, { salience: 5 }]).salience, 5)
  assert.deepEqual(maximalSalience([{ novelty: 0.9 }, { difficulty: 3 }]), { novelty: 0.9, difficulty: 3 })
})

test('a value that is no number never beats a real one', () => {
  assert.equal(maximalSalience([{ salience: NaN }, { salience: 3 }]).salience, 3)
  assert.equal(maximalSalience([{ salience: 3 }, { salience: NaN }]).salience, 3)
})

test('a signal of any name is kept as an ordinary one', () => {
  const merged = maximalSalience([JSON.parse('{"__proto__":2}'), { salience: 3 }])
  assert.deepEqual(Object.entries(merged), [['__proto__', 2], ['salience', 3]])
})
