// Several engines as one: what goes to which member, what is merged, and what is refused before anything is done.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CompositeMemory, compositeMemory, removesAssociative, type CompositeOptions } from '../../src/core/composite.ts'
import { curatedMemory } from '../../src/core/curated.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../../src/core/errors.ts'
import { defaultParts } from '../../src/core/factory.ts'
import { GraphMemory, graphMemory } from '../../src/core/graph/engine.ts'
import type { RecallCandidate } from '../../src/core/records.ts'
import { memoryCurated, memoryGraph } from '../../src/stores/memory.ts'
import { both, expandableEngine, faultingEngine, forgetOnlyEngine, forgettableEngine, itemOf, noting, RecordingEngine, say, staticEngine } from './engine-fakes.ts'

const quiet: CompositeOptions = { log: () => {} }
const blend = (...members: MemoryEngine[]): CompositeMemory => compositeMemory('project', members, quiet)
const ask = (query: string, more: object = {}) => ({ taskKey: 't', scope: 's', query, ...more })
const exact = (engine: string, text: string) => itemOf(engine, text, { grade: 'authoritative' })
const glossary = (name = 'project/glossary') => new RecordingEngine(name, ['authoritative'])
const asked = [{ taskKey: 't', scope: 's' }]

// ——— recall ———

test('it merges the items of every member and says what took part in any', async () => {
  const composite = blend(staticEngine('project/lexical', [itemOf('project/lexical', 'recalled thing')]), staticEngine('project/glossary', [exact('project/glossary', 'exact thing')], { ran: ['curated'] }))
  const recall = await composite.recall(ask('thing'))
  assert.equal(recall.items.length, 2)
  assert.deepEqual(recall.ran, ['lexical', 'curated'])
})

test('items keep the name of the member that owns them', async () => {
  const recall = await blend(staticEngine('project/lexical', [itemOf('project/lexical', 'owned')])).recall(ask('owned'))
  assert.equal(recall.items[0]!.reference.engine, 'project/lexical')
})

test('one member that fails doesn\'t sink the others', async () => {
  const { log, notices } = noting(), composite = compositeMemory('project', [faultingEngine('project/broken'), staticEngine('project/ok', [itemOf('project/ok', 'still here')])], { log })
  assert.deepEqual((await composite.recall(ask('still'))).items.map(({ headline }) => headline), ['still here'])
  assert.deepEqual(notices.map(({ level }) => level), ['warning'])
  assert.ok(notices[0]!.message.includes('project/broken'))
})

test('a mistake of the caller in a member isn\'t passed over', async () => {
  const picky: MemoryEngine = { ...faultingEngine('project/picky'), recall: async () => { throw new ArgumentRangeError('no such lens') } }
  await assert.rejects(blend(picky, staticEngine('project/ok', [itemOf('project/ok', 'x')])).recall(ask('x')), ArgumentRangeError)
})

test('it returns at most the limit of the query', async () => {
  const a = new RecordingEngine('project/a').returning('a1', 'associative', 0.9).returning('a2', 'associative', 0.8), b = new RecordingEngine('project/b').returning('b1', 'associative', 0.7).returning('b2', 'associative', 0.6)
  assert.equal((await blend(a, b).recall(ask('q', { limit: 3 }))).items.length, 3)
})

test('cut to its limit, it keeps authoritative facts over associative ones that match better', async () => {
  const loud = new RecordingEngine('project/loud').returning('loud1', 'associative', 0.99).returning('loud2', 'associative', 0.98)
  const { items } = await blend(loud, glossary().returning('the exact fact', 'authoritative', 0.1)).recall(ask('q', { limit: 2 }))
  assert.deepEqual(items.map(({ headline }) => headline), ['the exact fact', 'loud1'])
})

test('a stated limit wins over more authoritative facts than it allows', async () => {
  const facts = glossary().returning('exact1', 'authoritative', 0.3).returning('exact2', 'authoritative', 0.2).returning('exact3', 'authoritative', 0.1)
  const { items } = await blend(new RecordingEngine('project/loud').returning('loud', 'associative', 0.99), facts).recall(ask('q', { limit: 2 }))
  assert.deepEqual(items.map(({ headline }) => headline), ['exact1', 'exact2'])
})

test('it reports that a member\'s judge found an answer', async () => {
  const judged = staticEngine('project/graph', [itemOf('project/graph', 'the answer')], { ran: ['graph'], answered: true })
  assert.equal((await blend(staticEngine('project/lexical', [itemOf('project/lexical', 'unjudged')]), judged).recall(ask('q'))).answered, true)
})

test('where the only judge found nothing it reports false', async () => {
  const judged = staticEngine('project/graph', [itemOf('project/graph', 'off-topic')], { ran: ['graph'], answered: false })
  assert.equal((await blend(staticEngine('project/lexical', [itemOf('project/lexical', 'unjudged')]), judged).recall(ask('q'))).answered, false)
})

test('a judge that left no items still has its say', async () => {
  const recall = await blend(staticEngine('project/lexical', []), staticEngine('project/graph', [], { ran: ['graph'], answered: false })).recall(ask('q'))
  assert.deepEqual(recall, { items: [], ran: ['graph'], answered: false })
})

test('without a judge anywhere there is no verdict', async () => {
  const recall = await blend(staticEngine('project/lexical', [itemOf('project/lexical', 'a')]), staticEngine('project/other', [itemOf('project/other', 'b')])).recall(ask('q'))
  assert.ok(!('answered' in recall))
})

test('it honors the character budget of the query', async () => {
  const a = new RecordingEngine('project/a').returning('a'.repeat(60), 'associative', 0.9), b = new RecordingEngine('project/b').returning('b'.repeat(60), 'associative', 0.8)
  assert.equal((await blend(a, b).recall(ask('q', { charBudget: 100 }))).items.length, 1)
})

test('a budget never drops an authoritative fact, and always leaves one item', async () => {
  const loud = new RecordingEngine('project/loud').returning('y'.repeat(500), 'associative', 0.99)
  const { items } = await blend(loud, glossary().returning('x'.repeat(500), 'authoritative', 0.1)).recall(ask('q', { charBudget: 10 }))
  assert.ok(items.some(({ grade }) => grade === 'authoritative'))
})

test('the explanation says what the composite itself cut, with what it returns first', async () => {
  const explained = (name: string, ...lengths: [string, number][]): MemoryEngine => ({
    ...staticEngine(name, []),
    recall: async () => ({
      items: lengths.map(([id, relevance]) => itemOf(name, id, { content: undefined, headline: id.repeat(10), relevance })), ran: ['graph'],
      candidates: [...lengths.map(([id]): RecallCandidate => ({ reference: { engine: name, id }, outcome: 'returned', ranks: [], hop: 0 })), { reference: { engine: name, id: 'z' }, outcome: 'floored', ranks: [], hop: 0 }],
    }),
  })
  const { items, candidates } = await blend(explained('project/a', ['a', 0.5], ['b', 0.4]), explained('project/b', ['c', 0.9], ['d', 0.1])).recall(ask('q', { limit: 3, charBudget: 25, explain: true }))
  assert.deepEqual(items.map(({ reference }) => reference.id), ['c', 'a'])
  assert.deepEqual(candidates!.map(({ reference, outcome }) => [reference.id, outcome]), [['c', 'returned'], ['a', 'returned'], ['b', 'cut-by-budget'], ['z', 'floored'], ['d', 'cut-by-limit'], ['z', 'floored']])
})

// ——— writing ———

test('it can hold what any of its members can', () => {
  assert.deepEqual(blend(staticEngine('project/lexical', []), staticEngine('project/glossary', [], { supported: ['authoritative'] })).supported, both)
})

test('an authoritative write goes to a member that can hold it', async () => {
  const lexical = new RecordingEngine('project/lexical'), facts = glossary()
  const { reference } = await blend(lexical, facts).remember(say('exact', { grade: 'authoritative' }))
  assert.equal(reference.engine, 'project/glossary')
  assert.deepEqual([lexical.writes.length, facts.writes.length], [0, 1])
})

test('a second member that could hold a write gets nothing', async () => {
  const graph = new RecordingEngine('project/graph', both), semantic = new RecordingEngine('project/semantic')
  await blend(graph, semantic).remember(say('a fact'))
  assert.deepEqual([graph.writes.length, semantic.writes.length], [1, 0])
})

const fanned = (...members: MemoryEngine[]) => compositeMemory('project', members, { ...quiet, writeRouting: 'every-capable' })

test('with every-capable a write goes to each member that can hold its grade', async () => {
  const graph = new RecordingEngine('project/graph', both), semantic = new RecordingEngine('project/semantic')
  const { reference } = await fanned(graph, semantic).remember(say('a fact', { grade: 'associative' }))
  assert.deepEqual([graph.writes.length, semantic.writes.length], [1, 1])
  assert.equal(reference.engine, 'project/graph')
})

test('with every-capable a member that can\'t hold the grade is still skipped', async () => {
  const lexical = new RecordingEngine('project/lexical'), facts = glossary()
  await fanned(lexical, facts).remember(say('exact', { grade: 'authoritative' }))
  assert.deepEqual([lexical.writes.length, facts.writes.length], [0, 1])
})

test('with every-capable a write that states no grade goes to every member', async () => {
  const lexical = new RecordingEngine('project/lexical'), facts = glossary()
  await fanned(lexical, facts).remember(say('unresolved'))
  assert.deepEqual([lexical.writes.length, facts.writes.length], [1, 1])
})

test('a write that nobody can hold is refused, and the members are named', async () => {
  await assert.rejects(blend(new RecordingEngine('project/lexical')).remember(say('exact', { grade: 'authoritative' })), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/lexical'))
})

test('what a write states goes only to members that keep it, or is refused before anything is written', async () => {
  const lexical = new RecordingEngine('project/lexical'), graph = graphMemory('project/graph', memoryGraph(), undefined, { log: () => {} })
  const states = [{ occurrence: 'm1' }, { operationKey: 'key-1' }, { validFrom: new Date('2026-01-01T00:00:00Z') }]
  for (const [i, state] of states.entries()) {
    assert.equal((await blend(lexical, graph).remember(say(`fact ${i}`, state))).reference.engine, 'project/graph')
    await assert.rejects(blend(lexical).remember(say(`fact ${i}`, state)), UnsupportedError)
    await assert.rejects(fanned(graph, lexical).remember(say(`other ${i}`, state)), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/lexical'))
  }
  assert.equal(lexical.writes.length, 0)
  assert.equal((await graph.recall(ask('other'))).items.length, 0)
})

test('a write that names an entry goes to the member that has it, whatever the routing', async () => {
  const lexical = new RecordingEngine('project/lexical'), graph = graphMemory('project/graph', memoryGraph(), undefined, { log: () => {} })
  const { reference: old } = await graph.remember(say('the client lives in Paris'))
  assert.equal((await fanned(lexical, graph).remember(say('the client lives in Berlin', { supersedes: [old] }))).reference.engine, 'project/graph')
  assert.equal(lexical.writes.length, 0)
  await assert.rejects(blend(lexical, graph).remember(say('x', { amends: [{ engine: 'project/lexical', id: '1' }] })), ArgumentError)
  await assert.rejects(blend(lexical, graph).remember(say('x', { amends: [old, { engine: 'project/lexical', id: '1' }] })), ArgumentError)
})

// ——— one entry ———

test('an expansion goes to the member that owns the entry', async () => {
  const { items } = await blend(new RecordingEngine('project/lexical'), expandableEngine('project/graph')).expand({ reference: { engine: 'project/graph', id: '42' } })
  assert.deepEqual(items.map(({ headline }) => headline), ['expanded 42'])
})

test('expanding an entry of a member that can\'t gives nothing', async () => {
  const flat = staticEngine('project/lexical', [itemOf('project/lexical', 'flat entry')])
  assert.deepEqual((await blend(flat).expand({ reference: { engine: 'project/lexical', id: 'flat entry' } })).items, [])
})

test('linking through a member that can\'t throws', async () => {
  await assert.rejects(blend(new RecordingEngine('project/lexical')).link({ engine: 'project/lexical', id: 'a' }, { engine: 'project/lexical', id: 'b' }), UnsupportedError)
})

test('a reference that names no member throws, with the members listed', async () => {
  await assert.rejects(blend(new RecordingEngine('project/lexical')).expand({ reference: { engine: 'project/nope', id: '1' } }), (error: Error) => error instanceof ArgumentRangeError && error.message.includes('project/lexical'))
})

test('what is about an entry goes to its member, and is refused where that keeps too little', async () => {
  const graph = graphMemory('project/graph', memoryGraph()), composite = blend(new RecordingEngine('project/lexical'), graph), flat = { engine: 'project/lexical', id: '1' }
  const { reference: paris } = await graph.remember(say('the client lives in Paris', { recheck: 'ask' })), { reference: dog } = await graph.remember(say('the client has a dog'))

  assert.equal((await composite.relate('t', dog, paris, 'amends', 'key-1'))!.kind, 'relate')
  assert.deepEqual([(await composite.receipt('t', 'key-1'))!.key, await composite.receipt('t', 'key-2')], ['key-1', undefined])
  await assert.rejects(composite.relate('t', dog, flat, 'amends'), ArgumentError)
  for (const key of [undefined, 'key-3']) await assert.rejects(composite.relate('t', flat, flat, 'amends', key), UnsupportedError)

  assert.equal((await composite.confirm('t', paris, { outcome: 'held', operationKey: 'key-4' })).receipt!.kind, 'confirm')
  for (const operationKey of [undefined, 'key-5']) await assert.rejects(composite.confirm('t', flat, { outcome: 'held', operationKey }), UnsupportedError)
  await assert.rejects(composite.end('t', flat, { reason: 'gone' }), UnsupportedError)

  const successor = say('the client lives in Berlin'), reason = 'moved', { revision } = (await composite.find('t', 's', 'the client lives in Paris'))!, entry = { entry: paris, expectedRevision: revision! }
  await assert.rejects(composite.supersede({ successor, predecessors: [], reason }), ArgumentError)
  await assert.rejects(composite.supersede({ successor, predecessors: [entry, { entry: flat, expectedRevision: '1' }], reason }), ArgumentError)
  await assert.rejects(composite.supersede({ successor, predecessors: [{ entry: flat, expectedRevision: '1' }], reason }), UnsupportedError)
  assert.equal((await composite.supersede({ successor, predecessors: [entry], reason })).applied, true)
})

test('where no member keeps receipts or occurrences, asking for one is refused', async () => {
  const composite = blend(new RecordingEngine('project/lexical'))
  await assert.rejects(composite.receipt('t', 'key-1'), UnsupportedError)
  await assert.rejects(composite.find('t', 's', 'x'), UnsupportedError)
})

test('candidates for an update come from each member in turn, up to the limit', async () => {
  const suggesting = (name: string, ...ids: string[]) => Object.assign(new RecordingEngine(name), { holdsValidity: true, findUpdates: async () => ids.map((id) => ({ item: itemOf(name, id), byWords: true, byMeaning: false })) })
  const composite = blend(suggesting('project/a', 'a1', 'a2', 'a3'), new RecordingEngine('project/flat'), suggesting('project/b', 'b1')), idsOf = async (limit?: number) => (await composite.findUpdates(say('x'), limit)).map(({ item }) => item.reference.id)
  assert.deepEqual(await idsOf(), ['a1', 'b1', 'a2', 'a3'])
  assert.deepEqual(await idsOf(3), ['a1', 'b1', 'a2'])
  assert.deepEqual(await idsOf(0), [])
})

test('what is due comes from every member, never confirmed entries first', async () => {
  const dueIn = (name: string, ...items: [string, string?][]) => Object.assign(new RecordingEngine(name), { due: async () => items.map(([id, at]) => itemOf(name, id, at ? { confirmedAt: new Date(at) } : {})) })
  const composite = blend(dueIn('project/a', ['a1'], ['a2', '2026-03-01']), dueIn('project/b', ['b1'], ['b2', '2026-01-01'])), idsOf = async (limit?: number) => (await composite.due('t', new Date(), { limit })).map(({ reference }) => reference.id)
  assert.deepEqual(await idsOf(), ['a1', 'b1', 'b2', 'a2'])
  assert.deepEqual(await idsOf(3), ['a1', 'b1', 'b2'])
})

test('embedding and linking anew adds up, and names the members that can\'t', async () => {
  const able = (name: string) => Object.assign(new RecordingEngine(name), { reindex: async () => ({ indexed: 3, failed: 1, skipped: [], resumed: 2 }), relink: async () => 4 }), { log, notices } = noting()
  const composite = compositeMemory('project', [able('project/a'), new RecordingEngine('project/flat'), able('project/b')], { log })
  assert.deepEqual(await composite.reindex('t'), { indexed: 6, failed: 2, skipped: ['project/flat'], resumed: 4 })
  assert.equal(notices.length, 1)
  assert.equal(await composite.relink('t'), 8)
  for (const work of ['reindex', 'relink'] as const) await assert.rejects(blend(new RecordingEngine('project/flat'))[work]('t'), UnsupportedError)
})

// ——— deleting ———

test('pruning goes to every member and adds up what they removed', async () => {
  const a = forgettableEngine('project/a', 2), b = forgettableEngine('project/b', 3)
  assert.equal(await blend(a, b).prune('t', { scope: 's' }), 5)
  assert.deepEqual([a.prunes, b.prunes], [asked, asked])
})

test('forgetting goes to every member', async () => {
  const a = forgettableEngine('project/a'), b = forgettableEngine('project/b')
  await blend(a, b).forget('t', 's')
  assert.deepEqual([a.forgets, b.forgets], [asked, asked])
})

test('with one member that can\'t delete it refuses, and deletes nothing', async () => {
  const graph = forgettableEngine('project/graph', 4), composite = blend(graph, new RecordingEngine('project/gap'))
  await assert.rejects(composite.forget('t', 's'), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/gap'))
  await assert.rejects(composite.prune('t', { scope: 's' }), UnsupportedError)
  assert.deepEqual([graph.forgets, graph.prunes], [[], []])
})

test('a member of facts alone doesn\'t block a deletion, it is skipped', async () => {
  const graph = forgettableEngine('project/graph', 4), composite = blend(glossary(), graph)
  await composite.forget('t', 's')
  assert.equal(await composite.prune('t', { scope: 's' }), 4)
  assert.deepEqual(graph.forgets, asked)
})

test('of members of facts alone nothing is deleted, and nothing thrown', async () => {
  const composite = blend(glossary('project/a'), glossary('project/b'))
  await composite.forget('t', 's')
  assert.equal(await composite.prune('t', { scope: 's' }), 0)
})

test('the application decides what a deletion concerns, for each kind of it', async () => {
  const facts = forgettableEngine('project/glossary'), graph = forgettableEngine('project/graph', 4)
  const composite = compositeMemory('project', [facts, graph], { ...quiet, removes: ({ name }, kind) => name !== facts.name || kind === 'forget' })
  await composite.forget('t', 's')
  await composite.prune('t', { scope: 's' })
  assert.deepEqual([facts.forgets, facts.prunes, graph.forgets, graph.prunes], [asked, [], asked, asked])
})

test('that decision can\'t make up for a member that is unable', async () => {
  const graph = forgettableEngine('project/graph', 4), composite = compositeMemory('project', [glossary('project/gap'), graph], { ...quiet, removes: () => true })
  await assert.rejects(composite.forget('t', 's'), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/gap'))
  assert.deepEqual(graph.forgets, [])
})

test('the default goes by the grades that an engine declares', () => {
  for (const kind of ['forget', 'prune'] as const) {
    assert.equal(removesAssociative(glossary('byo/catalogue'), kind), false)
    assert.equal(removesAssociative(new RecordingEngine('byo/graph', both), kind), true)
    assert.equal(removesAssociative(new RecordingEngine('byo/lexical'), kind), true)
    assert.equal(removesAssociative(staticEngine('ro', [], { supported: [] }), kind), false)
  }
})

test('a member can forget without being able to prune', async () => {
  const graph = forgettableEngine('project/graph', 4), vectors = forgetOnlyEngine('project/vectors'), composite = blend(vectors, graph)
  await composite.forget('t', 's')
  assert.deepEqual(vectors.forgets, asked)
  await assert.rejects(composite.prune('t', { scope: 's' }), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/vectors') && error.message.includes('`prune`'))
  assert.deepEqual(graph.prunes, [])
})

test('where no member can delete it throws, and doesn\'t report zero', async () => {
  await assert.rejects(blend(new RecordingEngine('project/flat')).prune('t', { scope: 's' }), (error: Error) => error instanceof UnsupportedError && error.message.includes('project/flat'))
})

// ——— what it is made of ———

test('it has every ability that a graph engine has, but for counting', () => {
  const abilities = (one: object) => Object.getOwnPropertyNames(one).filter((name) => name !== 'constructor')
  const ofGraph = abilities(GraphMemory.prototype), own = new Set(abilities(CompositeMemory.prototype))
  assert.ok(ofGraph.includes('supersede'))
  // the others say something of the engine itself, and nobody calls them through a composite
  assert.deepEqual(ofGraph.filter((name) => !own.has(name)).sort(), ['carries', 'count', 'embedsWithoutSeeding', 'holdsConfirmation', 'pinsWithoutIndex', 'recordsSubjectsWithoutSeeding'])
})

test('two members of the same name fail at once', () => {
  assert.throws(() => blend(new RecordingEngine('project/lexical'), new RecordingEngine('project/lexical')), /project\/lexical/)
})

// ——— a member that is only read ———

const readOnlyFirst = (options: CompositeOptions = quiet) => compositeMemory('project', [curatedMemory('project/curated', memoryCurated(), { kind: null }), graphMemory('project/graph', memoryGraph(), undefined, defaultParts())], options)

test('a catalog of every section can hold no grade', () => {
  assert.deepEqual(curatedMemory('c', memoryCurated(), { kind: null }).supported, [])
})

test('behind a member that is only read, a write without a grade goes to the next', async () => {
  assert.equal((await readOnlyFirst().remember(say('the deploy runs on fridays'))).reference.engine, 'project/graph')
})

test('behind a member that is only read, an authoritative write goes to the graph', async () => {
  assert.equal((await readOnlyFirst({ ...quiet, writeRouting: 'every-capable' }).remember(say('the key rotates monthly', { grade: 'authoritative' }))).reference.engine, 'project/graph')
})

test('with a member that is only read it can still forget', async () => {
  const project = readOnlyFirst()
  await project.remember(say('a user\'s own words'))
  assert.equal((await project.recall(ask('words'))).items.length, 1)
  await project.forget('t', 's')
  assert.deepEqual((await project.recall(ask('words'))).items, [])
})
