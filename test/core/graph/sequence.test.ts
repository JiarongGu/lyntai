// What was written before and after an entry, in its scope or in its thread, and links that a write states itself.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { kindWeighted, perWrite, threadLinking, type Linking } from '../../../src/core/policies/index.ts'
import type { MemoryItem, MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say } from '../engine-fakes.ts'
import { graphStores, type StoreName } from '../engine-stores.ts'
import { idOf, only, refOf, withoutSequence } from '../recall/helpers.ts'
import { linksFrom, thrown } from './helpers.ts'

// ——— in the order of writing ———

const engineOn = (store: GraphStore = memoryGraph(), linking?: Linking[], parts: GraphParts = {}): GraphMemory => graphMemory('seq', store, { hops: 2 }, { aging: [perWrite()], linking, ...parts })
const itemOf = (items: readonly MemoryItem[], { id }: MemoryRef): MemoryItem => only(items.filter((item) => item.reference.id === id))

test('what was written next is one expansion away, though it has nothing in common', async () => {
  const engine = engineOn(), a = await refOf(engine, 'the deploy key rotates on fridays'), b = await refOf(engine, 'lunch was pasta')
  const { reference } = only((await engine.recall({ taskKey: 't', scope: 's', query: 'deploy', lens: 'wander' })).items)
  assert.deepEqual(reference, a)
  assert.deepEqual(itemOf((await engine.expand({ reference, lens: 'wander' })).items, b).reach, { steps: 1, origin: a, from: a, kind: 'precedes', weight: 1 })
})

test('one kind leads to the next entry, and another to the one before', async () => {
  const engine = engineOn(undefined, undefined, { lenses: { forward: { traversal: kindWeighted({ precedes: 2, follows: 1 }) } } }), refs: MemoryRef[] = []
  for (const text of ['harbour fog', 'ledger audit', 'orchard frost', 'lantern repair', 'meadow survey']) refs.push(await refOf(engine, text))
  const { items } = await engine.expand({ reference: refs[2]!, lens: 'forward' })
  assert.deepEqual(items.map((item) => item.reference), [refs[2], refs[3], refs[1]])
  assert.deepEqual(items.slice(1).map((item) => item.reach!.kind), ['precedes', 'follows'])
})

test('writing an entry again links nothing to it anew', async () => {
  const store = memoryGraph(), engine = engineOn(store), before = await refOf(engine, 'first entry'), entry = await refOf(engine, 'second entry')
  await engine.remember(say('third entry'))
  await engine.remember(say('second entry'))
  const linked = async (from: MemoryRef, kind: string) => (await linksFrom(store, from)).filter((link) => link.kind === kind).map(({ node, weight }) => [node.id, weight])
  assert.deepEqual(await linked(entry, 'follows'), [[idOf(before), 1]])
  assert.deepEqual((await linked(before, 'precedes')).map(([id]) => id), [idOf(entry)])
})

test('the order of writing doesn\'t change how entries fade', async () => {
  async function second(linking?: Linking[]): Promise<MemoryItem> {
    const engine = engineOn(undefined, linking), refs: MemoryRef[] = []
    for (const text of ['harbour fog', 'ledger audit', 'orchard frost']) refs.push(await refOf(engine, text))
    return (await engine.expand({ reference: refs[1]!, hops: 0, chosen: false })).items[0]!
  }
  const [inOrder, plain] = [await second(), await second(withoutSequence())]
  assert.equal(inOrder.retrievability, plain.retrievability)
  assert.equal(inOrder.degree, plain.degree)
})

test('two writes at the same time each follow one entry', async () => {
  const store = memoryGraph(), engine = engineOn(store)
  await engine.remember(say('the entry before both'))
  for (const entry of await Promise.all([refOf(engine, 'racing one'), refOf(engine, 'racing two')])) assert.equal((await linksFrom(store, entry)).filter(({ kind }) => kind === 'follows').length, 1)
})

// ——— links that a write states ———

test('a stated link joins two entries that have nothing in common', async () => {
  const engine = engineOn(undefined, []), x = await refOf(engine, 'the quarry flooded in spring', { scope: 'a' }), y = await refOf(engine, 'a thimble of saffron', { scope: 'b', links: [{ to: x, kind: 'reminds-of', symmetric: true }] })
  assert.equal(itemOf((await engine.expand({ reference: y })).items, x).reach!.kind, 'reminds-of')
  itemOf((await engine.expand({ reference: x })).items, y)
})

test('a stated link of a kind that is not the writer\'s, or to another task, is refused and nothing is written', async () => {
  const engine = engineOn(), x = await refOf(engine, 'an entry')
  await assert.rejects(engine.remember(say('another', { links: [{ to: x, kind: 'precedes' }] })), thrown(ArgumentError))
  await assert.rejects(engine.remember(say('elsewhere', { taskKey: 'other-task', links: [{ to: x, kind: 'reminds-of' }] })), thrown(ArgumentError))
  assert.ok(!(await engine.recall({ taskKey: 't', scope: 's', query: 'another', limit: 10 })).items.some((item) => item.headline === 'another'))
})

// ——— in threads ———

const threaded = (store: GraphStore, key?: string): GraphMemory => graphMemory('thread', store, undefined, { aging: [perWrite()], linking: [threadLinking({ key })] })
const inThread = (engine: GraphMemory, text: string, thread?: string): Promise<MemoryRef> => refOf(engine, text, thread === undefined ? {} : { metadata: { thread } })
const kindsAndTargets = async (store: GraphStore, from: MemoryRef) => (await linksFrom(store, from)).map(({ kind, node }): [string, number] => [kind, node.id]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))

for (const backend of ['memory', 'file', 'sqlite'] satisfies StoreName[]) {
  test(`in a thread an entry follows the one before in the same thread: ${backend}`, async (t) => {
    const store = graphStores[backend](t), engine = threaded(store, 'thread'), a1 = await inThread(engine, 'a one', 'a'), b1 = await inThread(engine, 'b one', 'b'), a2 = await inThread(engine, 'a two', 'a'), b2 = await inThread(engine, 'b two', 'b'), a3 = await inThread(engine, 'a three', 'a')
    assert.deepEqual(await kindsAndTargets(store, a3), [['follows-in-thread', idOf(a2)]])
    assert.deepEqual(await kindsAndTargets(store, a2), [['follows-in-thread', idOf(a1)], ['precedes-in-thread', idOf(a3)]])
    assert.deepEqual(await kindsAndTargets(store, b2), [['follows-in-thread', idOf(b1)]])
  })

  test(`without a key there are no threads: ${backend}`, async (t) => {
    const store = graphStores[backend](t), engine = threaded(store)
    await inThread(engine, 'a one', 'a')
    assert.deepEqual(await kindsAndTargets(store, await inThread(engine, 'a two', 'a')), [])
  })

  test(`an entry without the key is in no thread: ${backend}`, async (t) => {
    const store = graphStores[backend](t), engine = threaded(store, 'thread'), a1 = await inThread(engine, 'a one', 'a'), loose = await inThread(engine, 'no thread at all'), a2 = await inThread(engine, 'a two', 'a')
    assert.deepEqual(await kindsAndTargets(store, loose), [])
    assert.deepEqual(await kindsAndTargets(store, a2), [['follows-in-thread', idOf(a1)]])
  })
}
