// What every store of vectors has to do. A test file calls `vectorStoreContract` once for each. Listing collections and reading
// vectors back are optional for a store of an application, and every store of this package has both.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../src/core/errors.ts'
import type { Awaitable } from '../../src/core/models.ts'
import type { VectorFilter, VectorMatch, VectorStore } from '../../src/core/stores.ts'

type Store = Required<VectorStore>
interface Fact {
  title: string
  run: (store: Store, collection: string) => Promise<void>
}
const facts: Fact[] = []
const fact = (title: string, run: Fact['run']): void => void facts.push({ title, run })

/** Register one test for each fact. `open` returns an empty store. */
export function vectorStoreContract(name: string, open: () => Awaitable<VectorStore>): void {
  for (const { title, run } of facts) test(`${name}: ${title}`, async () => {
    const store = await open()
    try {
      await run(store as Store, 'k')
    } finally {
      await store.close?.()
    }
  })
}

const v = (...components: number[]): Float32Array => Float32Array.from(components)
const payloads = (hits: readonly VectorMatch[]): string[] => hits.map((h) => h.payload)
const idsOf = (hits: readonly { id: string }[]): string[] => hits.map((h) => h.id)

function only<T>(items: readonly T[]): T {
  assert.equal(items.length, 1, `there should be one, and there are ${items.length}`)
  return items[0]!
}

// ——— the score ———

fact('the order is by cosine, so a long vector does not win by its length', async (store, c) => {
  await store.upsert(c, 'near', v(1, 0, 0), 'NEAR')
  await store.upsert(c, 'long', v(10, 1, 0), 'LONG')
  const hits = await store.search(c, v(1, 0, 0), 2)
  assert.deepEqual(payloads(hits), ['NEAR', 'LONG'])
  assert.ok(hits[0]!.score > hits[1]!.score)
})

fact('text that no backend can hold is stored as U+FFFD, and found by what was written', async (store, c) => {
  const [collection, id] = [`${c}\0`, 'id \uD83D']
  await store.upsert(collection, id, v(1, 0), 'cut \uD83D nul \0')
  await store.upsert(collection, 'other', v(0, 1), 'other')
  const stored = ['id \uFFFD', 'cut \uFFFD nul \uFFFD']
  const found = async (k: number, filter?: VectorFilter) => {
    const hit = only(await store.search(collection, v(1, 0), k, filter))
    return [hit.id, hit.payload]
  }
  assert.deepEqual(await found(1), stored)
  assert.deepEqual(await found(2, { ids: [id] }), stored)
  assert.deepEqual(await found(2, { excludeIds: [id] }), ['other', 'other'])
  assert.equal(only(await store.get(collection, [id])).payload, stored[1])
  assert.deepEqual(await store.listCollections(collection), [`${c}\uFFFD`])
  await store.delete(collection, id)
  assert.deepEqual(await found(2), ['other', 'other'])
  await store.removeCollection(collection)
  assert.deepEqual(await store.search(collection, v(1, 0), 2), [])
})

fact('a score is a cosine, from -1 to 1', async (store, c) => {
  await store.upsert(c, 'big', v(10, 10, 10), 'BIG')
  await store.upsert(c, 'opposed', v(-1, 0, 0), 'OPPOSED')
  const hits = await store.search(c, v(5, 5, 5), 2)
  assert.ok(hits.length > 0)
  assert.ok(hits.every((h) => h.score >= -1.0001 && h.score <= 1.0001))
  assert.ok(Math.abs(hits[0]!.score - 1) < 0.0005, `${hits[0]!.score}`)
})

// ——— storing and removing ———

fact('storing an ID again replaces the entry', async (store, c) => {
  await store.upsert(c, 'x', v(1, 0, 0), 'FIRST')
  await store.upsert(c, 'x', v(1, 0, 0), 'SECOND')
  assert.deepEqual(payloads(await store.search(c, v(1, 0, 0), 10)), ['SECOND'])
})

fact('a search returns at most k', async (store, c) => {
  for (let i = 0; i < 5; i++) await store.upsert(c, `id${i}`, v(1, i * 0.01, 0), `P${i}`)
  assert.ok((await store.search(c, v(1, 0, 0), 2)).length <= 2)
})

fact('a delete removes one entry and leaves the others', async (store, c) => {
  await store.upsert(c, 'keep', v(1, 0, 0), 'KEEP')
  await store.upsert(c, 'drop', v(0, 1, 0), 'DROP')
  await store.delete(c, 'drop')
  assert.deepEqual(payloads(await store.search(c, v(1, 1, 0), 10)), ['KEEP'])
})

fact('removing a collection clears it, and deleting what is not there does nothing', async (store, c) => {
  await store.upsert(c, 'a', v(1, 0, 0), 'A')
  await store.delete(c, 'never-existed')
  await store.removeCollection(c)
  assert.deepEqual(await store.search(c, v(1, 0, 0), 10), [])
})

// ——— equal scores ———

const tied = v(1, 0, 0)
const tiedIds = Array.from({ length: 16 }, (_, i) => `id-${String(i + 1).padStart(2, '0')}`)
/** Last first, so that the order of writing isn't the expected one. */
async function storeTied(store: Store, c: string): Promise<void> {
  for (const id of [...tiedIds].reverse()) await store.upsert(c, id, tied, `payload-${Number(id.slice(3))}`)
}

fact('equal scores are ordered by ID', async (store, c) => {
  await storeTied(store, c)
  const hits = await store.search(c, tied, 16)
  assert.deepEqual(idsOf(hits), tiedIds)
  assert.ok(hits.every((h) => h.score === hits[0]!.score))
})

fact('a k below the number of equal scores keeps the same ones', async (store, c) => {
  await storeTied(store, c)
  assert.deepEqual(idsOf(await store.search(c, tied, 3)), tiedIds.slice(0, 3))
})

fact('the order by ID never outranks the score', async (store, c) => {
  await store.upsert(c, 'aaa-far', v(0, 1, 0), 'far')
  await store.upsert(c, 'zzz-near', v(1, 0, 0), 'near')
  const hits = await store.search(c, v(1, 0, 0), 2)
  assert.equal(hits[0]!.id, 'zzz-near')
  assert.ok(hits[0]!.score > hits[1]!.score)
})

fact('a vector of another length scores zero and comes last', async (store, c) => {
  await store.upsert(c, 'stale', v(1, 0), 'STALE')
  await store.upsert(c, 'match', v(1, 0, 0), 'MATCH')
  await store.upsert(c, 'near', v(1, 1, 0), 'NEAR')
  const hits = await store.search(c, v(1, 0, 0), 5)
  assert.deepEqual(payloads(hits), ['MATCH', 'NEAR', 'STALE'])
  assert.ok(hits[2]!.score === 0)
})

fact('a vector of zeros scores zero and comes last', async (store, c) => {
  await store.upsert(c, 'zero', v(0, 0, 0), 'ZERO')
  await store.upsert(c, 'match', v(1, 0, 0), 'MATCH')
  const hits = await store.search(c, v(1, 0, 0), 5)
  assert.deepEqual(payloads(hits), ['MATCH', 'ZERO'])
  assert.ok(hits[1]!.score === 0)
})

// ——— collections ———

fact('collections are isolated from one another', async (store, c) => {
  await store.upsert(c, 'mine', v(1, 0, 0), 'MINE')
  await store.upsert(`${c}-other`, 'theirs', v(1, 0, 0), 'THEIRS')
  assert.deepEqual(payloads(await store.search(c, v(1, 0, 0), 10)), ['MINE'])
})

fact('a store can list its collections', async (store) => {
  assert.equal(typeof store.listCollections, 'function')
})

fact('a list of collections matches a prefix, case included', async (store, c) => {
  for (const [name, payload] of [['mine-a', 'A'], ['mine-b', 'B'], ['MINE-c', 'C'], ['other', 'D']] as const) await store.upsert(`${c}-${name}`, '1', v(1, 0, 0), payload)
  assert.deepEqual([...await store.listCollections(`${c}-mine-`)].sort(), [`${c}-mine-a`, `${c}-mine-b`])
})

fact('a list of collections matches a prefix with a character of two units', async (store, c) => {
  await store.upsert(`${c}-\u{1F600}-a`, '1', v(1, 0, 0), 'A')
  await store.upsert(`${c}-\u{1F601}-b`, '1', v(1, 0, 0), 'B')
  assert.deepEqual(await store.listCollections(`${c}-\u{1F600}-`), [`${c}-\u{1F600}-a`])
})

fact('a prefix is never read as a pattern', async (store, c) => {
  await store.upsert(`${c}-a%b-one`, '1', v(1, 0, 0), 'LITERAL')
  await store.upsert(`${c}-axxb-two`, '1', v(1, 0, 0), 'WILDCARD-WOULD-MATCH')
  assert.deepEqual(await store.listCollections(`${c}-a%b-`), [`${c}-a%b-one`])
})

fact('a list of collections leaves out one that was emptied', async (store, c) => {
  await store.upsert(`${c}-gone`, '1', v(1, 0, 0), 'X')
  only(await store.listCollections(`${c}-gone`))
  await store.delete(`${c}-gone`, '1')
  assert.deepEqual(await store.listCollections(`${c}-gone`), [])
  assert.deepEqual(await store.listCollections(`${c}-never-written`), [])
})

// ——— reading back ———

fact('a store can read by ID', async (store) => {
  assert.equal(typeof store.get, 'function')
})

fact('reading back returns the IDs that are there, once each, in their order', async (store, c) => {
  await store.upsert(c, 'b', v(0, 1, 0), 'B')
  await store.upsert(c, 'a', v(1, 0, 0), 'A')
  await store.upsert(c, 'c', v(0, 0, 1), 'C')
  const read = await store.get(c, ['c', 'zz', 'a', 'a'])
  assert.deepEqual(read.map((e) => [e.id, e.payload]), [['a', 'A'], ['c', 'C']])
  assert.deepEqual(read[0]!.vector, v(1, 0, 0))
  assert.deepEqual(await store.get(c, []), [])
  assert.deepEqual(await store.get(`${c}-never-written`, ['a']), [])
})

fact('a vector is read back bit by bit as it was', async (store, c) => {
  const stored = v(0.1, 1 / 3, 2 ** -149, -0, 1e-38, 3.4028235e38)
  const bits = (vector: Float32Array) => [...new Uint32Array(Float32Array.from(vector).buffer)]
  await store.upsert(c, 'x', stored, 'X')
  assert.deepEqual(bits(only(await store.get(c, ['x'])).vector), bits(stored))
})

fact('changing a vector that was read does not change what is stored', async (store, c) => {
  await store.upsert(c, 'x', v(1, 2, 3), 'X')
  only(await store.get(c, ['x'])).vector[0] = 99
  assert.deepEqual(only(await store.get(c, ['x'])).vector, v(1, 2, 3))
})

/** `id-0` to `id-4999`. */
const many = Array.from({ length: 5000 }, (_, i) => `id-${i}`)

fact('a long list of IDs is read', async (store, c) => {
  for (const id of ['id-7', 'id-4000', 'id-4999']) await store.upsert(c, id, v(1, 0), id)
  assert.deepEqual(idsOf(await store.get(c, many)), ['id-4000', 'id-4999', 'id-7'])
})

// ——— filters ———

/** From `a`, the nearest to the query of `filtered`, to `e`. */
async function storeGraded(store: Store, c: string): Promise<void> {
  for (const [id, vector] of [['a', v(1, 0)], ['b', v(0.9, 0.1)], ['c', v(0.7, 0.3)], ['d', v(0.5, 0.5)], ['e', v(0.1, 0.9)]] as const) await store.upsert(c, id, vector, id.toUpperCase())
}
const filtered = async (store: Store, c: string, k: number, filter: VectorFilter): Promise<string[]> => idsOf(await store.search(c, v(1, 0), k, filter))

fact('a filter admits only its IDs, and k is counted after it', async (store, c) => {
  await storeGraded(store, c)
  const filter = { ids: ['d', 'b', 'x'] }
  assert.deepEqual(await filtered(store, c, 10, filter), ['b', 'd'])
  assert.deepEqual(await filtered(store, c, 1, filter), ['b'])
})

fact('excluding an ID wins over including it', async (store, c) => {
  await storeGraded(store, c)
  assert.deepEqual(await filtered(store, c, 10, { ids: ['b', 'd'], excludeIds: ['d'] }), ['b'])
  assert.deepEqual(await filtered(store, c, 2, { excludeIds: ['a'] }), ['b', 'c'])
})

fact('including no ID returns nothing, where no filter returns everything', async (store, c) => {
  await storeGraded(store, c)
  assert.deepEqual(await filtered(store, c, 10, { ids: [] }), [])
  assert.deepEqual(await filtered(store, c, 0, {}), [])
  assert.deepEqual(await filtered(store, c, 10, {}), ['a', 'b', 'c', 'd', 'e'])
})

fact('equal scores are ordered by ID among those a filter admits', async (store, c) => {
  for (const id of ['t1', 't2', 't3']) await store.upsert(c, id, v(1, 0), id)
  assert.deepEqual(await filtered(store, c, 1, { ids: ['t3', 't2'] }), ['t2'])
})

fact('a long filter is searched', async (store, c) => {
  await storeGraded(store, c)
  assert.deepEqual(await filtered(store, c, 10, { ids: [...many, 'b', 'd'] }), ['b', 'd'])
  assert.deepEqual(await filtered(store, c, 10, { excludeIds: many }), ['a', 'b', 'c', 'd', 'e'])
})

// ——— vectors that are none ———

fact('a component that is not finite is refused, and nothing is stored', async (store, c) => {
  await store.upsert(c, 'ok', v(1, 0), 'OK')
  for (const bad of [NaN, Infinity, -Infinity]) await assert.rejects(async () => store.upsert(c, 'bad', v(1, bad), 'BAD'), ArgumentError)
  assert.deepEqual(payloads(await store.search(c, v(1, 0), 5)), ['OK'])
})

fact('an empty vector is refused, and nothing is stored', async (store, c) => {
  await store.upsert(c, 'ok', v(1, 0), 'OK')
  await assert.rejects(async () => store.upsert(c, 'empty', v(), 'EMPTY'), ArgumentError)
  assert.deepEqual(payloads(await store.search(c, v(1, 0), 5)), ['OK'])
})
