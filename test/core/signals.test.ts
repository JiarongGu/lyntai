// The numbers noted of an entry: how they are compared and read, and their form in a column.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Signals } from '../../src/core/records.ts'
import { difficultyOf, isSameSignals, salienceOf, signalsFromJson, signalsToJson } from '../../src/core/signals.ts'

test('two bags with the same content are equal however they were built', () => assert.equal(isSameSignals({ x: 1, y: 2 }, { y: 2, x: 1 }), true))

test('bags that differ in a value or a name are not equal', () => {
  for (const other of [{ x: 2 }, { z: 1 }, { x: 1, y: 1 }] as Signals[]) {
    assert.equal(isSameSignals({ x: 1 }, other), false)
    assert.equal(isSameSignals(other, { x: 1 }), false)
  }
})

test('an empty bag equals another', () => assert.equal(isSameSignals({}, {}), true))

test('a bag with NaN equals itself', () => assert.equal(isSameSignals({ broken: NaN }, { broken: NaN }), true))

for (const [stored, expected] of [[NaN, 1], [Infinity, 1], [-Infinity, 1], [0.5, 1], [0, 1], [-3, 1], [1, 1], [2.5, 2.5], [1e9, 1e9]] as const) {
  test(`a salience of ${stored} is read as ${expected}`, () => assert.equal(salienceOf({ salience: stored }), expected))
}

test('the salience of an entry that nobody judged is 1', () => {
  assert.equal(salienceOf({}), 1)
  assert.equal(salienceOf({ 'some.other.signal': 9 }), 1)
})

for (const [stored, expected] of [[NaN, 5], [Infinity, 5], [-Infinity, 5], [0, 1], [-5, 1], [1, 1], [4.5, 4.5], [50, 10]] as const) {
  test(`a difficulty of ${stored} is read as ${expected}`, () => assert.equal(difficultyOf({ difficulty: stored }), expected))
}

test('the difficulty of an entry that nobody judged is 5', () => {
  assert.equal(difficultyOf({}), 5)
  assert.equal(difficultyOf({ 'some.other.signal': 9 }), 5)
})

// ——— JSON ———

test('ordinary values come back', () => assert.deepEqual(signalsFromJson(signalsToJson({ a: 1, b: -2.5 })), { a: 1, b: -2.5 }))

test('an empty bag is no text rather than an empty object', () => {
  assert.equal(signalsToJson({}), undefined)
  assert.equal(signalsToJson(), undefined)
})

test('a missing or blank text and JSON that is no object are read as an empty bag', () => {
  for (const text of [null, undefined, '', '   ', 'not json at all {{{', '[1,2,3]', '42']) assert.deepEqual(signalsFromJson(text), {})
})

test('a member that is no number is left out', () => {
  assert.deepEqual(signalsFromJson('{"good": 1, "bad": "not a number"}'), { good: 1 })
  assert.deepEqual(signalsFromJson('{"a": 1, "b": [2], "a": "two"}'), { a: 1 })
})

test('a value that is not finite is left out', () => assert.deepEqual(signalsFromJson(signalsToJson({ good: 3, broken: NaN, 'also-broken': Infinity })), { good: 3 }))

test('a bag of values that are not finite is no text', () => assert.equal(signalsToJson({ broken: NaN, 'also-broken': -Infinity }), undefined))

test('names in Unicode and very small numbers come back exactly', () => {
  const signals = { 'unicode-名前': 3, 'very.small': 0.000001 }
  assert.deepEqual(signalsFromJson(signalsToJson(signals)), signals)
})

test('the text is what the .NET library writes', () => {
  assert.equal(signalsToJson({ x: 1e17, difficulty: 7.5, b: 0.00001, salience: 2.5 }), '{"b":1E-05,"difficulty":7.5,"salience":2.5,"x":1E+17}')
  assert.equal(signalsToJson({ x: 1e16, y: -0, z: 0.0001 }), '{"x":10000000000000000,"y":-0,"z":0.0001}')
})
