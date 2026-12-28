// Vector arithmetic, the store that keeps vectors in this process, a search with a filter in a store that has none, and the guard
// against mixing two models.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../src/core/errors.ts'
import type { Notice } from '../../src/core/models.ts'
import type { VectorFilter, VectorStore } from '../../src/core/stores.ts'
import { cosine, isSpaced, memoryVectors, normalizeInPlace, searchWithin, spacedVectors, weightedMeanDirection } from '../../src/core/vectors.ts'
import { vectorStoreContract } from '../stores/vector-contract.ts'

const v = (...components: number[]): Float32Array => Float32Array.from(components)
const near = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 5e-7, `${actual} is not ${expected}`)

// ——— arithmetic ———

test('normalizing scales to length 1 and keeps the direction', () => {
  const vector = v(3, 4)
  normalizeInPlace(vector)
  near(vector[0]!, 0.6)
  near(vector[1]!, 0.8)
  near(Math.hypot(...vector), 1)
})

test('a vector of zeros is left alone rather than becoming NaN', () => {
  const vector = v(0, 0, 0, 0)
  normalizeInPlace(vector)
  assert.deepEqual(vector, v(0, 0, 0, 0))
})

test('a vector of length 1 is unchanged by normalizing', () => {
  const vector = v(1, 0, 0)
  normalizeInPlace(vector)
  assert.deepEqual(vector, v(1, 0, 0))
})

test('after normalizing, the cosine is the plain dot product', () => {
  const [a, b] = [v(2, 1, 0), v(1, 3, 0)]
  const expected = cosine(a, b)
  normalizeInPlace(a)
  normalizeInPlace(b)
  near(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!, expected)
})

test('a missing vector is a mistake of the caller', () => assert.throws(() => normalizeInPlace(null as unknown as Float32Array), ArgumentError))

test('the mean direction weighs each vector at length 1 and scales the sum', () => {
  const pooled = weightedMeanDirection([v(3, 0), v(0, 2)], [1, 3])
  near(pooled[0]!, 1 / Math.sqrt(10))
  near(pooled[1]!, 3 / Math.sqrt(10))
})

test('one vector is pooled to itself at length 1', () => assert.deepEqual(weightedMeanDirection([v(3, 4)], [5]), v(0.6, 0.8)))

test('a vector of zeros has no direction and adds nothing whatever its weight', () => assert.deepEqual(weightedMeanDirection([v(0, 0), v(2, 0)], [100, 1]), v(1, 0)))

test('directions that cancel fall back to the heaviest', () => assert.deepEqual(weightedMeanDirection([v(4, 0), v(-2, 0), v(1, 0)], [1, 2, 1]), v(-1, 0)))

test('the first of two equally heavy ones is taken', () => assert.deepEqual(weightedMeanDirection([v(2, 0), v(-2, 0)], [50, 50]), v(1, 0)))

test('the fallback passes over a heavier vector of zeros', () => {
  assert.deepEqual(weightedMeanDirection([v(0, 0), v(2, 0), v(-1, 0), v(5, 0)], [9, 1, 2, 1]), v(-1, 0))
  assert.deepEqual(weightedMeanDirection([v(0, 0), v(3, 0), v(-1, 0)], [9, 1, 1]), v(1, 0))
})

for (const component of [NaN, Infinity, -Infinity]) test(`a component that is not finite is refused rather than pooled: ${component}`, () => {
  assert.throws(() => weightedMeanDirection([v(1, 0), v(component, 1)], [1, 1]), (error) => error instanceof ArgumentError && error.message.includes('Vector 1'))
})

test('a missing vector among several is refused', () => assert.throws(() => weightedMeanDirection([v(1, 0), null as unknown as Float32Array], [1, 1]), ArgumentError))

test('vectors of zeros are pooled to zeros rather than NaN', () => assert.deepEqual(weightedMeanDirection([v(0, 0), v(0, 0)], [1, 1]), v(0, 0)))

test('the vectors are left as they were, and the result is a new one', () => {
  const only = v(3, 4)
  assert.notEqual(weightedMeanDirection([only], [1]), only)
  assert.deepEqual(only, v(3, 4))
})

test('vectors of different lengths are refused', () => assert.throws(() => weightedMeanDirection([v(1, 0), v(1, 0, 0)], [1, 1]), ArgumentError))

test('another number of weights than of vectors is refused', () => assert.throws(() => weightedMeanDirection([v(1, 0), v(0, 1)], [1]), ArgumentError))

test('nothing to pool is refused', () => assert.throws(() => weightedMeanDirection([], []), ArgumentError))

for (const weight of [-1, NaN, Infinity]) test(`a weight that is negative or not finite is refused: ${weight}`, () => assert.throws(() => weightedMeanDirection([v(1, 0), v(0, 1)], [1, weight]), ArgumentRangeError))

test('missing arguments are refused', () => {
  assert.throws(() => weightedMeanDirection(null as unknown as Float32Array[], [1]), ArgumentError)
  assert.throws(() => weightedMeanDirection([v(1)], null as unknown as number[]), ArgumentError)
})

// ——— in this process ———

vectorStoreContract('memoryVectors', memoryVectors)

test('a search returns what sorting every cosine returns', async () => {
  const store = memoryVectors()
  // few values on few axes, so that many scores are equal
  const vectors = new Map(Array.from({ length: 500 }, (_, i) => [`m${String(i).padStart(3, '0')}`, v((i * 7) % 4, Math.floor(i / 3) % 4, Math.floor(i / 11) % 4, 1)]))
  for (const [id, vector] of vectors) await store.upsert('c', id, vector, `p${id}`)
  const query = v(1, 2, 3, 1)
  for (const k of [1, 7, 40, 500, 900]) {
    const expected = [...vectors].map(([id, vector]) => ({ id, score: cosine(query, vector) })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, k)
    assert.deepEqual((await store.search('c', query, k)).map(({ id, score }) => ({ id, score })), expected)
  }
})

test('a caller that reuses its buffer does not change what was stored', async () => {
  const store = memoryVectors()
  const buffer = v(1, 0)
  await store.upsert('c', 'a', buffer, 'p')
  buffer.set([0, 1])
  near((await store.search('c', v(1, 0), 1))[0]!.score, 1)
})

// ——— a filter for a store that has none ———

/** A store that ignores a filter, as one of an application does that was written without. */
function withoutFilter(): VectorStore {
  const { search, ...store } = memoryVectors()
  return { ...store, search: (collection, query, k) => search(collection, query, k) }
}

vectorStoreContract('a store without filters', () => {
  const plain = withoutFilter()
  return { ...plain, search: (collection, query, k, filter) => (filter ? searchWithin(plain, collection, query, k, filter) : plain.search(collection, query, k)) }
})

test('a filter reads its lists once per search and not once per candidate', async () => {
  const [plain, kept] = [withoutFilter(), memoryVectors()]
  const searches = [[plain, (filter: VectorFilter) => searchWithin(plain, 'e', v(1, 0), 10, filter)], [kept, (filter: VectorFilter) => kept.search('e', v(1, 0), 10, filter)]] as const
  for (const [store, search] of searches) {
    for (let i = 0; i < 50; i++) await store.upsert('e', `id-${i}`, v(1, i), String(i))
    const reads = new Map<string, number>()
    const counted = (name: string, ids: string[]): string[] => new Proxy(ids, {
      get(target, key) {
        if (key === '0') reads.set(name, (reads.get(name) ?? 0) + 1)
        return Reflect.get(target, key) as unknown
      },
    })
    const hits = await search({ ids: counted('ids', ['id-3', 'id-7']), excludeIds: counted('excludeIds', ['id-7']) })
    assert.deepEqual(hits.map((hit) => hit.id), ['id-3'])
    assert.deepEqual([...reads], [['ids', 1], ['excludeIds', 1]])
  }
})

// ——— one model per collection ———

const probe = v(1, 0, 0)
const quiet = (): void => {}
const guard = (inner: VectorStore, space: string) => spacedVectors(inner, { space, log: quiet })

test('a collection written under one space refuses a write from another', async () => {
  const inner = memoryVectors()
  await guard(inner, 'model-a').upsert('c', '1', probe, 'first')
  await assert.rejects(async () => guard(inner, 'model-b').upsert('c', '2', probe, 'second'), /model-a.*model-b/)
  assert.equal((await inner.search('c', probe, 10)).length, 1)
})

test('a search of another space\'s collection finds nothing, and says so once', async () => {
  const inner = memoryVectors()
  const notices: Notice[] = []
  await guard(inner, 'model-a').upsert('c', '1', probe, 'first')
  const other = spacedVectors(inner, { space: 'model-b', log: (notice) => void notices.push(notice) })
  assert.deepEqual(await other.search('c', probe, 10), [])
  assert.deepEqual(await other.search('c', probe, 10, {}), [])
  assert.equal(notices.length, 1)
  assert.equal(notices[0]!.level, 'warning')
  assert.match(notices[0]!.message, /collection c holds vector space 'model-a'/)
  assert.equal((await guard(inner, 'model-a').search('c', probe, 10)).length, 1)
})

test('a collection without a mark is searched, and belongs to the first that writes to it', async () => {
  const inner = memoryVectors()
  await inner.upsert('c', '1', probe, 'legacy')
  const guarded = guard(inner, 'model-a')
  assert.equal((await guarded.search('c', probe, 10)).length, 1)
  await guarded.upsert('c', '2', probe, 'new')
  await assert.rejects(async () => guard(inner, 'model-b').upsert('c', '3', probe, 'other'), /model-a/)
})

test('removing a collection removes its mark', async () => {
  const inner = memoryVectors()
  await guard(inner, 'model-a').upsert('c', '1', probe, 'first')
  await guard(inner, 'model-a').removeCollection('c')
  await guard(inner, 'model-b').upsert('c', '2', probe, 'second')
  assert.equal((await guard(inner, 'model-b').search('c', probe, 10)).length, 1)
})

test('reading another space\'s vectors back throws', async () => {
  const inner = memoryVectors()
  await guard(inner, 'model-a').upsert('c', '1', probe, 'first')
  await assert.rejects(async () => guard(inner, 'model-b').get!('c', ['1']), /model-a/)
})

test('the marks are never listed as a collection', async () => {
  const guarded = guard(memoryVectors(), 'model-a')
  await guarded.upsert('c', '1', probe, 'first')
  assert.deepEqual(await guarded.listCollections!(''), ['c'])
})

test('the guard can do what the store below can, and no more', () => {
  const { listCollections, ...unlisted } = memoryVectors()
  assert.equal(typeof listCollections, 'function')
  assert.deepEqual([guard(unlisted, 'model-a').listCollections, typeof guard(unlisted, 'model-a').get], [undefined, 'function'])
  assert.deepEqual([typeof guard(memoryVectors(), 'model-a').listCollections, typeof guard(memoryVectors(), 'model-a').get], ['function', 'function'])
  assert.deepEqual([isSpaced(guard(unlisted, 'model-a')), isSpaced(memoryVectors()), isSpaced(undefined)], [true, false, false])
})

test('a blank name of a space is refused', () => assert.throws(() => guard(memoryVectors(), ' '), ArgumentError))

test('a collection on its way into a space takes writes, is searched by nobody, and tells how far it got', async () => {
  const inner = memoryVectors()
  await guard(inner, 'model-a').upsert('c', '1', probe, 'first')
  const target = guard(inner, 'model-b')
  assert.equal(await target.resumePoint('c'), undefined)
  await target.markMoving('c', 41)
  assert.equal(await target.resumePoint('c'), 41)
  assert.equal(await guard(inner, 'model-a').resumePoint('c'), undefined)
  await target.upsert('c', '2', probe, 'second')
  assert.equal(await target.resumePoint('c'), 41)
  assert.deepEqual(await target.search('c', probe, 10), [])
  await assert.rejects(async () => guard(inner, 'model-a').upsert('c', '3', probe, 'third'), /unfinished re-embed into vector space 'model-b'/)
  await target.stamp('c')
  assert.equal(await target.stampOf('c'), 'model-b')
  assert.equal((await target.search('c', probe, 10)).length, 2)
})

test('the marks are found in a store without filters', async () => {
  const inner = withoutFilter()
  for (const [collection, space] of [['c', 'model-a'], ['d', 'model-b']] as const) await guard(inner, space).upsert(collection, '1', probe, 'first')
  assert.deepEqual([await guard(inner, 'model-a').stampOf('c'), await guard(inner, 'model-a').stampOf('d'), await guard(inner, 'model-a').stampOf('e')], ['model-a', 'model-b', undefined])
})

test('closing the guard closes the store below, unless something else keeps it', async () => {
  let closed = 0
  const inner = { ...memoryVectors(), close: () => { closed++ } }
  assert.equal(spacedVectors(inner, { space: 'model-a', kept: true }).close, undefined)
  await spacedVectors(inner, { space: 'model-a' }).close!()
  assert.equal(closed, 1)
})
