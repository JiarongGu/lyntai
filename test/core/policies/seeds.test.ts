// Where a recall starts: by words, by subject, by meaning and by identifier. Each is asked directly, without an engine.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { vectorCollection } from '../../../src/core/keys.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { identifierSeeds, lexicalSeeds, semanticSeeds, subjectSeeds, type SeedRequest, type SemanticSeedOptions, type SubjectSeedOptions, type VectorMatch } from '../../../src/core/policies/index.ts'
import type { MemoryQuery } from '../../../src/core/records.ts'
import type { GraphNode, GraphStore } from '../../../src/core/store.ts'
import type { VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { close, heard, within } from './helpers.ts'

type Store = ReturnType<typeof memoryGraph>
/** Stores these texts in this order and returns their IDs. */
const fill = (store: Store, ...entries: { content: string; headline?: string; taskKey?: string; scope?: string; subjects?: string[] }[]) => entries.map(({ content, headline = content, taskKey = 'task', scope = 'scope', subjects }) => {
  const id = store.upsert({ engine: 'seedtest', taskKey, scope, headline, content, grade: 'associative', initialStability: 20, advance: 1 })
  if (subjects) store.recordSubjects('seedtest', id, subjects)
  return id
})
const asked = (store: GraphStore, query: string | undefined, limit = 10, more: Partial<MemoryQuery> = {}): SeedRequest => ({ engine: 'seedtest', store, query: { taskKey: 'task', scope: 'scope', query, ...more }, limit })
/** The same store with some of its methods in the place of its own. */
const over = <T extends object>(store: T, own: Partial<T>): T => new Proxy(store, { get: (target, name) => { const value = Reflect.get(name in own ? own : target, name); return typeof value === 'function' ? value.bind(target) : value } })
const idsOf = (nodes: GraphNode[]) => nodes.map(({ id }) => id)
const stopped = { signal: AbortSignal.abort() }

// ——— by words ———

test('the channel by words returns the order of the store untouched', async () => {
  const store = memoryGraph(), channel = lexicalSeeds()
  fill(store, { content: 'alpha beta gamma' }, { content: 'beta gamma delta' }, { content: 'unrelated content' })
  const seeded = await channel.seed(asked(store, 'beta'))
  assert.equal(channel.name, 'lexical')
  assert.deepEqual(idsOf(seeded), idsOf(store.seed('seedtest', 'task', 'scope', 'beta', 10)))
  assert.notEqual(seeded.length, 0)
})

// ——— by meaning ———

const embedder: Embedder = { model: 'fixed', embed: async (texts) => texts.map(() => [1, 0]) }
/** Finds these, whatever is asked, in this order. */
const finding = (matches: VectorMatch[], widths: number[] = []): VectorStore => ({ search: (_collection, _query, k) => { widths.push(k); return matches }, upsert() {}, delete() {}, removeCollection() {} })
const matchOf = (id: number | string, score: number): VectorMatch => ({ id: String(id), payload: '', score })

test('the channel by meaning returns entries by their similarity', async () => {
  const store = memoryGraph(), [one, two, three] = fill(store, { content: 'entry one' }, { content: 'entry two' }, { content: 'entry three' }) as [number, number, number]
  const channel = semanticSeeds({ embedder, vectors: finding([matchOf(two, 0.1), matchOf(three, 0.9), matchOf(one, 0.5)]) }), seeded = await channel.seed(asked(store, 'anything'))
  assert.equal(channel.name, 'semantic')
  assert.deepEqual(idsOf(seeded), [three, one, two])
  assert.deepEqual(seeded.map(({ relevance, matched }) => [relevance, matched]), [[0.9, true], [0.5, true], [0.1, true]])
})

test('it searches as widely as k says and returns no more than the limit', async () => {
  const store = memoryGraph(), widths: number[] = [], ids = fill(store, ...[0, 1, 2, 3, 4].map((i) => ({ content: `entry ${i}` })))
  const seeded = await semanticSeeds({ embedder, vectors: finding(ids.map((id, i) => matchOf(id, 1 - i * 0.1)), widths), k: 5 }).seed(asked(store, 'anything', 2))
  assert.deepEqual(widths, [5])
  assert.equal(seeded.length, 2)
})

for (const stale of ['9999', 'not-an-id']) {
  test(`a match with the ID ${stale} at the top doesn't take the place of an entry that is there`, async () => {
    const store = memoryGraph(), [one, two] = fill(store, { content: 'entry one' }, { content: 'entry two' }) as [number, number]
    assert.deepEqual(idsOf(await semanticSeeds({ embedder, vectors: finding([matchOf(stale, 0.99), matchOf(one, 0.5), matchOf(two, 0.4)]) }).seed(asked(store, 'anything', 1))), [one])
  })
}

test('a match with an entry of another task or scope is left out', async () => {
  const store = memoryGraph(), [mine, otherTask, otherScope] = fill(store, { content: 'entry one' }, { content: 'entry two', taskKey: 'other' }, { content: 'entry three', scope: 'elsewhere' }) as [number, number, number]
  assert.deepEqual(idsOf(await semanticSeeds({ embedder, vectors: finding([matchOf(otherTask, 0.99), matchOf(otherScope, 0.9), matchOf(mine, 0.5)]) }).seed(asked(store, 'anything', 1))), [mine])
})

test('it returns nothing rather than fail when the embedder fails, and says so', async () => {
  const { log, notices } = heard(), failing: Embedder = { model: 'down', embed: () => Promise.reject(new Error('down')) }
  assert.deepEqual(await semanticSeeds({ embedder: failing, vectors: memoryVectors(), log }).seed(asked(memoryGraph(), 'anything')), [])
  assert.deepEqual(notices.map(({ level, message }) => [level, message.includes('semantic seeding failed')]), [['warning', true]])
})

test('an embedder that returns the wrong number of vectors is a failure too', async () => {
  const { log, notices } = heard()
  assert.deepEqual(await semanticSeeds({ embedder: { model: 'none', embed: async () => [] }, vectors: memoryVectors(), log }).seed(asked(memoryGraph(), 'anything')), [])
  assert.match(String(notices[0]!.error), /0 vectors for 1 text/)
})

test('without a scope it searches every scope of the task', async () => {
  const store = memoryGraph(), vectors = memoryVectors(), [home, garden] = fill(store, { content: 'plumbing arrangements', scope: 'home' }, { content: 'gardening notes', scope: 'garden' }) as [number, number]
  vectors.upsert(vectorCollection('seedtest', 'task', 'home'), String(home), Float32Array.of(1, 0), 'plumbing arrangements')
  vectors.upsert(vectorCollection('seedtest', 'task', 'garden'), String(garden), Float32Array.of(1, 0), 'gardening notes')
  const seeded = await semanticSeeds({ embedder, vectors }).seed(asked(store, 'anything', 10, { scope: undefined }))
  assert.deepEqual(new Set(idsOf(seeded)), new Set([home, garden]))
  assert.equal(seeded.length, 2)
  // and one that can't name its collections finds nothing there
  assert.deepEqual(await semanticSeeds({ embedder, vectors: over(vectors, { listCollections: undefined }) }).seed(asked(store, 'anything', 10, { scope: undefined })), [])
})

test('a blank query or no limit embeds nothing', async () => {
  let calls = 0
  const channel = semanticSeeds({ embedder: { model: 'counted', embed: async (texts) => { calls++; return texts.map(() => [1, 0]) } }, vectors: memoryVectors() })
  for (const request of [asked(memoryGraph(), '  '), asked(memoryGraph(), undefined), asked(memoryGraph(), 'anything', 0)]) assert.deepEqual(await channel.seed(request), [])
  assert.equal(calls, 0)
})

test('stopping the call is passed on by every channel', async () => {
  const store = memoryGraph(), channels = [lexicalSeeds(), subjectSeeds(), semanticSeeds({ embedder, vectors: memoryVectors() }), identifierSeeds()]
  for (const channel of channels) await assert.rejects(channel.seed(asked(store, 'what is D123'), stopped), { name: 'AbortError' }, channel.name)
})

// ——— by meaning, with a correction ———

const query = 'where is it', hub = 'a hub close to everything', specific = 'a specific entry'
const placed: Record<string, number[]> = {
  [query]: [1, 0, 0], [hub]: [0.81, 0.586, 0], [specific]: [0.8, 0, 0.6], 'near copy one': [0.7, 0.714, 0], 'near copy two': [0.75, 0.661, 0], 'near copy three': [0.6, 0.8, 0],
}
const placedEmbedder: Embedder = { model: 'placed', embed: async (texts) => texts.map((text) => placed[text]!) }
async function seedPlaced(options: Partial<SemanticSeedOptions> = {}) {
  const store = memoryGraph(), vectors = memoryVectors(), texts = Object.keys(placed).filter((text) => text !== query), ids = fill(store, ...texts.map((content) => ({ content })))
  for (const [i, id] of ids.entries()) vectors.upsert(vectorCollection('seedtest', 'task', 'scope'), String(id), Float32Array.from(placed[texts[i]!]!), texts[i]!)
  return semanticSeeds({ embedder: placedEmbedder, vectors, k: 10, ...options }).seed(asked(store, query))
}
const relevanceIn = (nodes: GraphNode[], content: string) => nodes.find((node) => node.content === content)!.relevance

test('without the correction the order is that of similarity', async () => assert.deepEqual((await seedPlaced()).slice(0, 2).map(({ content }) => content), [hub, specific]))

test('with it a hub comes after an entry that is as close and close to nothing else', async () => {
  const contents = (await seedPlaced({ hubCorrection: 2 })).map(({ content }) => content)
  assert.equal(contents[0], specific)
  assert.ok(contents.indexOf(hub) > 0)
})

test('the relevance is the similarity without it, and the corrected score with it', async () => {
  const off = await seedPlaced(), on = await seedPlaced({ hubCorrection: 2 })
  close(relevanceIn(off, hub), 0.81, 2)
  for (const { relevance } of on) within(relevance, 0, 1)
  assert.ok(relevanceIn(on, specific) > relevanceIn(on, hub))
})

test('a correction that fails leaves the order of similarity, and says so', async () => {
  const { log, notices } = heard(), store = memoryGraph(), [one, two] = fill(store, { content: 'entry one' }, { content: 'entry two' }) as [number, number]
  const vectors: VectorStore = { ...finding([matchOf(one, 0.5), matchOf(two, 0.9)]), get: () => { throw new Error('gone') } }
  assert.deepEqual(idsOf(await semanticSeeds({ embedder, vectors, hubCorrection: 2, log }).seed(asked(store, 'anything', 1))), [two])
  assert.ok(notices[0]!.message.includes('hub correction failed'))
})

test('the correction is refused where vectors can\'t be read back', () => assert.throws(() => semanticSeeds({ embedder, vectors: finding([]), hubCorrection: 2 }), ArgumentError))

// ——— by subject ———

test('the channel by subject returns what is about it in the order of the store', async () => {
  const store = memoryGraph(), channel = subjectSeeds()
  fill(store, ...['first', 'second', 'third'].map((one) => ({ content: `${one} fact about the topic`, subjects: ['topic'] })))
  const seeded = await channel.seed(asked(store, 'topic'))
  assert.equal(channel.name, 'subject')
  assert.deepEqual(idsOf(seeded), store.nodesBySubject('seedtest', 'task', 'scope', 'topic', 10))
  assert.equal(seeded.length, 3)
})

test('an entry about two of the subjects asked for comes once', async () => {
  const store = memoryGraph(), ids = fill(store, { content: 'the shared fact', subjects: ['urgent', 'billing'] }, { content: 'an urgent-only fact', subjects: ['urgent'] }, { content: 'a billing-only fact', subjects: ['billing'] })
  const seeded = idsOf(await subjectSeeds().seed(asked(store, 'urgent billing report')))
  assert.equal(seeded.length, 3)
  assert.deepEqual(new Set(seeded), new Set(ids))
})

test('it returns nothing rather than fail when the store fails, and says so once', async () => {
  const { log, notices } = heard(), store = over(memoryGraph(), { knownSubjects: () => { throw new Error('gone') } })
  assert.deepEqual(await subjectSeeds({ log }).seed(asked(store, 'anything')), [])
  assert.deepEqual(notices.map(({ level }) => level), ['warning'])
})

/** A store with these entries about one topic, that counts what is asked about subjects. */
function counted(entries = 1) {
  const store = memoryGraph(), calls = { known: 0, limits: [] as number[] }
  fill(store, ...Array.from({ length: entries }, (_, i) => ({ content: `entry ${i}`, subjects: ['topic'] })))
  return {
    calls,
    store: over(store, {
      knownSubjects: (...of) => { calls.known++; return store.knownSubjects(...of) },
      nodesBySubject: (...of) => { calls.limits.push(of[4]); return store.nodesBySubject(...of) },
    }),
  }
}
for (const [name, options, text, limit] of [
  ['k at zero', { k: 0 }, 'topic', 10], ['scan at zero', { scan: 0 }, 'topic', 10], ['a blank query', {}, '   ', 10], ['no limit', {}, 'topic', 0],
] as [string, SubjectSeedOptions, string, number][]) {
  test(`with ${name} the store isn't asked about subjects`, async () => {
    const { store, calls } = counted()
    assert.deepEqual(await subjectSeeds(options).seed(asked(store, text, limit)), [])
    assert.deepEqual(calls, { known: 0, limits: [] })
  })
}

test('it reads as many of each subject as k says and returns no more than the limit', async () => {
  const { store, calls } = counted(5)
  assert.equal((await subjectSeeds({ k: 5 }).seed(asked(store, 'topic', 2))).length, 2)
  assert.deepEqual(calls.limits, [5])
})

test('an ID that is gone doesn\'t take the place of an entry that is there', async () => {
  const store = memoryGraph(), [live] = fill(store, { content: 'a fact about the topic', subjects: ['topic'] })
  const stale = over(store, { nodesBySubject: (...of) => [9999, ...store.nodesBySubject(...of)] })
  assert.deepEqual(idsOf(await subjectSeeds().seed(asked(stale, 'topic', 1))), [live])
})

// ——— by identifier ———

test('the channel by identifier returns only whole matches, and one that has it in its headline first', async () => {
  const store = memoryGraph()
  fill(store, { headline: 'cache design', content: 'see D123 for the storage choice, and D123 again' }, { headline: 'D123 storage choice', content: 'use sqlite' }, { headline: 'D1234 caching', content: 'D1234 only, nothing else' })
  const found = await identifierSeeds().seed(asked(store, 'what did D123 decide'))
  assert.deepEqual(found.map(({ headline }) => headline), ['D123 storage choice', 'cache design'])
  assert.ok(found.every(({ matched }) => matched))
  // 1 of 2 for the headline alone, and two times in 47 characters for the content alone
  assert.deepEqual(found.map(({ relevance }) => relevance), [0.5, 2 / 3 * 1000 / 1047 / 2])
})

test('a query with no identifier gives it nothing to read', async () => {
  const store = memoryGraph()
  fill(store, { headline: 'D123 storage choice', content: 'use sqlite' })
  assert.deepEqual(await identifierSeeds().seed(asked(over(store, { seed: () => { throw new Error('it was read') } }), 'storage choice')), [])
})

test('an identifier whose read fails is passed over, and the next one is still looked up', async () => {
  const { log, notices } = heard(), store = memoryGraph(), [, about] = fill(store, { headline: 'D123', content: 'one' }, { headline: 'D456', content: 'other' })
  const broken = over(store, { seed: (engine, taskKey, scope, text, limit) => { if (text === 'D123') throw new Error('gone'); return store.seed(engine, taskKey, scope, text, limit) } })
  assert.deepEqual(idsOf(await identifierSeeds({ log }).seed(asked(broken, 'D123 or D456'))), [about])
  assert.equal(notices.length, 1)
})

test('it leads the recall unless it is told not to', () => {
  assert.equal(identifierSeeds().pins, true)
  assert.equal(identifierSeeds({ pin: false }).pins, false)
  assert.deepEqual([identifierSeeds(), lexicalSeeds(), subjectSeeds(), semanticSeeds({ embedder, vectors: memoryVectors() })].map(({ kind }) => kind), ['lexical', 'lexical', 'subject', 'semantic'])
})

// ——— options ———

test('options out of range or misspelled are refused', () => {
  const vectors = memoryVectors()
  for (const k of [-1, 1.5, NaN]) assert.throws(() => subjectSeeds({ k }), ArgumentRangeError)
  assert.throws(() => subjectSeeds({ scan: -1 }), ArgumentRangeError)
  for (const k of [0, -1]) {
    assert.throws(() => semanticSeeds({ embedder, vectors, k }), ArgumentRangeError)
    assert.throws(() => semanticSeeds({ embedder, vectors, hubCorrection: k }), ArgumentRangeError)
    assert.throws(() => identifierSeeds({ maxIdentifiers: k }), ArgumentRangeError)
    assert.throws(() => identifierSeeds({ probe: k }), ArgumentRangeError)
  }
  assert.throws(() => subjectSeeds({ limit: 5 } as SubjectSeedOptions), ArgumentError)
  assert.throws(() => identifierSeeds({ pins: false } as object), ArgumentError)
  assert.throws(() => semanticSeeds({ embedder, vectors, minScore: 0.5 } as SemanticSeedOptions), ArgumentError)
})
