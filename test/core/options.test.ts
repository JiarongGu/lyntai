// The guard that every option goes through: what a range holds, how it says so, and what an option outside it is told.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../src/core/errors.ts'
import { describeRange, isWithin, onlyKnown, ranges, requireCount, requireNumber } from '../../src/core/options.ts'
import { dsr } from '../../src/core/policies/index.ts'

const all = [
  ranges.finite, ranges.positive, ranges.negative, ranges.nonNegative, ranges.atLeast(1), ranges.closed(0, 1), ranges.closed(1, 10), ranges.closed(0, 700), ranges.fromInclusive(0, 1), ranges.toInclusive(0, 1),
]

test('a range rejects every value that is not finite, whatever its bounds', () => {
  for (const range of all) for (const bad of [NaN, Infinity, -Infinity]) assert.equal(isWithin(range, bad), false, `${describeRange(range)} must reject ${bad}`)
})

for (const [min, minInclusive, max, maxInclusive, expected] of [
  [0, false, Infinity, false, 'a finite positive number'],
  [0, true, Infinity, false, 'a finite non-negative number'],
  [-Infinity, false, 0, false, 'a finite negative number'],
  [-Infinity, false, Infinity, false, 'a finite number'],
  [0, true, 1, true, 'a finite number in [0, 1]'],
  [0, true, 1, false, 'a finite number in [0, 1)'],
  [0, false, 1, true, 'a finite number in (0, 1]'],
  [1, true, 10, true, 'a finite number in [1, 10]'],
  [1, true, Infinity, false, 'a finite number at or above 1'],
] as const) test(`a range describes itself as ${expected}`, () => assert.equal(describeRange({ min, minInclusive, max, maxInclusive }), expected))

test('the described range is the tested one at both ends', () => {
  for (const range of all) {
    const text = describeRange(range)
    if (Number.isFinite(range.min)) assert.equal(isWithin(range, range.min), range.minInclusive)
    if (Number.isFinite(range.max)) assert.equal(isWithin(range, range.max), range.maxInclusive)
    if (text.includes(' in ')) assert.deepEqual([text.includes('['), text.includes(']')], [range.minInclusive, range.maxInclusive])
  }
})

const messageOf = (work: () => unknown): string => {
  try { work() } catch (error) {
    assert.ok(error instanceof ArgumentRangeError)
    return error.message
  }
  return assert.fail('nothing was refused')
}

test('a rejected value is named by its option', () => {
  const message = messageOf(() => dsr({ decay: 0 }))
  assert.match(message, /dsr\.decay/)
  assert.match(message, /a finite negative number/)
})

test('the reason is in the message after the range', () => {
  const message = messageOf(() => dsr({ maxStability: 0 }))
  const range = message.indexOf('a finite positive number')
  assert.ok(range >= 0, message)
  assert.ok(message.length > range + 60, `no reason followed: ${message}`)
})

test('a number within its range is returned as it is', () => {
  assert.equal(requireNumber(0.5, ranges.closed(0, 1), 'o', 'n', 'why'), 0.5)
  assert.throws(() => requireNumber(1.5, ranges.closed(0, 1), 'o', 'n', 'why'), { message: 'o.n must be a finite number in [0, 1] — why (got 1.5)' })
})

test('a count is whole and at least its minimum, or Infinity for no bound', () => {
  assert.equal(requireCount(3, 1, 'o', 'n', 'why'), 3)
  assert.equal(requireCount(Infinity, 1, 'o', 'n', 'why'), Infinity)
  for (const [bad, min, domain] of [[-1, 0, 'a non-negative integer'], [0, 1, 'a positive integer'], [1, 2, 'an integer at or above 2'], [1.5, 0, 'a non-negative integer'], [NaN, 0, 'a non-negative integer'], [-Infinity, 0, 'a non-negative integer']] as const) {
    assert.ok(messageOf(() => requireCount(bad, min, 'o', 'n', 'why')).startsWith(`o.n must be ${domain} — why`))
  }
})

test('an option that is not there is refused by name', () => {
  onlyKnown('dsr', undefined, [])
  onlyKnown('dsr', { decay: 1 }, ['decay'])
  assert.throws(() => onlyKnown('dsr', { decai: 1 }, ['decay']), (error) => error instanceof ArgumentError && error.message.includes('\'decai\''))
})
