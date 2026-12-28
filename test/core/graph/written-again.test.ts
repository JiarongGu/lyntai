// The same words written again: they refresh the entry that is there, or are another one if the write says which occurrence it is.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentError, KeyConflictError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { dsr, perWrite } from '../../../src/core/policies/index.ts'
import { limits, type Grade, type MemoryRef, type MemoryWrite } from '../../../src/core/records.ts'
import type { GraphNode, GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph, memoryWords } from '../../../src/stores/memory.ts'
import { say, wordEmbedder } from '../engine-fakes.ts'
import { idOf, only, similarAbove } from '../recall/helpers.ts'
import { exported, linesOf, plainStore, thrown } from './helpers.ts'

// ——— what a write that repeats an entry changes of it ———

const words = 'the production database is db-prod-1'
const long = 'the production database for the phoenix project is db-prod-1 and it is reachable only from the deployment subnet after the august migration completed'
/** What is stored after an entry was written with each of these in turn. */
async function stored(content: string, ...writes: Partial<MemoryWrite>[]): Promise<GraphNode> {
  const store = memoryGraph(), engine = graphMemory('rewrite', store, undefined, { aging: [perWrite()] })
  for (const write of writes) await engine.remember(say(content, write))
  return only(store.seed('rewrite', 't', 's', undefined, 50))
}

const grades: [does: string, second: Grade | undefined, first: Grade | undefined, kept: Grade][] = [
  ['one that states no grade keeps the stored one', undefined, 'authoritative', 'authoritative'],
  ['one that states the same grade keeps it too', 'authoritative', 'authoritative', 'authoritative'],
  ['one that states associative makes a fact fade again, since the caller said so', 'associative', 'authoritative', 'associative'],
  ['one that states authoritative makes an ordinary entry a fact', 'authoritative', undefined, 'authoritative'],
]
for (const [does, second, first, kept] of grades) test(does, async () => assert.equal((await stored(words, { grade: first }, { grade: second })).grade, kept))

test('it takes over both the headline and the metadata that the caller gives', async () => {
  const { headline, metadata } = await stored(words, { headline: 'db is prod-1', metadata: { note: 'first' } }, { headline: 'the production DB is db-prod-1', metadata: { note: 'second' } })
  assert.equal(headline, 'the production DB is db-prod-1')
  assert.equal(metadata!.note, 'second')
})

test('without a headline it keeps the one somebody wrote', async () => assert.equal((await stored(long, { headline: 'prod DB: db-prod-1' }, {})).headline, 'prod DB: db-prod-1'))

test('with a headline it replaces the one that is there', async () => {
  assert.equal((await stored(long, { headline: 'prod DB: db-prod-1' }, { headline: 'prod DB: db-prod-1 (subnet only)' })).headline, 'prod DB: db-prod-1 (subnet only)')
})

test('without metadata it keeps what is stored', async () => assert.equal((await stored(words, { metadata: { note: 'first' } }, {})).metadata!.note, 'first'))

test('it resets the age, and never touches the stability or when the entry was created', async () => {
  const store = memoryGraph(), engine = graphMemory('rewrite', store, undefined, { forgetting: dsr({ reinforceGain: 2 }), aging: [perWrite()] }), held = () => only(store.seed('rewrite', 't', 's', undefined, 50))
  const crowd = async (from: number) => { for (let i = 0; i < 30; i++) await engine.remember(say(`unrelated filler ${from + i}`, { scope: 'filler' })) }
  await engine.remember(say(words))
  await crowd(0)
  assert.ok((await engine.recall({ taskKey: 't', scope: 's', query: 'production database' })).items.length > 0)
  await crowd(30)
  const before = held()
  assert.ok(before.stability > dsr().initialStability)
  assert.ok(before.ages.ordinal > 0)
  await engine.remember(say(words))
  const after = held()
  assert.ok(Math.abs(after.ages.ordinal) < 0.5e-9)
  assert.equal(after.stability, before.stability)
  assert.deepEqual(after.createdAt, before.createdAt)
})

// ——— occurrences ———

const engineOn = (store: GraphStore = memoryGraph(), parts: GraphParts = {}): GraphMemory => graphMemory('occ', store, undefined, { log: () => {}, ...parts })
const night = (occurrence?: string, more: Partial<MemoryWrite> = {}): MemoryWrite => say('good night', { occurrence, ...more })
const refOf = async (engine: Pick<GraphMemory, 'remember'>, write: MemoryWrite): Promise<MemoryRef> => (await engine.remember(write)).reference
const inOrder = (refs: MemoryRef[]): MemoryRef[] => refs.sort((a, b) => idOf(a) - idOf(b))
const askNight = { taskKey: 't', scope: 's', query: 'night' }

test('words without an occurrence refresh one entry, and each stated occurrence is its own', async () => {
  const engine = engineOn(), plain = await refOf(engine, night()), monday = await refOf(engine, night('chat/1'))
  assert.deepEqual(await refOf(engine, night()), plain)
  assert.deepEqual(await refOf(engine, night('chat/1')), monday)
  assert.notDeepEqual(plain, monday)
  const { items } = await engine.recall({ ...askNight, detail: 'full' })
  assert.deepEqual(items.map(({ reference, occurrence }) => [reference, occurrence]).sort(([a], [b]) => idOf(a as MemoryRef) - idOf(b as MemoryRef)), [[plain, undefined], [monday, 'chat/1']])
  assert.ok(items.every((item) => item.content === 'good night'))
  const found = await engine.find('t', 's', 'good night', 'chat/1')
  assert.deepEqual([found?.reference, found?.occurrence], [monday, 'chat/1'])
  assert.equal(await engine.find('t', 's', 'good night', 'chat/2'), undefined)
})

test('an occurrence can replace, dispute and link another in the same words', async () => {
  const engine = engineOn(), first = await refOf(engine, night('1')), second = await refOf(engine, night('2', { supersedes: [first] })), third = await refOf(engine, night('3', { disputes: [second], links: [{ to: second, kind: 'echoes' }] }))
  assert.deepEqual(inOrder((await engine.recall(askNight)).items.map((item) => item.reference)), [second, third])
  await assert.rejects(engine.remember(night('3', { links: [{ to: third, kind: 'echoes' }] })), thrown(ArgumentError))
  const live = await refOf(engine, say('good evening'))
  await assert.rejects(engine.remember(night('1', { supersedes: [live] })), thrown(Error, `entry '${first.id}', which has ended`, '`occurrence`'))
})

test('a write with a key that names another occurrence is another call', async () => {
  const engine = engineOn(), operationKey = 'k'
  await engine.remember(night('1', { operationKey }))
  assert.equal((await engine.remember(night('1', { operationKey }))).receipt!.replayed, true)
  await assert.rejects(engine.remember(night('2', { operationKey })), thrown(KeyConflictError))
  await assert.rejects(engine.remember(night(undefined, { operationKey })), thrown(KeyConflictError))
})

test('another occurrence is a neighbor by meaning, and the entry itself never is', async () => {
  const engine = engineOn(memoryGraph(), { embedder: wordEmbedder(), vectors: memoryVectors(), linking: similarAbove(0.1) }), degree = async (reference: MemoryRef) => (await engine.expand({ reference, chosen: false })).items[0]!.degree
  const plain = await refOf(engine, night())
  await engine.remember(night())
  assert.equal(await degree(plain), 0)
  const other = await refOf(engine, night('chat/1'))
  await engine.remember(night('chat/1'))
  assert.deepEqual([await degree(plain), await degree(other)], [1, 1])
})

for (const [what, occurrence] of [['an empty', ''], ['a blank', '  '], ['a too long', 'x'.repeat(limits.occurrenceChars + 1)]] as const) {
  test(`${what} occurrence is refused before anything is written`, async () => {
    const store = memoryGraph()
    await assert.rejects(engineOn(store).remember(night(occurrence)), thrown(ArgumentError))
    assert.equal(store.count('occ', 't', undefined).entries, 0)
    await engineOn(store).remember(night('x'.repeat(limits.occurrenceChars)))
  })
}

test('what keeps one entry per text refuses an occurrence, and a composite sends it where it is kept', async () => {
  const words = lexicalMemory('b/words', memoryWords()), graph = graphMemory('b/graph', memoryGraph()), old = engineOn(plainStore())
  assert.equal(old.holdsOccurrences, false)
  await assert.rejects(words.remember(night('1')), thrown(UnsupportedError))
  await assert.rejects(old.remember(night('1')), thrown(UnsupportedError))
  await assert.rejects(old.find('t', 's', 'good night'), thrown(UnsupportedError))
  await old.remember(night())
  const blend = compositeMemory('b', [words, graph])
  assert.equal(blend.holdsOccurrences, true)
  assert.equal((await refOf(blend, night())).engine, 'b/words')
  const kept = await refOf(blend, night('1'))
  assert.equal(kept.engine, 'b/graph')
  assert.deepEqual((await blend.find('t', 's', 'good night', '1'))?.reference, kept)
  await assert.rejects(compositeMemory('b', [words, graph], { writeRouting: 'every-capable' }).remember(night('2')), thrown(UnsupportedError))
  await assert.rejects(compositeMemory('b', [words]).remember(night('2')), thrown(UnsupportedError))
  assert.equal(await blend.find('t', 's', 'good night', '2'), undefined)
})

test('a file carries each occurrence, in a version that an older reader refuses', async () => {
  const home = engineOn(), away = engineOn()
  for (const write of [night(), night('chat/1', { recheck: 'ask' }), night('chat/2')]) await home.remember(write)
  const text = await exported(home)
  assert.deepEqual(linesOf(text).filter((line) => line.record === 'graph').map((line) => [line.v, line.occurrence]), [[1, undefined], [3, 'chat/1'], [3, 'chat/2']])
  assert.equal((await away.import('t', 's', text)).imported, 3)
  assert.equal((await away.import('t', 's', text)).imported, 0)
  assert.equal((await away.find('t', 's', 'good night', 'chat/1'))!.recheck, 'ask')
})
