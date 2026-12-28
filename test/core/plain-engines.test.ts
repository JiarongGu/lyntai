// The engines without a graph: by words, by meaning, and over a catalog kept by hand.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { compositeMemory } from '../../src/core/composite.ts'
import { curatedMemory, metadataValue } from '../../src/core/curated.ts'
import { UnsupportedError } from '../../src/core/errors.ts'
import { memoryEngines } from '../../src/core/factory.ts'
import { vectorCollection } from '../../src/core/keys.ts'
import { lexicalMemory } from '../../src/core/lexical.ts'
import type { Grade } from '../../src/core/records.ts'
import { semanticMemory, semanticStore } from '../../src/core/semantic.ts'
import type { CuratedEntry, VectorStore, WordStore } from '../../src/core/stores.ts'
import { memoryVectors } from '../../src/core/vectors.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'
import { fakeCurated, fakeSemantic, fakeWords, noting, say, wordEmbedder } from './engine-fakes.ts'
import { inFolder } from './engine-stores.ts'

const log = () => {}
const headlines = (items: { headline: string }[]) => items.map(({ headline }) => headline)

// ——— by words ———

test('words: what is remembered is found in the store, under the reference the write gave', async () => {
  const engine = lexicalMemory('chat/lexical', fakeWords()), { reference } = await engine.remember(say('the deploy pipeline needs approval'))
  const recall = await engine.recall({ taskKey: 't', scope: 's', query: 'pipeline' })
  assert.deepEqual(headlines(recall.items), ['the deploy pipeline needs approval'])
  assert.deepEqual(recall.ran, ['lexical'])
  assert.deepEqual(recall.items[0]!.reference, reference)
  assert.equal(reference.engine, 'chat/lexical')
})

test('words: it says that it holds associative entries only, and refuses an authoritative one', async () => {
  const store = fakeWords(), engine = lexicalMemory('chat/lexical', store)
  assert.deepEqual(engine.supported, ['associative'])
  await assert.rejects(engine.remember(say('exact fact', { grade: 'authoritative' })), (error: Error) => error instanceof UnsupportedError && error.message.includes('chat/lexical'))
  assert.deepEqual(await store.recall('t'), [])
})

test('words: a store that fails a recall gives nothing', async () => {
  const boom = () => { throw new Error('boom') }, store: WordStore = { remember: boom, recall: boom, forget() {}, prune: () => 0 }, { log, notices } = noting()
  assert.deepEqual(await lexicalMemory('chat/lexical', store, { log }).recall({ taskKey: 't', scope: 's', query: 'anything' }), { items: [], ran: [] })
  assert.equal(notices.length, 1)
})

test('words: prune goes by age alone, and deletes nothing where it was asked for more', async () => {
  const asked: unknown[] = [], store: WordStore = { ...fakeWords(), prune: (...given) => { asked.push(given); return 2 } }, engine = lexicalMemory('chat/lexical', store, { log })
  assert.equal(await engine.prune('t', { scope: 's' }), 0)
  assert.equal(await engine.prune('t', { minRetrievability: 0.5, olderThan: 1000 }), 0)
  assert.equal(await engine.prune('t', { olderThan: 1000 }), 2)
  assert.deepEqual(asked, [['t', 1000]])
})

// ——— by meaning ———

const semanticWith = (vectors: VectorStore = memoryVectors()) => semanticStore({ embedder: wordEmbedder(), vectors, log })

test('meaning: the closest fact comes first', async () => {
  const memory = semanticWith()
  for (const fact of ['cancel my subscription anytime', 'the refund policy details', 'our pizza menu today']) await memory.remember('t', 's', fact)
  const hits = await memory.recall('t', 's', 'how do I cancel', { k: 3, minScore: 0.0001 })
  assert.ok(hits[0]!.content.includes('cancel'))
  assert.ok(!hits.some(({ content }) => content.includes('pizza')))
})

test('meaning: the same text is kept once', async () => {
  const memory = semanticWith()
  await memory.remember('t', 's', 'same fact')
  await memory.remember('t', 's', 'same fact')
  assert.equal((await memory.recall('t', 's', 'same fact', { k: 10 })).length, 1)
})

test('meaning: a recall stays within its task and scope', async () => {
  const memory = semanticWith()
  await memory.remember('t', 'scopeA', 'alpha content')
  await memory.remember('t', 'scopeB', 'beta content')
  assert.deepEqual((await memory.recall('t', 'scopeA', 'alpha content', { k: 10 })).map(({ content }) => content), ['alpha content'])
})

test('meaning: forgetting clears a scope', async () => {
  const memory = semanticWith()
  await memory.remember('t', 's', 'forget me')
  await memory.forget('t', 's')
  assert.deepEqual(await memory.recall('t', 's', 'forget me', { k: 10 }), [])
})

test('meaning: a blank query finds nothing', async () => {
  const memory = semanticWith()
  await memory.remember('t', 's', 'something')
  assert.deepEqual(await memory.recall('t', 's', '   '), [])
})

test('meaning: vectors that fail a search give nothing', async () => {
  const broken: VectorStore = { upsert() {}, search() { throw new Error('different vector dimensions') }, delete() {}, removeCollection() {} }
  assert.deepEqual(await semanticWith(broken).recall('t', 's', 'query'), [])
})

test('meaning: without a scope every scope of the task is searched, and each hit says which it is from', async () => {
  const memory = semanticWith()
  await memory.remember('t', 'preference', 'the children go to sleep at eight on school nights')
  await memory.remember('t', 'contact', 'the plumber is on speed dial')
  await memory.remember('other', 'preference', 'belongs to a different task')
  const hits = await memory.recall('t', undefined, 'children sleep nights', { minScore: 0.0001 })
  assert.deepEqual(hits.map(({ content, scope }) => [content, scope]), [['the children go to sleep at eight on school nights', 'preference']])
  assert.ok(!('scope' in (await memory.recall('t', 'preference', 'children sleep'))[0]!))
})

test('meaning: without a scope the number of hits still has its bound, and equal ones an order', async () => {
  const memory = semanticWith()
  for (let i = 5; i >= 0; i--) await memory.remember('t', `scope${i}`, 'shared subject entry')
  assert.deepEqual((await memory.recall('t', undefined, 'shared subject', { k: 2 })).map(({ scope }) => scope), ['scope0', 'scope1'])
})

test('meaning: vectors that can\'t list their collections give nothing without a scope, and that is told once', async () => {
  const { listCollections: _, ...unlistable } = memoryVectors(), { log, notices } = noting(), memory = semanticStore({ embedder: wordEmbedder(), vectors: unlistable, log })
  await memory.remember('t', 's', 'anything')
  for (let i = 0; i < 2; i++) assert.deepEqual(await memory.recall('t', undefined, 'anything'), [])
  assert.equal(notices.length, 1)
})

test('meaning: without an embedder a write says so', async () => {
  const memory = semanticStore({ vectors: memoryVectors(), log })
  await assert.rejects(memory.remember('t', 's', 'x'), /embedder/)
  assert.deepEqual(await memory.recall('t', 's', 'x'), [])
})

test('meaning: what was stored in a file is found by the next program that opens it', async (t) => {
  let file = ''
  const first = inFolder(t, (folder) => sqliteStores(file = join(folder, 'memory.db')))
  await semanticWith(first.vectors).remember('t', 's', 'cancel subscription anytime')
  first.close()
  const second = sqliteStores(file)
  try {
    assert.deepEqual((await semanticWith(second.vectors).recall('t', 's', 'how to cancel', { k: 1 })).map(({ content }) => content), ['cancel subscription anytime'])
  } finally {
    second.close()
  }
})

test('meaning: a recall without a scope never reads the collection of a graph engine that is named like the task', async () => {
  const vectors = memoryVectors(), memory = semanticWith(vectors)
  await memory.remember('chat', 's', 'the ferry leaves at nine')
  const [other] = await wordEmbedder().embed(['the ferry leaves at noon'], 'document')
  vectors.upsert(vectorCollection('chat', 'other', 's'), '1', Float32Array.from(other!), 'the ferry leaves at noon')
  assert.deepEqual((await memory.recall('chat', undefined, 'ferry', { k: 10 })).map(({ content }) => content), ['the ferry leaves at nine'])
})

test('meaning: the engine recalls without a scope as well, under the reference the write gave', async () => {
  const engine = semanticMemory('e', fakeSemantic()), { reference } = await engine.remember(say('the children sleep at eight', { scope: 'preference' }))
  const { items } = await engine.recall({ taskKey: 't', query: 'children' })
  assert.deepEqual(headlines(items), ['the children sleep at eight'])
  assert.deepEqual(items[0]!.reference, reference)
})

test('meaning: the engine forgets one scope, and refuses to forget all of them unnamed', async () => {
  const engine = semanticMemory('e', semanticWith())
  await engine.remember(say('forget me'))
  await assert.rejects(engine.forget('t'), UnsupportedError)
  assert.equal((await engine.recall({ taskKey: 't', scope: 's', query: 'forget' })).items.length, 1)
  await engine.forget('t', 's')
  assert.deepEqual((await engine.recall({ taskKey: 't', scope: 's', query: 'forget' })).items, [])
})

test('meaning: a blank text is not stored, and the write says that nothing took part', async () => {
  assert.deepEqual((await semanticMemory('e', semanticWith()).remember(say('  '))).ran, [])
})

// ——— a catalog ———

async function seeded() {
  const store = fakeCurated()
  await store.add({ kind: 'glossary', content: 'the release gate is dev.mjs verify', taskKey: 't', metadata: { source: 'owner' } })
  await store.add({ kind: 'glossary', content: 'the owner probably prefers short commit messages', taskKey: 't', metadata: { source: 'assistant' } })
  await store.add({ kind: 'style', content: 'wrap prose at 110 columns', taskKey: 't' })
  return store
}
const bySource = (entry: CuratedEntry): Grade => (metadataValue(entry, 'source') === 'assistant' ? 'associative' : 'authoritative')
const grades = (items: { grade: Grade }[]) => items.map(({ grade }) => grade)

test('catalog: without a grade function every entry is authoritative', async () => {
  assert.deepEqual(grades((await curatedMemory('e', await seeded(), { kind: 'glossary' }).recall({ taskKey: 't' })).items), ['authoritative', 'authoritative'])
})

test('catalog: a grade function grades each entry by itself, found by a query or not', async () => {
  const engine = curatedMemory('e', await seeded(), { kind: 'glossary', grade: bySource })
  assert.deepEqual(grades((await engine.recall({ taskKey: 't' })).items), ['authoritative', 'associative'])
  assert.deepEqual(grades((await engine.recall({ taskKey: 't', query: 'commit' })).items), ['associative'])
})

test('catalog: one that has no opinion leaves the entry authoritative', async () => {
  assert.deepEqual(grades((await curatedMemory('e', await seeded(), { kind: 'glossary', grade: () => undefined }).recall({ taskKey: 't' })).items), ['authoritative', 'authoritative'])
})

test('catalog: a grade function doesn\'t widen what can be written', async () => {
  const engine = curatedMemory('e', await seeded(), { kind: 'glossary', grade: bySource })
  assert.deepEqual(engine.supported, ['authoritative'])
  await assert.rejects(engine.remember(say('inferred', { grade: 'associative' })), (error: Error) => error instanceof UnsupportedError && error.message.includes('without a grade'))
})

test('catalog: what a write notes in its metadata comes back through the grade function', async () => {
  const engine = curatedMemory('e', fakeCurated(), { kind: 'glossary', grade: bySource })
  await engine.remember(say('inferred from the diff', { metadata: { source: 'assistant' } }))
  assert.deepEqual(grades((await engine.recall({ taskKey: 't', scope: 's' })).items), ['associative'])
})

test('catalog: a grade function that throws gives nothing, and no guess', async () => {
  const engine = curatedMemory('e', await seeded(), { kind: 'glossary', grade: () => { throw new Error('classifier down') }, log })
  assert.deepEqual((await engine.recall({ taskKey: 't' })).items, [])
})

test('catalog: without a kind it reads every section, within the limit', async () => {
  const engine = curatedMemory('e', await seeded(), { kind: null })
  assert.ok(headlines((await engine.recall({ taskKey: 't' })).items).includes('wrap prose at 110 columns'))
  assert.equal((await engine.recall({ taskKey: 't' })).items.length, 3)
  assert.equal((await engine.recall({ taskKey: 't', limit: 2 })).items.length, 2)
  assert.deepEqual(headlines((await engine.recall({ taskKey: 't', query: 'columns' })).items), ['wrap prose at 110 columns'])
})

test('catalog: without a kind it refuses a write, and doesn\'t choose a section', async () => {
  await assert.rejects(curatedMemory('e', fakeCurated(), { kind: null }).remember(say('anything')), (error: Error) => error instanceof UnsupportedError && error.message.includes('kind: null'))
})

test('catalog: several engines over one store each read it in their own way', async () => {
  const store = await seeded()
  const engines = memoryEngines([
    compositeMemory('graded', [curatedMemory('graded/glossary', store, { kind: 'glossary', grade: bySource })]), compositeMemory('plain', [curatedMemory('plain/glossary', store, { kind: 'glossary' })]),
    compositeMemory('whole', [curatedMemory('whole/catalog', store, { kind: null })]),
  ])
  assert.deepEqual(grades((await engines.get('graded').recall({ taskKey: 't' })).items), ['authoritative', 'associative'])
  assert.deepEqual(grades((await engines.get('plain').recall({ taskKey: 't' })).items), ['authoritative', 'authoritative'])
  assert.equal((await engines.get('whole').recall({ taskKey: 't' })).items.length, 3)
})

test('catalog: a metadata value is looked up among what was noted alone', () => {
  assert.equal(metadataValue({ metadata: { source: 'owner' } }, 'source'), 'owner')
  assert.equal(metadataValue({ metadata: { source: 'owner' } }, 'toString'), undefined)
  assert.equal(metadataValue({}, 'source'), undefined)
})
