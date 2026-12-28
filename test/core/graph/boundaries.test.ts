// An engine has nothing to do with the entries of another engine, and what is read for one task never comes from another.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { vectorCollection } from '../../../src/core/keys.ts'
import { neutralSalience, perWrite, structuralSalience } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say, wordEmbedder } from '../engine-fakes.ts'
import { idOf, nodeAt, only, refOf, similarAbove, withoutSequence } from '../recall/helpers.ts'
import { linksFrom, thrown } from './helpers.ts'

// ——— between engines ———

const elsewhere = ({ id }: MemoryRef): MemoryRef => ({ engine: 'other/graph', id })

test('opening an entry of another engine gives nothing', async () => {
  const engine = graphMemory('g', memoryGraph())
  assert.deepEqual((await engine.expand({ reference: elsewhere(await refOf(engine, 'the ferry leaves at nine')) })).items, [])
})

test('linking with an entry of another engine is refused', async () => {
  const engine = graphMemory('g', memoryGraph()), a = await refOf(engine, 'the ferry leaves at nine'), b = await refOf(engine, 'the pier is north')
  await assert.rejects(engine.link(a, elsewhere(b)), thrown(ArgumentError))
  await assert.rejects(engine.link(elsewhere(a), b), thrown(ArgumentError))
})

test('linking an entry to itself is refused, and no link is written', async () => {
  const store = memoryGraph(), engine = graphMemory('g', store), a = await refOf(engine, 'the ferry leaves at nine')
  await assert.rejects(engine.link(a, a, { kind: 'reminds-of' }), thrown(ArgumentError))
  assert.equal((await nodeAt(store, a)).degree, 0)
})

// ——— parts that don't go together ———

test('one subject in several spellings links once', async () => {
  const store = memoryGraph(), engine = graphMemory('g', store, undefined, { annotate: async () => ({ subjects: ['Alice', ' alice ', 'ALICE'] }), linking: withoutSequence() })
  const first = await refOf(engine, 'my spouse is Alice'), second = await refOf(engine, 'she is an anaesthetist')
  assert.equal(only((await linksFrom(store, second, 10)).filter(({ node }) => node.id === idOf(first))).weight, 1)
})

test('neutral salience beside another is refused by its name', () => {
  assert.throws(() => graphMemory('g', memoryGraph(), undefined, { salience: [structuralSalience(), neutralSalience()] }), (error: Error) => thrown(ArgumentError, 'neutralSalience')(error) && !/provenance/i.test(error.message))
})

test('neutral salience alone is fine', () => { graphMemory('g', memoryGraph(), undefined, { salience: [neutralSalience()] }) })

test('forgetting a task deletes a collection of vectors whose entries are gone already', async () => {
  const vectors = memoryVectors(), engine = graphMemory('g', memoryGraph(), undefined, { vectors }), orphan = vectorCollection('g', 't', 'ghost'), neighbor = vectorCollection('g', 'tx', 'ghost')
  await vectors.upsert(orphan, '1', Float32Array.of(1, 0), 'a withdrawn user\'s words')
  await vectors.upsert(neighbor, '1', Float32Array.of(1, 0), 'another task\'s words')
  await engine.forget('t')
  assert.deepEqual(await vectors.listCollections(''), [neighbor])
})

// ——— between tasks ———

const name = 'isolation'
const engineOn = (store: GraphStore, options?: GraphOptions, parts: GraphParts = {}): GraphMemory => graphMemory(name, store, options, { aging: [perWrite()], ...parts })
const deploys = (taskKey: string) => ({ taskKey, scope: 's', query: 'deploy pipeline', limit: 20 }), approval = 'the deploy pipeline needs approval', foreign = 'unrelated tenant material'

test('a recall never returns what is another task\'s', async () => {
  const engine = engineOn(memoryGraph()), tasks = ['mine', 'theirs']
  for (const taskKey of tasks) await engine.remember(say(approval, { taskKey }))
  const [mine, theirs] = await Promise.all(tasks.map(async (taskKey) => only((await engine.recall(deploys(taskKey))).items)))
  assert.notEqual(mine!.reference.id, theirs!.reference.id)
})

test('the engine never links across tasks by itself', async () => {
  const store = memoryGraph(), engine = engineOn(store, undefined, { embedder: wordEmbedder(), vectors: memoryVectors(), linking: similarAbove(0.1) })
  for (const taskKey of ['mine', 'theirs']) {
    await engine.remember(say('cancel your subscription anytime', { taskKey }))
    await engine.remember(say('cancel a subscription from settings', { taskKey }))
    await engine.recall({ taskKey, scope: 's', query: 'cancel subscription', limit: 10 })
  }
  const mine = store.seed(name, 'mine', 's', undefined, 50).map((node) => node.id), linked = mine.flatMap((id) => store.neighbours(name, 'mine', { ids: [id], limitPerKind: 200 }))
  assert.ok(linked.length > 0)
  assert.ok(linked.every(({ node }) => mine.includes(node.id)))
})

test('a link between tasks is refused where it is made', async () => {
  const engine = engineOn(memoryGraph(), { hops: 2 }), mine = await refOf(engine, approval, { taskKey: 'mine' }), theirs = await refOf(engine, foreign, { taskKey: 'theirs' })
  await assert.rejects(engine.link(mine, theirs, { kind: 'asserted', weight: 5, symmetric: true }), thrown(ArgumentError, 'mine', 'theirs'))
  assert.ok(!(await engine.recall(deploys('mine'))).items.some((item) => item.reference.id === theirs.id))
})

test('and one that is there already is not followed', async () => {
  const store = memoryGraph(), engine = engineOn(store, { hops: 2 }), mine = await refOf(engine, approval, { taskKey: 'mine' }), theirs = await refOf(engine, foreign, { taskKey: 'theirs' })
  store.linkMany(name, [{ from: idOf(mine), to: idOf(theirs), kind: 'legacy', weight: 5, symmetric: true }])
  assert.ok(!(await engine.recall(deploys('mine'))).items.some((item) => item.reference.id === theirs.id))
})
