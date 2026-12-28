import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { graphMemory, memoryGraph, memoryVectors, perWrite, vectorCollection } from '../../src/index.ts'
import { say, wordEmbedder } from '../core/engine-fakes.ts'

function outcome() {
  const store = memoryGraph()
  const engine = graphMemory('outcome', store, {}, { aging: [perWrite()] })
  const keep = async (text: string) => Number((await engine.remember(say(text))).reference.id)
  return { store, engine, keep }
}

test('the review log contains only the entry that recall returned', async () => {
  const { store, engine, keep } = outcome()
  const candidates = [await keep('deployment step one needs approval'), await keep('deployment step two needs review')]
  const { items } = await engine.recall({ taskKey: 't', scope: 's', query: 'deployment', limit: 1 })
  const logged = new Set(store.reviews('outcome').map(r => r.nodeId))
  assert.equal(items.length, 1)
  assert.deepEqual([...logged], [Number(items[0]!.reference.id)])
  assert.equal(candidates.filter(id => !logged.has(id)).length, 1)
})

const miss = (nodeId: number, batchId: string) => ({
  nodeId, batchId, preAge: 0, preStability: 0, preDifficulty: 0, preStrength: 0, preStrengthAge: 0, postStability: 0, postDifficulty: 0, verified: false,
})

test('a host can record a review of an entry never returned', async () => {
  const { store, keep } = outcome()
  const id = await keep('the fact the app expected')
  store.recordReviews('outcome', [miss(id, randomUUID())], 1000)
  assert.ok(store.reviews('outcome').some(r => r.nodeId === id && r.verified === false))
})

test('the review log gives a missed answer and a rejected one the same verdict', async () => {
  const { store, keep } = outcome()
  const batch = randomUUID(), a = await keep('first fact'), b = await keep('second fact')
  store.recordReviews('outcome', [
    { ...miss(a, batch), preAge: 1, preStability: 7, preDifficulty: 5, reviewGrade: 3, postStability: 7, postDifficulty: 5 },
    miss(b, batch),
  ], 1000)
  const rows = store.reviews('outcome').filter(r => r.batchId === batch)
  assert.deepEqual(rows.map(r => r.verified), [false, false])
  assert.notEqual(rows[0]!.reviewGrade, rows[1]!.reviewGrade)
  const rest = Object.keys(rows[0]!).filter(key => !/^(pre|post)/.test(key) &&
    !['id', 'engine', 'nodeId', 'batchId', 'createdAt', 'provenanceRetrievability', 'reviewGrade'].includes(key))
  assert.deepEqual(rest, ['verified'])
})

function index() {
  const store = memoryGraph(), vectors = memoryVectors(), embedder = wordEmbedder()
  const engine = graphMemory('rebuild', store, {}, { aging: [perWrite()], vectors, embedder })
  const collection = vectorCollection('rebuild', 't', 's')
  const embed = async (text: string) => Float32Array.from((await embedder.embed([text], 'document'))[0]!)
  const rebuild = async () => {
    const nodes = store.seed('rebuild', 't', 's', undefined, 2_147_483_647)
    for (const node of nodes) await vectors.upsert(collection, String(node.id), await embed(node.content), node.content)
    return nodes.length
  }
  const ids = async () => (await vectors.search(collection, new Float32Array(64), 1000)).map(m => m.id).sort()
  return { engine, vectors, collection, rebuild, ids, embed }
}

test('dropping and rebuilding the vector index restores all twelve IDs', async () => {
  const { engine, vectors, collection, rebuild, ids } = index()
  for (let i = 0; i < 12; i++) await engine.remember(say(`fact number ${i} about the deployment`))
  const indexed = await ids()
  assert.equal(indexed.length, 12)
  await vectors.removeCollection(collection)
  assert.deepEqual(await ids(), [])
  const page = await engine.recall({ taskKey: 't', scope: 's', query: 'deployment', limit: 20 })
  assert.equal(page.items.length, 12)
  assert.equal(await rebuild(), 12)
  assert.deepEqual(await ids(), indexed)
})

test('the rebuilt index gives the same payload and cosine for the same question', async () => {
  const { engine, vectors, collection, rebuild, embed } = index()
  const text = 'the production database runs on postgres'
  await engine.remember(say(text))
  await engine.remember(say('kittens are small and unrelated'))
  const query = await embed(text)
  const search = async () => {
    const rows = await vectors.search(collection, query, 1)
    assert.equal(rows.length, 1)
    const { id, payload, score } = rows[0]!
    return [id, payload, score.toFixed(6)]
  }
  const before = await search()
  await vectors.removeCollection(collection)
  await rebuild()
  assert.deepEqual(await search(), before)
})
