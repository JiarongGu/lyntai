// A memory loses nothing that an application needs to say what held when: neither an old version nor a dispute, as long as it reads
// enough of the entries.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory } from '../../src/core/graph/engine.ts'
import { perWrite } from '../../src/core/policies/index.ts'
import type { GraphStore } from '../../src/core/store.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { currentOf, epoch, expectedAt, generateClaims, monthsLater, resolveClaims, writeOf, type ClaimCorpus, type ResolvedClaim } from './claims.ts'

const later = new Date(Date.UTC(2031, 0, 1))
const engineOver = (store: GraphStore) => graphMemory('e', store, undefined, { aging: [perWrite()] })

interface Written { seed: number; corpus: ClaimCorpus; store: GraphStore; historyOf(slot: string, at?: Date): Promise<ResolvedClaim[]> }
const written: Written[] = await Promise.all(Array.from({ length: 12 }, async (_, i) => {
  const seed = 9000 + i, corpus = generateClaims(seed), store = memoryGraph(), engine = engineOver(store)
  for (const claim of corpus.claims) await engine.remember(writeOf(claim))
  return { seed, corpus, store, historyOf: async (slot: string, at = later) => resolveClaims(await store.seed('e', 't', 's', undefined, Infinity), slot, at) }
}))
/** Runs for every slot of every corpus. */
const forEachSlot = async (check: (slot: string, from: Written) => Promise<void>): Promise<void> => { for (const from of written) for (const slot of from.corpus.slots) await check(slot, from) }
const contents = (claims: readonly { content: string }[]): string[] => claims.map(({ content }) => content).sort()

test('at any time the answer is what held then, and never an old one', () => forEachSlot(async (slot, { seed, corpus, historyOf }) => {
  for (const at of [new Date(epoch.getTime() - 86_400_000), ...[0, 2, 4, 6, 8, 10, 12].map((months) => monthsLater(months, 15))]) assert.deepEqual(contents(currentOf(await historyOf(slot, at))), expectedAt(corpus, slot, at), `seed ${seed}, ${slot} at ${at.toISOString()}`)
}))

test('no version is lost behind the one that followed it', () => forEachSlot(async (slot, { corpus, historyOf }) => {
  assert.deepEqual(contents(await historyOf(slot)), contents(corpus.claims.filter((claim) => claim.slot === slot)))
}))

test('a dispute is never hidden, and none is made up', () => forEachSlot(async (slot, { seed, corpus, historyOf }) => {
  const current = currentOf(await historyOf(slot)), states = current.map(({ state }) => state)
  if (!corpus.disputed.has(slot)) return assert.deepEqual(states, ['active'], `seed ${seed}, ${slot}`)
  assert.ok(current.length > 1 && states.every((state) => state === 'disputed'), `seed ${seed}, ${slot}: ${states}`)
  assert.equal(new Set(current.map(({ source }) => source)).size, 2)
}))

test('every answer says where it is from', () => forEachSlot(async (slot, { historyOf }) => {
  const history = await historyOf(slot)
  assert.ok(history.length > 0)
  assert.ok(history.every(({ source, recordedAt }) => source !== '' && recordedAt.getTime() >= epoch.getTime()))
}))

test('the corpora have late claims, disputes and several versions', async () => {
  for (const { corpus: { claims }, store } of written) {
    assert.equal((await store.seed('e', 't', 's', undefined, Infinity)).length, claims.length)
    assert.ok(claims.some(({ recordedAt, validFrom }) => recordedAt > validFrom))
  }
  assert.ok(written.some(({ corpus: { disputed } }) => disputed.size > 0))
  assert.ok(written.some(({ corpus: { slots, claims } }) => slots.some((slot) => claims.filter((claim) => claim.slot === slot).length > 1)))
})

test('to read fewer entries than there are versions makes an answer old without a sign of it', async () => {
  const asked = [['current', later], ...[1, 4, 7].map((months) => ['earlier', monthsLater(months, 15)] as const)] as const
  async function countsAt(budget: number): Promise<Record<'current' | 'earlier', { right: number; old: number; none: number }>> {
    const counts = { current: { right: 0, old: 0, none: 0 }, earlier: { right: 0, old: 0, none: 0 } }
    await forEachSlot(async (slot, { corpus, store }) => {
      for (const [when, at] of asked) {
        const expected = expectedAt(corpus, slot, at)
        if (expected.length === 0) continue
        const found = contents(currentOf(resolveClaims(await store.seed('e', 't', 's', slot, budget), slot, at)))
        counts[when][`${found}` === `${expected}` ? 'right' : found.length === 0 ? 'none' : 'old']++
      }
    })
    return counts
  }
  for (const budget of [5, 10, Infinity]) for (const { old, none } of Object.values(await countsAt(budget))) assert.deepEqual([old, none], [0, 0], `with ${budget}`)
  const { current, earlier } = await countsAt(1)
  assert.ok(current.old > 0)
  assert.equal(current.none, 0)
  // a question about the past can at least come back empty
  assert.ok(earlier.none > 0)
})

test('metadata changes nothing about a recall', async () => {
  const plain = engineOver(memoryGraph()), tagged = engineOver(memoryGraph()), content = 'the production database is db-prod-1', query = { taskKey: 't', scope: 's', query: 'production database' }
  await plain.remember({ taskKey: 't', scope: 's', content })
  await tagged.remember(writeOf({ slot: 'production-database', content, validFrom: monthsLater(6), recordedAt: monthsLater(7, 25), source: 'imported-doc' }))
  const [a, b] = [await plain.recall(query), await tagged.recall(query)].map(({ items }) => items.map(({ headline, grade }) => ({ headline, grade })))
  assert.equal(a!.length, 1)
  assert.deepEqual(b, a)
})
