// What is out of the ordinary, in an engine: what it is told of a write, what it keeps of the answer, and what that does to a recall.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import type { MemoryWrite, Signals } from '../../../src/core/records.ts'
import { dsr, maximalSalience, modulated, multiplicative, salienceRetention, type Salience, type SalienceComposition, type SalienceContext } from '../../../src/core/policies/index.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { mapEmbedder, noting } from '../engine-fakes.ts'
import { close } from '../policies/helpers.ts'
import { ask, brokenEmbedder, capturingSalience, fixedSalience, itemWith, only, say } from './helpers.ts'

const lengthened = () => modulated(dsr(), [salienceRetention()])
const engineOf = (store: GraphStore, ...salience: Salience[]): GraphMemory => graphMemory('e', store, undefined, { salience, forgetting: lengthened(), log: () => {} })
const kept = async (store: GraphStore): Promise<Signals> => only(await store.seed('e', 't', 's', undefined, 10)).signals
const silent: Salience = { provenance: 2 ** 33, signals: () => ({}) }
const broken: Salience = { provenance: 2 ** 34, signals: () => { throw new Error('the salience policy is broken') } }

test('the salience of an entry is stored with it and read back', async () => {
  const store = memoryGraph()
  await engineOf(store, fixedSalience(3)).remember(say('a fact worth keeping'))
  assert.equal((await kept(store)).salience, 3)
})

test('an entry that stands out is kept better than an ordinary one, though it was written before', async () => {
  const store = memoryGraph(), salient = engineOf(store, fixedSalience(4)), ordinary = engineOf(store, fixedSalience(1))
  await salient.remember(say('the salient one'))
  await ordinary.remember(say('the ordinary one'))
  for (let i = 0; i < 40; i++) await ordinary.remember(say(`interference ${i}`))
  const recalled = await salient.recall(ask(undefined, { limit: 50 }))
  assert.ok(itemWith(recalled, 'the salient one').retrievability > itemWith(recalled, 'the ordinary one').retrievability)
})

test('without vectors the default notes nothing', async () => {
  const store = memoryGraph()
  await graphMemory('e', store).remember(say('an ordinary fact'))
  assert.deepEqual(await kept(store), {})
})

test('an entry that is written again keeps its salience where nothing new is said of it', async () => {
  const store = memoryGraph()
  await engineOf(store, fixedSalience(5)).remember(say('a fact worth keeping'))
  await engineOf(store, silent).remember(say('a fact worth keeping'))
  assert.equal((await kept(store)).salience, 5)
})

test('what is newly said of its salience takes the place of what was kept', async () => {
  const store = memoryGraph()
  await engineOf(store, fixedSalience(2)).remember(say('a fact'))
  await engineOf(store, fixedSalience(5)).remember(say('a fact'))
  close((await kept(store)).salience!, 5, 6)
})

test('a salience that fails leaves the entry without signals, and doesn\'t lose the write', async () => {
  const store = memoryGraph()
  assert.ok((await engineOf(store, broken).remember(say('still stored'))).reference.id)
  assert.deepEqual(await kept(store), {})
})

test('an embedder that fails leaves the entry without signals, and doesn\'t lose the write', async () => {
  const store = memoryGraph(), engine = graphMemory('e', store, undefined, { embedder: brokenEmbedder, vectors: memoryVectors(), log: () => {} })
  assert.ok((await engine.remember(say('still stored'))).reference.id)
  assert.deepEqual(await kept(store), {})
})

test('a salience that is no number can\'t empty a recall that ranks by it', async () => {
  const engine = graphMemory('e', memoryGraph(), undefined, { salience: [fixedSalience(NaN)], forgetting: lengthened(), ranking: multiplicative({ salienceRankWeight: 1 }) })
  await engine.remember(say('a fact worth keeping'))
  await engine.remember(say('another fact worth keeping'))
  assert.equal((await engine.recall(ask(undefined, { limit: 10 }))).items.length, 2)
})

// ——— what it is told of a write ———

async function judged(write: MemoryWrite): Promise<MemoryWrite> {
  const salience = capturingSalience()
  await graphMemory('e', memoryGraph(), undefined, { salience: [salience] }).remember(write)
  return only(salience.writes)
}

test('it sees the content it judges', async () => {
  assert.equal((await judged(say('the incident took the cluster down for six hours'))).content, 'the incident took the cluster down for six hours')
})

test('it sees the metadata of the write, so an application can state how much something matters', async () => {
  assert.equal((await judged(say('the incident is resolved', { metadata: { importance: '9' } }))).metadata!.importance, '9')
})

test('a headline that nobody stated isn\'t there, rather than being the one the engine makes', async () => {
  assert.equal((await judged(say('a long body that would certainly be truncated into some derived headline or other'))).headline, undefined)
})

test('how new a write is comes beside it', async () => {
  const prior = 'the certificate rotation runs every ninety days', novel = 'a violin string snapped during the second movement', familiar = 'certificate rotation is a ninety day cycle', salience = capturingSalience()
  const engine = graphMemory('e', memoryGraph(), undefined, { embedder: mapEmbedder({ [prior]: [1, 0, 0], [novel]: [0, 1, 0], [familiar]: [1, 0, 0] }), vectors: memoryVectors(), salience: [salience] })
  await engine.remember(say(prior))
  salience.writes.length = salience.contexts.length = 0
  await engine.remember(say(novel))
  assert.equal(only(salience.writes).content, novel)
  const context = only(salience.contexts)
  assert.equal(context.engine, 'e')
  assert.equal(context.comparableCount, 1)
  close(context.novelty, 1, 6)
  await engine.remember(say(familiar))
  close(salience.contexts.at(-1)!.novelty, 0, 6)
})

// ——— how many are like it ———

const judgedWrite = 'the write being judged'
function counting(vectors: Record<string, number[]>) {
  const salience = capturingSalience()
  const engine = graphMemory('e', memoryGraph(), { similarityK: 8, similarCountFloor: 0.6 }, { embedder: mapEmbedder(vectors), vectors: memoryVectors(), salience: [salience] })
  return {
    async write(...contents: string[]) { for (const content of contents) await engine.remember(say(content)) },
    /** What the salience is told of this write alone. */
    async told(content: string): Promise<SalienceContext> {
      salience.contexts.length = 0
      await engine.remember(say(content))
      return only(salience.contexts)
    },
  }
}

test('it counts only what is at least as similar as the floor', async () => {
  const vectors = { [judgedWrite]: [1, 0, 0], 'near one': [1, 0, 0], 'near two': [1, 0, 0], 'near three': [1, 0, 0], 'far one': [0, 1, 0], 'far two': [0, 1, 0] }, { write, told } = counting(vectors)
  await write(...Object.keys(vectors).filter((content) => content !== judgedWrite))
  const context = await told(judgedWrite)
  assert.equal(context.similarCount, 3)
  assert.equal(context.comparableCount, 5)
})

test('a correction and a recurrence can be told apart where there are as many to compare with', async () => {
  const vectors: Record<string, number[]> = { correction: [1, 0, 0], 'the one thing it corrects': [1, 0, 0], recurrence: [0, 1, 0] }
  for (let i = 0; i < 5; i++) vectors[`routine instance ${i}`] = [0, 1, 0]
  for (let i = 0; i < 5; i++) vectors[`unrelated ${i}`] = [0, 0, 1]
  const { write, told } = counting(vectors)
  await write(...Object.keys(vectors).filter((content) => content !== 'correction' && content !== 'recurrence'))
  const correction = await told('correction'), recurrence = await told('recurrence')
  assert.deepEqual([correction.similarCount, recurrence.similarCount], [1, 5])
  assert.deepEqual([correction.comparableCount, recurrence.comparableCount], [9, 9])
})

test('an entry that is written again isn\'t counted as like itself', async () => {
  const { write, told } = counting({ [judgedWrite]: [1, 0, 0] })
  await write(judgedWrite)
  assert.equal((await told(judgedWrite)).similarCount, 0)
})

test('only the entry itself is left out, and not another that is like it', async () => {
  const { write, told } = counting({ [judgedWrite]: [1, 0, 0], 'a similar neighbour': [1, 0, 0] })
  await write(judgedWrite, 'a similar neighbour')
  assert.equal((await told(judgedWrite)).similarCount, 1)
})

test('the floor is the one that was set', async () => {
  const above = 'just above the configured floor', { write, told } = counting({ [judgedWrite]: [1, 0, 0], [above]: [0.65, 0.7599342, 0] })
  await write(above)
  assert.equal((await told(judgedWrite)).similarCount, 1)
})

test('for a new entry the count can be one more than `similarityK`', async () => {
  const vectors: Record<string, number[]> = { [judgedWrite]: [1, 0, 0] }
  for (let i = 0; i < 10; i++) vectors[`close ${i}`] = [1, 0, 0]
  const { write, told } = counting(vectors)
  await write(...Object.keys(vectors).filter((content) => content !== judgedWrite))
  assert.equal((await told(judgedWrite)).similarCount, 9)
})

test('without vectors the count is zero', async () => {
  const salience = capturingSalience()
  await graphMemory('e', memoryGraph(), undefined, { salience: [salience] }).remember(say('no vectors are wired here'))
  assert.equal(only(salience.contexts).similarCount, 0)
})

// ——— several of them ———

const lowest: SalienceComposition = (signals) => {
  if (signals.length <= 1) return signals[0] ?? {}
  const merged = new Map<string, number>()
  for (const bag of signals) for (const [name, value] of Object.entries(bag)) merged.set(name, Math.min(merged.get(name) ?? value, value))
  return Object.fromEntries(merged)
}
async function composed(salienceComposition: SalienceComposition) {
  const { log, notices } = noting(), engine = graphMemory('e', memoryGraph(), undefined, { salience: [fixedSalience(2), { ...fixedSalience(5) }], salienceComposition, forgetting: lengthened(), log })
  await engine.remember(say('a fact worth keeping'))
  for (let i = 0; i < 40; i++) await engine.remember({ taskKey: 't', scope: 'filler', content: `unrelated filler ${i}` })
  return { item: only((await engine.recall(ask('fact'))).items), notices }
}

test('a composition that fails costs the signals and never the write', async () => {
  const failing = await composed(() => { throw new Error('a broken composition') }), healthy = await composed(maximalSalience)
  assert.ok(failing.item.headline.includes('a fact worth keeping'))
  assert.ok(failing.notices.length > 0)
  assert.ok(healthy.item.retrievability > failing.item.retrievability)
})

test('another composition changes the signal that is stored', async () => {
  assert.ok((await composed(maximalSalience)).item.retrievability > (await composed(lowest)).item.retrievability)
})
