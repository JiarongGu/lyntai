// Reading what somebody else keeps: nothing of it changes by that, nothing can be written, and a composite reads it beside its own.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../src/core/composite.ts'
import type { MemoryEngine, MemoryView, ViewQuery } from '../../src/core/engine.ts'
import { ArgumentError, UnsupportedError } from '../../src/core/errors.ts'
import { memoryEngines } from '../../src/core/factory.ts'
import { graphMemory, type GraphMemory } from '../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../src/core/lexical.ts'
import { perWrite } from '../../src/core/policies/index.ts'
import type { MemoryQuery, MemoryRef, MemoryWrite } from '../../src/core/records.ts'
import type { GraphStore } from '../../src/core/store.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { fakeWords, itemOf } from './engine-fakes.ts'

const owner = 'shared/graph', january = new Date('2026-01-01T00:00:00Z'), march = new Date('2026-03-01T00:00:00Z'), july = new Date('2026-07-01T00:00:00Z')
const over = (store: GraphStore, name = owner): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()], now: () => july })
const fact = (content: string, more: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 'owned', scope: 's', content, validFrom: january, ...more })
const ask: ViewQuery = { query: 'lives works', limit: 20, detail: 'full' }, history: ViewQuery = { ...ask, validity: 'history' }
const nothing = { items: [], ran: [] }
const byId = (references: MemoryRef[]) => references.toSorted((a, b) => (a.id < b.id ? -1 : 1))

async function held(engine: GraphMemory, taskKey: string): Promise<string> {
  const lines: string[] = []
  await engine.export(taskKey, undefined, (line) => { lines.push(line) })
  return lines.join('')
}

async function seeded() {
  const store = memoryGraph(), own = over(store), { reference: paris } = await own.remember(fact('lives in Paris')), { reference: london } = await own.remember(fact('works in London'))
  await own.remember(fact('lives in Oslo', { taskKey: 'other' }))
  return { store, own, paris, london }
}

/** What every store has to have, and `more` of what it can. */
function plain(store: GraphStore, calls: string[] = [], more: (keyof GraphStore)[] = []): GraphStore {
  const required = ['upsert', 'seed', 'neighbours', 'get', 'preceding', 'removeEdges', 'touch', 'linkMany', 'writeBack', 'prune', 'delete', 'forget', 'recordReviews', 'reviews', 'recordSubjects', 'nodesBySubject', 'knownSubjects'] satisfies (keyof GraphStore)[]
  const named = [...required, ...more].map((name) => [name, (...given: unknown[]) => { calls.push(name); return (store[name] as (...given: unknown[]) => unknown)(...given) }] as const)
  return Object.fromEntries(named) as unknown as GraphStore
}

test('a view has nothing to write with', () => {
  const view = over(memoryGraph()).viewOf('owned')
  assert.deepEqual(Object.keys(view).sort(), ['engines', 'expand', 'recall', 'revisionOf', 'taskKey'])
  assert.deepEqual(Object.keys(compositeMemory('b', [over(memoryGraph(), 'b/graph')]).viewOf('owned')).sort(), Object.keys(view).sort())
})

test('reading through a view leaves everything as it was, and reading by the engine doesn\'t', async () => {
  const { store, own, paris } = await seeded(), reader = over(store), view = reader.viewOf('owned'), before = await held(own, 'owned')
  const recall = await view.recall(ask), expansion = await view.expand(paris, { hops: 2, detail: 'full' })
  await view.revisionOf(paris)
  assert.equal(recall.items.length, 2)
  assert.deepEqual(expansion.items[0]!.item.reference, paris)
  assert.equal(await held(own, 'owned'), before)
  await reader.recall({ taskKey: 'owned', scope: 's', query: 'lives works', limit: 20 })
  await reader.expand({ reference: paris })
  assert.notEqual(await held(own, 'owned'), before)
})

test('each result names its task, its entry and its revision, and how it stands', async () => {
  const { store, own, paris, london } = await seeded(), view = over(store).viewOf('owned')
  const { successor: rome } = await own.supersede({ successor: fact('lives in Rome', { validFrom: march }), predecessors: [{ entry: paris, expectedRevision: (await view.revisionOf(paris))! }], reason: 'moved' })
  await own.relate('owned', rome!, london, 'disputes')
  assert.deepEqual(byId((await view.recall(ask)).items.map(({ item }) => item.reference)), [london, rome])

  const { items } = await view.recall(history), of = (reference: MemoryRef) => items.find(({ item }) => item.reference.id === reference.id)!
  assert.ok(items.every(({ sourceTask, item }) => sourceTask === 'owned' && item.reference.engine === owner && item.revision))
  assert.deepEqual([of(paris).standing, of(london).standing, of(rome!).standing], ['ended', 'current', 'current'])
  assert.deepEqual(of(paris).item.validity!.supersededBy, rome)
  assert.deepEqual(of(rome!).item.relations, [{ relation: 'disputes', other: london, assertedByThis: true }])
})

test('the revision of an entry is read by itself, and follows its owner', async () => {
  const { store, own, paris } = await seeded(), view = over(store).viewOf('owned'), before = await held(own, 'owned'), revision = await view.revisionOf(paris)
  assert.equal(await held(own, 'owned'), before)
  assert.equal((await view.recall(ask)).items.find(({ item }) => item.reference.id === paris.id)!.item.revision, revision)
  await own.remember(fact('lives in Paris', { headline: 'reworded' }))
  assert.notEqual(await view.revisionOf(paris), revision)
  for (const reference of [{ engine: owner, id: '999' }, { engine: 'elsewhere', id: paris.id }, { engine: owner, id: 'not-a-number' }]) assert.equal(await view.revisionOf(reference), undefined)
})

test('an entry of another task reads as one that isn\'t there', async () => {
  const { store, own } = await seeded(), [other] = (await over(store).viewOf('other').recall(ask)).items, view = over(store).viewOf('owned'), before = await held(own, 'other')
  assert.deepEqual(await view.expand(other!.item.reference), nothing)
  assert.equal(await view.revisionOf(other!.item.reference), undefined)
  assert.equal(await held(own, 'other'), before)
})

test('so does one that may not be opened, for its revision too', async () => {
  const { store, paris, london } = await seeded(), view = over(store).viewOf('owned', ({ id }) => id !== paris.id)
  assert.equal(await view.revisionOf(paris), undefined)
  assert.ok(await view.revisionOf(london))
})

test('for one that may not be opened nothing is read', async () => {
  const { store, paris, london } = await seeded(), calls: string[] = [], asked: MemoryRef[] = []
  const view = over(plain(store, calls, ['supersede', 'end'])).viewOf('owned', (reference) => { asked.push(reference); return reference.id === london.id })
  assert.deepEqual(await view.expand(paris), nothing)
  assert.deepEqual([asked, calls], [[paris], []])
  assert.deepEqual((await view.expand(london)).items[0]!.item.reference, london)
  assert.ok(calls.includes('get'))
})

test('what is linked to an opened entry comes with it, whether or not it may be opened itself', async () => {
  const { store, own, paris, london } = await seeded(), asked: MemoryRef[] = []
  await own.link(paris, london, { symmetric: true })
  const view = over(store).viewOf('owned', (reference) => { asked.push(reference); return reference.id !== london.id })
  assert.deepEqual((await view.expand(paris, { hops: 1 })).items.map(({ item }) => item.reference), [paris, london])
  assert.deepEqual(asked, [paris])
  assert.deepEqual(await view.expand(london), nothing)
})

// ——— a composite and the views of others ———

const query: MemoryQuery = { taskKey: 'mine', query: 'lives works', limit: 20, detail: 'full' }

test('a composite reads a view beside its members, and sees at the next recall what its owner ended', async () => {
  const { store, own, paris, london } = await seeded(), blend = compositeMemory('reader', [over(store, 'reader/graph')], { views: [over(store).viewOf('owned')] }), found = async () => byId((await blend.recall(query)).items.map(({ reference }) => reference))
  assert.deepEqual(await found(), [paris, london])
  await own.end('owned', paris, { reason: 'moved away', at: march })
  assert.deepEqual(await found(), [london])
  const [opened] = (await blend.expand({ reference: london, hops: 1, detail: 'full' })).items
  assert.deepEqual([opened!.reference, opened!.content], [london, 'works in London'])
  const before = await held(own, 'owned')
  assert.equal((await blend.remember({ taskKey: 'mine', scope: 's', content: 'lives in a tent' })).reference.engine, 'reader/graph')
  assert.equal(await held(own, 'owned'), before)
})

test('a write that names an entry of a view is refused', async () => {
  const { store, paris, london } = await seeded(), blend = compositeMemory('reader', [over(store, 'reader/graph')], { views: [over(store).viewOf('owned')] })
  await assert.rejects(blend.end('owned', paris, { reason: 'gone' }), UnsupportedError)
  await assert.rejects(blend.link(paris, london), UnsupportedError)
  await assert.rejects(blend.relate('owned', paris, london, 'amends'), UnsupportedError)
  await assert.rejects(blend.confirm('owned', paris, { outcome: 'held' }), UnsupportedError)
  await assert.rejects(blend.remember({ taskKey: 'owned', scope: 's', content: 'lives in Rome', supersedes: [paris] }), ArgumentError)
  assert.deepEqual((await blend.expand({ reference: paris, taskKey: 'mine', detail: 'full' })).items, [])
  assert.ok((await blend.expand({ reference: paris, taskKey: 'owned', detail: 'full' })).items.length > 0)
})

test('a view of an engine that is there already is refused', () => {
  const store = memoryGraph(), own = () => over(store, 'reader/graph')
  assert.throws(() => compositeMemory('reader', [own()], { views: [own().viewOf('owned')] }), /reader\/graph/)
  assert.throws(() => compositeMemory('reader', [own()], { views: [over(store).viewOf('a'), over(store).viewOf('b')] }), /shared\/graph/)
})

test('a view is no member, so it isn\'t found by name', async () => {
  const store = memoryGraph(), { reference: paris } = await over(store).remember(fact('lives in Paris'))
  const engines = memoryEngines([compositeMemory('reader', [lexicalMemory('reader/lexical', fakeWords())], { views: [over(store).viewOf('owned')] })])
  assert.deepEqual((await engines.get('reader').recall({ taskKey: 'mine', query: 'lives', detail: 'full' })).items.map(({ reference }) => reference), [paris])
  assert.ok(!engines.names.includes(owner))
})

test('a composite has a view where a member has one, and says so where none has', async () => {
  const withGraph = compositeMemory('g', [over(memoryGraph(), 'g/graph')]), wordsOnly = compositeMemory('l', [lexicalMemory('l/lexical', fakeWords())])
  assert.deepEqual([withGraph.holdsView, wordsOnly.holdsView], [true, false])
  assert.throws(() => wordsOnly.viewOf('owned'), (error: Error) => error instanceof UnsupportedError && error.message.includes('holds no read-only view'))
  const view = withGraph.viewOf('owned')
  await withGraph.remember(fact('lives in Paris'))
  assert.equal((await view.recall(ask)).items.length, 1)
  assert.deepEqual(view.engines, ['g/graph'])
})

test('over a store without revisions there is no view', () => {
  const engine = over(plain(memoryGraph()))
  assert.equal(engine.holdsView, false)
  assert.throws(() => engine.viewOf('owned'), UnsupportedError)
})

test('a member whose store can\'t confirm is passed over for what is due', async () => {
  const graph = over(memoryGraph(), 'b/graph'), blend = compositeMemory('b', [over(plain(memoryGraph()), 'b/bare'), graph])
  await graph.remember(fact('lives in Paris', { recheck: 'ask' }))
  assert.deepEqual((await blend.due('owned', july)).map(({ content }) => content), ['lives in Paris'])
})

/** An engine of which there is nothing but a view that recalls this way. */
const viewed = (name: string, recall: MemoryView['recall']): MemoryEngine => ({
  name, supported: ['associative'], holdsView: true, remember: async () => { throw new UnsupportedError() }, recall: async () => nothing,
  viewOf: (taskKey) => ({ taskKey, engines: [name], recall, expand: async () => nothing, revisionOf: async () => undefined }),
})

test('a member\'s view that fails a recall costs its own share', async () => {
  const good = over(memoryGraph(), 'b/graph'), { reference: paris } = await good.remember(fact('lives in Paris'))
  const { items } = await compositeMemory('b', [viewed('broken/graph', async () => { throw new Error('down') }), good]).viewOf('owned').recall(ask)
  assert.deepEqual(items.map(({ item }) => item.reference), [paris])
})

test('a mistake of the caller in a member\'s view comes through', async () => {
  const blend = compositeMemory('b', [viewed('broken/graph', async () => { throw new ArgumentError('a bad query') }), over(memoryGraph(), 'b/graph')])
  await assert.rejects(blend.viewOf('owned').recall(ask), ArgumentError)
})

for (const limit of [0, -2, -(2 ** 31)]) {
  test(`a limit of ${limit} cuts a member's view that ignored it to nothing`, async () => {
    const view = compositeMemory('b', [viewed('own/graph', async () => ({ items: [{ item: itemOf('own/graph', '1'), sourceTask: 'owned', standing: 'current' }], ran: ['graph'] }))]).viewOf('owned')
    assert.equal((await view.recall({ query: 'entry', limit: 1 })).items.length, 1)
    assert.deepEqual((await view.recall({ query: 'entry', limit })).items, [])
  })
}
