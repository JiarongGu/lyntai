// Which texts of a scope stay when a bound is exceeded.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../src/core/errors.ts'
import { evicted, evictionOf, survivors } from '../../src/core/eviction.ts'
import type { EvictionRow } from '../../src/core/eviction.ts'
import type { Eviction } from '../../src/core/stores.ts'

const now = new Date('2026-07-17T12:00:00Z')
const minutes = (count: number): Date => new Date(now.getTime() + count * 60_000)
const row = (id: number, createdAt: Date, more: Partial<EvictionRow> = {}): EvictionRow => ({ id, createdAt, lastAccessedAt: createdAt, length: 5, ...more })

test('a tie goes to the newer text, unless the older one was just written', () => {
  const rows = [row(1, now), row(2, now)]
  const one = evictionOf({ maxEntriesPerScope: 1 })

  assert.deepEqual(evicted(one, rows, now), [1])
  assert.deepEqual(survivors(one, rows, now), new Set([2]))
  assert.deepEqual(evicted(one, rows, now, 1), [2])
})

test('a scope at or under its bound loses nothing, not even what expired', () => {
  const rows = [
    row(1, minutes(-3), { expiresAt: minutes(-1) }),
    row(2, minutes(-2), { lastAccessedAt: minutes(-1) }),
    row(3, minutes(-1), { expiresAt: minutes(5) }),
  ]
  for (const mode of ['oldest', 'least-used'] as const) {
    for (const maxEntriesPerScope of [4, 3, 2 ** 31 - 1]) assert.deepEqual(evicted(evictionOf({ mode, maxEntriesPerScope }), rows, now), [])
  }
})

test('a scope far over its bound is trimmed to it at once', () => {
  const rows = Array.from({ length: 20 }, (_, i) => row(i + 1, minutes(-i)))

  assert.deepEqual([...survivors(evictionOf({ maxEntriesPerScope: 5 }), rows, now)].sort((a, b) => a - b), [1, 2, 3, 4, 5])
})

test('what expired goes before what lives, however new it is, and expires at its very time', () => {
  const rows = [row(1, minutes(-9)), row(2, minutes(-1), { expiresAt: now }), row(3, minutes(-2), { expiresAt: minutes(1) })]

  assert.deepEqual(evicted(evictionOf({ maxEntriesPerScope: 2 }), rows, now), [2])
})

test('the bounds go by when a text was written or by when it was read', () => {
  const rows = [row(1, minutes(-9), { lastAccessedAt: minutes(-1) }), row(2, minutes(-2))]

  assert.deepEqual(evicted(evictionOf({ maxEntriesPerScope: 1 }), rows, now), [1])
  assert.deepEqual(evicted(evictionOf({ maxEntriesPerScope: 1, mode: 'least-used' }), rows, now), [2])
})

test('a bound of characters keeps the newest that fit, and one text in any case', () => {
  const rows = [row(1, minutes(-3), { length: 2 }), row(2, minutes(-2), { length: 6 }), row(3, minutes(-1), { length: 5 })]
  const kept = (maxCharsPerScope: number): number[] => [...survivors(evictionOf({ maxCharsPerScope, maxEntriesPerScope: Infinity }), rows, now)]

  assert.deepEqual(kept(13), [3, 2, 1])
  assert.deepEqual(kept(12), [3, 2])
  // the first that doesn't fit ends it, though the one after it would
  assert.deepEqual(kept(7), [3])
  assert.deepEqual(kept(1), [3])
})

test('the default keeps the 500 newest, and no bound keeps everything', () => {
  assert.deepEqual(evictionOf(), { maxEntriesPerScope: 500, maxCharsPerScope: Infinity, mode: 'oldest', hasSizeBound: true, tracksAccess: false })
  assert.equal(evictionOf({ mode: 'least-used' }).tracksAccess, true)
  const rows = [row(1, minutes(-1)), row(2, now, { length: 1e9 })]
  for (const policy of [{ maxEntriesPerScope: Infinity }, { maxEntriesPerScope: 0 }, { maxEntriesPerScope: -1, maxCharsPerScope: 0 }] satisfies Eviction[]) {
    assert.equal(evictionOf(policy).hasSizeBound, false)
    assert.deepEqual(evicted(evictionOf(policy), rows, now, 1), [])
  }
})

test('a policy that would not do what it says is refused', () => {
  assert.throws(() => evictionOf({ maxEntriesPerScope: NaN }), ArgumentRangeError)
  assert.throws(() => evictionOf({ mode: 'lru' as 'least-used' }), ArgumentError)
  assert.throws(() => evictionOf({ maxEntries: 3 } as Eviction), ArgumentError)
})
