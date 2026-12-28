// An engine with vectors: links between what is alike, a channel that searches by meaning, and what is left when either fails.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { lexicalSeeds, semanticSeeds } from '../../../src/core/policies/index.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { mapEmbedder, noting, wordEmbedder } from '../engine-fakes.ts'
import { ask, brokenEmbedder, byWrites, only, say, similarAbove } from './helpers.ts'

const linking = (embedder: Embedder | undefined, vectors: VectorStore | undefined, minSimilarity?: number): GraphMemory =>
  graphMemory('project/graph', memoryGraph(), undefined, { ...byWrites, embedder, vectors, log: () => {}, ...(minSimilarity !== undefined && { linking: similarAbove(minSimilarity) }) })

// ——— links between what is alike ———

test('a new entry is linked to one that is like it', async () => {
  const engine = linking(wordEmbedder(), memoryVectors(), 0.1)
  await engine.remember(say('you can cancel your subscription anytime'))
  await engine.remember(say('cancel your subscription from settings'))
  assert.ok((await engine.recall(ask('cancel'))).items.some((item) => item.degree >= 1))
})

test('a recall says that likeness has a part in the memory', async () => {
  const engine = linking(wordEmbedder(), memoryVectors())
  await engine.remember(say('a remembered thing'))
  assert.ok((await engine.recall(ask('remembered'))).ran.includes('similarity'))
})

test('without vectors links still form, and the recall says so', async () => {
  const engine = linking(undefined, undefined)
  await engine.remember(say('alpha about widgets'))
  await engine.remember(say('beta about widgets'))
  await engine.recall(ask('widgets'))
  const recalled = await engine.recall(ask('widgets'))
  assert.equal(recalled.items.length, 2)
  assert.ok(recalled.items.every((item) => item.degree >= 1))
  assert.ok(!recalled.ran.includes('similarity'))
})

test('an embedder that fails costs links and not the entry', async () => {
  const engine = linking(brokenEmbedder, memoryVectors())
  assert.ok((await engine.remember(say('still stored'))).reference.id)
  only((await engine.recall(ask('still'))).items)
})

test('a vector store that fails costs the vector and not the entry', async () => {
  const engine = linking(wordEmbedder(), { ...memoryVectors(), upsert() { throw new Error('the vector store is read-only') } })
  assert.ok((await engine.remember(say('still stored'))).reference.id)
  only((await engine.recall(ask('still'))).items)
})

test('an unrelated entry isn\'t linked', async () => {
  const engine = linking(wordEmbedder(), memoryVectors(), 0.99)
  await engine.remember(say('the deploy pipeline needs approval'))
  await engine.remember(say('kittens are small'))
  assert.equal(only((await engine.recall(ask('kittens'))).items).degree, 0)
})

test('an embedder that fails in a recall leaves the hits by words, and not nothing', async () => {
  const store = memoryGraph(), open = (embedder: Embedder) => {
    const vectors = memoryVectors(), log = () => {}
    return graphMemory('e', store, undefined, { embedder, vectors, log, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors, k: 5, log })] })
  }
  await open(wordEmbedder()).remember(say('the deploy pipeline needs approval'))
  assert.ok((await open(brokenEmbedder).recall(ask('deploy pipeline'))).items.some((item) => item.headline.includes('deploy')))
})

// ——— in one scope, and in all of them ———

const target = 'zzqq plumbing arrangements', other = 'yypp gardening notes', query = 'vvww trades contact'

async function household(k: number, vectors: VectorStore = memoryVectors()) {
  const { log, notices } = noting(), embedder = mapEmbedder({ [target]: [1, 0, 0], [query]: [1, 0, 0], [other]: [0, 1, 0] })
  const engine = graphMemory('project/graph', memoryGraph(), undefined, { embedder, vectors, log, seeds: [lexicalSeeds(), ...(k > 0 ? [semanticSeeds({ embedder, vectors, k, log })] : [])] })
  await engine.remember({ taskKey: 'household', scope: 'home', content: target })
  await engine.remember({ taskKey: 'household', scope: 'garden', content: other })
  return { notices, recall: async (scope?: string) => (await engine.recall({ taskKey: 'household', scope, query })).items }
}

test('a recall without a scope finds what is near in meaning in one of them', async () => {
  const { recall, notices } = await household(3)
  assert.ok((await recall()).some((item) => item.headline.includes('plumbing')))
  assert.deepEqual(notices, [])
})

test('a recall in the scope finds the same entry', async () => {
  const { recall, notices } = await household(3)
  assert.ok((await recall('home')).some((item) => item.headline.includes('plumbing')))
  assert.deepEqual(notices, [])
})

test('without the channel the query finds nothing, so the hits were by meaning', async () => {
  const { recall, notices } = await household(0)
  assert.deepEqual(await recall('home'), [])
  assert.deepEqual(await recall(), [])
  assert.deepEqual(notices, [])
})

test('vectors that can\'t be listed leave a recall without a scope empty, and one with a scope as it is', async () => {
  const { listCollections: _, ...unlistable } = memoryVectors(), { recall, notices } = await household(3, unlistable)
  assert.deepEqual(await recall(), [])
  assert.ok((await recall('home')).some((item) => item.headline.includes('plumbing')))
  assert.deepEqual(notices, [])
})
