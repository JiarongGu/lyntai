// To write the automatic links of a task anew, after the policies that write them have changed.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { perWrite, sequenceLinking, similarityLinking, type Linking } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { wordEmbedder } from '../engine-fakes.ts'
import { idOf, nodeAt, refOf } from '../recall/helpers.ts'
import { linksOf, searchedOnly, thrown } from './helpers.ts'

const engineOn = (store: GraphStore, parts: GraphParts = {}): GraphMemory => graphMemory('relink', store, undefined, { aging: [perWrite()], log: () => {}, ...parts })
const embedding = (vectors: VectorStore): GraphParts => ({ embedder: wordEmbedder(), vectors })
const likeAndInOrder = (minSimilarity: number): Linking[] => [similarityLinking({ minSimilarity }), sequenceLinking()]
async function written(engine: GraphMemory, ...texts: string[]): Promise<MemoryRef[]> {
  const refs: MemoryRef[] = []
  for (const text of texts) refs.push(await refOf(engine, text))
  return refs
}
const alike = ['cancel your subscription anytime', 'cancel your subscription from settings', 'cancel the subscription today'], [fog, audit, frost] = ['harbour fog', 'ledger audit', 'orchard frost']
type Links = Awaited<ReturnType<typeof linksOf>>
const like = (links: Links): Links => links.filter(([, kind]) => kind === 'resembles')

test('with a new threshold only the links by likeness are written anew', async () => {
  const store = memoryGraph(), vectors = memoryVectors(), engineAt = (floor: number) => engineOn(store, { ...embedding(vectors), linking: likeAndInOrder(floor) }), refs = await written(engineAt(0.1), ...alike), before = await linksOf(store, refs)
  assert.ok(like(before).length > 0)
  assert.equal(await engineAt(0.999).relink('t', { kinds: ['resembles'] }), 0)
  assert.deepEqual(await linksOf(store, refs), before.filter(([, kind]) => kind !== 'resembles'))
  assert.ok(await engineAt(0.1).relink('t', { kinds: ['resembles'] }) > 0)
  assert.deepEqual(await linksOf(store, refs), before)
})

test('entries from before a policy are linked by it', async () => {
  const store = memoryGraph(), refs = await written(engineOn(store, { linking: [] }), fog, audit, frost), [a, b, c] = refs.map(idOf) as [number, number, number]
  assert.deepEqual(await linksOf(store, refs), [])
  assert.equal(await engineOn(store).relink('t'), 4)
  assert.deepEqual(await linksOf(store, refs), [[a, 'precedes', b, 1], [b, 'follows', a, 1], [b, 'precedes', c, 1], [c, 'follows', b, 1]])
})

test('links that somebody stated are left alone, and so are the entries', async () => {
  const store = memoryGraph(), engine = engineOn(store), refs = await written(engine, fog, audit)
  refs.push(await refOf(engine, frost, { links: [{ to: refs[0]!, kind: 'reminds-of' }] }))
  await engine.link(refs[1]!, refs[0]!, { kind: 'cites', weight: 3 })
  const entries = () => Promise.all(refs.map(async (ref) => { const { content, recallCount, stability, age } = await nodeAt(store, ref); return { content, recallCount, stability, age } }))
  const held = await entries(), before = await linksOf(store, refs)
  await engine.relink('t')
  const after = await linksOf(store, refs)
  assert.ok(after.some(([, kind, , weight]) => kind === 'reminds-of' && weight === 1))
  assert.ok(after.some(([, kind, , weight]) => kind === 'cites' && weight === 3))
  assert.deepEqual(after, before)
  assert.deepEqual(await entries(), held)
})

test('the order of writing can\'t be linked anew for one scope', async () => {
  const engine = engineOn(memoryGraph())
  await written(engine, fog, audit)
  await assert.rejects(engine.relink('t', { scope: 's', kinds: ['precedes'] }), thrown(ArgumentError))
  await assert.rejects(engine.relink('t', { scope: 's' }), thrown(ArgumentError))
  assert.equal(await engine.relink('t', { scope: 's', kinds: ['resembles'] }), 0)
})

test('without vectors that can be read back, links by likeness are refused', async () => {
  const engine = engineOn(memoryGraph(), embedding(searchedOnly()))
  await written(engine, ...alike.slice(0, 2))
  await assert.rejects(engine.relink('t', { kinds: ['resembles'] }), thrown(UnsupportedError))
  assert.equal(await engine.relink('t', { kinds: ['precedes', 'follows'] }), 2)
  await assert.rejects(engine.relink('t', { kinds: ['reminds-of'] }), thrown(ArgumentError))
})

test('without an embedder they are made of the vectors that are stored', async () => {
  const store = memoryGraph(), vectors = memoryVectors(), linking = [similarityLinking({ minSimilarity: 0.1 })], refs = await written(engineOn(store, { ...embedding(vectors), linking }), ...alike), before = await linksOf(store, refs)
  assert.ok(like(before).length > 0)
  assert.ok(await engineOn(store, { vectors, linking }).relink('t', { kinds: ['resembles'] }) > 0)
  assert.deepEqual(await linksOf(store, refs), before)
  await assert.rejects(engineOn(store, { vectors: searchedOnly(), linking }).relink('t', { kinds: ['resembles'] }), thrown(UnsupportedError))
  assert.deepEqual(await linksOf(store, refs), before)
})

test('where reading the vectors fails, no link is removed', async () => {
  const store = memoryGraph(), vectors = memoryVectors(), refs = await written(engineOn(store, { ...embedding(vectors), linking: likeAndInOrder(0.1) }), ...alike), before = await linksOf(store, refs)
  const failing: VectorStore = { ...searchedOnly(vectors), get() { throw new Error('the index went away') } }
  await assert.rejects(engineOn(store, { vectors: failing, linking: likeAndInOrder(0.1) }).relink('t'), thrown(Error, 'the index went away'))
  assert.deepEqual(await linksOf(store, refs), before)
})
