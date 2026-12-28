// The links that writing and recalling make by themselves: of which kind each is, who writes it, and with how many calls.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { linkKinds, perWrite, similarityLinking, subjectLinking, type Linking, type LinkingContext, type SalienceContext } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say, wordEmbedder } from '../engine-fakes.ts'
import { idOf, only, refOf, similarAbove, withoutSequence } from '../recall/helpers.ts'
import { countingLinks, linksFrom, thrown, took } from './helpers.ts'

// ——— who links ———

/** Everything in it is about one subject. */
const engineWith = (store: GraphStore, linking: Linking[], parts: GraphParts = {}): GraphMemory =>
  graphMemory('g', store, undefined, { aging: [perWrite()], embedder: wordEmbedder(), vectors: memoryVectors(), annotate: async () => ({ subjects: ['subscription'] }), linking, log: () => {}, ...parts })
const [first, second] = ['cancel your subscription option one', 'cancel your subscription from settings']
const isLike = ({ kind }: { kind: string }): boolean => kind === 'resembles'

/** A policy that links every write to one entry, once it is told which, and keeps what it was asked. */
function anchor(kind: string): Linking & { to: number; asked: LinkingContext[] } {
  const self = { to: 0, asked: [] as LinkingContext[], kinds: [kind], links(context: LinkingContext) { self.asked.push(context); return self.to === 0 ? [] : [{ to: self.to, kind, weight: 7 }] } }
  return self
}

test('writing the same three times leaves its links by likeness and by subject at weight 1', async () => {
  const store = memoryGraph(), engine = engineWith(store, similarAbove(0.1)), other = await refOf(engine, first), again = [await refOf(engine, second), await refOf(engine, second), await refOf(engine, second)].at(-1)!
  const links = (await linksFrom(store, again)).filter(({ node }) => node.id === idOf(other))
  assert.deepEqual(links.map(({ kind, weight }) => [kind, weight]).sort(), [['resembles', 1], ['shares-subject', 1]])
})

test('a policy that takes the place of another is the only one to write its kinds', async () => {
  const store = memoryGraph(), policy = anchor('resembles'), engine = engineWith(store, [policy, subjectLinking()])
  policy.to = idOf(await refOf(engine, 'an anchor nothing resembles'))
  await engine.remember(say(first))
  const { node, weight } = only((await linksFrom(store, await refOf(engine, second))).filter(isLike))
  assert.deepEqual([node.id, weight], [policy.to, 7])
})

test('without the policy for likeness, a write is still compared and its vector kept', async () => {
  let last: SalienceContext | undefined
  const store = memoryGraph(), engine = engineWith(store, [subjectLinking()], { salience: [{ provenance: 2 ** 24, signals(_write, context) { last = context; return {} } }] })
  await engine.remember(say(first))
  const result = await engine.remember(say(second))
  assert.ok(took(result, 'similarity'))
  assert.ok(last!.comparableCount > 0 && last!.similarCount > 0)
  assert.ok(!(await linksFrom(store, result.reference)).some(isLike))
})

test('two policies for one kind are refused', () => assert.throws(() => engineWith(memoryGraph(), [similarityLinking(), anchor('resembles')]), thrown(ArgumentError, 'resembles')))

test('a kind that a policy writes is refused to the application', async () => {
  const engine = engineWith(memoryGraph(), [anchor('reminds-of')]), [a, b] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta')]
  await assert.rejects(engine.link(a, b, { kind: 'reminds-of' }), thrown(ArgumentError))
  await assert.rejects(engine.remember(say('gamma', { links: [{ to: a, kind: 'reminds-of' }] })), thrown(ArgumentError))
})

for (const kind of ['', 'recalled-with', 'disputes', 'amends']) {
  test(`a policy can't write a kind that is written in another way: ${kind || 'an untyped one'}`, () => assert.throws(() => engineWith(memoryGraph(), [anchor(kind)]), thrown(ArgumentError)))
}

test('an entry that replaces another is linked like any write', async () => {
  const policy = anchor('reminds-of'), engine = engineWith(memoryGraph(), [policy]), old = await refOf(engine, 'the office is on floor two'), { revision } = (await engine.expand({ reference: old, hops: 0 })).items[0]!
  await engine.supersede({ successor: say('the office is on floor five'), predecessors: [{ entry: old, expectedRevision: revision! }], reason: 'moved' })
  assert.equal(policy.asked.length, 2)
  assert.equal(policy.asked[1]!.write.content, 'the office is on floor five')
  assert.notEqual(policy.asked[1]!.id, idOf(old))
})

test('with no policies nothing is linked', async () => {
  const store = memoryGraph(), engine = engineWith(store, [])
  await engine.remember(say(first))
  const result = await engine.remember(say(second))
  assert.deepEqual(await linksFrom(store, result.reference), [])
  assert.ok(took(result, 'similarity'))
  assert.ok(took(result, 'annotation'))
})

test('a write links with one call, however many policies link', async () => {
  const counting = countingLinks(), engine = engineWith(counting.store, similarAbove(0.1))
  for (let i = 0; i < 3; i++) await engine.remember(say(`cancel your subscription option ${i}`))
  const { calls, edges } = counting
  await engine.remember(say(second))
  assert.equal(counting.calls, calls + 1)
  assert.ok(counting.edges - edges >= 2)
})

// ——— of which kind ———

function build(parts: GraphParts = {}): { engine: GraphMemory; store: GraphStore } {
  const store = memoryGraph()
  return { store, engine: graphMemory('kinds', store, undefined, { aging: [perWrite()], linking: withoutSequence(), log: () => {}, ...parts }) }
}
const kindsFrom = async (store: GraphStore, from: MemoryRef): Promise<string[]> => [...new Set((await linksFrom(store, from, 10)).map(({ kind }) => kind))].sort()

test('entries that a recall returned together are linked as such', async () => {
  const { engine, store } = build(), a = await refOf(engine, 'the deploy key rotates monthly')
  await engine.remember(say('the deploy key lives in the vault'))
  await engine.recall({ taskKey: 't', scope: 's', query: 'deploy key' })
  assert.deepEqual(await kindsFrom(store, a), ['recalled-with'])
})

test('entries that are alike are linked as such', async () => {
  const { engine, store } = build({ embedder: wordEmbedder(), vectors: memoryVectors(), linking: similarAbove(0.1) }), a = await refOf(engine, 'you can cancel your subscription anytime')
  await engine.remember(say(second))
  assert.deepEqual(await kindsFrom(store, a), ['resembles'])
})

test('entries about the same subject are linked as such', async () => {
  const { engine, store } = build({ annotate: async () => ({ subjects: ['spouse'] }) }), a = await refOf(engine, 'my spouse is Alice')
  await engine.remember(say('she works at a hospital'))
  assert.deepEqual(await kindsFrom(store, a), ['shares-subject'])
})

for (const kind of Object.values(linkKinds).filter((kind) => kind !== '')) {
  test(`an application can't link with a kind that has a meaning of its own: ${kind}`, async () => {
    const { engine } = build(), [a, b] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta')]
    await assert.rejects(engine.link(a, b, { kind }), thrown(ArgumentError, kind))
  })
}

test('it can link without a kind and with one of its own', async () => {
  const { engine, store } = build(), [a, b] = [await refOf(engine, 'alpha'), await refOf(engine, 'beta')]
  await engine.link(a, b)
  await engine.link(a, b, { kind: 'reminds-of' })
  assert.deepEqual(await kindsFrom(store, a), ['', 'reminds-of'])
})
