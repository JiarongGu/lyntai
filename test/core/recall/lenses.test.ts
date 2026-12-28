// Other ways to read the same memory: what each finds, and what it learns.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { promptComposer } from '../../../src/core/composition.ts'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { kindWeighted, lexicalSeeds, sequenceLinking, threadLinking, type Lens, type SeedSource } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { walkEngine, type EngineWalkOptions } from '../../../src/core/walk.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { allOf } from '../engine-fakes.ts'
import { ask, byWrites, idOf, neighboursOf, nodeAt, only, refOf, refs, say, sqliteGraph, withoutSequence } from './helpers.ts'

const now = () => new Date('2026-07-01T00:00:00Z')
const engineOf = (store: GraphStore, options: GraphOptions = { hops: 2 }, parts: GraphParts = {}): GraphMemory => graphMemory('lens', store, options, { ...byWrites, now, linking: withoutSequence(), ...parts })
const walk = (engine: GraphMemory, options: EngineWalkOptions) => allOf(walkEngine(engine, ask('alpha'), options))

/** alpha reminds of beta, which leads to gamma. */
async function chain(engine: GraphMemory): Promise<[MemoryRef, MemoryRef, MemoryRef]> {
  const [a, b, c] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta'), await refOf(engine, 'gamma')]
  await engine.link(a, b, { kind: 'reminds-of' })
  await engine.link(b, c, { kind: 'leads-to' })
  return [a, b, c]
}
async function snapshot(engine: GraphMemory, store: GraphStore): Promise<string> {
  const lines: string[] = []
  await engine.export('t', undefined, (line) => { lines.push(line) })
  return `${lines.join('\n')}\nreviews: ${(await store.reviews('lens')).length}`
}
async function statesOf(store: GraphStore, some: readonly MemoryRef[]) {
  const states = []
  for (const reference of some) {
    const { recallCount, stability, age, ages } = await nodeAt(store, reference)
    states.push({ recallCount, stability, age, ordinal: ages.ordinal })
  }
  return states
}
const knows = (some: readonly MemoryRef[], one: MemoryRef): boolean => some.some(({ id }) => id === one.id)

// ——— lookup ———

test('lookup returns nothing for an unrelated query', async () => {
  const entries: MemoryRef[] = []
  const everything: SeedSource = { name: 'everything', kind: 'subject', seed: async ({ store }) => Promise.all(entries.map(async (reference) => ({ ...await nodeAt(store, reference), relevance: 1, matched: true }))) }
  const engine = engineOf(memoryGraph(), undefined, { seeds: [lexicalSeeds(), everything] })
  entries.push(await refOf(engine, 'alpha'), await refOf(engine, 'beta'))
  assert.ok((await engine.recall(ask('zulu'))).items.length > 0)
  assert.deepEqual((await engine.recall(ask('zulu', { lens: 'lookup' }))).items, [])
})

test('lookup changes nothing that it reads', async () => {
  const store = memoryGraph(), engine = engineOf(store, { hops: 2, coRecallCap: 5 }), [a] = await chain(engine)
  await refOf(engine, 'alpha again')
  const before = await snapshot(engine, store)
  for (let i = 0; i < 5; i++) {
    await engine.recall(ask('alpha', { lens: 'lookup' }))
    await engine.expand({ reference: a, lens: 'lookup' })
  }
  assert.equal(await snapshot(engine, store), before)
  await engine.recall(ask('alpha'))
  assert.notEqual(await snapshot(engine, store), before)
})

test('lookup isn\'t moved by links', async () => {
  const engine = engineOf(memoryGraph()), words = ['harbour', 'ledger', 'orchard', 'lantern', 'meadow', 'quarry', 'saddle', 'thimble'], entries: MemoryRef[] = []
  for (const first of ['alpha', 'other']) for (const word of words) entries.push(await refOf(engine, `${first} ${word}`))
  const page = async (lens?: string) => (await engine.recall(ask('harbour', { lens, limit: 5 }))).items.map(({ reference, headline, content, relevance }) => ({ id: reference.id, headline, content, relevance }))
  const looked = await page('lookup'), own = await page()
  for (let i = 0; i < 50; i++) await engine.link(entries[i % 16]!, entries[(i + 1 + Math.trunc(i / 16)) % 16]!, { kind: i % 2 === 0 ? 'k' : 'j', weight: 1 + i % 4 })
  assert.deepEqual(await page('lookup'), looked)
  assert.notDeepEqual(await page(), own)
})

test('lookup finds a single fact as well as its channels do', async () => {
  const engine = engineOf(sqliteGraph(), { hops: 2, coRecallCap: 5 })
  const answer = await refOf(engine, 'the boiler code is 4471'), room = await refOf(engine, 'the boiler room schedule'), review = await refOf(engine, 'the code review rota'), hub = await refOf(engine, 'a hub everything links to')
  for (const other of [room, review]) await engine.link(other, hub, { kind: 'k', weight: 5 })
  for (let i = 0; i < 6; i++) await engine.recall(ask('boiler room schedule code review rota'))
  const looked = refs(await engine.recall(ask('boiler code 4471', { lens: 'lookup' }))), own = refs(await engine.recall(ask('boiler code 4471')))
  assert.deepEqual(looked[0], answer)
  assert.ok(!knows(looked, hub))
  assert.ok(knows(own, hub))
})

// ——— wander, and lenses of one's own ———

test('only opening an entry by choice is learned', async () => {
  const store = memoryGraph(), engine = engineOf(store), all = await chain(engine), [a, b] = all, before = await statesOf(store, all)
  await engine.recall(ask('alpha', { lens: 'wander' }))
  await walk(engine, { lens: 'wander', maxItems: 10 })
  assert.deepEqual(await statesOf(store, all), before)
  await engine.expand({ reference: b, lens: 'wander' })
  const opened = await statesOf(store, all)
  assert.notDeepEqual(opened[1], before[1])
  assert.deepEqual([opened[0], opened[2]], [before[0], before[2]])
  await walk(engine, { lens: 'wander', maxItems: 10, seedSelector: ({ newItems }) => newItems.filter((item) => item.reference.id === a.id) })
  assert.notDeepEqual((await statesOf(store, all))[0], before[0])
})

test('a lens of the package never learns more than the engine, and one of your own learns what it says', async () => {
  const store = memoryGraph(), engine = engineOf(store, { hops: 2, reinforceOn: { recall: false, expand: false } }, { lenses: { mine: { learning: { expand: true } } } }), all = await chain(engine), before = await statesOf(store, all)
  await engine.expand({ reference: all[0], lens: 'wander' })
  assert.deepEqual(await statesOf(store, all), before)
  await engine.expand({ reference: all[1], lens: 'mine' })
  assert.notDeepEqual((await statesOf(store, all))[1], before[1])
})

test('a lens under the name of one of the package takes its place', async () => {
  const lookup: Lens = { recallHops: 1 }, mine = engineOf(memoryGraph(), undefined, { lenses: { lookup } }), plain = engineOf(memoryGraph())
  await chain(mine)
  await chain(plain)
  const finds = async (engine: GraphMemory) => (await engine.recall(ask('alpha', { lens: 'lookup' }))).items.some((item) => item.headline === 'beta')
  assert.equal(await finds(mine), true)
  assert.equal(await finds(plain), false)
})

test('a lens can leave out the links between what was recalled together', async () => {
  const engine = engineOf(memoryGraph(), { hops: 1, coRecallCap: 5 }, { lenses: { 'no-recall': { traversal: kindWeighted({ 'recalled-with': 0 }) } } })
  const a = await refOf(engine, 'alpha one'), b = await refOf(engine, 'alpha two')
  await engine.recall(ask('alpha'))
  const own = await engine.expand({ reference: a, chosen: false }), lensed = await engine.expand({ reference: a, lens: 'no-recall', chosen: false })
  assert.equal(only(own.items.filter((item) => item.reference.id === b.id)).reach!.kind, 'recalled-with')
  assert.deepEqual(refs(lensed), [a])
})

test('wander follows a link without a kind', async () => {
  const store = sqliteGraph(), engine = graphMemory('edge', store, { hops: 1 }, { linking: [] }), a = await refOf(engine, 'alpha'), b = await refOf(engine, 'beta')
  await store.linkMany('edge', [{ from: idOf(a), to: idOf(b), weight: 1 }])
  const expanded = await engine.expand({ reference: a, lens: 'wander', chosen: false })
  assert.deepEqual(only(expanded.items.filter((item) => item.reference.id === b.id)).reach, { steps: 1, origin: a, from: a, kind: '', weight: 1 })
})

// ——— names that aren't there ———

test('an unknown lens throws through every way in', async () => {
  const engine = engineOf(memoryGraph()), [a] = await chain(engine), blend = compositeMemory('blend', [engine])
  const calls = [
    () => engine.recall(ask('alpha', { lens: 'nope' })), () => engine.recall(ask('alpha', { lens: 'Wander' })), () => engine.expand({ reference: a, lens: 'nope' }), () => walk(engine, { lens: 'nope' }),
    () => blend.recall(ask('alpha', { lens: 'nope' })), () => blend.expand({ reference: a, lens: 'nope' }), () => engine.viewOf('t').recall({ query: 'alpha', lens: 'nope' }),
  ]
  for (const call of calls) await assert.rejects(call(), ArgumentRangeError)
})

test('a blank name throws through every way in', async () => {
  const engine = graphMemory('edge', memoryGraph()), reference = await refOf(engine, 'alpha'), blend = compositeMemory('blend', [engine])
  const calls = [
    () => engine.recall(ask('alpha', { lens: '' })), () => engine.expand({ reference, lens: ' ' }), () => walk(engine, { lens: '' }), () => allOf(walkEngine(engine, ask('alpha', { lens: '' }))),
    () => blend.recall(ask('alpha', { lens: '' })), () => blend.expand({ reference, lens: '' }), () => engine.viewOf('t').recall({ query: 'alpha', lens: '' }),
    () => promptComposer(engine, { lens: '' }).compose('base', { taskKey: 't', scope: 's', query: 'alpha' }),
  ]
  for (const call of calls) await assert.rejects(call(), ArgumentError)
})

test('a composite opens an entry of a view through the lens', async () => {
  const store = memoryGraph(), owner = engineOf(store), [a] = await chain(owner), blend = compositeMemory('reader', [graphMemory('reader/graph', store)], { views: [owner.viewOf('t')] })
  assert.deepEqual(refs(await blend.expand({ reference: a, lens: 'lookup' })), [a])
  await assert.rejects(blend.expand({ reference: a, lens: 'nope' }), ArgumentRangeError)
})

// ——— links that a write brings ———

test('a write fails if a link it states can\'t be written', async () => {
  const engine = graphMemory('edge', { ...memoryGraph(), linkMany() { throw new Error('the request was canceled due to a timeout') } }, undefined, { log: () => {} }), target = await refOf(engine, 'the target')
  await assert.rejects(engine.remember(say('declares a link', { links: [{ to: target, kind: 'reminds-of' }] })), /timeout/)
})

test('an entry whose thread has no name is in no thread', async () => {
  const store = memoryGraph(), engine = graphMemory('edge', store, undefined, { linking: [threadLinking({ key: 'thread' })] })
  await engine.remember(say('one', { metadata: { thread: 'a' } }))
  const loose = await refOf(engine, 'two', { metadata: { thread: null } as unknown as Record<string, string> })
  assert.deepEqual(await neighboursOf(store, loose), [])
})

test('metadata that was kept decides which thread an entry is in', async () => {
  const store = memoryGraph(), engine = graphMemory('edge', store, undefined, { linking: [threadLinking({ key: 'thread' })] }), thread = (name: string) => ({ metadata: { thread: name } })
  const first = await refOf(engine, 'a one', thread('a'))
  await engine.remember(say('b one', thread('b')))
  const entry = await refOf(engine, 'a two', thread('a'))
  await engine.remember(say('a two', { ...thread('b'), keepStoredMetadata: true }))
  assert.deepEqual((await neighboursOf(store, entry)).filter((one) => one.kind === 'follows-in-thread').map((one) => one.node.id), [idOf(first)])
})

test('writes at the same time each follow one entry', async () => {
  const store = sqliteGraph(), engine = graphMemory('edge', store, undefined, { linking: [sequenceLinking()] })
  await engine.remember(say('the entry before them'))
  for (const { reference } of await Promise.all(Array.from({ length: 6 }, (_, i) => engine.remember(say(`racing ${i}`))))) only((await neighboursOf(store, reference)).filter((one) => one.kind === 'follows'))
})
