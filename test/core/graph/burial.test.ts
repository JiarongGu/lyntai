// What fades is buried and not deleted, and what a prune then deletes is what a recall rates as low, however its stability was set.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minimumStability } from '../../../src/core/finite.ts'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { dsr, perWrite, type Aging } from '../../../src/core/policies/index.ts'
import type { MemoryQuery } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { say } from '../engine-fakes.ts'
import { graphStores, type StoreName } from '../engine-stores.ts'
import { only, refOf, sqliteGraph } from '../recall/helpers.ts'

const everything = 2 ** 31 - 1
/** An engine that changes nothing by being read. */
const still: GraphOptions = { reinforceOn: { recall: false, expand: false }, coRecallCap: 0, logReviews: false }
const ask = (query: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, ...more })

// ——— buried ———

const burial = (store: GraphStore, options?: GraphOptions): GraphMemory => graphMemory('burial', store, options, { aging: [perWrite()], forgetting: dsr() })
async function crowd(engine: GraphMemory): Promise<void> {
  for (let i = 0; i < 600; i++) await engine.remember(say(`unrelated filler number ${i}`, { scope: 'noise' }))
}

test('a fact that was never recalled can be opened, however faint it is', async () => {
  const text = 'the recovery key is written on the blue card in the safe', store = sqliteGraph(), engine = burial(store), reference = await refOf(engine, text), isIt = (item: { reference: { id: string } }) => item.reference.id === reference.id
  await crowd(engine)
  const faint = (await burial(store, still).recall(ask('recovery key', { limit: 5 }))).items.find(isIt)
  assert.ok(!faint || faint.retrievability < 0.5)
  assert.equal(only((await engine.expand({ reference })).items.filter(isIt)).content, text)
})

test('fading deletes nothing, so a scope still holds all that was written to it', async () => {
  const store = sqliteGraph(), engine = burial(store), facts = 25, held = async () => (await store.seed('burial', 't', 's', undefined, everything)).length
  for (let i = 0; i < facts; i++) await engine.remember(say(`fact number ${i} about the deployment`))
  assert.equal(await held(), facts)
  await crowd(engine)
  assert.equal(await held(), facts)
  const { items } = await burial(store, still).recall(ask('deployment', { limit: facts }))
  assert.ok(items.length > 0)
  assert.ok(items.every((item) => item.retrievability < 1))
})

// ——— a stability that was never set ———

const curve = dsr(), initial = curve.initialStability
const write = async (store: GraphStore, content: string, initialStability: number, advance: number, scope = 's'): Promise<number> => store.upsert({ engine: 'g', taskKey: 't', scope, headline: content, content, grade: 'associative', initialStability, advance })

test('an entry without a stability is recalled as one that has the initial one', async () => {
  const store = sqliteGraph()
  await write(store, 'the reference fact about the harbour', initial, 1)
  await write(store, 'the unset fact about the harbour', NaN, 0)
  await write(store, 'unrelated filler', initial, 15, 'filler')
  const { items } = await graphMemory('g', store, still).recall(ask('harbour')), of = (part: string) => only(items.filter((item) => item.headline.includes(part))).retrievability
  assert.ok(of('reference') >= 0.01 && of('reference') <= 0.99)
  assert.ok(Math.abs(of('unset') - of('reference')) < 0.5e-9)
})

for (const backend of ['memory', 'file', 'sqlite'] satisfies StoreName[]) {
  test(`it is pruned where the curve buries it, and not before: ${backend}`, async (t) => {
    const store = graphStores[backend](t), engine = graphMemory('g', store, still), unset = await write(store, 'the unset fact', NaN, 1), half = { scope: 's', minRetrievability: 0.5 }
    await write(store, 'filler one', initial, initial / 4, 'filler')
    assert.equal((await engine.count('t', half))!.buried, 0)
    assert.equal(await engine.prune('t', half), 0)
    assert.ok(await store.get('g', unset))
    await write(store, 'filler two', initial, initial * curve.candidateCutoff(0.5) * 2, 'filler')
    assert.equal((await engine.count('t', half))!.buried, 1)
    assert.equal(await engine.prune('t', half), 1)
    assert.equal(await store.get('g', unset), undefined)
  })

  // ——— a stability of zero ———

  test(`a new entry that would have no stability gets the least there is, and the curve and a prune agree on it: ${backend}`, async (t) => {
    const aging: Aging = { kind: 'accumulating', advance: ({ content }) => ({ position: 1, encoding: content === 'zero' ? 0 : 1 }), age: ({ ordinal }) => ordinal }
    const store = graphStores[backend](t), engine = graphMemory('e', store, undefined, { aging: [aging], forgetting: curve }), entries = async () => store.seed('e', 't', 's', undefined, 10)
    await engine.remember(say('zero'))
    await engine.remember(say('a later note'))
    const { age, recallCount, stability } = only((await entries()).filter((node) => node.content === 'zero'))
    assert.equal(stability, minimumStability)
    assert.ok(curve.retrievability({ age, recallCount, stability, difficulty: 5, strength: 0, strengthAge: 0, signals: {} }) < 0.5)
    assert.equal(await engine.prune('t', { scope: 's', minRetrievability: 0.5 }), 1)
    assert.deepEqual((await entries()).map((node) => node.content), ['a later note'])
  })
}
