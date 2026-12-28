// What is noted of every use of an entry, to fit a curve later. Nothing in the memory goes by it.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { GraphMemory } from '../../../src/core/graph/engine.ts'
import { dsr } from '../../../src/core/policies/index.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { close, stateOf } from '../policies/helpers.ts'
import { ask, engineOver, idOf, only, refOf, say, sqliteGraph } from './helpers.ts'

const crowd = async (engine: GraphMemory, writes: number) => { for (let i = 0; i < writes; i++) await engine.remember({ taskKey: 't', scope: 'filler', content: `unrelated filler number ${i}` }) }

test('uses are noted by default', async () => {
  const store = sqliteGraph(), engine = engineOver(store)
  await engine.remember(say('logged by default'))
  await crowd(engine, 5)
  await engine.recall(ask('default'))
  assert.ok((await store.reviews('e')).length > 0)
})

test('none are noted where that is turned off', async () => {
  const store = sqliteGraph(), engine = engineOver(store, {}, { logReviews: false })
  await engine.remember(say('never logged'))
  await crowd(engine, 5)
  await engine.recall(ask('logged'))
  assert.deepEqual(await store.reviews('e'), [])
})

test('the grade that is noted is the one the use went by, of the entry as it was before', async () => {
  const store = sqliteGraph(), curve = dsr({ reinforceGain: 2 }), engine = engineOver(store, { forgetting: curve }), reference = await refOf(engine, 'graded on recall')
  await crowd(engine, 12)
  await engine.recall(ask('graded'))
  const row = only(await store.reviews('e')), before = stateOf({ age: 12, stability: 20 }), after = curve.reinforce(before)
  assert.equal(row.nodeId, idOf(reference))
  close(row.preAge, 12, 6)
  close(row.preStability, 20, 6)
  close(row.preDifficulty, 5, 6)
  close(row.reviewGrade!, 2 + 2 * curve.retrievability(before), 6)
  assert.ok(after.stability > before.stability)
  close(row.postStability, after.stability, 6)
  close(row.postDifficulty, after.difficulty, 6)
})

test('recalls without a write in between have no grade', async () => {
  const store = sqliteGraph(), engine = engineOver(store)
  await engine.remember(say('recalled twice in a row'))
  await engine.recall(ask('twice'))
  await engine.recall(ask('twice'))
  assert.deepEqual((await store.reviews('e')).map((row) => row.reviewGrade), [undefined, undefined])
})

test('what is noted has no part in recalling, ranking or pruning', async () => {
  async function run(isPolluted: boolean) {
    const store = sqliteGraph(), engine = engineOver(store), stable = await refOf(engine, 'a stable fact')
    await crowd(engine, 30)
    const prunable = await refOf(engine, 'a fact worth pruning')
    await crowd(engine, 200)
    await engine.remember(say('a fact just written'))
    if (isPolluted) {
      const bogus = (nodeId: number) => ({ nodeId, batchId: randomUUID(), preAge: 999_999, preStability: 0.0001, preDifficulty: 10, preStrength: 500, preStrengthAge: 500, reviewGrade: 2, postStability: 0.0001, postDifficulty: 10 })
      await store.recordReviews('e', [stable, prunable, stable].map((reference) => bogus(idOf(reference))), 1000)
    }
    const recall = await engine.recall(ask('stable')), pruned = await engine.prune('t', { scope: 's', minRetrievability: 0.3 })
    return { ran: recall.ran, item: only(recall.items), pruned, survivors: (await store.seed('e', 't', 's', undefined, 100)).map((node) => node.content).sort() }
  }
  const clean = await run(false), polluted = await run(true)
  assert.deepEqual(polluted.ran, clean.ran)
  assert.equal(polluted.item.headline, clean.item.headline)
  assert.equal(polluted.item.grade, clean.item.grade)
  close(polluted.item.relevance, clean.item.relevance, 12)
  close(polluted.item.retrievability, clean.item.retrievability, 12)
  assert.equal(polluted.item.degree, clean.item.degree)
  assert.equal(clean.pruned, 1)
  assert.equal(polluted.pruned, 1)
  assert.deepEqual(clean.survivors, ['a fact just written', 'a stable fact'])
  assert.deepEqual(polluted.survivors, clean.survivors)
})

test('all that one recall used shares an ID', async () => {
  const store = sqliteGraph(), engine = engineOver(store)
  await engine.remember(say('shared batch alpha'))
  await engine.remember(say('shared batch beta'))
  await crowd(engine, 5)
  assert.equal((await engine.recall(ask(undefined, { limit: 10 }))).items.length, 2)
  const rows = await store.reviews('e')
  assert.equal(rows.length, 2)
  assert.equal(rows[0]!.batchId, rows[1]!.batchId)
})

test('a log that fails costs neither the hits, nor what is learned, nor the links between them', async () => {
  const inner = memoryGraph(), unavailable = () => { throw new Error('the review log is unavailable') }, told: string[] = []
  // a store that writes one part after the other, as the contract lets it
  const store = {
    ...inner, recordReviews: unavailable,
    writeBack(engine: string, { touches, edges, reviews }: Parameters<typeof inner.writeBack>[1]) {
      inner.touch(engine, touches)
      inner.linkMany(engine, edges)
      if (reviews.length > 0) unavailable()
    },
  }
  const engine = engineOver(store, { log: ({ message }) => { told.push(message) } }, undefined, 'project/graph')
  await engine.remember(say('reinforced despite a broken log alpha'))
  await engine.remember(say('reinforced despite a broken log beta'))
  await crowd(engine, 30)
  const first = (await engine.recall(ask(undefined, { limit: 10 }))).items, again = (await engine.recall(ask(undefined, { limit: 10 }))).items
  assert.deepEqual([first.length, again.length], [2, 2])
  for (const item of first) assert.ok(item.retrievability < 0.5)
  for (const item of again) {
    close(item.retrievability, 1, 9)
    assert.ok(item.degree > 0)
  }
  assert.equal(told.length, 2)
})

test('the engine\'s own bound holds for the log', async () => {
  const store = sqliteGraph(), engine = engineOver(store, {}, { reviewLogCap: 3 })
  await engine.remember(say('capped'))
  for (let i = 0; i < 10; i++) {
    await engine.remember({ taskKey: 't', scope: 'filler', content: `filler ${i}` })
    await engine.recall(ask('capped'))
  }
  assert.equal((await store.reviews('e')).length, 3)
})
