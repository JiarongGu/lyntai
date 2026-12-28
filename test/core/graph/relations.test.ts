// Entries that dispute or amend one another: only as somebody stated it, and both stay.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { renderMemory } from '../../../src/core/composition.ts'
import { engineTools } from '../../../src/core/engine-tools.ts'
import { ArgumentError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import type { MemoryItem, MemoryRecall, MemoryRef, MemoryWrite } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords } from '../engine-fakes.ts'
import { only } from '../recall/helpers.ts'
import { abilities, contents, day, fact, jul, mar, pick, plainStore, reading, thrown } from './helpers.ts'

const engineOn = (store: GraphStore = memoryGraph(), name = 'rel'): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()], now: () => jul, log: () => {} })
const remembered = async (engine: Pick<GraphMemory, 'remember'>, content: string, write?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(fact(content, write))).reference
const ask = (query = 'lives') => reading(query)
const itemOf = ({ items }: MemoryRecall, content: string): MemoryItem => only(items.filter((item) => item.content === content))

test('a stated dispute is read on both entries, and ends neither', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'the client lives in Paris'), berlin = await remembered(engine, 'the client lives in Berlin', { disputes: [paris] })
  const recall = await engine.recall(ask())
  assert.equal(recall.items.length, 2)
  assert.deepEqual(itemOf(recall, 'the client lives in Berlin').relations, [{ relation: 'disputes', other: paris, assertedByThis: true }])
  assert.deepEqual(itemOf(recall, 'the client lives in Paris').relations, [{ relation: 'disputes', other: berlin, assertedByThis: false }])
})

test('an amendment can be stated afterwards, and stating it again changes nothing', async () => {
  const engine = engineOn(), record = await remembered(engine, 'the client lives in Paris, works at Acme'), fix = await remembered(engine, 'the client works at Initech')
  await engine.relate('t', fix, record, 'amends')
  await engine.relate('t', fix, record, 'amends')
  assert.deepEqual(itemOf(await engine.recall(ask('client')), 'the client works at Initech').relations, [{ relation: 'amends', other: record, assertedByThis: true }])
})

test('a relation is told only where both entries are in the result', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'the client lives in Paris')
  await remembered(engine, 'the client lives in Berlin', { disputes: [paris] })
  assert.ok((await engine.recall({ ...ask(), limit: 1 })).items.every((item) => item.relations === undefined))
  await engine.end('t', paris, { reason: 'moved', at: mar })
  assert.equal(only((await engine.recall(ask())).items).relations, undefined)
  const history = await engine.recall(reading('lives', 'history'))
  assert.equal(history.items.length, 2)
  assert.ok(history.items.every((item) => item.relations !== undefined))
})

test('being recalled together and a prune leave a relation as it was', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'the client lives in Paris')
  await remembered(engine, 'the client lives in Berlin', { disputes: [paris] })
  await remembered(engine, 'the client lives in Rome')
  for (let i = 0; i < 4; i++) await engine.recall(ask())
  await engine.prune('t', { scope: 's', olderThan: 3650 * day })
  const recall = await engine.recall(ask()), related = recall.items.flatMap(({ relations }) => (relations?.length === 1 ? relations : []))
  assert.equal(recall.items.length, 3)
  assert.equal(related.filter(({ relation, assertedByThis }) => relation === 'disputes' && !assertedByThis).length, 1)
  assert.equal(related.filter(({ assertedByThis }) => assertedByThis).length, 1)
  assert.equal(itemOf(recall, 'the client lives in Rome').relations, undefined)
})

test('the engine states no relation that it wasn\'t told', async () => {
  const engine = engineOn(), refs: MemoryRef[] = []
  for (let i = 0; i < 30; i++) refs.push(await remembered(engine, `the client lives at number ${i} of the street`))
  for (let i = 0; i < 5; i++) await remembered(engine, `the client lives at a corrected number ${i}`, { disputes: [refs[i]!] })
  const { items } = await engine.recall({ ...ask(), limit: 50 })
  assert.equal(items.length, 35)
  assert.equal(items.flatMap(({ relations = [] }) => relations).filter(({ assertedByThis }) => assertedByThis).length, 5)
  assert.equal(items.filter(({ relations }) => relations === undefined).length, 25)
})

test('a relation holds between two current entries of one task, and anything else is refused', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'the client lives in Paris'), ended = await remembered(engine, 'the client lives in Rome'), elsewhere = await remembered(engine, 'the client lives in Oslo', { taskKey: 'other' })
  await engine.end('t', ended, { reason: 'moved', at: mar })
  const wrong = [
    fact('the client lives in Berlin', { disputes: [ended] }), fact('the client lives in Berlin', { amends: [elsewhere] }), fact('the client lives in Berlin', { disputes: [{ engine: 'other-engine', id: '1' }] }),
    fact('the client lives in Paris', { disputes: [paris] }),
  ]
  for (const write of wrong) await assert.rejects(engine.remember(write), thrown(ArgumentError))
  assert.deepEqual(contents(await engine.recall(ask())), ['the client lives in Paris'])
  await assert.rejects(engine.relate('t', paris, paris, 'disputes'), thrown(ArgumentError))
  await assert.rejects(engine.relate('t', paris, ended, 'disputes'), thrown(ArgumentError))
  await assert.rejects(engine.relate('t', paris, elsewhere, 'amends'), thrown(ArgumentError))
})

test('a store that can\'t read a relation back refuses, and doesn\'t write what it can\'t show', async () => {
  const inner = memoryGraph(), engine = engineOn(plainStore(pick(inner, abilities.timed), inner)), paris = await remembered(engine, 'the client lives in Paris')
  await assert.rejects(engine.remember(fact('the client lives in Berlin', { disputes: [paris] })), thrown(UnsupportedError))
  assert.equal((await engine.recall(ask())).items.length, 1)
})

test('a composite sends a write that relates to the member that has the entries', async () => {
  const blend = compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), engineOn(memoryGraph(), 'blend/graph')]), paris = await remembered(blend, 'the client lives in Paris')
  await remembered(blend, 'the client lives in Berlin', { disputes: [paris] })
  await blend.relate('t', await remembered(blend, 'the client lives in Rome'), paris, 'amends')
  assert.equal(only((await blend.recall(ask())).items.filter((item) => item.reference.id === paris.id)).relations!.length, 2)
  const words = (id: string): MemoryRef => ({ engine: 'blend/lex', id })
  await assert.rejects(blend.relate('t', words('1'), words('2'), 'disputes'), thrown(UnsupportedError))
  await assert.rejects(blend.relate('t', paris, words('2'), 'disputes'), thrown(ArgumentError))
})

test('the tool and a rendered memory tell it as what somebody stated, always in the same words', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'the client lives in Paris')
  await remembered(engine, 'the client lives in Berlin', { disputes: [paris] })
  type Told = { relations?: { relation: string; assertedByThis: boolean }[] }
  const [recall] = engineTools(engine, { taskKey: 't', scope: 's' }), { items } = JSON.parse(await recall!.run({ query: 'lives' })) as { items: Told[] }
  assert.equal(only(items.filter(({ relations }) => relations?.[0]!.assertedByThis)).relations![0]!.relation, 'disputes')
  const { text } = renderMemory('', (await engine.recall(ask())).items)
  assert.ok(text.includes('asserts a dispute of another entry shown here'))
  assert.ok(text.includes('disputed by another entry shown here'))
  assert.ok(!text.includes('wrong'))
})
