// What a write says took part in it: its vector, and what somebody was asked that it is about.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { curatedMemory } from '../../../src/core/curated.ts'
import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { contentId, vectorCollection } from '../../../src/core/keys.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { askAnnotation, perWrite, type Annotate, type Annotation } from '../../../src/core/policies/index.ts'
import { semanticMemory, semanticStore } from '../../../src/core/semantic.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeCurated, fakeWords, noting, say, wordEmbedder } from '../engine-fakes.ts'
import { brokenEmbedder, nodeAt, only, similarAbove } from '../recall/helpers.ts'
import { noSubjects, outOfTime, searchedOnly, timingOut, took, writeHostile } from './helpers.ts'

const name = 'project/graph'
const engineWith = (parts: GraphParts = {}, options?: GraphOptions, store: GraphStore = memoryGraph()): GraphMemory => graphMemory(name, store, options, { aging: [perWrite()], log: () => {}, ...parts })
const indexed = async (vectors: VectorStore): Promise<string[]> => (await vectors.search(vectorCollection(name, 't', 's'), new Float32Array(64), 1000)).map(({ id }) => id)

// ——— the other engines ———

test('a write by words says so, and its reference is made of the content', async () => {
  const text = 'the deploy pipeline needs approval', { ran, reference } = await lexicalMemory('chat/lexical', fakeWords()).remember(say(text))
  assert.deepEqual(ran, ['lexical'])
  assert.deepEqual(reference, { engine: 'chat/lexical', id: contentId('t', 's', text) })
})

test('a write to a catalog says so', async () => {
  assert.deepEqual((await curatedMemory('project/glossary', fakeCurated(), { kind: 'glossary' }).remember(say('SLA: service level agreement'))).ran, ['curated'])
})

const byMeaning = () => semanticMemory('project/semantic', semanticStore({ embedder: wordEmbedder(), vectors: memoryVectors() }))

test('a write by meaning says so', async () => assert.deepEqual((await byMeaning().remember(say('the release owner signs off'))).ran, ['semantic']))

test('a blank write by meaning stores nothing and says nothing', async () => assert.deepEqual((await byMeaning().remember(say('   '))).ran, []))

// ——— the vector ———

test('without a store for vectors the graph alone took part', async () => {
  assert.deepEqual((await engineWith({ embedder: wordEmbedder() }).remember(say('stored on the model-free floor'))).ran, ['graph'])
})

test('with an embedder the write says that it was compared, and its vector is there', async () => {
  const vectors = memoryVectors(), { ran, reference } = await engineWith({ embedder: wordEmbedder(), vectors }).remember(say('the deploy pipeline needs approval'))
  assert.deepEqual(ran, ['graph', 'similarity'])
  assert.deepEqual(await indexed(vectors), [reference.id])
})

test('an embedding that fails is told of, and the entry is stored without it', async () => {
  const vectors = memoryVectors(), { log, notices } = noting(), engine = engineWith({ embedder: brokenEmbedder, vectors, log }), { ran, reference } = await engine.remember(say('still stored'))
  assert.ok(notices.some(({ level, message }) => level === 'warning' && message.includes('embedding failed')))
  assert.deepEqual(ran, ['graph'])
  assert.deepEqual(await indexed(vectors), [])
  assert.deepEqual(only((await engine.recall({ taskKey: 't', scope: 's', query: 'still' })).items).reference, reference)
})

test('a link by likeness that fails still leaves the vector there', async () => {
  const vectors = memoryVectors(), failing = timingOut(['linkMany']), engine = engineWith({ embedder: wordEmbedder(), vectors, linking: similarAbove(0.1) }, undefined, failing.store)
  await engine.remember(say('you can cancel your subscription anytime'))
  const result = await engine.remember(say('cancel your subscription from settings'))
  assert.ok(failing.timedOut >= 1)
  assert.ok(took(result, 'similarity'))
  assert.ok((await indexed(vectors)).includes(result.reference.id))
})

test('a search for neighbors that fails still leaves the vector there', async () => {
  let searches = 0
  const index = memoryVectors(), vectors: VectorStore = { ...searchedOnly(index), search() { searches++; throw new Error('different vector dimensions') } }
  const { ran, reference } = await engineWith({ embedder: wordEmbedder(), vectors }).remember(say('indexed with nothing to compare'))
  assert.ok(searches >= 1)
  assert.deepEqual(ran, ['graph', 'similarity'])
  assert.deepEqual(await indexed(index), [reference.id])
})

test('a vector that can\'t be written is not said to be there', async () => {
  const hostile = writeHostile(), { ran } = await engineWith({ embedder: wordEmbedder(), vectors: hostile.vectors }).remember(say('still stored'))
  assert.ok(hostile.upserts >= 1)
  assert.deepEqual(ran, ['graph'])
})

test('where the caller stops the call while the vector is written, the error is theirs to see', async () => {
  const caller = new AbortController(), marker = 'the caller stopped the call while the vector was written'
  const vectors: VectorStore = { ...searchedOnly(), upsert() { caller.abort(); throw new DOMException(marker, 'AbortError') } }
  await assert.rejects(engineWith({ embedder: wordEmbedder(), vectors }).remember(say('cancelled while it is indexed'), { signal: caller.signal }), { name: 'AbortError', message: marker })
})

test('a write that goes to every member says what took part in any, and has the reference of the first', async () => {
  const blend = compositeMemory('project', [engineWith({ embedder: wordEmbedder(), vectors: memoryVectors() }), lexicalMemory('project/lexical', fakeWords())], { writeRouting: 'every-capable' })
  const { ran, reference } = await blend.remember(say('the release owner signs off'))
  assert.deepEqual(ran, ['lexical', 'graph', 'similarity'])
  assert.equal(reference.engine, name)
})

// ——— what it is about ———

const key = 'the deploy key is in the vault'
const answering = (annotation: Annotation): Annotate => async () => annotation
const failing: Annotate = async () => { throw new Error('the model is down') }
const plain = (annotate: Annotate | undefined, store: GraphStore = memoryGraph()): GraphMemory => graphMemory('graph', store, undefined, { annotate, log: () => {} })

test('an annotator that answers, and whose subjects are stored, is said to have taken part', async () => {
  const result = await plain(answering({ subjects: ['deploy key'] })).remember(say(key))
  assert.ok(took(result, 'annotation'))
  assert.ok(took(result, 'graph'))
})

test('one that answers with no subjects still answered', async () => assert.ok(took(await plain(answering({ subjects: [] })).remember(say(key)), 'annotation')))

test('one that fails leaves the entry stored, and didn\'t take part', async () => {
  const result = await plain(failing).remember(say(key))
  assert.ok(!took(result, 'annotation'))
  assert.notEqual(result.reference.id, '')
})

test('one that says it has no answer didn\'t take part', async () => {
  const result = await plain(answering({ subjects: [], answered: false })).remember(say(key))
  assert.ok(!took(result, 'annotation'))
  assert.notEqual(result.reference.id, '')
})

test('nor did the annotator of this package if its model refuses', async () => {
  const annotate = askAnnotation({ ask: async () => ({ failure: 'Refused', text: '{"subjects":["deploy key"]}' }), log: () => {} })
  assert.ok(!took(await plain(annotate).remember(say(key)), 'annotation'))
})

test('what comes along with no answer is not stored', async () => {
  const store = memoryGraph(), result = await plain(answering({ subjects: ['deploy key'], grade: 'authoritative', answered: false }), store).remember(say(key))
  assert.ok(!took(result, 'annotation'))
  assert.deepEqual(store.knownSubjects('graph', 't', 's', 10), [])
  assert.equal((await nodeAt(store, result.reference)).grade, 'associative')
})

test('subjects that the store refused are not said to be there', async () => assert.ok(!took(await plain(answering({ subjects: ['deploy key'] }), noSubjects()).remember(say(key)), 'annotation')))

test('without an annotator none took part', async () => assert.ok(!took(await plain(undefined).remember(say(key)), 'annotation')))

test('a recall says whether there is an annotator', async () => {
  const [wired, bare] = [plain(answering({ subjects: ['deploy key'] })), plain(undefined)], asked = { taskKey: 't', scope: 's', query: 'vault', limit: 10 }
  for (const engine of [wired, bare]) await engine.remember(say(key))
  assert.ok(took(await wired.recall(asked), 'annotation'))
  assert.ok(!took(await bare.recall(asked), 'annotation'))
})

// ——— the order of the two, and leaving one out with the other ———

/** What a write calls in turn, and what took part in it. */
async function written({ embedder = 'works', skip, similarityK = 5 }: { embedder?: 'works' | 'fails' | 'none'; skip: boolean; similarityK?: number }) {
  const calls: string[] = [], words = wordEmbedder(), recording: Embedder = { model: 'words', embed(...given) { calls.push('embed'); return words.embed(...given) } }
  const annotate: Annotate = async () => { calls.push('annotate'); return { subjects: ['deploy key'] } }
  const engine = engineWith({ annotate, vectors: memoryVectors(), ...(embedder !== 'none' && { embedder: embedder === 'works' ? recording : brokenEmbedder }) }, { skipAnnotationWithoutVector: skip, similarityK })
  return { calls, ran: (await engine.remember(say(key))).ran }
}

for (const skip of [false, true]) {
  test(`the write is embedded before it is annotated, ${skip ? 'with' : 'without'} the option`, async () => {
    assert.deepEqual(await written({ skip }), { calls: ['embed', 'annotate'], ran: ['graph', 'similarity', 'annotation'] })
  })
}

test('with the option, a write whose embedding failed is not annotated', async () => assert.deepEqual(await written({ embedder: 'fails', skip: true }), { calls: [], ran: ['graph'] }))

test('without it, a write whose embedding failed is still annotated', async () => assert.deepEqual(await written({ embedder: 'fails', skip: false }), { calls: ['annotate'], ran: ['graph', 'annotation'] }))

test('with it and no embedder every write is annotated', async () => assert.deepEqual(await written({ embedder: 'none', skip: true }), { calls: ['annotate'], ran: ['graph', 'annotation'] }))

test('with it and no neighbors to compare with every write is annotated', async () => {
  assert.deepEqual(await written({ skip: true, similarityK: 0 }), { calls: ['annotate'], ran: ['graph', 'annotation'] })
})

// ——— an annotator that runs out of time ———

test('an annotator that runs out of time leaves the entry stored', async () => {
  const engine = plain(async () => { throw new DOMException(outOfTime, 'AbortError') }), { reference } = await engine.remember(say('marker11 the deployment checklist'))
  assert.notEqual(reference.id, '')
  assert.equal(reference.engine, 'graph')
  assert.deepEqual(only((await engine.recall({ taskKey: 't', scope: 's', query: 'marker11', limit: 10 })).items).reference, reference)
})

test('where the caller stopped the call, the error of the annotator comes through', async () => {
  const marker = 'the annotator saw that the caller stopped the call'
  const annotate: Annotate = async (_request, cancel) => {
    if (cancel?.signal?.aborted) throw new DOMException(marker, 'AbortError')
    return { subjects: [] }
  }
  const engine = graphMemory('graph', memoryGraph(), { annotationContext: 0, annotationKnownSubjects: 0 }, { annotate, log: () => {} })
  await assert.rejects(engine.remember(say('marker11 the checklist'), { signal: AbortSignal.abort() }), { name: 'AbortError', message: marker })
})
