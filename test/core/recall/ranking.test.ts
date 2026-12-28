// The order of a recall: what the rankings make of a memory, which places authoritative entries take, and how a ranking is chosen.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { dsr, modulated, multiplicative, salienceRetention, type Ranking } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { ask, engineOver, fixedSalience, headlines, refOf, refs, say, sqliteGraph } from './helpers.ts'

const crowd = async (engine: GraphMemory, writes: number) => { for (let i = 0; i < writes; i++) await refOf(engine, `unrelated filler note ${i}`) }
const exact = { grade: 'authoritative' } as const

// ——— relevance, salience and retention ———

const kept = (store: GraphStore, salience: number, ranking: Ranking) =>
  graphMemory('e', store, undefined, { salience: [fixedSalience(salience)], forgetting: modulated(dsr(), [salienceRetention()]), ranking })
async function spouses(ranking: Ranking): Promise<string> {
  const store = sqliteGraph(), salient = kept(store, 4, ranking), ordinary = kept(store, 1, ranking)
  await salient.remember(say('the user\'s spouse is Alice'))
  await ordinary.remember(say('spouse spouse spouse booking notes'))
  return headlines(await salient.recall(ask('spouse', { limit: 10 })))[0]!
}

test('a weight for salience can put it before a better match of the words', async () => {
  assert.equal(await spouses(multiplicative({ salienceRankWeight: 1 })), 'the user\'s spouse is Alice')
})

test('by default salience does not come before a better match of the words', async () => {
  assert.equal(await spouses(multiplicative()), 'spouse spouse spouse booking notes')
})

test('the order over a fixed memory is what it is today', async () => {
  const engine = engineOver(memoryGraph(), { ranking: multiplicative() }), seed = await refOf(engine, 'alpha migration rollout begins across the fleet')
  await crowd(engine, 15)
  const near = await refOf(engine, 'on-call rotation notes mention the fleet rollout'), far = await refOf(engine, 'escalation contact list attached to the on-call rotation')
  await refOf(engine, 'alpha migration wraps up with a retro')
  await engine.link(seed, near, { symmetric: true })
  await engine.link(near, far, { symmetric: true })
  assert.deepEqual(headlines(await engine.recall(ask('alpha', { limit: 5 }))), [
    'alpha migration wraps up with a retro', 'alpha migration rollout begins across the fleet', 'on-call rotation notes mention the fleet rollout', 'escalation contact list attached to the on-call rotation',
  ])
})

test('the order is pinned where salience changes it', async () => {
  const store = memoryGraph(), ranking = multiplicative({ salienceRankWeight: 1 })
  const [salient, ordinary] = [4, 1].map((salience) => engineOver(store, { salience: [fixedSalience(salience)], ranking })) as [GraphMemory, GraphMemory]
  await refOf(salient, 'widget beacon alpha')
  await crowd(salient, 5)
  await refOf(ordinary, 'widget beacon beta')
  assert.deepEqual(headlines(await salient.recall(ask('widget', { limit: 5 }))), ['widget beacon alpha', 'widget beacon beta'])
})

test('what falls below the floor is buried', async () => {
  const engine = engineOver(memoryGraph(), { ranking: multiplicative({ relativeFloor: 0.1 }) })
  await refOf(engine, 'floor probe delta fades far in the back')
  await crowd(engine, 2000)
  await refOf(engine, 'floor probe gamma stays moderately aged')
  await crowd(engine, 3)
  await refOf(engine, 'floor probe beta stays lightly aged')
  await crowd(engine, 2)
  await refOf(engine, 'floor probe alpha stays freshest')
  assert.deepEqual(headlines(await engine.recall(ask('probe', { limit: 5 }))), ['floor probe alpha stays freshest', 'floor probe beta stays lightly aged', 'floor probe gamma stays moderately aged'])
})

test('relevance and retention are multiplied', async () => {
  const engine = engineOver(sqliteGraph(), { ranking: multiplicative() })
  await refOf(engine, 'gizmo gizmo gizmo firmware calibration record')
  await crowd(engine, 9)
  await refOf(engine, 'the firmware calibration team logs a gizmo update note')
  assert.deepEqual(headlines(await engine.recall(ask('gizmo', { limit: 5 }))), ['gizmo gizmo gizmo firmware calibration record', 'the firmware calibration team logs a gizmo update note'])
})

test('where the matches are alike, retention alone decides', async () => {
  const engine = engineOver(memoryGraph(), { ranking: multiplicative() }, { hops: 0 }), anchor = await refOf(engine, 'pulse reading from the anchor node'), beams: MemoryRef[] = []
  for (const number of ['one', 'two', 'three']) beams.push(await refOf(engine, `support beam ${number}`))
  await refOf(engine, 'pulse reading from the newest sensor')
  await crowd(engine, 15)
  for (const beam of beams) await engine.link(anchor, beam, { weight: 150, symmetric: true })
  assert.deepEqual(headlines(await engine.recall(ask('pulse', { limit: 5 }))), ['pulse reading from the anchor node', 'pulse reading from the newest sensor'])
})

// ——— places for authoritative entries ———

test('an authoritative entry that the ranking left out is still returned', async () => {
  const engine = engineOver(memoryGraph(), { ranking: () => [] })
  await engine.remember(say('an authoritative fact', exact))
  await engine.remember(say('an ordinary fact'))
  assert.deepEqual(headlines(await engine.recall(ask('fact'))), ['an authoritative fact'])
})

const latestFirst: Ranking = (candidates) => candidates.filter(({ node }) => node.grade !== 'authoritative').sort((a, b) => b.node.id - a.node.id).map((candidate) => ({ candidate, score: 1 }))
const oldestFactsLast: Ranking = (candidates) => [
  ...candidates.filter(({ node }) => node.grade !== 'authoritative').sort((a, b) => b.node.id - a.node.id), ...candidates.filter(({ node }) => node.grade === 'authoritative').sort((a, b) => a.node.id - b.node.id),
].map((candidate, i) => ({ candidate, score: 1 / (i + 1) }))

async function gadgets(facts: string[], ranking: Ranking, limit: number, authoritativeReserve?: number): Promise<string[]> {
  const engine = engineOver(memoryGraph(), { ranking }, { authoritativeReserve })
  for (const fact of facts) await engine.remember(say(`${fact} exact fact`, exact))
  await refOf(engine, 'gadget kept older')
  await refOf(engine, 'gadget kept newer')
  return headlines(await engine.recall(ask('gadget', { limit })))
}

test('authoritative entries take places kept for them, and ordinary material makes room', async () => {
  assert.deepEqual(await gadgets(['oldest', 'middle', 'newest'], latestFirst, 4), ['gadget kept newer', 'newest exact fact', 'middle exact fact', 'oldest exact fact'])
})

test('the reserve bounds how much ordinary material makes room', async () => {
  assert.deepEqual(await gadgets(['oldest', 'newest'], latestFirst, 3, 1), ['gadget kept newer', 'gadget kept older', 'newest exact fact'])
})

test('a bounded reserve takes the exact facts that the ranking put highest', async () => {
  assert.deepEqual(await gadgets(['oldest', 'newest'], oldestFactsLast, 3, 1), ['gadget kept newer', 'gadget kept older', 'oldest exact fact'])
})

test('a reserve larger than the limit still returns no more than the limit', async () => {
  assert.deepEqual(await gadgets(['oldest', 'middle', 'newest'], latestFirst, 2, 5), ['newest exact fact', 'middle exact fact'])
})

// ——— which ranking ———

const byId = (ascending: boolean): Ranking => (candidates) => candidates.toSorted((a, b) => (ascending ? a.node.id - b.node.id : b.node.id - a.node.id)).map((candidate, i) => ({ candidate, score: -i }))
const chosen = (ranking?: Ranking, rankings?: Record<string, Ranking>) => graphMemory('e', sqliteGraph(), undefined, { ranking, rankings })
const twoOf = async (engine: GraphMemory, thing: string) => [await refOf(engine, `${thing} alpha note`), await refOf(engine, `${thing} beta note`)]

test('an engine\'s own ranking is used for every ordinary call', async () => {
  const engine = chosen(byId(true)), [first, second] = await twoOf(engine, 'gadget')
  assert.deepEqual(refs(await engine.recall(ask('gadget', { limit: 10 }))), [first, second])
})

test('a ranking that a query names takes the place of the engine\'s own for that call alone', async () => {
  const engine = chosen(byId(true), { descending: byId(false) }), [first, second] = await twoOf(engine, 'widget')
  const own = await engine.recall(ask('widget', { limit: 10 })), named = await engine.recall(ask('widget', { limit: 10, ranking: 'descending' }))
  assert.deepEqual(refs(own), [first, second])
  assert.deepEqual(refs(named), [second, first])
})

test('an unknown name throws, and the default isn\'t used in silence', async () => {
  const engine = chosen(undefined, { descending: byId(false) })
  await engine.remember(say('console alpha note'))
  await assert.rejects(engine.recall(ask('console', { ranking: 'nope' })), (error: Error) => error instanceof RangeError && error.message.includes('nope') && error.message.includes('descending'))
})

test('a name throws as well where the engine has no named rankings at all', async () => {
  const engine = chosen()
  await engine.remember(say('beacon alpha note'))
  await assert.rejects(engine.recall(ask('beacon', { ranking: 'anything' })), (error: Error) => error instanceof RangeError && error.message.includes('(none)'))
})
