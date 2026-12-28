// Composition checks that apply when the application supplies the objects directly.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  curatedMemory, defaultMemory, graphMemory, inspectWiring, lexicalMemory, lexicalSeeds, memoryEngines, memoryGraph,
  memoryVectors, memoryWords, multiplicative, promptComposer, searchWithin, semanticMemory, semanticSeeds, semanticStore,
  type Embedder, type Salience,
} from '../../src/index.ts'
import { coreOf } from '../../src/core/graph/engine.ts'
import { say, wordEmbedder } from './engine-fakes.ts'
import { candidateOf } from './policies/helpers.ts'

const log = () => {}

test('a missing store fails at construction and names the required store', () => {
  assert.throws(() => curatedMemory('catalog', undefined!), /CuratedStore/)
  assert.throws(() => graphMemory('graph', undefined!), /GraphStore/)
  assert.throws(() => lexicalMemory('words', undefined!), /WordStore/)
  assert.throws(() => semanticMemory('meaning', undefined!), /SemanticMemory/)
})

test('a composer reads from the named engine', async () => {
  const store = memoryWords(), engines = memoryEngines([lexicalMemory('chat', store), lexicalMemory('other', memoryWords())])
  await store.remember('t', 's', 'the composer reads this engine')
  assert.match(await promptComposer(engines.get('chat')).compose('BASE', { taskKey: 't', scope: 's', query: 'composer' }), /the composer reads this engine/)
})

test('a strict failure leaves the wiring report available for inspection', () => {
  const engines = [lexicalMemory('chat', memoryWords())]
  const options = { strict: true, log, verify: async () => { throw new Error('must not run') } }
  assert.throws(() => memoryEngines(engines, options), /verification|verify/)
  assert.deepEqual(inspectWiring(engines, options).map(f => f.problem), ['verification-unconsulted'])
})

test('an empty selection of channels fails when composing the default graph', () => {
  const seeds = [lexicalSeeds()].filter(s => s.kind === 'semantic')
  assert.throws(() => defaultMemory({ name: 'lessons', graph: memoryGraph(), parts: { seeds } }), /lessons\/memory/)
  assert.deepEqual(coreOf(graphMemory('g', memoryGraph(), {}, { seeds })).lensed(undefined, undefined).seeds.map(s => s.kind), ['lexical', 'subject'])
})

test('explicit policies reach the graph and keep the supplied hop attenuation', async () => {
  const salience: Salience = { provenance: 2 ** 32, signals: () => ({ salience: 2 }) }
  const score = multiplicative({ hopAttenuation: 0.9 })
  let invoked = false
  const ranking: typeof score = (candidates, context) => {
    invoked = true
    assert.equal(candidates[0]!.node.signals.salience, 2)
    return score(candidates, context)
  }
  const engine = graphMemory('g', memoryGraph(), {}, { ranking, salience: [salience] })
  const core = coreOf(engine), chosen = core.lensed(undefined, undefined).ranking
  assert.deepEqual(core.salience, [salience])
  assert.equal(chosen, ranking)
  await engine.remember(say('tea'))
  await engine.recall({ taskKey: say('').taskKey, query: 'tea' })
  assert.equal(invoked, true)
  assert.equal(chosen([candidateOf(1, { hop: 1, relevance: 1, signals: { salience: 2 } })], { engine: 'g', limit: 10 })[0]!.score, 0.9)
})

test('a supplied semantic provider must implement embedding', () => {
  assert.throws(() => semanticStore({ embedder: { model: 'chat' } as Embedder, vectors: memoryVectors() }), /embed/)
})

test('semantic recall uses the supplied vector store and limits results to the closest fact', async () => {
  const vectors = memoryVectors(), memory = semanticStore({ embedder: wordEmbedder(), vectors })
  await memory.remember('t', 's', 'cancel subscription anytime')
  await memory.remember('t', 's', 'pizza menu today')
  assert.equal((await vectors.listCollections('')).length, 1)
  const hits = await memory.recall('t', 's', 'how to cancel', { k: 1 })
  assert.deepEqual(hits.map(h => h.content), ['cancel subscription anytime'])
})

test('a null filter is rejected by the fallback search', async () => {
  await assert.rejects(searchWithin(memoryVectors(), 'c', Float32Array.of(1), 1, null!), TypeError)
})

function provider(id: string, fails = false) {
  const calls: string[] = []
  const embedder: Embedder = { id, model: 'same', async embed(texts, role) {
    calls.push(role)
    if (fails) throw new Error('offline')
    return texts.map(() => [1, 0])
  } }
  return { calls, embedder }
}

function graph(embedder: Embedder[], vectorProviderId?: string) {
  const vectors = memoryVectors()
  return graphMemory('project/graph', memoryGraph(), { vectorProviderId }, {
    embedder, vectors, log, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors, log })],
  })
}

async function exercise(engine: ReturnType<typeof graph>) {
  const write = await engine.remember(say('the recovery key is on the blue card'))
  await engine.recall({ taskKey: 't', scope: 's', query: 'where is the recovery key' })
  return { write, reindex: await engine.reindex('t') }
}

test('a provider ID selects the same provider for writes, queries and reindexing regardless of case', async () => {
  const first = provider('first'), second = provider('Accurate')
  const engines = memoryEngines([graph([first.embedder, second.embedder], 'accurate')])
  const engine = engines.get('project/graph')
  await engine.remember(say('the recovery key is on the blue card'))
  await engine.recall({ taskKey: 't', scope: 's', query: 'where is the recovery key' })
  await engine.reindex!('t')
  assert.deepEqual(first.calls, [])
  assert.deepEqual(second.calls, ['document', 'query', 'document'])
})

test('without a provider ID the first provider gets every call and the next handles failures', async () => {
  for (const fails of [false, true]) {
    const first = provider('first', fails), second = provider('second')
    const { reindex } = await exercise(graph([first.embedder, second.embedder]))
    assert.equal(reindex.indexed, 1)
    assert.deepEqual(first.calls, ['document', 'query', 'document'])
    assert.deepEqual(second.calls, fails ? first.calls : [])
  }
})

test('a failed pinned provider never falls back to a different provider', async () => {
  const first = provider('first'), down = provider('down', true)
  const { write, reindex } = await exercise(graph([first.embedder, down.embedder], 'down'))
  assert.ok(!write.ran.includes('similarity'))
  assert.deepEqual(reindex, { indexed: 0, failed: 1, skipped: [], resumed: 0 })
  assert.deepEqual(first.calls, [])
  assert.deepEqual(down.calls, ['document', 'query', 'document'])
})

test('an unknown provider ID names the option, the missing provider and the available choices', () => {
  assert.throws(() => graph([provider('accurate').embedder], 'acurate'), /vectorProviderId.*acurate.*accurate/)
})

test('a named provider without an embedding function is refused', () => {
  assert.throws(() => graph([provider('vectors').embedder, { model: 'chat' } as Embedder], 'chat'), /chat.*embed/)
})

test('a pinned provider without an index is a wiring problem', () => {
  const engine = graphMemory('project/graph', memoryGraph(), { vectorProviderId: 'chosen' }, { embedder: provider('chosen').embedder })
  assert.deepEqual(inspectWiring([engine]).map(f => [f.problem, f.engine]), [['pinned-vector-provider-without-index', engine.name]])
})

test('an unavailable provider is skipped without a warning or an index entry and can recover', async () => {
  const { embedder, calls } = provider('offline'), vectors = memoryVectors(), warnings: unknown[] = []
  let available = false
  const engine = graphMemory('g', memoryGraph(), {}, {
    embedder: { ...embedder, get available() { return available } }, vectors, log: notice => warnings.push(notice),
  })
  assert.deepEqual((await engine.remember(say('during an outage'))).ran, ['graph'])
  assert.deepEqual([calls, await vectors.listCollections(''), warnings], [[], [], []])
  available = true
  assert.ok((await engine.remember(say('the next write'))).ran.includes('similarity'))
  assert.deepEqual(calls, ['document'])
})

test('skipAnnotationWithoutVector also skips annotation during an outage', async () => {
  const { embedder, calls } = provider('offline')
  const engine = graphMemory('g', memoryGraph(), { skipAnnotationWithoutVector: true }, {
    embedder: { ...embedder, available: false }, vectors: memoryVectors(),
    annotate: async () => { calls.push('annotate'); return { subjects: [] } },
  })
  assert.deepEqual((await engine.remember(say('during an outage'))).ran, ['graph'])
  assert.deepEqual(calls, [])
})

test('semantic seeding requires both an embedding provider and an index', () => {
  assert.throws(() => semanticSeeds({ embedder: undefined!, vectors: memoryVectors() }), /embedder/)
  assert.throws(() => semanticSeeds({ embedder: wordEmbedder(), vectors: undefined! }), /vectors/)
})
