// To embed the entries of a task with another model, in batches, and to go on where an earlier run was stopped.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentRangeError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { vectorCollection } from '../../../src/core/keys.ts'
import type { Cancel, Embedder } from '../../../src/core/models.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import type { ReindexResult } from '../../../src/core/records.ts'
import type { VectorEntry, VectorStore } from '../../../src/core/stores.ts'
import { memoryVectors, spacedVectors, type SpacedVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say, staticEngine, wordEmbedder } from '../engine-fakes.ts'
import { day, gate, isWaiting, later, linksFrom, parking, thrown, took, type Gate } from './helpers.ts'

const name = 'g', all = 2 ** 31 - 1
const done = (indexed: number, failed = 0, resumed = 0): ReindexResult => ({ indexed, failed, skipped: [], resumed })

/** An embedder whose vectors begin with the number of its model, and which a test can stop at a call. */
interface Switchable {
  embedder: Embedder
  model: number
  calls: number
  onCall?: ((call: number, cancel?: Cancel) => unknown) | undefined
  vectorOf(text: string): number[]
}
function switchable(): Switchable {
  const self: Switchable = {
    model: 1, calls: 0, vectorOf: (text) => [self.model, text.length, 1],
    embedder: {
      model: 'switchable',
      async embed(texts, _role, cancel) {
        self.calls++
        await self.onCall?.(self.calls, cancel)
        return texts.map(self.vectorOf)
      },
    },
  }
  return self
}
/** From here on, this call from now fails. */
const failAt = (provider: Switchable, next: number): void => { const at = provider.calls + next; provider.onCall = (call) => { if (call === at) throw new Error('embedder down') } }
/** From here on, somebody stops everything at this call from now. */
function stopAt(provider: Switchable, next: number): Cancel {
  const caller = new AbortController(), at = provider.calls + next
  provider.onCall = (call, cancel) => {
    if (call !== at) return
    caller.abort()
    cancel?.signal?.throwIfAborted()
  }
  return { signal: caller.signal }
}
function parkAt(provider: Switchable, next: number): Gate {
  const at = provider.calls + next, parked = gate()
  provider.onCall = (call) => (call === at ? parked.wait() : undefined)
  return parked
}

type Store = ReturnType<typeof memoryGraph>
interface Rig {
  engine: GraphMemory
  store: Store
  vectors: VectorStore
  provider: Switchable
}
interface Setting { store?: Store; vectors?: VectorStore; provider?: Switchable; options?: GraphOptions; now?: () => Date; without?: 'vectors' | 'embedder' }
function build({ now, store = memoryGraph({ now }), vectors = memoryVectors(), provider = switchable(), options, without }: Setting = {}): Rig {
  const engine = graphMemory(name, store, options, { aging: [perWrite()], now, log: () => {}, ...(without !== 'embedder' && { embedder: provider.embedder }), ...(without !== 'vectors' && { vectors }) })
  return { engine, store, vectors, provider }
}

async function written({ engine }: Pick<Rig, 'engine'>, scope: string, count: number, label = ''): Promise<number[]> {
  const ids: number[] = []
  for (let i = 0; i < count; i++) ids.push(Number((await engine.remember(say(`fact ${scope}${label} number ${i} about deploys`, { scope }))).reference.id))
  return ids
}
const vectorsOf = async ({ vectors }: { vectors: VectorStore }, scope: string, ids: readonly number[]): Promise<VectorEntry[]> => vectors.get!(vectorCollection(name, 't', scope), ids.map(String))
/** The vectors of all entries that are there. */
const vectorsIn = (rig: { store: Store; vectors: VectorStore }, scope: string): Promise<VectorEntry[]> => vectorsOf(rig, scope, rig.store.seed(name, 't', scope, undefined, all).map((node) => node.id))
const modelsOf = (entries: readonly VectorEntry[]): number[] => entries.map(({ vector }) => vector[0]!)
const isStopped = { name: 'AbortError' }

// ——— one run ———

test('it replaces every vector where it is, and changes nothing else', async () => {
  const rig = build(), ids = await written(rig, 's', 5), refs = ids.map((id) => ({ engine: name, id: String(id) }))
  await rig.engine.link(refs[0]!, refs[4]!, { weight: 2 })
  const entries = () => rig.store.seed(name, 't', undefined, undefined, all).sort((a, b) => a.id - b.id).map(({ id, content, recallCount, stability, difficulty, ages: { ordinal, volume }, degree, signals, provenanceRetrievability, provenanceSalience }) =>
    ({ id, content, recallCount, stability, difficulty, ordinal, volume, degree, signals, provenanceRetrievability, provenanceSalience }))
  const links = async () => (await Promise.all(refs.map((ref) => linksFrom(rig.store, ref)))).flat().map(({ node, weight, ages: { ordinal, volume } }) => ({ id: node.id, weight, ordinal, volume }))
  const named = (vectors: readonly VectorEntry[]) => vectors.map(({ id, payload }) => ({ id, payload }))
  const before = { entries: entries(), links: await links(), named: named(await vectorsIn(rig, 's')) }
  rig.provider.model = 2
  assert.deepEqual(await rig.engine.reindex('t'), done(5))
  const after = await vectorsIn(rig, 's')
  assert.equal(after.length, 5)
  for (const { payload, vector } of after) assert.deepEqual([...vector], rig.provider.vectorOf(payload))
  assert.deepEqual({ entries: entries(), links: await links(), named: named(after) }, before)
})

test('for one scope it touches only that', async () => {
  const rig = build()
  await written(rig, 's1', 2)
  await written(rig, 's2', 2)
  rig.provider.model = 2
  assert.deepEqual(await rig.engine.reindex('t', 's1'), done(2))
  assert.deepEqual(modelsOf(await vectorsIn(rig, 's1')), [2, 2])
  assert.deepEqual(modelsOf(await vectorsIn(rig, 's2')), [1, 1])
})

test('it embeds as many at once as `reindexBatchSize` says', async () => {
  const rig = build({ options: { reindexBatchSize: 2 } })
  await written(rig, 's', 5)
  const before = rig.provider.calls
  await rig.engine.reindex('t')
  assert.equal(rig.provider.calls - before, 3)
})

test('a batch that fails is counted, and the run goes on', async () => {
  const rig = build({ options: { reindexBatchSize: 2 } })
  await written(rig, 's', 5)
  failAt(rig.provider, 2)
  rig.provider.model = 2
  assert.deepEqual(await rig.engine.reindex('t'), done(3, 2))
  assert.equal(modelsOf(await vectorsIn(rig, 's')).filter((model) => model === 2).length, 3)
})

test('without vectors or an embedder it is refused before any work', async () => {
  for (const [without, says] of [['vectors', '`vectors`'], ['embedder', '`embedder`']] as const) {
    const rig = build({ without })
    await written(rig, 's', 1)
    await assert.rejects(rig.engine.reindex('t'), thrown(Error, says))
  }
})

test('a batch size below one is refused', () => assert.throws(() => build({ options: { reindexBatchSize: 0 } }), thrown(ArgumentRangeError)))

test('where the call is stopped halfway, that comes through, and the batches that are done stay', async () => {
  const rig = build({ options: { reindexBatchSize: 2 } })
  await written(rig, 's', 4)
  const cancel = stopAt(rig.provider, 2)
  rig.provider.model = 2
  await assert.rejects(rig.engine.reindex('t', undefined, cancel), isStopped)
  assert.equal(modelsOf(await vectorsIn(rig, 's')).filter((model) => model === 2).length, 2)
})

test('a composite passes it on, names a member that can\'t, and refuses where none can', async () => {
  const rig = build(), other = staticEngine('static', [])
  await written(rig, 's', 2)
  assert.deepEqual(await compositeMemory('blend', [rig.engine, other], { log: () => {} }).reindex('t'), { ...done(2), skipped: ['static'] })
  await assert.rejects(compositeMemory('none', [other]).reindex('t'), thrown(UnsupportedError))
})

// ——— deleting at the same time ———

test('forgetting while the model is asked leaves no vector', async () => {
  const rig = build(), ids = await written(rig, 's', 3), at = parkAt(rig.provider, 1), running = rig.engine.reindex('t')
  await at.reached
  await rig.engine.forget('t')
  at.open()
  assert.deepEqual(await running, done(0))
  assert.deepEqual(await vectorsOf(rig, 's', ids), [])
})

test('forgetting while the vectors are written waits, and leaves none', async () => {
  const { vectors, parkNext, gate: at } = parking(), rig = build({ vectors }), ids = await written(rig, 's', 3)
  parkNext()
  const running = rig.engine.reindex('t')
  await at.reached
  const forgetting = rig.engine.forget('t')
  assert.ok(await isWaiting(forgetting))
  at.open()
  await running
  await forgetting
  assert.deepEqual(await vectorsOf(rig, 's', ids), [])
})

test('pruning while the model is asked leaves no vector of what it removed', async () => {
  let now = new Date('2026-09-27T00:00:00Z')
  const rig = build({ now: () => now }), old = await written(rig, 's', 1)
  now = later(now, 10 * day)
  const fresh = await written(rig, 's', 2, '-later'), at = parkAt(rig.provider, 1)
  rig.provider.model = 2
  const running = rig.engine.reindex('t')
  await at.reached
  assert.equal(await rig.engine.prune('t', { minRetrievability: 0, olderThan: 5 * day }), 1)
  at.open()
  assert.deepEqual(await running, done(2))
  assert.deepEqual(await vectorsOf(rig, 's', old), [])
  assert.deepEqual(modelsOf(await vectorsOf(rig, 's', fresh)), [2, 2])
})

// ——— from one named space to another ———

const collection = vectorCollection(name, 't', 's')
const place = (model: number) => Float32Array.of(model, 1, 1)

/** Entries of one store in vectors of model a, and engines that name other models. */
interface Spaced {
  store: Store
  vectors: ReturnType<typeof memoryVectors>
  provider: Switchable
  guard(space: string): SpacedVectors
  engineIn(space: string): GraphMemory
}
async function spaced(count: number): Promise<Spaced & { before: GraphMemory; after: GraphMemory }> {
  const store = memoryGraph(), vectors = memoryVectors(), provider = switchable(), guard = (space: string) => spacedVectors(vectors, { space, kept: true, log: () => {} })
  const engineIn = (space: string) => build({ store, vectors: guard(space), provider, options: { reindexBatchSize: 2 } }).engine, before = engineIn('model-a')
  await written({ engine: before }, 's', count)
  return { store, vectors, provider, guard, engineIn, before, after: engineIn('model-b') }
}
/** Stops a run into model b at this batch. */
async function stopped({ provider, after }: Awaited<ReturnType<typeof spaced>>, atBatch: number): Promise<void> {
  const cancel = stopAt(provider, atBatch)
  provider.model = 2
  await assert.rejects(after.reindex('t', undefined, cancel), isStopped)
  provider.onCall = undefined
}
const stale = async (guard: SpacedVectors, vector = place(1)): Promise<void> => guard.upsert(collection, '99', vector, 'stale')

test('a run that was stopped goes on after the last batch that it finished', async () => {
  const rig = await spaced(6)
  await stopped(rig, 2)
  const before = rig.provider.calls
  assert.deepEqual(await rig.after.reindex('t'), done(4, 0, 2))
  assert.equal(rig.provider.calls - before, 2)
  assert.deepEqual(modelsOf(await vectorsIn(rig, 's')), [2, 2, 2, 2, 2, 2])
  assert.equal((await rig.guard('model-b').search(collection, place(2), 1)).length, 1)
  await assert.rejects(stale(rig.guard('model-a')), thrown(Error))
})

test('a run that was stopped leaves its collection to neither model', async () => {
  const rig = await spaced(4), [a, b] = [rig.guard('model-a'), rig.guard('model-b')]
  await stopped(rig, 2)
  assert.deepEqual(await b.search(collection, place(2), 10), [])
  assert.deepEqual(await a.search(collection, place(1), 10), [])
  await assert.rejects(stale(a), thrown(Error))
  await b.upsert(collection, '98', place(2), 'new')
  assert.deepEqual(await b.search(collection, place(2), 10), [])
})

test('a batch that failed holds its collection back, and the next run goes on from it', async () => {
  const rig = await spaced(6), guard = rig.guard('model-b')
  failAt(rig.provider, 2)
  rig.provider.model = 2
  assert.deepEqual(await rig.after.reindex('t'), done(4, 2))
  assert.deepEqual(await guard.search(collection, place(2), 10), [])
  rig.provider.onCall = undefined
  assert.deepEqual(await rig.after.reindex('t'), done(4, 0, 2))
  assert.ok(modelsOf(await vectorsIn(rig, 's')).every((model) => model === 2))
  assert.ok((await guard.search(collection, place(2), 10)).length > 0)
})

test('going on covers an entry that was written since, and passes over a scope that was forgotten', async () => {
  const rig = await spaced(4)
  await written({ engine: rig.before }, 's2', 2)
  await stopped(rig, 2)
  await written({ engine: rig.after }, 's', 1, '-later')
  await rig.after.forget('t', 's2')
  assert.deepEqual(await rig.after.reindex('t'), done(3, 0, 2))
  assert.deepEqual(modelsOf(await vectorsIn(rig, 's')), [2, 2, 2, 2, 2])
  assert.ok((await rig.guard('model-b').search(collection, place(2), 10)).length > 0)
})

test('a run into another space starts from the beginning', async () => {
  const rig = await spaced(6)
  await stopped(rig, 2)
  rig.provider.model = 3
  assert.deepEqual(await rig.engineIn('model-c').reindex('t'), done(6))
  assert.ok(modelsOf(await vectorsIn(rig, 's')).every((model) => model === 3))
  assert.ok((await rig.guard('model-c').search(collection, place(3), 10)).length > 0)
})

test('a run that finished leaves nothing to go on with, and without a named space there never is', async () => {
  const named = await spaced(4)
  named.provider.model = 2
  for (let i = 0; i < 2; i++) assert.deepEqual(await named.after.reindex('t'), done(4))
  const rig = build({ options: { reindexBatchSize: 2 } })
  await written(rig, 's', 4)
  await assert.rejects(rig.engine.reindex('t', undefined, stopAt(rig.provider, 2)), isStopped)
  rig.provider.onCall = undefined
  assert.deepEqual(await rig.engine.reindex('t'), done(4))
})

test('a composite adds up what its members went on with', async () => {
  const rig = await spaced(4)
  await stopped(rig, 2)
  assert.deepEqual(await compositeMemory('blend', [rig.after]).reindex('t'), done(2, 0, 2))
})

// ——— an engine over vectors of a named space ———

const guarded = (vectors: VectorStore, space: string) => spacedVectors(vectors, { space, kept: true, log: () => {} })
const graphOver = (store: Store, vectors: VectorStore, now?: () => Date, derivable = true): GraphMemory => graphMemory(name, store, undefined, { aging: derivable ? [perWrite()] : [], embedder: wordEmbedder(), vectors, now, log: () => {} })
const [card, code] = ['the recovery key is written on the blue card', 'the door code is four digits'], probe = Float32Array.of(1, 0, 0)

test('embedding anew moves the collections of a graph to the space that is named', async () => {
  const store = memoryGraph(), inner = memoryVectors()
  await graphOver(store, guarded(inner, 'model-a')).remember(say(card))
  const after = graphOver(store, guarded(inner, 'model-b'))
  assert.ok(!took(await after.remember(say('the spare key is under the mat')), 'similarity'))
  assert.equal((await after.reindex('t')).indexed, 2)
  assert.ok(took(await after.remember(say(code)), 'similarity'))
  await assert.rejects(stale(guarded(inner, 'model-a'), probe), thrown(Error))
})

for (const derivable of [true, false]) {
  const aged = `an age ${derivable ? 'worked out' : 'kept'}`

  test(`a prune that empties a scope frees its collection for another space, with ${aged}`, async () => {
    let now = new Date()
    const clock = () => now, store = memoryGraph({ now: clock }), inner = memoryVectors()
    await graphOver(store, guarded(inner, 'model-a'), clock, derivable).remember(say(card))
    now = later(now, 2 * day)
    const after = graphOver(store, guarded(inner, 'model-b'), clock, derivable)
    assert.equal(await after.prune('t', { scope: 's', olderThan: day }), 1)
    assert.ok(took(await after.remember(say(code)), 'similarity'))
    assert.equal((await guarded(inner, 'model-b').search(collection, probe, 10)).length, 1)
  })

  test(`a prune that leaves an entry in a scope leaves its collection to its space, with ${aged}`, async () => {
    let now = new Date()
    const clock = () => now, inner = memoryVectors(), engine = graphOver(memoryGraph({ now: clock }), guarded(inner, 'model-a'), clock, derivable)
    await engine.remember(say(card))
    now = later(now, 2 * day)
    await engine.remember(say(code))
    assert.equal(await engine.prune('t', { scope: 's', olderThan: day }), 1)
    assert.equal((await guarded(inner, 'model-a').search(collection, probe, 10)).length, 1)
    await assert.rejects(stale(guarded(inner, 'model-b'), probe), thrown(Error))
  })
}
