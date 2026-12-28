// What each linking policy links a new entry to, and that one of somebody's own can stand in its place.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { graphMemory } from '../../../src/core/graph/engine.ts'
import { defaultLinking, sequenceLinking, similarityLinking, subjectLinking, threadLinking, type Linking, type LinkingContext, type LinkingReader, type SimilarityLinkingOptions } from '../../../src/core/policies/index.ts'
import type { PrecedingRequest } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { nodeOf, writeOf } from './helpers.ts'

const nothing: LinkingReader = { preceding: async () => undefined, bySubject: async () => [], neighbours: async () => [], nearest: async () => [] }
const contextOf = ({ reader, ...context }: Partial<Omit<LinkingContext, 'reader'>> & { reader?: Partial<LinkingReader> } = {}): LinkingContext =>
  ({ engine: 'e', id: 9, write: writeOf(), nearest: [], subjects: [], reader: { ...nothing, ...reader }, ...context })
const nearest = (...matches: [id: string, score: number][]) => matches.map(([id, score]) => ({ id, score, payload: '' }))

test('similarity links what is at least so close, both ways', async () => {
  const context = contextOf({ nearest: nearest(['1', 0.9], ['2', 0.6], ['3', 0.59], ['x', 0.99]) })
  assert.deepEqual(await similarityLinking().links(context), [1, 2].map((to) => ({ to, kind: 'resembles', symmetric: true, connects: true })))
  assert.deepEqual(await similarityLinking({ minSimilarity: 0.5, maxLinks: 1, connects: false }).links(context), [{ to: 1, kind: 'resembles', symmetric: true, connects: false }])
  assert.deepEqual(await similarityLinking({ maxLinks: 0 }).links(context), [])
  assert.deepEqual(await similarityLinking({ minSimilarity: 1.1 }).links(context), [])
})

test('subjects link the latest others about each, and nothing twice', async () => {
  const asked: [string, number][] = [], about: Record<string, number[]> = { one: [9, 8, 7, 6], two: [8, 5] }
  const context = contextOf({ subjects: ['one', 'two'], reader: { bySubject: async (subject, limit) => { asked.push([subject, limit]); return about[subject]!.slice(0, limit) } } })
  assert.deepEqual(await subjectLinking().links(context), [8, 7, 6, 5].map((to) => ({ to, kind: 'shares-subject', symmetric: true, connects: true })))
  assert.deepEqual(asked, [['one', 4], ['two', 4]])
})

test('an entry that is not among the latest about its subject still links no more than so many others', async () => {
  const context = contextOf({ id: 1, subjects: ['one'], reader: { bySubject: async (_, limit) => [8, 7, 6, 5].slice(0, limit) } })
  assert.deepEqual((await subjectLinking({ links: 2 }).links(context)).map(({ to }) => to), [8, 7])
})

test('with no links per subject the store isn\'t asked', async () => {
  const context = contextOf({ subjects: ['one'], reader: { bySubject: () => { throw new Error('it was asked') } } })
  assert.deepEqual(await subjectLinking({ links: 0 }).links(context), [])
})

const before = (seen: PrecedingRequest[]): Partial<LinkingReader> => ({ preceding: async (request) => { seen.push(request); return nodeOf(4) } })

test('the order of writing links the entry before in the same scope, each way by its own kind', async () => {
  const seen: PrecedingRequest[] = []
  assert.deepEqual(await sequenceLinking().links(contextOf({ reader: before(seen) })), [{ to: 4, kind: 'follows', connects: false }, { to: 4, kind: 'precedes', connects: false, inbound: true }])
  assert.deepEqual(seen, [{ beforeId: 9, scope: 's' }])
  assert.deepEqual(await sequenceLinking().links(contextOf()), [])
})

test('a thread links the entry before with the same value, and nothing without a key or a value', async () => {
  const seen: PrecedingRequest[] = [], write = writeOf('a note', { metadata: { chat: 'c1' } })
  assert.deepEqual(await threadLinking({ key: 'chat', connects: true }).links(contextOf({ write, reader: before(seen) })), [
    { to: 4, kind: 'follows-in-thread', connects: true }, { to: 4, kind: 'precedes-in-thread', connects: true, inbound: true },
  ])
  assert.deepEqual(seen, [{ beforeId: 9, metadataKey: 'chat', metadataValue: 'c1' }])
  for (const [linking, metadata] of [[threadLinking(), { chat: 'c1' }], [threadLinking({ key: 'chat' }), {}], [threadLinking({ key: 'chat' }), { chat: '' }], [threadLinking({ key: 'toString' }), {}]] as const) {
    assert.deepEqual(await linking.links(contextOf({ write: writeOf('a note', { metadata }), reader: before(seen) })), [])
  }
  assert.equal(seen.length, 1)
})

test('stopping the call is passed on before the store is asked', async () => {
  const stopped = { signal: AbortSignal.abort() }, context = contextOf({ subjects: ['one'], write: writeOf('a note', { metadata: { chat: 'c1' } }) })
  for (const linking of [subjectLinking(), sequenceLinking(), threadLinking({ key: 'chat' })]) await assert.rejects(async () => linking.links(context, stopped), { name: 'AbortError' })
})

test('the default links by similarity, by subject, in order and by thread, and each kind has one writer', () => {
  assert.deepEqual(defaultLinking().map(({ kinds }) => kinds), [['resembles'], ['shares-subject'], ['precedes', 'follows'], ['precedes-in-thread', 'follows-in-thread']])
})

test('options out of range or misspelled are refused', () => {
  for (const minSimilarity of [NaN, Infinity, -Infinity]) assert.throws(() => similarityLinking({ minSimilarity }), ArgumentRangeError)
  assert.throws(() => similarityLinking({ maxLinks: -1 }), ArgumentRangeError)
  assert.throws(() => subjectLinking({ links: -1 }), ArgumentRangeError)
  for (const key of ['', '  ']) assert.throws(() => threadLinking({ key }), ArgumentError)
  assert.throws(() => similarityLinking({ min: 0.5 } as SimilarityLinkingOptions), ArgumentError)
})

// ——— a policy of somebody's own, over what the reader offers ———

/** Similarity, but only between entries that are each other's nearest, or only up to so many links each. */
function limited({ mutual, most }: { mutual?: number; most?: number }): Linking {
  const similar = similarityLinking({ minSimilarity: 0.5 })
  return {
    kinds: similar.kinds,
    async links(context) {
      const { reader, id } = context, kept = []
      for (const [rank, link] of (await similar.links(context)).entries()) {
        const isTaken = most === undefined
          ? rank < mutual! && (await reader.nearest(link.to, mutual!))!.slice(0, mutual).some((match) => match.id === String(id))
          : (await reader.neighbours({ ids: [link.to], limitPerKind: most, includedKinds: ['resembles'] })).length < most
        if (isTaken) kept.push(link)
      }
      return kept
    },
  }
}

/** Writes these entries through an engine, and tells which of them one of them resembles. */
async function linked(linking: Linking, entries: Record<string, number[]>) {
  const store = memoryGraph(), engine = graphMemory('hub', store, { hops: 0, similarityK: 6 }, {
    embedder: { model: 'placed', embed: async (texts) => texts.map((text) => entries[text]!) }, vectors: memoryVectors(), linking: [linking],
  })
  const names = new Map<number, string>()
  for (const name of Object.keys(entries)) names.set(Number((await engine.remember(writeOf(name))).reference.id), name)
  return (from: string) => {
    const [id] = [...names].find(([, name]) => name === from)!
    return store.neighbours('hub', 't', { ids: [id], limitPerKind: 50 }).filter(({ kind }) => kind === 'resembles').map(({ node }) => names.get(node.id)!).sort()
  }
}
const spokes = { hub: [1, 0, 0, 0], one: [0.9, 0.43, 0, 0], two: [0.9, 0, 0.43, 0], three: [0.9, 0, 0, 0.43], four: [0.9, -0.43, 0, 0] }

test('without a limit a hub links to all that are close to it', async () => assert.deepEqual((await linked(similarityLinking({ minSimilarity: 0.5 }), spokes))('hub'), ['four', 'one', 'three', 'two']))

test('a limit on the links of the other entry keeps a hub from growing', async () => assert.equal((await linked(limited({ most: 2 }), spokes))('hub').length, 2))

test('mutual links only join entries that are each other\'s nearest', async () => {
  const resembles = await linked(limited({ mutual: 1 }), { a: [1, 0, 0], b: [0.99, 0.14, 0], c: [0.8, 0, 0.6] })
  assert.deepEqual(resembles('a'), ['b'])
  assert.deepEqual(resembles('c'), [])
})
