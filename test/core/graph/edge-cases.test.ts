// What was settled for the edges of a graph engine: which numbers it refuses, what zero means, and what it counts.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { coreOf, graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import type { MemoryQuery, MemoryRef, Signals } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { walkEngine } from '../../../src/core/walk.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { allOf, say } from '../engine-fakes.ts'
import { nodeAt, only, refOf } from '../recall/helpers.ts'
import { day, linksFrom, plainStore, thrown } from './helpers.ts'

function build(options?: GraphOptions): { engine: GraphMemory; store: ReturnType<typeof memoryGraph> } {
  const store = memoryGraph()
  return { store, engine: graphMemory('core', store, options) }
}
const ask = (query: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, ...more })

test('a composite lets an unknown name of a ranking through as the mistake of the caller', async () => {
  const { engine } = build()
  await engine.remember(say('console alpha note'))
  await assert.rejects(compositeMemory('project', [engine]).recall(ask('console', { ranking: 'nope' })), thrown(ArgumentRangeError))
})

test('so does a walk', async () => {
  const { engine } = build()
  await engine.remember(say('console alpha note'))
  await assert.rejects(allOf(walkEngine(engine, ask('console', { ranking: 'nope' }))), thrown(ArgumentRangeError))
})

for (const minRetrievability of [1.5, -0.1, NaN]) {
  test(`a prune below a retention of ${minRetrievability} is refused`, async () => {
    const { engine } = build()
    await engine.remember(say('a fact'))
    await assert.rejects(engine.prune('t', { scope: 's', minRetrievability }), thrown(ArgumentRangeError))
  })
}

test('a negative age to prune past is refused, and one that no entry has removes nothing', async () => {
  const { engine } = build()
  await engine.remember(say('a fact'))
  await assert.rejects(engine.prune('t', { scope: 's', minRetrievability: 0, olderThan: -day }), thrown(ArgumentRangeError))
  for (const olderThan of [Number.MAX_VALUE, Infinity]) assert.equal(await engine.prune('t', { scope: 's', minRetrievability: 0, olderThan }), 0)
})

for (const [what, content] of [['an empty', ''], ['a blank', '   ']] as const) {
  test(`${what} write is refused`, async () => {
    const { engine, store } = build()
    await assert.rejects(engine.remember(say(content)), thrown(ArgumentError))
    assert.equal(store.count('core', 't', undefined).entries, 0)
  })
}

test('with a budget of zero a recall keeps its first item, and an expansion the opened entry alone', async () => {
  const { engine } = build(), a = await refOf(engine, 'harbour alpha'), b = await refOf(engine, 'harbour beta')
  await engine.link(a, b, { weight: 1, symmetric: true })
  assert.equal((await engine.recall(ask('harbour', { charBudget: 0 }))).items.length, 1)
  assert.equal((await engine.expand({ reference: a, charBudget: 0 })).items.length, 1)
})

test('a negative budget for expansions is refused', () => assert.throws(() => build({ expandCharBudget: -1 }), thrown(ArgumentRangeError, 'entry alone')))

test('no more than 100 results are linked to one another', () => {
  assert.equal(coreOf(build({ coRecallCap: 100 }).engine).options.coRecallCap, 100)
  assert.throws(() => build({ coRecallCap: 101 }), thrown(ArgumentRangeError))
})

test('an entry that the budget cut is not refreshed', async () => {
  const { engine, store } = build(), a = await refOf(engine, 'harbour alpha'), b = await refOf(engine, 'harbour beta')
  const kept = only((await engine.recall(ask('harbour', { charBudget: 1, detail: 'full' }))).items).reference, cut = kept.id === a.id ? b : a
  assert.equal((await nodeAt(store, kept)).recallCount, 1)
  assert.equal((await nodeAt(store, cut)).recallCount, 0)
})

test('signals none of which is a finite number keep the stored ones, as none at all do', () => {
  const store = memoryGraph(), write = (signals: Signals) => store.upsert({ engine: 'core', taskKey: 't', scope: 's', headline: 'h', content: 'same content', grade: 'associative', initialStability: 5, advance: 1, signals }), id = write({ salience: 3 })
  write({ salience: NaN })
  assert.equal(store.get('core', id)!.signals.salience, 3)
})

test('a recall of the history links no entry that has ended', async () => {
  const { engine, store } = build(), paris = await refOf(engine, 'lives in Paris'), berlin = await refOf(engine, 'lives in Berlin', { supersedes: [paris] })
  const weight = async (of: MemoryRef) => (await linksFrom(store, of, 10)).reduce((sum, link) => sum + link.weight, 0), before = await weight(berlin)
  await engine.recall(ask('lives', { validity: 'history' }))
  assert.equal(await weight(berlin), before)
})

// ——— counting ———

/** Six entries that fade and a fact, in an engine that changes nothing by being read. */
async function seeded(store: GraphStore = memoryGraph()): Promise<GraphMemory> {
  const engine = graphMemory('project/graph', store, { reinforceOn: { recall: false, expand: false }, coRecallCap: 0, logReviews: false })
  for (let i = 0; i < 6; i++) await engine.remember(say(`associative fact number ${i} about the deploy`))
  await engine.remember(say('the production database is db-prod-2', { grade: 'authoritative' }))
  return engine
}
const everyItem = async (engine: GraphMemory) => (await engine.recall({ taskKey: 't', scope: 's', limit: 100 })).items

test('as buried count the entries that a recall rates below the threshold', async () => {
  const engine = await seeded(), items = await everyItem(engine), rates = items.filter((item) => item.grade === 'associative').map((item) => item.retrievability).sort((a, b) => a - b), minRetrievability = (rates[1]! + rates[2]!) / 2
  assert.equal(items.length, 7)
  const buried = rates.filter((rate) => rate < minRetrievability).length
  assert.ok(buried >= 1 && buried < rates.length)
  const counts = await engine.count('t', { scope: 's', minRetrievability })
  assert.deepEqual([counts!.buried, counts!.entries, counts!.authoritative], [buried, 7, 1])
})

test('a fact is never buried', async () => assert.equal((await (await seeded()).count('t', { minRetrievability: 1.5 }))!.buried, 6))

test('nor is an entry that has ended', async () => {
  const engine = await seeded(), first = (await everyItem(engine)).find((item) => item.grade === 'associative')!
  await engine.end('t', first.reference, { reason: 'superseded by hand' })
  const counts = await engine.count('t', { minRetrievability: 1.5 })
  assert.deepEqual([counts!.buried, counts!.entries], [5, 7])
})

test('below a threshold of zero nothing is buried', async () => assert.equal((await (await seeded()).count('t', { minRetrievability: 0 }))!.buried, 0))

test('a store says nothing of what is buried, and the engine does', async () => {
  const store = memoryGraph(), engine = await seeded(store), stored = store.count('project/graph', 't', undefined), { buried, ...counted } = (await engine.count('t'))!
  assert.ok(!('buried' in stored))
  assert.notEqual(buried, undefined)
  assert.deepEqual(counted, stored)
})

test('a store that can\'t count gives no answer, and not zero', async () => assert.equal(await (await seeded(plainStore())).count('t'), undefined))
