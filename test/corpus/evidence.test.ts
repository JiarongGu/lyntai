// The entries are the record, and the vectors beside them can be made anew. What the notes on each use say, and what they don't.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { graphMemory } from '../../src/core/graph/engine.ts'
import { vectorCollection } from '../../src/core/keys.ts'
import { perWrite } from '../../src/core/policies/index.ts'
import type { Review } from '../../src/core/store.ts'
import { memoryVectors } from '../../src/core/vectors.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { say, wordEmbedder } from '../core/engine-fakes.ts'
import { close } from '../core/policies/helpers.ts'

const aging = [perWrite()]

// ——— vectors ———

/** A memory with vectors, and a way to make them again from its entries. */
function indexed() {
  const store = memoryGraph(), vectors = memoryVectors(), embedder = wordEmbedder(), collection = vectorCollection('e', 't', 's')
  const vectorOf = async (text: string): Promise<Float32Array> => Float32Array.from((await embedder.embed([text], 'document'))[0]!)
  return {
    engine: graphMemory('e', store, undefined, { aging, embedder, vectors }), vectors, collection, vectorOf,
    ids: async (): Promise<string[]> => (await vectors.search(collection, new Float32Array(64), 1000)).map(({ id }) => id).sort(),
    async rebuild(): Promise<number> {
      const nodes = await store.seed('e', 't', 's', undefined, Infinity)
      for (const { id, taskKey, scope, content } of nodes) await vectors.upsert(vectorCollection('e', taskKey, scope), String(id), await vectorOf(content), content)
      return nodes.length
    },
  }
}

test('to drop the vectors loses no entry, and they can be made anew in full', async () => {
  const { engine, vectors, collection, ids, rebuild } = indexed()
  for (let i = 0; i < 12; i++) await engine.remember(say(`fact number ${i} about the deployment`))
  const before = await ids()
  assert.equal(before.length, 12)
  await vectors.removeCollection(collection)
  assert.deepEqual(await ids(), [])
  assert.equal((await engine.recall({ taskKey: 't', scope: 's', query: 'deployment', limit: 20 })).items.length, 12)
  assert.equal(await rebuild(), 12)
  assert.deepEqual(await ids(), before)
})

test('vectors that were made anew answer as those before them did', async () => {
  const { engine, vectors, collection, vectorOf, rebuild } = indexed(), content = 'the production database runs on postgres'
  await engine.remember(say(content))
  await engine.remember(say('kittens are small and unrelated'))
  const nearest = async () => (await vectors.search(collection, await vectorOf(content), 1))[0]!, before = await nearest()
  await vectors.removeCollection(collection)
  await rebuild()
  const after = await nearest()
  assert.deepEqual([after.id, after.payload], [before.id, before.payload])
  close(after.score, before.score, 6)
})

// ——— notes on each use ———

test('a recall notes only what it returned, so nothing tells what it missed', async () => {
  const store = memoryGraph(), engine = graphMemory('e', store, undefined, { aging })
  for (const content of ['deployment step one needs approval', 'deployment step two needs review']) await engine.remember(say(content))
  const { items } = await engine.recall({ taskKey: 't', scope: 's', query: 'deployment', limit: 1 })
  assert.equal(items.length, 1)
  assert.deepEqual([...new Set((await store.reviews('e')).map(({ nodeId }) => nodeId))], [Number(items[0]!.reference.id)])
})

test('an application can note an entry that no recall returned', async () => {
  const store = memoryGraph(), { reference } = await graphMemory('e', store, undefined, { aging }).remember(say('the fact the app expected')), nodeId = Number(reference.id)
  await store.recordReviews('e', [{ nodeId, batchId: randomUUID(), preAge: 0, preStability: 0, preDifficulty: 0, preStrength: 0, preStrengthAge: 0, postStability: 0, postDifficulty: 0, verified: false }], 1000)
  assert.ok((await store.reviews('e')).some((review) => review.nodeId === nodeId && review.verified === false))
})

test('a miss that an application notes looks like one that a judge turned down', async () => {
  const store = memoryGraph(), engine = graphMemory('e', store, undefined, { aging }), idOf = async (content: string) => Number((await engine.remember(say(content))).reference.id), batchId = randomUUID()
  const before = { batchId, preStrength: 0, preStrengthAge: 0, verified: false }
  await store.recordReviews('e', [
    { ...before, nodeId: await idOf('first fact'), preAge: 1, preStability: 7, preDifficulty: 5, reviewGrade: 3, postStability: 7, postDifficulty: 5 },
    { ...before, nodeId: await idOf('second fact'), preAge: 0, preStability: 0, preDifficulty: 0, postStability: 0, postDifficulty: 0 },
  ], 1000)
  const rows = (await store.reviews('e')).filter((review) => review.batchId === batchId)
  assert.equal(rows.length, 2)
  assert.ok(rows.every(({ verified }) => verified === false))
  assert.notEqual(rows[0]!.reviewGrade, rows[1]!.reviewGrade)
  // beside what the entry is and what its curve said, the verdict is all there is
  const known = new Set<keyof Review | string>(['id', 'engine', 'nodeId', 'batchId', 'createdAt', 'provenanceRetrievability', 'reviewGrade'])
  assert.deepEqual(Object.keys(rows[0]!).filter((name) => !known.has(name) && !name.startsWith('pre') && !name.startsWith('post')), ['verified'])
})
