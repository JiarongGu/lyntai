import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as memory from '../../src/index.ts'
import { say } from './engine-fakes.ts'
import { nodeOf } from './policies/helpers.ts'

test('a graph rejects a request for history at an instant even before it holds anything', async () => {
  const engine = memory.graphMemory('g', memory.memoryGraph())
  const validity = { isHistory: true, at: new Date() } as unknown as Date
  await assert.rejects(engine.recall({ taskKey: 't', validity }), memory.ArgumentError)
  await assert.rejects(engine.expand({ reference: { engine: 'g', id: '1' }, validity }), memory.ArgumentError)
})

test('the package exports no automatic approver', () => {
  type Approvers = { [K in keyof typeof memory]: typeof memory[K] extends memory.Approver ? K : never }[keyof typeof memory]
  const none: Record<Approvers, never> = {}
  assert.deepEqual(Object.keys(none), [])
})

test('ranks on a candidate are empty by default, copy with the candidate and compare by value', () => {
  const plain = memory.rankingCandidate(nodeOf(1), 0.5, 0)
  assert.deepEqual([plain.node.id, plain.retrievability, plain.hop, plain.ranks], [1, 0.5, 0, []])
  const ranked = { ...plain, ranks: [{ source: 'lexical', rank: 2 }] }
  assert.equal(memory.rankIn(ranked.ranks, 'lexical'), 2)
  assert.deepEqual(ranked, memory.rankingCandidate(nodeOf(1), 0.5, 0, [{ source: 'lexical', rank: 2 }]))
  assert.deepEqual(plain.ranks, [])
  for (const ranks of [null, undefined, []]) {
    assert.deepEqual(memory.rankingCandidate(plain.node, 0.5, 0, ranks), plain)
    assert.equal(memory.rankIn(ranks, 'lexical'), undefined)
    const rank = memory.rankFusion(), context = { limit: 1, engine: 'g' }
    assert.equal(rank([{ ...plain, ranks: ranks! }], context)[0]!.score, rank([plain], context)[0]!.score)
  }
})

test('signal updates preserve their input and keep the last value for a repeated key', () => {
  const empty = memory.signalsFromJson(null)
  assert.deepEqual([Object.keys(empty).length, empty.salience ?? 0, empty.absent ?? 1.5], [0, 0, 1.5])
  const first = { ...empty, x: 1 }, next = { ...first, x: 2, y: 3 }
  assert.deepEqual(empty, {})
  assert.deepEqual(first, { x: 1 })
  assert.deepEqual(memory.signalsFromJson('{"x":1,"x":2,"y":3}'), next)
  assert.deepEqual(Object.entries(next), [['x', 2], ['y', 3]])
  assert.deepEqual(memory.signalsFromJson(memory.signalsToJson(next)), next)
})

test('a decay state without signals has neutral retention and can carry a salience value', () => {
  const plain = memory.decayState(10, 0, 20), marked = memory.decayState(10, 0, 20, { signals: { salience: 4 } })
  assert.deepEqual([plain.difficulty, plain.strength, plain.strengthAge], [5, 0, 0])
  assert.deepEqual(plain.signals, {})
  assert.equal(memory.salienceOf(marked.signals), 4)
  assert.equal(memory.salienceOf(plain.signals), 1)
})

test('a null metadata field leaves the other values readable in SQLite', async () => {
  const stores = memory.sqliteStores(':memory:')
  try {
    const engine = memory.graphMemory('meta', stores.graph)
    const { reference } = await engine.remember(say('an entry with a null value', { metadata: { thread: null!, kept: 'yes' } }))
    const { items } = await engine.expand({ reference, hops: 0 })
    assert.equal(items[0]!.metadata!.kept, 'yes')
  } finally { stores.close() }
})
