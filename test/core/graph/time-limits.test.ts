// A time limit of a store or a service is a failure like any other and is gone on without. Where the caller stopped the call, it is not.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { composeMemory } from '../../../src/core/composition.ts'
import { curatedMemory } from '../../../src/core/curated.ts'
import type { MemoryEngine } from '../../../src/core/engine.ts'
import { graphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { vectorCollection } from '../../../src/core/keys.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { semanticSeeds, subjectSeeds } from '../../../src/core/policies/index.ts'
import type { MemoryQuery } from '../../../src/core/records.ts'
import { semanticMemory } from '../../../src/core/semantic.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { walkEngine, type EngineWalkStep } from '../../../src/core/walk.ts'
import { allOf, fakeCurated, fakeSemantic, fakeWords, itemOf, say, wordEmbedder } from '../engine-fakes.ts'
import { only } from '../recall/helpers.ts'
import { sawTheCaller, stoppedBy, timingOut, took } from './helpers.ts'

const log = () => {}
const ask = (query = 'marker'): MemoryQuery => ({ taskKey: 't', scope: 's', query, limit: 10 })
const checklist = say('marker the deployment checklist')
const graphOn = (store: GraphStore, parts: GraphParts = {}) => graphMemory('graph', store, undefined, { log, ...parts })
const seen = { name: 'AbortError', message: sawTheCaller }

// ——— a graph ———

test('a recall whose store runs out of time gives nothing', async () => assert.deepEqual(await graphOn(timingOut(['seed']).store).recall(ask()), { items: [], ran: [] }))

test('a recall still returns what it found if only the learning runs out of time', async () => {
  const slow = timingOut(['writeBack', 'touch', 'linkMany']), engine = graphOn(slow.store)
  await engine.remember(checklist)
  assert.ok((await engine.recall(ask())).items.length > 0)
  assert.ok(slow.timedOut > 0)
})

test('an entry is stored although its subjects run out of time', async () => {
  const slow = timingOut(['recordSubjects']), engine = graphOn(slow.store, { annotate: async () => ({ subjects: ['checklist'] }) })
  await engine.remember(checklist)
  assert.ok(slow.timedOut > 0)
  assert.ok((await engine.recall(ask())).items.length > 0)
})

const indexing = (store: GraphStore) => graphOn(store, { embedder: wordEmbedder(), vectors: memoryVectors() })

test('an entry is stored without its vector if the look before that runs out of time', async () => {
  const slow = timingOut(['get']), engine = indexing(slow.store), written = await engine.remember(checklist)
  assert.equal(slow.timedOut, 1)
  assert.ok(!took(written, 'similarity'))
  assert.ok((await engine.recall(ask())).items.length > 0)
})

// ——— the channels of a recall ———

test('the channel by subject gives nothing if the store runs out of time', async () => {
  const { store } = timingOut(['knownSubjects', 'nodesBySubject'])
  assert.deepEqual(await subjectSeeds({ log }).seed({ engine: 'graph', store, query: ask(), limit: 10 }), [])
})

test('nor does it if an entry that it found can\'t be read', async () => {
  const slow = timingOut(['get'])
  await graphOn(slow.store, { annotate: async () => ({ subjects: ['checklist'] }) }).remember(say('the deployment checklist'))
  assert.equal(slow.timedOut, 0)
  assert.deepEqual(await subjectSeeds({ log }).seed({ engine: 'graph', store: slow.store, query: ask('checklist'), limit: 10 }), [])
  assert.equal(slow.timedOut, 1)
})

test('the same holds for the channel by meaning', async () => {
  const text = 'the deployment checklist', embedder = wordEmbedder(), vectors = memoryVectors(), [vector] = await embedder.embed([text], 'document'), slow = timingOut(['get'])
  await vectors.upsert(vectorCollection('graph', 't', 's'), '1', Float32Array.from(vector!), text)
  assert.deepEqual(await semanticSeeds({ embedder, vectors, log }).seed({ engine: 'graph', store: slow.store, query: ask(text), limit: 10 }), [])
  assert.equal(slow.timedOut, 1)
})

// ——— the other engines ———

/** An engine of each sort whose store runs out of time in a recall, or sees that the caller stops it. */
const engines: Record<string, (caller?: AbortController) => MemoryEngine> = {
  graph: (caller) => graphOn(timingOut(['seed'], caller).store),
  lexical: (caller) => lexicalMemory('lex', { ...fakeWords(), recall() { throw stoppedBy(caller) } }, { log }),
  curated: (caller) => curatedMemory('curated', { ...fakeCurated(), search() { throw stoppedBy(caller) }, forComposition() { throw stoppedBy(caller) } }, { log }),
  semantic: (caller) => semanticMemory('sem', { ...fakeSemantic(), async recall() { throw stoppedBy(caller) } }, { log }),
}
for (const [kind, engine] of Object.entries(engines)) {
  if (kind !== 'graph') test(`a ${kind} recall whose store runs out of time gives nothing`, async () => assert.deepEqual((await engine().recall(ask())).items, []))

  test(`where the caller stopped a ${kind} recall, that comes through`, async () => {
    const caller = new AbortController()
    await assert.rejects(engine(caller).recall(ask(), { signal: caller.signal }), seen)
  })
}

test('so it does from the look before a vector is written', async () => {
  const caller = new AbortController()
  await assert.rejects(indexing(timingOut(['get'], caller).store).remember(checklist, { signal: caller.signal }), seen)
})

// ——— what stands on engines ———

/** An engine that runs out of time where it is told to. */
function slowEngine(name: string, { recall = true, expand = true } = {}): MemoryEngine {
  const hit = (id: string) => itemOf(name, id, { headline: `hit ${id}`, content: `hit ${id}`, degree: 1 })
  return {
    name, supported: ['associative'], remember: async ({ content }) => ({ reference: { engine: name, id: content }, ran: ['lexical'] }),
    async recall() { if (recall) throw stoppedBy(undefined); return { items: [hit('recalled')], ran: ['lexical'] } },
    async expand({ reference }) { if (expand) throw stoppedBy(undefined); return { items: [hit(`expanded ${reference.id}`)], ran: ['graph'] } },
  }
}
const stepsOf = (engine: MemoryEngine): Promise<EngineWalkStep[]> => allOf(walkEngine(engine, ask()))

test('a composite keeps what its other members found', async () => {
  assert.ok((await compositeMemory('blend', [slowEngine('slow'), slowEngine('fast', { recall: false })], { log }).recall(ask())).items.length > 0)
})

test('a prompt stays as it was', async () => assert.equal(await composeMemory(slowEngine('slow'), 'BASE', ask()), 'BASE'))

test('a walk whose recall runs out of time gives an empty first step', async () => {
  const { items, ran } = only(await stepsOf(slowEngine('slow')))
  assert.deepEqual({ items, ran }, { items: [], ran: [] })
})

test('a walk ends with the last whole step if an expansion runs out of time', async () => assert.ok(only(await stepsOf(slowEngine('slow', { recall: false }))).items.length > 0))

test('a time limit far below is gone on without at every level above', async () => {
  const blend = compositeMemory('blend', [engines.graph!()], { log })
  assert.equal(await composeMemory(blend, 'BASE', ask()), 'BASE')
  assert.deepEqual(only(await stepsOf(blend)).items, [])
})

test('where the caller stopped a walk, that comes through', async () => {
  const caller = new AbortController()
  await assert.rejects(allOf(walkEngine(compositeMemory('blend', [engines.graph!(caller)], { log }), ask(), {}, { signal: caller.signal })), seen)
})
