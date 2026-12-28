// What an embedder is asked for: a stored text as a document, and a question as a query.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inspectWiring } from '../../../src/core/factory.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { lexicalSeeds, perWrite, semanticSeeds } from '../../../src/core/policies/index.ts'
import { semanticStore } from '../../../src/core/semantic.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say, wordEmbedder } from '../engine-fakes.ts'
import { took } from './helpers.ts'

type Asked = [text: string, role: string]
/** An embedder that notes what it is asked for. */
function noting(inner: Embedder = wordEmbedder()): { embedder: Embedder; asked: Asked[] } {
  const asked: Asked[] = []
  return { asked, embedder: { ...inner, embed(texts, role, cancel) { asked.push(...texts.map((text): Asked => [text, role])); return inner.embed(texts, role, cancel) } } }
}
const down: Embedder = { model: 'down', embed: async () => { throw new Error('the embedder is down') } }

function engineWith(embedder: Embedder): GraphMemory {
  const vectors = memoryVectors(), log = () => {}
  return graphMemory('project/graph', memoryGraph(), undefined, { aging: [perWrite()], embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors, log })], log })
}
const [card, question] = ['the recovery key is written on the blue card', 'where is the recovery key']

test('a graph embeds what is written and what is embedded anew as documents, and what is asked as a query', async () => {
  const { embedder, asked } = noting(), engine = engineWith(embedder)
  await engine.remember(say(card))
  await engine.recall({ taskKey: 't', scope: 's', query: question })
  await engine.reindex('t')
  assert.deepEqual(asked, [[card, 'document'], [question, 'query'], [card, 'document']])
})

test('with an embedder that fails, the write says so and embedding anew counts it', async () => {
  const engine = engineWith(down), written = await engine.remember(say('the spare key is under the mat'))
  await engine.recall({ taskKey: 't', scope: 's', query: 'where is the spare key' })
  assert.ok(!took(written, 'similarity'))
  assert.deepEqual(await engine.reindex('t'), { indexed: 0, failed: 1, skipped: [], resumed: 0 })
})

test('an embedder without vectors to put its own in is nothing to report', () => {
  assert.deepEqual(inspectWiring([graphMemory('project/graph', memoryGraph(), undefined, { embedder: wordEmbedder() })]), [])
})

test('a memory by meaning embeds a text as a document, and a query as one', async () => {
  const { embedder, asked } = noting({ model: 'one', embed: async (texts) => texts.map(() => [1, 0]) }), memory = semanticStore({ embedder, vectors: memoryVectors() })
  await memory.remember('t', 's', 'the capital of France is Paris')
  await memory.recall('t', 's', 'where is Paris', { k: 5 })
  assert.deepEqual(asked, [['the capital of France is Paris', 'document'], ['where is Paris', 'query']])
})

test('an embedder that makes no difference between the two works as well', async () => {
  const memory = semanticStore({ embedder: wordEmbedder(), vectors: memoryVectors() })
  await memory.remember('t', 's', 'the capital of France is Paris')
  assert.ok((await memory.recall('t', 's', 'capital of France', { k: 5 })).length > 0)
})
