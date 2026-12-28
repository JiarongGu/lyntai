// Which links are asked for, and how they are weighed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { defaultTraversal, kindWeighted, lookupLens, orderKinds, wanderLens, type KindWeightedOptions, type SeedKind, type SeedSource } from '../../../src/core/policies/index.ts'

test('without weights every kind is asked for and weighed by its age alone', () => {
  assert.deepEqual(kindWeighted().request([1, 2], 10), { ids: [1, 2], limitPerKind: 10, maxNeighbours: 80 })
  assert.equal(kindWeighted().weigh({ from: 1, to: 3, kind: 'any', weight: 2, decayedWeight: 0.25 }), 0.25)
})

test('the default leaves the order of writing out and reads no more than the limit in all', () => {
  assert.deepEqual(defaultTraversal().request([1, 2], 10), { ids: [1, 2], limitPerKind: 10, maxNeighbours: 10, excludedKinds: [...orderKinds] })
  assert.equal(defaultTraversal(), defaultTraversal())
})

test('a kind that weighs nothing is not asked for', () => {
  const traversal = kindWeighted({ k: 0, j: 2 })
  assert.deepEqual(traversal.request([1], 10).excludedKinds, ['k'])
  assert.equal(traversal.weigh({ from: 1, to: 2, kind: 'j', weight: 1, decayedWeight: 0.5 }), 1)
  assert.equal(traversal.weigh({ from: 1, to: 2, kind: 'k', weight: 1, decayedWeight: 0.5 }), 0)
})

test('with the other kinds off only the named ones are asked for', () => {
  const request = kindWeighted({ j: 1, k: 0 }, { otherKinds: 0 }).request([1], 10)
  assert.deepEqual(request.includedKinds, ['j'])
  assert.equal(request.excludedKinds, undefined)
})

test('a limit without a bound stays a number that a store can take', () => assert.equal(kindWeighted().request([1], Infinity).maxNeighbours, 2 ** 31 - 1))

test('a weight below zero, or that is no finite number, is refused', () => {
  for (const weight of [-1, NaN, Infinity]) {
    assert.throws(() => kindWeighted({ k: weight }), ArgumentRangeError)
    assert.throws(() => kindWeighted({}, { otherKinds: weight }), ArgumentRangeError)
  }
  assert.throws(() => kindWeighted({}, { others: 0 } as KindWeightedOptions), ArgumentError)
})

test('the lenses of the package start from words and meaning, and follow no links by themselves', () => {
  const kinds: (SeedKind | undefined)[] = ['lexical', 'semantic', 'subject', 'custom', undefined]
  for (const lens of [lookupLens, wanderLens]) {
    assert.deepEqual(kinds.filter((kind) => lens.seeds!({ name: 'any', kind } as SeedSource)), ['lexical', 'semantic'])
    assert.equal(lens.recallHops, 0)
  }
  assert.equal(lookupLens.expandHops, 0)
  assert.deepEqual(lookupLens.learning, { recall: false, expand: false, together: 0, weight: 1, walked: false })
  assert.deepEqual(wanderLens.learning, { recall: false, expand: true, together: 0, weight: 1, walked: false })
  assert.deepEqual(wanderLens.traversal!.request([1], 5), { ids: [1], limitPerKind: 5, maxNeighbours: 40, excludedKinds: ['resembles'] })
})
