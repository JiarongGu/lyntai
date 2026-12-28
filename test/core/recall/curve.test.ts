// The retention curve of an engine: which one it goes by, what lengthens it, and how the age it reads is put together.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import {
  burstDampened, contentSize, dsr, elapsed, modulated, multipliedRetention, perWrite, summedAges, type AgeComposition, type Aging, type Forgetting, type RetentionComposition,
} from '../../../src/core/policies/index.ts'
import type { GraphNode, GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { clockAt, close, within } from '../policies/helpers.ts'
import { ask, byWrites, engineOver, fixedRetention, itemWith, markedCurve, nodeAt, only, refOf, refs, say, sqliteGraph } from './helpers.ts'

// ——— which curve ———

async function written(store: GraphStore, name: string, content: string, parts?: GraphParts): Promise<GraphNode> {
  return nodeAt(store, await refOf(graphMemory(name, store, undefined, parts), content))
}

test('two engines over one store can go by two different curves', async () => {
  const store = sqliteGraph()
  const alpha = await written(store, 'alpha', 'gadget alpha note', { forgetting: markedCurve(11, 40) }), beta = await written(store, 'beta', 'gadget beta note', { forgetting: markedCurve(77, 41) })
  assert.equal(alpha.provenanceRetrievability, 2 ** 40)
  assert.equal(beta.provenanceRetrievability, 2 ** 41)
  close(alpha.stability, 11, 6)
  close(beta.stability, 77, 6)
})

test('without a curve of its own an engine goes by the package\'s', async () => {
  const node = await written(sqliteGraph(), 'plain', 'relay alpha note')
  assert.equal(node.provenanceRetrievability, dsr().provenance)
  close(node.stability, 20, 6)
})

test('a curve that was chosen is still lengthened by the retentions', async () => {
  const recalled = async (retention?: number): Promise<number> => {
    const engine = graphMemory('named', sqliteGraph(), undefined, { forgetting: markedCurve(11, 40), ...(retention !== undefined && { retention: [fixedRetention(retention)] }) })
    await engine.remember(say('console alpha note'))
    for (let i = 0; i < 12; i++) await engine.remember(say(`unrelated filler entry number ${i}`))
    const { retrievability } = itemWith(await engine.recall(ask('console', { limit: 10 })), 'console')
    assert.ok(retrievability < 1)
    return retrievability
  }
  assert.ok(await recalled(8) > await recalled() + 1e-9)
})

// ——— what lengthens it ———

async function keptOf(parts: GraphParts): Promise<number> {
  const engine = engineOver(memoryGraph(), parts)
  await engine.remember(say('a fact worth keeping around'))
  for (let i = 0; i < 40; i++) await engine.remember(say(`filler ${i}`))
  return itemWith(await engine.recall(ask('a fact worth keeping around', { limit: 10 })), 'worth keeping').retrievability
}

test('retentions given to the engine lengthen what it keeps', async () => {
  assert.ok(await keptOf({ retention: [fixedRetention(4)] }) > await keptOf({}))
})

test('a curve that has retentions in it is refused with more of them beside it', () => {
  const parts = { forgetting: modulated(dsr(), [fixedRetention(2)]), retention: [fixedRetention(3)] }
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, parts), (error: Error) => error instanceof ArgumentError && /twice/i.test(error.message))
})

test('a curve that has retentions in it is accepted alone', async () => {
  assert.ok(await keptOf({ forgetting: modulated(dsr(), [fixedRetention(2)]) }) > await keptOf({}))
})

test('an engine puts several retentions together as it is told to', async () => {
  const highest: RetentionComposition = (factors) => (factors.length === 0 ? 1 : Math.max(...factors)), retention = [fixedRetention(2), fixedRetention(3)]
  assert.ok(await keptOf({ retention, retentionComposition: multipliedRetention }) > await keptOf({ retention, retentionComposition: highest }))
})

// ——— the age it reads ———

/** A curve that gives back the age it was asked about. */
const ageEcho: Forgetting = { initialStability: 20, provenance: 2 ** 32, retrievability: ({ age }) => age, reinforce: (state) => state, candidateCutoff: () => Infinity, derivedGrade: () => undefined }

test('ages that are put together in another way keep an entry for longer or shorter', async () => {
  const highest: AgeComposition = {
    advance: (ticks) => (ticks.length === 0 ? { position: 1, encoding: 1 } : { position: Math.max(...ticks.map((tick) => tick.position)), encoding: Math.min(...ticks.map((tick) => tick.encoding)) }),
    age: (ages) => (ages.length === 0 ? 0 : Math.max(...ages)),
  }
  const keptBy = async (ageComposition: AgeComposition): Promise<number> => {
    const engine = graphMemory('e', memoryGraph(), undefined, { aging: [perWrite(), contentSize(1)], ageComposition })
    await engine.remember(say('the seed fact'))
    for (let i = 0; i < 5; i++) await engine.remember(say(`${'x'.repeat(200)} filler ${i}`))
    return only((await engine.recall(ask('seed'))).items).retrievability
  }
  assert.ok(await keptBy(summedAges) < await keptBy(highest))
})

test('an age that is accumulated and one that is worked out each count once', async () => {
  const { now, advance } = clockAt('2026-01-01T00:00:00Z'), store = memoryGraph({ now })
  const engine = graphMemory('mixed', store, undefined, { aging: [burstDampened({ inner: perWrite(), window: 5000, now }), elapsed({ now })], forgetting: ageEcho })
  const seed = await refOf(engine, 'the seed fact')
  for (const filler of ['filler one', 'filler two']) {
    advance({ days: 10 })
    await engine.remember(say(filler))
  }
  const node = await nodeAt(store, seed)
  close(node.age, 2, 9)
  close(node.ages.ordinal, 2, 9)
  close(node.ages.elapsedDays, 20, 9)
  close(only((await engine.recall(ask('seed'))).items).retrievability, 22, 9)
})

test('an entry that a curve of before wrote is read by the one of today, without moving anything', async () => {
  const store = sqliteGraph(), stability = 20
  const id = await store.upsert({ engine: 'legacy', taskKey: 't', scope: 's', headline: 'h', content: 'a fact written under the old curve', grade: 'associative', initialStability: stability, advance: 1, provenanceRetrievability: 1 })
  assert.equal((await store.get('legacy', id))!.provenanceRetrievability, 1)
  const engine = graphMemory('legacy', store, undefined, byWrites)
  for (let i = 0; i < stability; i++) await engine.remember(say(`filler${i} advances the position`))
  const { retrievability } = only((await engine.recall(ask('old curve'))).items)
  assert.ok(Number.isFinite(retrievability))
  within(retrievability, 0, 1)
  close(retrievability, 0.5, 6)
})

// ——— what a curve must never do in use ———

const growing = () => dsr({ reinforceGain: 2 })

test('an entry is never out of reach of a direct query after a long session', async () => {
  const engine = engineOver(sqliteGraph(), { forgetting: growing() })
  for (let i = 0; i < 12; i++) await engine.remember(say(`item target${i} is a fact mentioned exactly once`))
  for (let round = 0; round < 20; round++) for (let i = 0; i < 10; i++) await engine.remember(say(`item noise${round}x${i} was mentioned once`))
  for (let i = 0; i < 12; i++) assert.ok((await engine.recall(ask(`target${i}`, { limit: 5 }))).items.some((item) => item.headline.includes(`target${i}`)), `target${i}`)
})

test('the stability neither collapses nor explodes in a long session of reuse', async () => {
  const store = sqliteGraph(), engine = engineOver(store, { forgetting: growing() }), reference = await refOf(engine, 'item reused0 is heavily reused material')
  for (let i = 0; i < 100; i++) {
    await engine.recall(ask('reused0'))
    await engine.remember(say(`item filler${i} was written only to interpose age`))
  }
  const { stability } = await nodeAt(store, reference)
  assert.ok(Number.isFinite(stability))
  assert.ok(stability > growing().initialStability)
  assert.ok(stability <= 2000 + 1e-6)
})

test('a lower ceiling freezes an entry that is above it, and doesn\'t shorten it', async () => {
  const store = sqliteGraph(), id = await store.upsert({ engine: 'e', taskKey: 't', scope: 's', headline: 'h', content: 'item ceiling0 already durable', grade: 'associative', initialStability: 3000, advance: 1 })
  const engine = engineOver(store, { forgetting: dsr({ maxStability: 2000, reinforceGain: 2 }) })
  for (let i = 0; i < 20; i++) await engine.remember(say(`item filler${i} was written only to interpose age`))
  assert.ok((await engine.recall(ask('ceiling0'))).items.some((item) => item.headline === 'h'))
  const node = (await store.get('e', id))!
  assert.equal(node.provenanceRetrievability, dsr().provenance)
  close(node.stability, 3000, 6)
})

test('an entry with links never fades faster than one without', async () => {
  const store = sqliteGraph(), curve = growing(), engine = engineOver(store, { forgetting: curve })
  const connected = await refOf(engine, 'item connected0 shares context with its neighbours'), isolated = await refOf(engine, 'item isolated0 stands entirely alone')
  for (const hub of ['hub1', 'hub2']) await engine.link(connected, await refOf(engine, `item ${hub} co-occurs with connected material`), { weight: 5 })
  for (let i = 0; i < 150; i++) await engine.remember(say(`item filler${i} was written only to interpose age`))
  const [linked, alone] = [await nodeAt(store, connected), await nodeAt(store, isolated)], age = Math.min(linked.age, alone.age)
  assert.ok(linked.strength > 0)
  assert.ok(Math.abs(linked.age - alone.age) <= 1)
  assert.ok(curve.retrievability({ ...linked, age }) >= curve.retrievability({ ...alone, age }) - 1e-12)
})

test('repeated recalls of a faded entry never shrink its stability', async () => {
  const store = sqliteGraph(), curve = growing(), engine = engineOver(store, { forgetting: curve }), reference = await refOf(engine, 'item target0 covers ordinary material queried on its own terms')
  for (let i = 0; i < 100; i++) await engine.remember(say(`item filler${i} was written only to interpose age`))
  let previous: number | undefined
  for (let k = 0; k < 4; k++) {
    if (k > 0) await engine.remember(say(`item betweenfiller${k} was written only to interpose age`))
    assert.ok(refs(await engine.recall(ask(`target0 repeat${k}`, { limit: 10 }))).some(({ id }) => id === reference.id))
    const node = await nodeAt(store, reference)
    if (previous !== undefined) assert.ok(node.stability >= previous - 1e-9)
    previous = node.stability
    within(curve.retrievability(node), 0, 1)
  }
  assert.ok(previous! > curve.initialStability)
})

test('an aging that gives no number never leaves a difficulty that is none', async () => {
  const store = memoryGraph(), noNumber: Aging = { kind: 'derivable', advance: () => ({ position: 1, encoding: 1 }), age: () => NaN }
  const engine = graphMemory('project/graph', store, undefined, { aging: [noNumber] })
  await engine.expand({ reference: await refOf(engine, 'gadget ordinary one') })
  assert.ok(Number.isFinite(only(store.seed('project/graph', 't', 's', undefined, 10)).difficulty))
})
