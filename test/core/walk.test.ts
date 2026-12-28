// Walking an engine: what each step brings, where it ends, and what is learned on the way.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../src/core/lexical.ts'
import { kindWeighted, linkKinds, perWrite, sequenceLinking, type Lens } from '../../src/core/policies/index.ts'
import type { MemoryItem, MemoryQuery, MemoryRecall, MemoryRef } from '../../src/core/records.ts'
import type { EntryStore } from '../../src/core/store.ts'
import { walkEngine, WalkState, type EngineWalkOptions, type EngineWalkStep } from '../../src/core/walk.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { allOf, fakeWords, faultingEngine, itemOf } from './engine-fakes.ts'

const ask = (query: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, ...more })
const walk = (engine: MemoryEngine, query: MemoryQuery, options?: EngineWalkOptions) => allOf(walkEngine(engine, query, options))
const say = async (engine: MemoryEngine, content: string, taskKey = 't'): Promise<MemoryRef> => (await engine.remember({ taskKey, scope: 's', content })).reference
const both = { symmetric: true }

// ——— what a walk holds ———

const item = (engine: string, id: string, headline: string, content?: string): MemoryItem => itemOf(engine, id, { headline, content, relevance: 0.5, retrievability: 0.5 })
function held(most: number, ...steps: MemoryItem[][]): WalkState {
  const state = new WalkState(most)
  for (const items of steps) {
    state.beginStep()
    for (const one of items) state.hold(one)
  }
  return state
}

test('two engines may have an entry of the same ID', () => {
  assert.equal(held(10, [item('a', '1', 'from engine a'), item('b', '1', 'from engine b')]).items.length, 2)
})

test('an entry that comes with its content upgrades the headline that is there', () => {
  const state = held(10, [item('a', '1', 'the headline')], [item('a', '1', 'the headline', 'the full content of the entry')])
  assert.deepEqual([state.upgradedCount, state.newItems.length], [1, 0])
  assert.deepEqual(state.items.map(({ content }) => content), ['the full content of the entry'])
})

test('a longer headline doesn\'t take the place of a short content', () => {
  const state = held(10, [item('a', '1', 'a very long authored headline indeed', 'short body')], [item('a', '1', 'a very long authored headline indeed')])
  assert.equal(state.upgradedCount, 0)
  assert.deepEqual(state.items.map(({ content }) => content), ['short body'])
})

test('the bound keeps out new entries, and not the content of those that are there', () => {
  const state = held(2, [item('a', '1', 'first'), item('a', '2', 'second')], [item('a', '3', 'a third entry the cap must refuse'), item('a', '1', 'first', 'the first entry in full')])
  assert.deepEqual([state.items.length, state.newItems.length, state.upgradedCount], [2, 0, 1])
  assert.equal(state.items[0]!.content, 'the first entry in full')
})

test('entries stay in the order they came', () => {
  assert.deepEqual(held(10, [item('a', '1', 'first'), item('a', '2', 'second')], [item('a', '3', 'third')]).items.map(({ reference }) => reference.id), ['1', '2', '3'])
})

// ——— the first step ———

const graph = (): GraphMemory => graphMemory('graph', memoryGraph())

test('the first step is the recall, and says what took part in it', async () => {
  const engine = graph()
  await say(engine, 'the deploy pipeline needs approval')
  const [first] = await walk(engine, ask('pipeline'))
  assert.deepEqual([first!.number, first!.upgradedCount], [1, 0])
  assert.equal(first!.items.length, first!.newItems.length)
  assert.ok(first!.ran.includes('graph'))
})

test('an engine that can\'t open entries gives one step', async () => {
  const engine = lexicalMemory('lex', fakeWords())
  await say(engine, 'a lexical fact about deployment')
  assert.equal((await walk(engine, ask('deployment'))).length, 1)
})

test('a recall that fails still gives the first step, in which nothing took part', async () => {
  assert.deepEqual(await walk(faultingEngine('throws'), ask('anything')), [{ number: 1, items: [], newItems: [], upgradedCount: 0, ran: [] }])
})

test('a walk that was stopped throws', async () => {
  const engine = graph()
  await say(engine, 'a fact about deployment')
  await assert.rejects(allOf(walkEngine(engine, ask('deployment'), {}, { signal: AbortSignal.abort() })), { name: 'AbortError' })
})

test('a missing query throws where the walk is made, not at its first step', () => {
  assert.throws(() => walkEngine(graph(), undefined as unknown as MemoryQuery), ArgumentError)
})

// ——— the steps after it ———

/** What is asked for, then what is linked to it, and then what is linked to that. */
async function chain(): Promise<GraphMemory> {
  const engine = graph(), a = await say(engine, 'the deploy pipeline needs approval'), b = await say(engine, 'approval is granted by the release owner'), c = await say(engine, 'the release owner rotates each quarter')
  await engine.link(a, b, both)
  await engine.link(b, c, both)
  return engine
}
/** Three that are asked for, each with one that isn't. */
async function star(): Promise<GraphMemory> {
  const engine = graph()
  for (let i = 1; i <= 3; i++) await engine.link(await say(engine, `pipeline stage number ${i}`), await say(engine, `an unrelated detail about topic ${i}`), both)
  return engine
}
const one = ask('pipeline', { limit: 1 }), three = ask('pipeline', { limit: 3 })
const last = (steps: EngineWalkStep[]) => steps.at(-1)!

test('every step gives the detail that was asked for', async () => {
  const tail = ' requires two approvals before a build is promoted to production, and the second approver may never be the author of the change that is under review.'
  const engine = graph()
  await engine.link(await say(engine, `the deploy pipeline${tail}`), await say(engine, `the release owner grants sign-off and${tail}`), both)
  const steps = await walk(engine, ask('pipeline', { limit: 1, detail: 'full' })), found = steps.slice(1).flatMap(({ newItems }) => newItems)
  assert.ok(steps.length >= 2 && found.length > 0)
  assert.ok(found.every(({ content }) => content !== undefined))
})

test('a later step reaches what the recall didn\'t', async () => {
  const steps = await walk(await chain(), one)
  assert.ok(steps.length >= 2)
  assert.ok(last(steps).items.length > steps[0]!.items.length)
})

test('opening an entry gives its full content', async () => {
  const steps = await walk(await chain(), one)
  assert.ok(steps.some(({ upgradedCount }) => upgradedCount > 0))
  assert.ok(last(steps).items.some(({ content }) => content !== undefined))
})

test('it ends by itself, and never with a step that brought nothing', async () => {
  for (const { newItems, upgradedCount } of (await walk(await chain(), one)).slice(1)) assert.ok(newItems.length > 0 || upgradedCount > 0)
})

test('the default bound is twice what the recall returned', async () => {
  const steps = await walk(await chain(), one)
  assert.equal(steps[0]!.items.length, 1)
  assert.ok(steps.every(({ items }) => items.length <= 2))
  assert.equal(last(steps).items.length, 2)
})

test('`maxItems` takes its place', async () => {
  assert.equal(last(await walk(await star(), three)).items.length, 6)
  const bounded = await walk(await star(), three, { maxItems: 4 })
  assert.ok(bounded.every(({ items }) => items.length <= 4))
  assert.equal(last(bounded).items.length, 4)
})

test('`seedsPerStep` says how many are opened', async () => {
  const single = await walk(await star(), three, { seedsPerStep: 1 }), all = await walk(await star(), three, { seedsPerStep: 3 })
  assert.deepEqual([single[0]!.newItems.length, single[1]!.newItems.length], [3, 1])
  assert.deepEqual([all[0]!.newItems.length, all[1]!.newItems.length], [3, 3])
})

test('a selector that always names something still comes to an end', async () => {
  const steps: EngineWalkStep[] = []
  for await (const step of walkEngine(await star(), three, { seedSelector: ({ items }) => items })) if (steps.push(step) > 20) break
  assert.ok(steps.length >= 1 && steps.length <= 20)
})

test('a selector takes the place of the default, its number as well', async () => {
  assert.equal((await walk(await star(), three, { seedsPerStep: 1, seedSelector: ({ newItems }) => newItems }))[1]!.newItems.length, 3)
})

test('a selector can\'t open an entry of another task', async () => {
  const engine = await star(), foreign = await say(engine, 'a secret of another task', 'other')
  const steps = await walk(engine, three, { seedSelector: ({ number }) => (number === 1 ? [item(foreign.engine, foreign.id, 'a secret of another task')] : []) })
  assert.ok(!steps.flatMap(({ items }) => items).some(({ reference }) => reference.id === foreign.id))
})

test('choosing nothing ends the walk after that step', async () => {
  const consulted: number[] = []
  assert.equal((await walk(await star(), three, { seedSelector: ({ number }) => { consulted.push(number); return [] } })).length, 1)
  assert.deepEqual(consulted, [1])
})

test('the way to an entry is counted from where the walk began', async () => {
  const steps = await walk(await chain(), one, { maxItems: 10 }), [first] = steps[0]!.items, reaches = last(steps).items.map(({ reach }) => reach && [reach.steps, reach.origin.id])
  assert.deepEqual(reaches, [undefined, [1, first!.reference.id], [2, first!.reference.id]])
})

// ——— a later step that fails ———

const expanding = (error: Error): MemoryEngine => ({
  name: 'expands', supported: ['associative'], remember: async () => { throw new UnsupportedError() }, recall: async () => ({ items: [item('expands', '1', 'a fact')], ran: ['graph'] }), expand: async () => { throw error },
})

test('a store that fails while entries are opened ends the walk with the last whole step', async () => {
  const steps = await walk(expanding(new Error('the store is down')), ask('anything'))
  assert.deepEqual(steps.map(({ items }) => items.length), [1])
})

for (const Mistake of [ArgumentError, ArgumentRangeError]) {
  test(`a mistake of the caller comes through at any step: ${Mistake.name}`, async () => {
    await assert.rejects(walk(expanding(new Mistake('a bad reference')), ask('anything')), Mistake)
  })
}

// ——— one kind of link among others ———

async function twoKinds(): Promise<GraphMemory> {
  const engine = graphMemory('kinds', memoryGraph(), { hops: 1, defaultLimit: 30 }, { linking: [] }), hub = await say(engine, 'the pipeline hub')
  for (let i = 0; i < 20; i++) await engine.link(hub, await say(engine, `many ${i}`), { kind: 'many-of', weight: 2 })
  for (let i = 0; i < 3; i++) await engine.link(hub, await say(engine, `few ${i}`), { kind: 'few-of' })
  return engine
}
const kindsIn = (steps: EngineWalkStep[]) => Object.fromEntries([...Map.groupBy(last(steps).items.filter(({ reach }) => reach), ({ reach }) => reach!.kind)].map(([kind, items]) => [kind, items.length]))
const wandering = { maxItems: 7, lens: 'wander' }

test('the heaviest links fill a walk', async () => {
  assert.deepEqual(kindsIn(await walk(await twoKinds(), one, wandering)), { 'many-of': 6 })
})

test('an engine around another can keep one kind from filling it', async () => {
  const engine = await twoKinds(), left = new Map([['many-of', 3], ['few-of', 3]]), seen = new Set<string>()
  const within = ({ items, ...recall }: MemoryRecall): MemoryRecall => ({
    ...recall, items: items.filter(({ reference, reach }) => {
      const room = reach ? left.get(reach.kind) : undefined
      if (seen.has(reference.id)) return true
      if (room === 0) return false
      if (room !== undefined) left.set(reach!.kind, room - 1)
      return seen.add(reference.id)
    }),
  })
  const capped: MemoryEngine = { name: engine.name, supported: engine.supported, remember: (write) => engine.remember(write), recall: async (query) => within(await engine.recall(query)), expand: async (expansion) => within(await engine.expand(expansion)) }
  const steps = await walk(capped, one, wandering)
  assert.deepEqual(kindsIn(steps), { 'many-of': 3, 'few-of': 3 })
  assert.equal(last(steps).items[0]!.reach, undefined)
})

// ——— what is learned from the way ———

const strengthen: Lens = { recallHops: 0, learning: { expand: true, walked: true } }

async function pair(lens: Lens = strengthen, linking: ReturnType<typeof sequenceLinking>[] = []) {
  const store = memoryGraph(), engine = graphMemory('walked', store, { hops: 1 }, { aging: [perWrite()], linking, lenses: { strengthen: lens } }), a = await say(engine, 'alpha'), b = await say(engine, 'beta')
  return { store, engine, a, b }
}
const weightOf = async (store: Pick<EntryStore, 'neighbours'>, from: MemoryRef, to: MemoryRef) => (await store.neighbours('walked', 't', { ids: [Number(from.id)], limitPerKind: 10 })).find(({ node }) => String(node.id) === to.id)!.weight
const reached = async (engine: GraphMemory, a: MemoryRef, b: MemoryRef, lens?: string) => (await engine.expand({ reference: a, chosen: false, lens })).items.find(({ reference }) => reference.id === b.id)!.reach

test('opening an entry doesn\'t strengthen the link it was come by, unless the lens says so', async () => {
  const { store, engine, a, b } = await pair()
  await engine.link(a, b, { kind: 'reminds-of' })
  const via = await reached(engine, a, b)
  await engine.expand({ reference: b, via })
  assert.equal(await weightOf(store, a, b), 1)
  await engine.expand({ reference: b, via, lens: 'strengthen' })
  assert.equal(await weightOf(store, a, b), 2)
})

test('a link that keeps nothing stays one when it is strengthened', async () => {
  const { store, engine, a, b } = await pair({ traversal: kindWeighted(), learning: { expand: true, walked: true } }, [sequenceLinking()]), via = await reached(engine, a, b, 'strengthen')
  await engine.expand({ reference: b, via, lens: 'strengthen' })
  assert.equal(via!.kind, linkKinds.precedes)
  assert.equal(await weightOf(store, a, b), 2)
  assert.equal(store.get('walked', Number(a.id))!.degree, 0)
})

test('what the walk opens by itself strengthens nothing, and what somebody chose does', async () => {
  const { store, engine, a, b } = await pair()
  await engine.link(a, b, { kind: 'reminds-of' })
  await walk(engine, ask('alpha'), { lens: 'strengthen', maxItems: 10 })
  assert.equal(await weightOf(store, a, b), 1)
  await walk(engine, ask('alpha'), { lens: 'strengthen', maxItems: 10, seedSelector: ({ newItems }) => newItems })
  assert.equal(await weightOf(store, a, b), 2)
})
