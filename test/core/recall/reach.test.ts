// What a read reaches over links, what it says of the way there, and which links it follows.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import type { MemoryEngine } from '../../../src/core/engine.ts'
import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { kindWeighted, sequenceLinking, type Traversal } from '../../../src/core/policies/index.ts'
import { emptyRecall, type Expansion, type MemoryItem, type MemoryRef, type Reach } from '../../../src/core/records.ts'
import { walkEngine } from '../../../src/core/walk.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { allOf } from '../engine-fakes.ts'
import { ask, byWrites, headlines, idOf, neighboursOf, only, oracle, refOf, refs, say, withoutSequence } from './helpers.ts'

const engineOf = (hops = 2, parts?: GraphParts): GraphMemory => graphMemory('reach', memoryGraph(), { hops }, { ...byWrites, ...parts })
const found = (items: readonly MemoryItem[], { id }: MemoryRef): MemoryItem => only(items.filter((item) => item.reference.id === id))
const knows = (items: readonly MemoryItem[], { id }: MemoryRef): boolean => items.some((item) => item.reference.id === id)
const by = (steps: number, origin: MemoryRef, from: MemoryRef, kind: string, weight: number): Reach => ({ steps, origin, from, kind, weight })

/** alpha reminds of beta, which leads to gamma. */
async function chain(engine: GraphMemory): Promise<[MemoryRef, MemoryRef, MemoryRef]> {
  const [a, b, c] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta'), await refOf(engine, 'gamma')]
  await engine.link(a, b, { kind: 'reminds-of', weight: 2 })
  await engine.link(b, c, { kind: 'leads-to', weight: 3 })
  return [a, b, c]
}

// ——— the way there ———

test('what matched has no way to it', async () => {
  const engine = engineOf(), [a] = await chain(engine)
  assert.equal(found((await engine.recall(ask('alpha'))).items, a).reach, undefined)
})

test('what a recall reached says over how many links, and over which last', async () => {
  const engine = engineOf(), [a, b, c] = await chain(engine), { items } = await engine.recall(ask('alpha'))
  assert.deepEqual(found(items, c).reach, by(2, a, b, 'leads-to', 3))
  assert.deepEqual(found(items, b).reach, by(1, a, a, 'reminds-of', 2))
})

test('what an expansion reached says from which entry', async () => {
  const engine = engineOf(), [a, b, c] = await chain(engine), { items } = await engine.expand({ reference: a, hops: 2 })
  assert.equal(found(items, a).reach, undefined)
  assert.deepEqual(found(items, b).reach, by(1, a, a, 'reminds-of', 2))
  assert.deepEqual(found(items, c).reach, by(2, a, b, 'leads-to', 3))
})

test('a walk counts from the hit, over all it opened', async () => {
  const engine = engineOf(1), [a, b, c] = await chain(engine), d = await refOf(engine, 'delta')
  await engine.link(c, d, { kind: 'leads-to' })
  const { items } = (await allOf(walkEngine(engine, ask('alpha'), { hops: 1, maxItems: 10 }))).at(-1)!
  assert.equal(found(items, a).reach, undefined)
  assert.deepEqual(found(items, b).reach, by(1, a, a, 'reminds-of', 2))
  assert.deepEqual(found(items, c).reach, by(2, a, b, 'leads-to', 3))
  assert.deepEqual(found(items, d).reach, by(3, a, c, 'leads-to', 1))
})

test('of two ways the shorter one counts', async () => {
  const engine = engineOf(), [a, , c] = await chain(engine)
  await engine.link(a, c, { kind: 'leads-to' })
  await engine.link(c, a, { kind: 'leads-to' })
  const expanded = (await engine.expand({ reference: a, hops: 2 })).items, recalled = (await engine.recall(ask('alpha'))).items
  assert.deepEqual(found(expanded, c).reach, by(1, a, a, 'leads-to', 1))
  assert.deepEqual(found(recalled, c).reach, by(1, a, a, 'leads-to', 1))
  assert.equal(found(recalled, a).reach, undefined)
})

test('a link without a kind reads as the empty one', async () => {
  const engine = engineOf(1), a = await refOf(engine, 'alpha'), b = await refOf(engine, 'beta')
  await engine.link(a, b)
  assert.equal(found((await engine.expand({ reference: a })).items, b).reach!.kind, '')
})

test('an entry that a walk opens keeps the way it was come by', async () => {
  const engine = engineOf(1), [a, b] = await chain(engine), held = found((await allOf(walkEngine(engine, ask('alpha'), { hops: 1, maxItems: 10 }))).at(-1)!.items, b)
  assert.notEqual(held.content, undefined)
  assert.deepEqual(held.reach, by(1, a, a, 'reminds-of', 2))
})

// ——— links between what was recalled together ———

test('a recall in one scope returns an entry of another that is one link from a match', async () => {
  const engine = graphMemory('g', memoryGraph())
  await engine.remember({ taskKey: 't', scope: 'a', content: 'the ferry timetable for the harbour' })
  const { reference: other } = await engine.remember({ taskKey: 't', scope: 'b', content: 'the ferry ticket office' }), here = ask('ferry', { scope: 'a' })
  assert.ok(!knows((await engine.recall(here)).items, other))
  assert.equal((await engine.recall({ taskKey: 't', query: 'ferry' })).items.length, 2)
  assert.equal(found((await engine.recall(here)).items, other).reach?.kind, 'recalled-with')
})

test('an authoritative entry is linked with what was recalled beside it, and an expansion follows that', async () => {
  const store = memoryGraph(), engine = graphMemory('g', store), exact = await refOf(engine, 'the ferry leaves at nine', { grade: 'authoritative' }), plain = await refOf(engine, 'the ferry is painted blue')
  assert.ok(!knows((await engine.expand({ reference: exact })).items, plain))
  const { items } = await engine.recall(ask('ferry'))
  assert.ok(knows(items, exact) && knows(items, plain))
  assert.ok((await neighboursOf(store, exact)).some(({ kind, node }) => kind === 'recalled-with' && node.id === idOf(plain)))
  assert.equal(found((await engine.expand({ reference: exact })).items, plain).reach?.kind, 'recalled-with')
})

test('under a judge only what it says answers is linked, and an authoritative entry that has its place anyway isn\'t', async () => {
  const store = memoryGraph(), judge = oracle(), engine = graphMemory('g', store, undefined, { verify: judge.verify })
  const exact = await refOf(engine, 'the ferry leaves at nine', { grade: 'authoritative' }), blue = await refOf(engine, 'the ferry is painted blue'), quay = await refOf(engine, 'the ferry docks at the north quay')
  judge.teach('ferry', [blue, quay])
  assert.equal((await engine.recall(ask('ferry'))).items.length, 3)
  assert.ok((await neighboursOf(store, blue)).some(({ kind, node }) => kind === 'recalled-with' && node.id === idOf(quay)))
  assert.ok(!(await neighboursOf(store, exact)).some(({ kind }) => kind === 'recalled-with'))
})

// ——— which links are followed ———

async function fan(traversal: Traversal) {
  const engine = engineOf(2, { traversal, linking: withoutSequence() }), [a, b, c] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta'), await refOf(engine, 'gamma')]
  await engine.link(a, b, { kind: 'k' })
  await engine.link(a, c, { kind: 'j' })
  return { engine, a, b, c }
}

test('a kind with weight zero is never followed', async () => {
  const { engine, a, c } = await fan(kindWeighted({ k: 0 }))
  assert.deepEqual(refs(await engine.expand({ reference: a })), [a, c])
})

test('weights put neighbors of different kinds in another order', async () => {
  const { engine, a, b, c } = await fan(kindWeighted({ k: 1, j: 5 }))
  assert.deepEqual(refs(await engine.expand({ reference: a })), [a, c, b])
})

test('a recall follows links by the same weights', async () => {
  const { engine } = await fan(kindWeighted({ k: 0 }))
  assert.deepEqual(headlines(await engine.recall(ask('alpha'))), ['alpha', 'gamma'])
})

test('a common kind doesn\'t crowd another out where kinds are weighed', async () => {
  const engine = graphMemory('walk', memoryGraph(), { hops: 1, defaultLimit: 10 } satisfies GraphOptions, { ...byWrites, linking: [sequenceLinking()] }), hub = await refOf(engine, 'the hub'), next = await refOf(engine, 'written right after')
  for (let i = 0; i < 12; i++) await engine.link(hub, (await engine.remember({ taskKey: 't', scope: 'other', content: `heavy ${i}` })).reference, { kind: 'k', weight: 5 })
  assert.equal(found((await engine.expand({ reference: hub, lens: 'wander', chosen: false })).items, next).reach!.kind, 'precedes')
})

for (const lens of [undefined, 'wander']) {
  test(`naming kinds follows these alone, whatever ${lens ?? 'the engine'} makes of them`, async () => {
    const engine = engineOf(), letter = await refOf(engine, 'posted a letter'), walk = await refOf(engine, 'a walk'), waiting = await refOf(engine, 'waiting for a reply', { links: [{ to: letter, kind: 'left-open-by' }] })
    await engine.link(waiting, letter, { kind: 'same-week', weight: 50 })
    await engine.link(waiting, walk, { kind: 'same-week' })
    const reached = async (includedKinds?: string[]) => (await engine.expand({ reference: waiting, lens, includedKinds, chosen: false })).items.slice(1).map((item) => [item.reference, item.reach!.kind])
    assert.deepEqual(await reached(['left-open-by']), [[letter, 'left-open-by']])
    assert.deepEqual(await reached(['same-week']), [[letter, 'same-week'], [walk, 'same-week']])
    assert.deepEqual(await reached([]), [])
    assert.equal((await reached()).length, 2)
  })
}

// ——— what an expansion is asked ———

test('an expansion refuses the entry of another task', async () => {
  const engine = engineOf(), { reference: theirs } = await engine.remember({ taskKey: 'theirs', scope: 's', content: 'belongs to another task' })
  assert.deepEqual(await engine.expand({ reference: theirs, taskKey: 'mine' }), emptyRecall())
  assert.deepEqual(refs(await engine.expand({ reference: theirs, taskKey: 'theirs' })), [theirs])
  assert.deepEqual(refs(await engine.expand({ reference: theirs })), [theirs])
})

test('a composite passes all that was asked on to the owner', async () => {
  const seen: Expansion[] = [], recording: MemoryEngine = { name: 'rec', supported: ['associative'], remember: async () => { throw new Error('not here') }, recall: async () => emptyRecall(), expand: async (expansion) => { seen.push(expansion); return emptyRecall() } }
  const asked: Expansion = { reference: { engine: 'rec', id: '7' }, hops: 2, charBudget: 99, detail: 'matching', validity: 'history', taskKey: 't', lens: 'wander', includedKinds: ['left-open-by'], chosen: false }
  await compositeMemory('blend', [recording]).expand(asked)
  assert.deepEqual(seen, [asked])
})

test('a long neighbor that doesn\'t fit doesn\'t hide a short one behind it', async () => {
  const engine = graphMemory('g', memoryGraph()), named = await refOf(engine, 'the ferry'), long = (await engine.remember(say('x'.repeat(400)))).reference, short = await refOf(engine, 'pier north')
  await engine.link(named, long, { weight: 5, symmetric: true })
  await engine.link(named, short, { weight: 1, symmetric: true })
  const { items } = await engine.expand({ reference: named, charBudget: 'the ferry'.length + 20 })
  assert.ok(knows(items, short))
  assert.ok(!knows(items, long))
})
