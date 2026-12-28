// What is deleted is gone from the vectors too, also where another call or another process was just writing it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { vectorCollection, vectorPrefix } from '../../../src/core/keys.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { burstDampened, perWrite, type Aging } from '../../../src/core/policies/index.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say, wordEmbedder } from '../engine-fakes.ts'
import { day, gate, isWaiting, later, parking, plainStore, searchedOnly, thrown, took } from './helpers.ts'

const name = 'project/graph', minute = 60_000
interface Setting { store?: GraphStore; options?: GraphOptions; aging?: Aging; now?: () => Date }
const engineOn = (vectors: VectorStore | undefined, { store = memoryGraph(), options, aging = perWrite(), now }: Setting = {}): GraphMemory =>
  graphMemory(name, store, options, { aging: [aging], embedder: wordEmbedder(), vectors, now, log: () => {} })
/** One whose age only the store knows. No two writes are of one burst. */
const accumulating = (): Aging => {
  let writes = 0
  return burstDampened({ now: () => new Date(writes++ * minute) })
}
const payloads = async (vectors: VectorStore, taskKey = 't', scope = 's'): Promise<string[]> => (await vectors.search(vectorCollection(name, taskKey, scope), new Float32Array(64), 1000)).map(({ payload }) => payload)
async function crowd(engine: GraphMemory, writes: number): Promise<void> {
  for (let i = 0; i < writes; i++) await engine.remember(say(`unrelated filler number ${i}`, { scope: 'filler' }))
}
const card = say('the recovery key is written on the blue card'), faint = say('a faint associative entry about widgets')

// ——— forgetting ———

test('forgetting a scope removes the vectors it had', async () => {
  const vectors = memoryVectors(), engine = engineOn(vectors)
  await engine.remember(card)
  assert.ok((await payloads(vectors)).length > 0)
  await engine.forget('t', 's')
  assert.deepEqual(await payloads(vectors), [])
})

for (const [what, make] of [['', memoryVectors], [', even where the vectors can\'t be listed', searchedOnly]] as const) {
  test(`forgetting a task removes the vectors of all its scopes${what}`, async () => {
    const vectors: VectorStore = make(), engine = engineOn(vectors)
    await engine.remember(say('the recovery key is on the blue card', { scope: 'one' }))
    await engine.remember(say('the spare key is in the top drawer', { scope: 'two' }))
    await engine.forget('t')
    assert.deepEqual(await payloads(vectors, 't', 'one'), [])
    assert.deepEqual(await payloads(vectors, 't', 'two'), [])
  })
}

test('forgetting one task leaves the vectors of another', async () => {
  const vectors = memoryVectors(), engine = engineOn(vectors)
  await engine.remember(say('the retained fact about widgets', { taskKey: 'keep' }))
  await engine.remember(say('the withdrawn fact about widgets', { taskKey: 'drop' }))
  await engine.forget('drop')
  assert.deepEqual(await payloads(vectors, 'drop'), [])
  assert.ok((await payloads(vectors, 'keep')).length > 0)
})

test('so does forgetting a task whose name and scope read like those of the other', async () => {
  const vectors = memoryVectors(), embedder: Embedder = { model: 'one', embed: async (texts) => texts.map(() => [1, 0]) }, engine = graphMemory('E', memoryGraph(), undefined, { embedder, vectors })
  await engine.remember(say('kept', { taskKey: 'a', scope: 'b|c' }))
  await engine.remember(say('erased', { taskKey: 'a|b', scope: 'c' }))
  await engine.forget('a|b')
  assert.equal((await vectors.listCollections(vectorPrefix('E', 'a'))).length, 1)
})

// ——— pruning ———

test('pruning removes the vectors of what it removed', async () => {
  const vectors = memoryVectors(), engine = engineOn(vectors, { options: { minRetrievability: 0.9 } })
  await engine.remember(faint)
  await crowd(engine, 40)
  assert.ok(await engine.prune('t', { scope: 's' }) >= 1)
  assert.deepEqual(await payloads(vectors), [])
})

test('pruning leaves the vectors of what it kept', async () => {
  const vectors = memoryVectors(), engine = engineOn(vectors, { options: { minRetrievability: 0 } })
  await engine.remember(faint)
  await crowd(engine, 40)
  assert.equal(await engine.prune('t', { scope: 's' }), 0)
  assert.ok((await payloads(vectors)).length > 0)
})

test('an entry written while a prune was running keeps its vector', async () => {
  const vectors = memoryVectors(), inner = memoryGraph(), now = () => later(new Date(), day)
  let onGet: (() => Promise<unknown>) | undefined
  const store = plainStore({ async get(...given) { await onGet?.(); return inner.get(...given) } }, inner), engine = engineOn(vectors, { store, now }), other = engineOn(vectors, { store, now })
  await engine.remember(faint)
  onGet = () => {
    onGet = undefined
    return other.remember(say('a fresh entry about gadgets'))
  }
  assert.equal(await engine.prune('t', { scope: 's', minRetrievability: 0, olderThan: 0 }), 1)
  assert.deepEqual(await payloads(vectors), ['a fresh entry about gadgets'])
})

test('where the store itself says what is past its age, their vectors go as well', async () => {
  const vectors = memoryVectors(), engine = engineOn(vectors, { options: { minRetrievability: 0.9 }, aging: accumulating() })
  await engine.remember(faint)
  await crowd(engine, 200)
  assert.ok(await engine.prune('t', { scope: 's' }) >= 1)
  assert.deepEqual(await payloads(vectors), [])
})

test('without vectors that prune reads nothing more from the store', async () => {
  async function readsOf(vectors: VectorStore | undefined): Promise<number> {
    let seeds = 0
    const inner = memoryGraph(), store = plainStore({ seed(...given) { seeds++; return inner.seed(...given) } }, inner), engine = engineOn(vectors, { store, options: { minRetrievability: 0.9 }, aging: accumulating() })
    await engine.remember(faint)
    await crowd(engine, 200)
    const before = seeds
    await engine.prune('t', { scope: 's' })
    return seeds - before
  }
  assert.equal(await readsOf(undefined), 0)
  assert.equal(await readsOf(memoryVectors()), 2)
})

// ——— vectors that can't be deleted ———

const unavailable = () => { throw new Error('the vector store is unavailable') }
const removalHostile: VectorStore = { upsert() {}, search: () => [], delete: unavailable, removeCollection: unavailable }

test('then forgetting fails, and the entries are there to try again', async () => {
  const store = memoryGraph(), engine = engineOn(removalHostile, { store })
  await engine.remember(card)
  await assert.rejects(engine.forget('t', 's'), thrown(Error, 'unavailable'))
  assert.equal(store.seed(name, 't', 's', undefined, 10).length, 1)
})

test('a prune that has removed its entries by then doesn\'t', async () => {
  const store = memoryGraph(), engine = engineOn(removalHostile, { store, options: { minRetrievability: 0.9 } })
  await engine.remember(faint)
  await crowd(engine, 40)
  assert.ok(await engine.prune('t', { scope: 's' }) >= 1)
  assert.deepEqual(store.seed(name, 't', 's', 'faint', 10), [])
})

// ——— at the same time ———

test('forgetting between the storing of an entry and its vector leaves no vector', async () => {
  const vectors = memoryVectors(), inner = memoryGraph(), at = gate(), engine = engineOn(vectors, { store: plainStore({ async upsert(write) { const id = inner.upsert(write); await at.wait(); return id } }, inner) })
  const writing = engine.remember(card)
  await at.reached
  await engine.forget('t', 's')
  at.open()
  const written = await writing
  assert.deepEqual(await payloads(vectors), [])
  assert.ok(!took(written, 'similarity'))
})

test('forgetting while a vector is being written waits for it, and leaves none', async () => {
  const { vectors, parkNext, gate: at } = parking(), engine = engineOn(vectors)
  parkNext()
  const writing = engine.remember(card)
  await at.reached
  const forgetting = engine.forget('t', 's')
  assert.ok(await isWaiting(forgetting))
  at.open()
  await writing
  await forgetting
  assert.deepEqual(await payloads(vectors), [])
})

test('forgetting by another engine in that moment leaves no vector either', async () => {
  const store = memoryGraph(), { vectors, parkNext, gate: at } = parking(), [writer, forgetter] = [engineOn(vectors, { store }), engineOn(vectors, { store })]
  parkNext()
  const writing = writer.remember(card)
  await at.reached
  await forgetter.forget('t', 's')
  at.open()
  const written = await writing
  assert.deepEqual(await payloads(vectors), [])
  assert.ok(!took(written, 'similarity'))
})

test('a write of another engine, indexed while the entries are being deleted, leaves no vector', async () => {
  const inner = memoryGraph(), at = gate(), store = plainStore({ async forget(...given) { await at.wait(); inner.forget(...given) } }, inner), vectors = memoryVectors()
  const [writer, forgetter] = [engineOn(vectors, { store }), engineOn(vectors, { store })], forgetting = forgetter.forget('t')
  await at.reached
  await writer.remember(card)
  assert.ok((await payloads(vectors)).length > 0)
  at.open()
  await forgetting
  assert.deepEqual(inner.seed(name, 't', undefined, undefined, 10), [])
  assert.deepEqual(await payloads(vectors), [])
})

test('forgetting by another engine while entries are embedded anew leaves no vector', async () => {
  const store = memoryGraph(), { vectors, parkNext, gate: at } = parking(), [reindexer, forgetter] = [engineOn(vectors, { store }), engineOn(vectors, { store })]
  await reindexer.remember(card)
  await forgetter.forget('t', 's')
  await reindexer.remember(card)
  parkNext()
  const reindexing = reindexer.reindex('t', 's')
  await at.reached
  await forgetter.forget('t', 's')
  at.open()
  await reindexing
  assert.deepEqual(await payloads(vectors), [])
})
