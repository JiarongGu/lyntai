// A graph engine: what a recall gives and leaves out, how entries fade and are refreshed, what an expansion reaches and what prune deletes.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { UnsupportedError } from '../../src/core/errors.ts'
import { coreOf, graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../src/core/graph/engine.ts'
import { expand, findUpdates, recall } from '../../src/core/graph/reading.ts'
import { run, runNow, wait } from '../../src/core/graph/steps.ts'
import { contentSize, dsr, multiplicative, perWrite, similarityLinking, subjectLinking, type Forgetting, type Salience } from '../../src/core/policies/index.ts'
import type { MemoryRef, MemoryWrite } from '../../src/core/records.ts'
import type { GraphNode, GraphStore } from '../../src/core/store.ts'
import { memoryGraph } from '../../src/stores/memory.ts'

const day = 86_400_000
const parts: GraphParts = { aging: [perWrite()] }
const engineOf = (options?: GraphOptions): GraphMemory => graphMemory('project/graph', memoryGraph(), options, parts)
const say = (content: string, more: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 't', scope: 's', content, ...more })
const ask = (query: string, more: object = {}) => ({ taskKey: 't', scope: 's', query, ...more })
const refOf = async (engine: GraphMemory, content: string, more?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(say(content, more))).reference
async function crowd(engine: GraphMemory, writes: number): Promise<void> {
  for (let i = 0; i < writes; i++) await engine.remember({ taskKey: 't', scope: 'filler', content: `unrelated filler number ${i}` })
}
const near = (actual: number, expected: number, digits = 9) => assert.ok(Math.abs(actual - expected) < 0.5 * 10 ** -digits, `${actual} is not ${expected}`)
const has = (items: { headline: string }[], text: string): boolean => items.some((item) => item.headline.includes(text))

/** A store that does no more than every store has to. */
function plain(inner: GraphStore, over: Partial<GraphStore> = {}): GraphStore {
  const { upsert, seed, neighbours, get, preceding, removeEdges, touch, linkMany, writeBack, prune, delete: remove, forget, recordReviews, reviews, recordSubjects, nodesBySubject, knownSubjects } = inner
  return { upsert, seed, neighbours, get, preceding, removeEdges, touch, linkMany, writeBack, prune, delete: remove, forget, recordReviews, reviews, recordSubjects, nodesBySubject, knownSubjects, ...over }
}

// ——— what a recall gives ———

test('recall returns headlines and withholds content until expansion', async () => {
  const engine = engineOf({ headlineChars: 40 }), reference = await refOf(engine, 'The build gate runs seven checks and stops at the first failure.')
  const recalled = await engine.recall(ask('build'))
  assert.equal(recalled.items.length, 1)
  assert.equal(recalled.items[0]!.content, undefined)
  assert.ok(recalled.items[0]!.headline.length <= 41)
  assert.deepEqual(recalled.ran, ['graph'])
  assert.ok((await engine.expand({ reference })).items[0]!.content!.includes('seven checks'))
})

test('full detail returns the whole entry from a recall, and the default still withholds it', async () => {
  const content = 'The build gate runs seven checks and stops at the first failure.', engine = engineOf({ headlineChars: 40 })
  await engine.remember(say(content))
  const full = await engine.recall(ask('build', { detail: 'full' }))
  assert.deepEqual(full.items.map((item) => item.content), [content])
  assert.ok(full.items[0]!.headline.length <= 41)
  assert.deepEqual((await engine.recall(ask('build'))).items.map((item) => item.content), [undefined])
})

test('full detail is priced by the character budget, so the same budget admits fewer items', async () => {
  const engine = engineOf({ headlineChars: 40 })
  for (let i = 0; i < 6; i++) await engine.remember(say(`Entry ${i}: the build gate runs seven checks and stops at the very first failure it finds.`))
  const headlines = await engine.recall(ask('build', { charBudget: 200 })), full = await engine.recall(ask('build', { charBudget: 200, detail: 'full' }))
  assert.ok(full.items.length < headlines.items.length)
  assert.ok(full.items.length > 0)
})

test('a derived headline is cut at a word, not at a sentence', async () => {
  const engine = engineOf({ headlineChars: 24 })
  await engine.remember(say('The build gate is dev.mjs verify and it runs seven checks'))
  const { headline } = (await engine.recall(ask('build'))).items[0]!
  assert.ok(headline.endsWith('…'))
  assert.ok(!headline.includes('dev.…'))
})

test('a derived headline in a script without spaces is cut near the budget, not at an early space', async () => {
  const content = `2026-09-26 ${'记'.repeat(28)}𠀀${'录'.repeat(200)}`, engine = engineOf({ headlineChars: 40 })
  await engine.remember(say(content))
  assert.equal((await engine.recall(ask('2026'))).items[0]!.headline, `${content.slice(0, 39)}…`)
})

test('an authored headline is used as given', async () => {
  const engine = engineOf()
  await engine.remember(say('a long body of explanatory text', { headline: 'short form' }))
  assert.equal((await engine.recall(ask('explanatory'))).items[0]!.headline, 'short form')
})

test('authoritative material is never shortened', async () => {
  const engine = engineOf({ headlineChars: 10 }), exact = 'The build gate is node devtools/dev.mjs verify'
  await engine.remember(say(exact, { grade: 'authoritative' }))
  const [item] = (await engine.recall(ask('gate'))).items
  assert.equal(item!.headline, exact)
  assert.equal(item!.content, exact)
  near(item!.retrievability, 1)
})

test('a recall honours the character budget without dropping an exact fact', async () => {
  const engine = engineOf()
  await engine.remember(say('the deployment gate is the verify command', { grade: 'authoritative' }))
  for (let i = 0; i < 6; i++) await engine.remember(say(`deployment note number ${i} with a reasonable amount of surrounding text`))
  const unbounded = await engine.recall(ask('deployment')), bounded = await engine.recall(ask('deployment', { charBudget: 60 }))
  assert.ok(bounded.items.length < unbounded.items.length)
  assert.ok(bounded.items.some((item) => item.grade === 'authoritative'))
})

test('a character budget too small for anything still returns one item', async () => {
  const engine = engineOf()
  await engine.remember(say('a deployment note of some length'))
  assert.ok((await engine.recall(ask('deployment', { charBudget: 1 }))).items.length > 0)
})

test('it stores both grades', () => assert.deepEqual(engineOf().supported, ['associative', 'authoritative']))

// ——— fading and use ———

test('a recall reinforces what it returned', async () => {
  async function finalRetrievability(isRecalledInBetween: boolean): Promise<number> {
    const engine = engineOf()
    await engine.remember(say('reinforced fact'))
    await crowd(engine, 30)
    if (isRecalledInBetween) assert.ok((await engine.recall(ask('reinforced'))).items.length > 0)
    await crowd(engine, 30)
    const { items } = await engine.recall(ask('reinforced'))
    assert.equal(items.length, 1)
    return items[0]!.retrievability
  }
  assert.ok(await finalRetrievability(true) > await finalRetrievability(false))
})

test('reading does not age anything', async () => {
  const engine = engineOf()
  await engine.remember(say('a stable fact'))
  for (let i = 0; i < 50; i++) await engine.recall(ask('stable'))
  const { items } = await engine.recall(ask('stable'))
  assert.equal(items.length, 1)
  near(items[0]!.retrievability, 1, 6)
})

test('a memory nobody writes to keeps everything', async () => {
  const store = memoryGraph(), [quiet, busy] = ['quiet/graph', 'busy/graph'].map((name) => graphMemory(name, store, undefined, parts)) as [GraphMemory, GraphMemory]
  await quiet.remember(say('an undisturbed fact'))
  await busy.remember(say('an undisturbed fact'))
  await crowd(busy, 500)
  const still = (await quiet.recall(ask('undisturbed'))).items, moved = (await busy.recall(ask('undisturbed'))).items
  assert.equal(still.length, 1)
  near(still[0]!.retrievability, 1, 6)
  assert.equal(moved.length, 1)
  assert.ok(moved[0]!.retrievability < 0.5)
})

test('a faint memory alone still surfaces', async () => {
  const engine = engineOf()
  await engine.remember(say('one-off noise'))
  await crowd(engine, 2000)
  const { items } = await engine.recall(ask('noise'))
  assert.equal(items.length, 1)
  assert.ok(items[0]!.retrievability < 0.1)
})

test('a faint memory is buried once something stronger exists', async () => {
  const engine = graphMemory('project/graph', memoryGraph(), undefined, { ...parts, ranking: multiplicative({ relativeFloor: 0.5 }) })
  await engine.remember(say('an old note about widgets'))
  await crowd(engine, 200)
  await engine.remember(say('a fresh note about widgets'))
  const { items } = await engine.recall(ask('widgets'))
  assert.ok(has(items, 'fresh'))
  assert.ok(!has(items, 'old note'))
})

test('a buried memory is still reachable by reference', async () => {
  const engine = engineOf(), reference = await refOf(engine, 'an old note about widgets')
  await crowd(engine, 200)
  await engine.remember(say('a fresh note about widgets'))
  assert.ok((await engine.expand({ reference })).items[0]!.content!.includes('an old note about widgets'))
})

test('an authoritative memory is not crowded out', async () => {
  const engine = engineOf()
  await engine.remember(say('an exact fact', { grade: 'authoritative' }))
  await crowd(engine, 5000)
  assert.equal((await engine.recall(ask('exact'))).items.length, 1)
})

test('a connected memory outranks an isolated one', async () => {
  const engine = engineOf(), hub = await refOf(engine, 'hub fact about widgets')
  for (let i = 0; i < 8; i++) await engine.link(hub, await refOf(engine, `widget detail ${i}`), { weight: 3, symmetric: true })
  await engine.remember(say('isolated fact about widgets'))
  await crowd(engine, 120)
  const { items } = await engine.recall(ask('widgets')), of = (text: string) => items.find((item) => item.headline.includes(text))!.retrievability
  assert.ok(of('hub fact') > of('isolated') * 1.2)
})

const approval = 'the deploy pipeline requires manual approval'
/** An aged entry before and after it was recalled. */
async function recalledOnce(options?: GraphOptions): Promise<{ before: GraphNode; after: GraphNode }> {
  const store = memoryGraph(), engine = graphMemory('e', store, options, { ...parts, forgetting: dsr({ reinforceGain: 2 }) }), id = Number((await refOf(engine, approval)).id)
  await crowd(engine, 10)
  const before = store.get('e', id)!
  assert.ok(before.ages.ordinal > 0)
  assert.ok((await engine.recall(ask('deploy pipeline'))).items.length > 0)
  return { before, after: store.get('e', id)! }
}

test('a recall both resets the age and grows the stability', async () => {
  const { before, after } = await recalledOnce()
  near(after.ages.ordinal, 0)
  assert.ok(after.stability > before.stability)
})

test('the age can be reset while the stability is left alone', async () => {
  const { before, after } = await recalledOnce({ reinforcement: { ageReset: true, stabilityGrowth: false } })
  near(after.ages.ordinal, 0)
  near(after.stability, before.stability)
})

test('with neither effect a recall leaves the entry exactly as it found it', async () => {
  const { before, after } = await recalledOnce({ reinforcement: { ageReset: false, stabilityGrowth: false } })
  near(after.ages.ordinal, before.ages.ordinal)
  near(after.stability, before.stability)
})

// ——— writing back ———

const unordered: GraphParts = { ...parts, linking: [similarityLinking(), subjectLinking()] }

test('a recall writes what it found together as one call, not one per pair', async () => {
  const inner = memoryGraph(), batches: number[] = []
  const store = plain(inner, {
    linkMany: (engine, edges) => { batches.push(edges.length); return inner.linkMany(engine, edges) },
    writeBack: (engine, work) => { if (work.edges.length > 0) batches.push(work.edges.length); return inner.writeBack(engine, work) },
  })
  const engine = graphMemory('project/graph', store, undefined, unordered)
  for (let i = 0; i < 6; i++) await engine.remember(say(`the deploy gate runs check number ${i}`))
  assert.ok((await engine.recall(ask('deploy gate check'))).items.length >= 5)
  assert.deepEqual(batches, [10])
})

test('all that a recall writes back reaches the store as one call', async () => {
  const inner = memoryGraph(), calls: string[] = []
  const direct = <K extends 'touch' | 'linkMany' | 'recordReviews'>(name: K): Partial<GraphStore> => ({ [name]: () => void calls.push(name) })
  const store = plain(inner, {
    ...direct('touch'), ...direct('linkMany'), ...direct('recordReviews'),
    writeBack: (engine, work) => { calls.push(`writeBack ${(['touches', 'edges', 'reviews'] as const).filter((part) => work[part].length > 0).join(' ')}`); return inner.writeBack(engine, work) },
  })
  const engine = graphMemory('project/graph', store, undefined, unordered)
  for (let i = 0; i < 6; i++) await engine.remember(say(`the deploy gate runs check number ${i}`))
  assert.ok((await engine.recall(ask('deploy gate check'))).items.length >= 2)
  assert.deepEqual(calls, ['writeBack touches edges reviews'])
})

test('a store that fails to learn still returns the hits', async () => {
  const told: string[] = [], store = plain(memoryGraph(), { touch() { throw new Error('touch failed') }, writeBack() { throw new Error('touch failed') } })
  const engine = graphMemory('project/graph', store, undefined, { ...parts, log: ({ message }) => void told.push(message) })
  await engine.remember(say('still recalled'))
  assert.equal((await engine.recall(ask('still'))).items.length, 1)
  assert.equal(told.length, 1)
})

// ——— opening ———

/** A hub linked to an old entry and to the one that says the same of today. */
async function superseded(engine: GraphMemory): Promise<MemoryRef> {
  const stale = await refOf(engine, 'the deploy target is the alpha host')
  await crowd(engine, 200)
  const hub = await refOf(engine, 'deploy notes for the service'), current = await refOf(engine, 'the deploy target is the beta host')
  await engine.link(hub, stale, { weight: 1 })
  await engine.link(hub, current, { weight: 0.5 })
  return hub
}

test('an expansion walks to a buried neighbour by default, so forgetting has no vote in it', async () => {
  const engine = engineOf(), walked = (await engine.expand({ reference: await superseded(engine) })).items.slice(1)
  assert.ok(has(walked, 'alpha'))
  assert.ok(has(walked, 'beta'))
})

test('a retention floor stops an expansion from bringing back what a recall buried', async () => {
  const engine = engineOf({ expansionRetrievabilityFloor: 0.8 }), walked = (await engine.expand({ reference: await superseded(engine) })).items.slice(1)
  assert.ok(!has(walked, 'alpha'))
  assert.ok(has(walked, 'beta'))
})

test('a floor never hides the entry that was named, however buried it is', async () => {
  const engine = engineOf({ expansionRetrievabilityFloor: 0.99 }), reference = await refOf(engine, 'an old note about widgets')
  await crowd(engine, 300)
  assert.ok((await engine.expand({ reference })).items[0]!.content!.includes('an old note about widgets'))
})

test('an expansion returns the neighbours of what it opened', async () => {
  const engine = engineOf(), a = await refOf(engine, 'alpha fact')
  await engine.link(a, await refOf(engine, 'beta fact'), { symmetric: true })
  const { items } = await engine.expand({ reference: a })
  assert.equal(items.length, 2)
  assert.ok(has(items, 'beta'))
})

test('an expansion walks the requested number of hops', async () => {
  const engine = engineOf({ hops: 3 }), a = await refOf(engine, 'alpha fact'), b = await refOf(engine, 'beta fact'), c = await refOf(engine, 'gamma fact')
  await engine.link(a, b, { symmetric: true })
  await engine.link(b, c, { symmetric: true })
  assert.ok(!has((await engine.expand({ reference: a, hops: 1 })).items, 'gamma'))
  const two = (await engine.expand({ reference: a, hops: 2 })).items
  assert.ok(has(two, 'beta'))
  assert.ok(has(two, 'gamma'))
})

test('an expansion with zero hops returns only the entry itself', async () => {
  const engine = engineOf(), a = await refOf(engine, 'alpha fact')
  await engine.link(a, await refOf(engine, 'beta fact'), { symmetric: true })
  const { items } = await engine.expand({ reference: a, hops: 0 })
  assert.equal(items.length, 1)
  assert.ok(items[0]!.headline.includes('alpha'))
})

test('an expansion stops adding neighbours once the character budget is spent', async () => {
  const engine = engineOf(), a = await refOf(engine, 'alpha fact')
  for (let i = 0; i < 5; i++) await engine.link(a, await refOf(engine, `neighbour number ${i} with a reasonable amount of text`), { symmetric: true })
  const unbounded = (await engine.expand({ reference: a, hops: 1 })).items, bounded = (await engine.expand({ reference: a, hops: 1, charBudget: 40 })).items
  assert.ok(unbounded.length > bounded.length)
  assert.ok(bounded[0]!.headline.includes('alpha'))
})

test('a recall reaches a neighbour that the query never matched', async () => {
  const engine = engineOf({ hops: 1 })
  await engine.link(await refOf(engine, 'the deploy pipeline'), await refOf(engine, 'rollbacks page the on-call'), { symmetric: true })
  assert.ok(has((await engine.recall(ask('pipeline'))).items, 'rollbacks'))
})

test('what is a hop away ranks below a direct match', async () => {
  const engine = engineOf({ hops: 1 })
  await engine.link(await refOf(engine, 'the deploy pipeline'), await refOf(engine, 'rollbacks page the on-call'), { symmetric: true })
  assert.ok((await engine.recall(ask('pipeline'))).items[0]!.headline.includes('pipeline'))
})

// ——— pruning ———

test('prune uses the configured retention when the caller names no floor', async () => {
  const engine = engineOf({ minRetrievability: 0.9 })
  await engine.remember(say('a faint associative entry'))
  await crowd(engine, 40)
  assert.ok(await engine.prune('t', { scope: 's' }) >= 1)
  assert.deepEqual((await engine.recall(ask('faint'))).items, [])
})

test('a floor of zero removes nothing', async () => {
  const engine = engineOf({ minRetrievability: 0 })
  await engine.remember(say('a faint associative entry'))
  await crowd(engine, 40)
  assert.equal(await engine.prune('t', { scope: 's' }), 0)
  assert.ok((await engine.recall(ask('faint'))).items.length > 0)
})

test('prune never removes an authoritative fact, however low its floor', async () => {
  const engine = engineOf({ minRetrievability: 0.99 })
  await engine.remember(say('the exact fact', { grade: 'authoritative' }))
  assert.equal(await engine.prune('t', { scope: 's' }), 0)
})

test('pruning removes only the forgotten', async () => {
  const engine = engineOf()
  await engine.remember(say('faded'))
  await engine.remember(say('exact', { grade: 'authoritative' }))
  await crowd(engine, 6000)
  assert.equal(await engine.prune('t', { scope: 's', minRetrievability: 0.05 }), 1)
})

test('prune agrees with recall after the measure of age was exchanged, and doesn\'t go by the old one', async () => {
  const store = memoryGraph(), bySize = graphMemory('e', store, undefined, { aging: [contentSize(1)] })
  await bySize.remember(say('the seed fact'))
  for (let i = 0; i < 50; i++) await bySize.remember(say(`${'x'.repeat(200)} ${i}`))
  const byWrites = graphMemory('e', store, undefined, parts)
  assert.equal(await byWrites.prune('t', { scope: 's', minRetrievability: 0.05 }), 0)
  assert.equal((await byWrites.recall(ask('seed'))).items.length, 1)
})

test('prune removes a connected entry by the age of its links as it is worked out now', async () => {
  const store = memoryGraph(), bySize = graphMemory('e', store, undefined, { aging: [contentSize(1)] }), linked = await refOf(bySize, 'the linked fact')
  await bySize.link(linked, await refOf(bySize, 'a linked neighbour'), { weight: 20, symmetric: true })
  for (let i = 0; i < 50; i++) await bySize.remember(say(`${'x'.repeat(200)} ${i}`))
  const byWrites = graphMemory('e', store, undefined, parts)
  await byWrites.prune('t', { scope: 's', minRetrievability: 0.4 })
  assert.ok(store.get('e', Number(linked.id)))
  await byWrites.prune('t', { scope: 's', minRetrievability: 0.6 })
  assert.equal(store.get('e', Number(linked.id)), undefined)
})

test('an expansion ranks a link by its age as it is worked out now, not by the kept position', async () => {
  const store = memoryGraph(), bySize = graphMemory('e', store, undefined, { aging: [contentSize(1)] }), hub = await refOf(bySize, 'the hub fact')
  await bySize.link(hub, await refOf(bySize, 'the far neighbour'), { weight: 100 })
  for (let i = 0; i < 50; i++) await bySize.remember(say(`${'x'.repeat(200)} ${i}`))
  await bySize.link(hub, await refOf(bySize, 'the near neighbour'), { weight: 10 })
  const neighbours = (await graphMemory('e', store, undefined, parts).expand({ reference: hub })).items.slice(1)
  assert.equal(neighbours.length, 2)
  assert.ok(neighbours[0]!.headline.includes('far'))
})

test('prune by date reads the clock of the engine', async () => {
  const engine = graphMemory('e', memoryGraph(), undefined, { ...parts, now: () => new Date('2999-01-01T00:00:00Z') })
  await engine.remember(say('long since written'))
  assert.equal(await engine.prune('t', { scope: 's', olderThan: day }), 1)
})

// ——— options and parts ———

test('growth without the reset of the age is refused, since it would apply neither', () => {
  assert.throws(() => engineOf({ reinforcement: { ageReset: false, stabilityGrowth: true } }), (error: Error) => error instanceof RangeError && error.message.includes('would apply NEITHER effect'))
})

test('an unknown effect or option is refused by its name', () => {
  assert.throws(() => engineOf({ reinforcement: { ageReset: true, stabilityGrowth: true, other: true } as GraphOptions['reinforcement'] & object }), /other/)
  assert.throws(() => engineOf({ hop: 1 } as GraphOptions), /hop/)
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, { embeder: undefined } as GraphParts), /embeder/)
})

for (const value of [NaN, Infinity, -Infinity]) {
  test(`an edge half-life of ${value} is refused rather than poisoning every weight`, () => assert.throws(() => engineOf({ edgeHalfLife: value }), RangeError))
}
for (const value of [NaN, Infinity]) {
  test(`a similarity or retention floor of ${value} is refused`, () => {
    assert.throws(() => engineOf({ minSimilarity: value }), RangeError)
    assert.throws(() => engineOf({ minRetrievability: value }), RangeError)
  })
}

test('ordinary finite values are kept as given', () => {
  const { edgeHalfLife, minSimilarity, minRetrievability } = coreOf(engineOf({ edgeHalfLife: 60, minSimilarity: 0.7, minRetrievability: 0.1 })).options
  assert.deepEqual([edgeHalfLife, minSimilarity, minRetrievability], [60, 0.7, 0.1])
})

const belowItsFloor: [keyof GraphOptions, number][] = [
  ['hops', -1], ['headlineChars', 0], ['coRecallCap', -1], ['authoritativeReserve', -1], ['annotationContext', -1], ['annotationKnownSubjects', -1], ['candidateMultiplier', 0], ['defaultLimit', 0], ['similarityK', -1],
  ['recallReinforceCap', -1], ['verificationDepth', -1], ['reviewLogCap', -1], ['expandCharBudget', -1],
]
for (const [name, value] of belowItsFloor) {
  test(`${name} below its floor is refused by its name`, () => assert.throws(() => engineOf({ [name]: value }), (error: Error) => error instanceof RangeError && error.message.includes(`GraphOptions.${name}`)))
}

test('zero switches a part off where it says so, and what is left out stays legal', () => {
  engineOf({ hops: 0, coRecallCap: 0, authoritativeReserve: 0, annotationContext: 0, annotationKnownSubjects: 0, similarityK: 0, recallReinforceCap: 0, reviewLogCap: 0, expandCharBudget: 0, verificationDepth: undefined })
})

/** A salience with this bit, all of whose instances are of one sort. */
const fixedSalience = (provenance: number): Salience => ({ provenance, signals: () => ({}) })
const fixedForgetting = (provenance: number): Forgetting => ({ provenance, initialStability: 20, retrievability: () => 1, reinforce: (state) => state, candidateCutoff: () => Infinity, derivedGrade: () => undefined })

test('two salience policies of different sorts that declare the same bit are refused', () => {
  const other: Salience = { provenance: 2 ** 40, signals: (_write, { novelty }) => ({ novelty }) }
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, { salience: [fixedSalience(2 ** 40), other] }), /[Pp]rovenance/)
})

test('two of the same sort can share a bit', () => {
  graphMemory('e', memoryGraph(), undefined, { salience: [fixedSalience(2 ** 41), fixedSalience(2 ** 41)] })
})

test('a policy that declares no bit is refused', () => {
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, { salience: [fixedSalience(0)] }), TypeError)
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, { forgetting: fixedForgetting(0) }), TypeError)
})

// ——— what the package itself asks beyond a query ———

test('an entry that a filter hides takes no place, and links lead on through it', async () => {
  const engine = engineOf({ hops: 1 }), core = coreOf(engine), ids: string[] = []
  for (let i = 0; i < 60; i++) ids.push((await refOf(engine, `a note about widgets, number ${i}`)).id)
  const isShown = (node: GraphNode) => Number(node.id) % 20 === 0, { recall: page, nodes } = await recall(core, ask('widgets', { limit: 3 }), { learns: false, extra: { admits: isShown } })
  assert.equal(page.items.length, 3)
  assert.deepEqual(nodes.map((node) => String(node.id)), page.items.map((item) => item.reference.id))
  assert.ok(nodes.every(isShown))

  const [a, b, c] = [await refOf(engine, 'alpha fact'), await refOf(engine, 'beta fact'), await refOf(engine, 'gamma fact')]
  await engine.link(a, b, { kind: 'leads-to' })
  await engine.link(b, c, { kind: 'leads-to' })
  const deep = coreOf(graphMemory('project/graph', core.store, { hops: 2 }, parts)), opened = await expand(deep, { reference: a, hops: 2, includedKinds: ['leads-to'] }, { learns: false, extra: { admits: (node) => node.id !== Number(b.id) } })
  assert.deepEqual(opened.recall.items.map((item) => item.reference.id), [a.id, c.id])
  const updates = await findUpdates(core, say('a note about widgets'), 5, { admits: isShown })
  assert.ok(updates.length > 0 && updates.every(({ node }) => isShown(node)))
})

test('a filter that fails is told of, and never looks like a memory that holds nothing', async () => {
  const engine = engineOf()
  await engine.remember(say('a note about widgets'))
  await assert.rejects(recall(coreOf(engine), ask('widgets'), { extra: { admits() { throw new Error('no such field') } } }), /no such field/)
})

test('others can be told in the place of an entry, and take over how it was found', async () => {
  const engine = graphMemory('e', memoryGraph(), { hops: 0 }, unordered), core = coreOf(engine)
  const [one, two] = [await refOf(engine, 'it rained all night'), await refOf(engine, 'the cellar was wet in the morning')], summary = await refOf(engine, 'rain gets into the cellar: a drain is missing')
  await engine.remember(say('a drain costs 200'))
  const standIns = async (nodes: readonly GraphNode[]) => new Map(nodes.some((node) => String(node.id) === summary.id) ? [[Number(summary.id), await Promise.all([one, two].map(async ({ id }) => (await core.store.get('e', Number(id)))!))]] : [])
  const plainly = await recall(core, ask('drain'), { learns: false }), instead = await recall(core, ask('drain', { explain: true }), { learns: false, extra: { standIns } })
  assert.ok(plainly.recall.items.some((item) => item.reference.id === summary.id))
  assert.ok(!instead.recall.items.some((item) => item.reference.id === summary.id))
  const told = instead.recall.items.find((item) => item.reference.id === one.id)!
  assert.deepEqual(told.reach, { steps: 1, origin: summary, from: summary, kind: 'comes-from', weight: 1 })
  const ranksOf = (read: typeof instead, id: string) => read.recall.candidates?.find((candidate) => candidate.reference.id === id)?.ranks
  assert.deepEqual(ranksOf(instead, one.id), ranksOf(await recall(core, ask('drain', { explain: true }), { learns: false }), summary.id))
  assert.ok(instead.recall.items.some((item) => item.reference.id === two.id))
})

test('the same words with another occurrence are another entry, which a write can name', async () => {
  const engine = engineOf(), said = await refOf(engine, 'the cellar is dry'), dreamt = await refOf(engine, 'the cellar is dry', { occurrence: 'dream', metadata: { 'said.kind': 'dream', 'said.derived': '1' }, disputes: [said] })
  assert.notEqual(dreamt.id, said.id)
  await assert.rejects(engine.remember(say('the cellar is dry', { disputes: [said] })), /related to itself/)
})

test('steps run at once over what answers at once, and wait for what answers later', async () => {
  function* sum(values: (number | Promise<number>)[]) {
    let total = 0
    for (const value of values) total += yield* wait(value)
    return total
  }
  assert.equal(runNow(sum([1, 2, 3])), 6)
  assert.equal(await run(sum([1, Promise.resolve(2), 3])), 6)
  assert.throws(() => runNow(sum([1, Promise.resolve(2)])), UnsupportedError)
  await assert.rejects(run(sum([Promise.reject(new Error('gone'))])), /gone/)
})
