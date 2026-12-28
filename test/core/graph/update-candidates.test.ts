// The entries that a write may replace: only suggested, and nothing changes by asking.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords, say, wordEmbedder } from '../engine-fakes.ts'
import { brokenEmbedder, nodeAt, only, refOf } from '../recall/helpers.ts'
import { jan, jul, mar, plainStore } from './helpers.ts'

const engineOn = (store: GraphStore = memoryGraph(), parts: GraphParts = {}): GraphMemory => graphMemory('project/graph', store, { minSimilarity: 0.1 }, { aging: [perWrite()], now: () => jul, log: () => {}, ...parts })
const [paris, berlin] = ['the client lives in Paris', 'the client lives in Berlin']
const contentsOf = (found: Awaited<ReturnType<GraphMemory['findUpdates']>>) => found.map(({ item }) => item.content)

test('a fact that was revised finds the entry it may replace, with its revision', async () => {
  const engine = engineOn(), reference = await refOf(engine, paris), { item, byWords, byMeaning } = only(await engine.findUpdates(say(berlin)))
  assert.deepEqual(item.reference, reference)
  assert.deepEqual([byWords, byMeaning], [true, false])
  assert.notEqual(item.revision, undefined)
  assert.equal(item.content, paris)
})

test('what isn\'t current in this task and scope never appears', async () => {
  const engine = engineOn()
  await engine.remember(say(paris))
  await engine.end('t', await refOf(engine, 'the client lives in Rome', { validFrom: jan }), { reason: 'moved', at: mar })
  await engine.remember(say('the client lives in Oslo', { scope: 'other-scope' }))
  await engine.remember(say('the client lives in Lima', { taskKey: 'other-task' }))
  await engine.remember(say('invoices are paid quarterly'))
  assert.deepEqual(contentsOf(await engine.findUpdates(say(berlin))), [paris])
})

test('the write itself is left out, whether it is stored yet or not', async () => {
  const engine = engineOn()
  await engine.remember(say(paris))
  assert.equal((await engine.findUpdates(say(berlin))).length, 1)
  await engine.remember(say(berlin))
  assert.deepEqual(contentsOf(await engine.findUpdates(say(berlin))), [paris])
})

test('asking changes nothing that a recall would have', async () => {
  const store = memoryGraph(), engine = engineOn(store), reference = await refOf(engine, paris), state = async () => {
    const { recallCount, stability, age, degree, revision } = await nodeAt(store, reference)
    return { recallCount, stability, age, degree, revision }
  }
  const before = await state()
  for (let i = 0; i < 2; i++) await engine.findUpdates(say(berlin))
  assert.deepEqual(await state(), before)
})

test('the limit bounds the list, and zero gives none', async () => {
  const engine = engineOn()
  for (let i = 0; i < 6; i++) await engine.remember(say(`the client lives in town number ${i}`))
  assert.equal((await engine.findUpdates(say(berlin), 3)).length, 3)
  assert.deepEqual(await engine.findUpdates(say(berlin), 0), [])
})

test('with an embedder they are found by meaning as well, and one that fails leaves those found by words', async () => {
  const [held, asked] = ['you can cancel your subscription anytime', 'cancel your subscription from settings']
  const found = async (parts: GraphParts) => {
    const engine = engineOn(memoryGraph(), { vectors: memoryVectors(), ...parts })
    await engine.remember(say(held))
    return only(await engine.findUpdates(say(asked)))
  }
  assert.equal((await found({ embedder: wordEmbedder() })).byMeaning, true)
  const { byWords, byMeaning } = await found({ embedder: brokenEmbedder })
  assert.deepEqual([byWords, byMeaning], [true, false])
})

test('a composite asks the member that can, and where none can there are none', async () => {
  const graph = engineOn(), blend = compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), graph]), wordsOnly = compositeMemory('lex', [lexicalMemory('lex/lex', fakeWords())])
  await graph.remember(say(paris))
  assert.equal((await blend.findUpdates(say(berlin))).length, 1)
  assert.deepEqual(await wordsOnly.findUpdates(say(berlin)), [])
})

const member = (name: string, store: GraphStore = memoryGraph()): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()] })

test('a composite asks the member that a write which replaces an entry would reach', async () => {
  const [untimed, timed] = [member('blend/untimed', plainStore()), member('blend/timed')]
  for (const engine of [untimed, timed]) await engine.remember(say(paris))
  assert.equal(only(await compositeMemory('blend', [untimed, timed]).findUpdates(say(berlin))).item.reference.engine, 'blend/timed')
})

test('a composite offers what every member has that such a write could reach', async () => {
  const [first, second] = [member('blend/first'), member('blend/second')]
  await first.remember(say('the office is on floor 3'))
  await second.remember(say(paris))
  assert.deepEqual((await compositeMemory('blend', [first, second]).findUpdates(say(berlin))).map(({ item }) => item.reference.engine), ['blend/first', 'blend/second'])
})
