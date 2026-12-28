// Recall by exact words: identifiers, how much of a query an entry holds, and the passage that answers it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { resolveOptions } from '../../../src/core/graph/options.ts'
import { identifierSeeds, lexicalSeeds, type SeedSource } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { within } from '../policies/helpers.ts'
import { ask, only, refOf, refs, say, sqliteGraph } from './helpers.ts'

const engineOf = ({ store = sqliteGraph(), identifiers, options }: { store?: GraphStore; identifiers?: SeedSource; options?: GraphOptions } = {}): GraphMemory => graphMemory('e', store, options, { seeds: [lexicalSeeds(), ...(identifiers ? [identifiers] : [])] })
const write = (engine: GraphMemory, headline: string, content: string): Promise<MemoryRef> => refOf(engine, content, { headline })
const scoreOf = (items: readonly { headline: string; score?: number }[], headline: string): number => only(items.filter((item) => item.headline === headline)).score!

// ——— identifiers ———

test('the channel by identifier finds only what holds it whole, and what is about it first', async () => {
  const store = sqliteGraph(), engine = engineOf({ store })
  await write(engine, 'cache design', 'see D123 for the storage choice, and D123 again')
  await write(engine, 'D123 storage choice', 'use sqlite')
  await write(engine, 'D1234 caching', 'D1234 only, nothing else')
  const found = await identifierSeeds().seed({ engine: 'e', store, query: ask('what did D123 decide'), limit: 10 })
  assert.deepEqual(found.map((node) => node.headline), ['D123 storage choice', 'cache design'])
  assert.ok(found.every((node) => node.matched === true))
  assert.ok(found[0]!.relevance > found[1]!.relevance)
})

test('a query without an identifier gives the channel nothing to read', async () => {
  const store = sqliteGraph()
  await write(engineOf({ store }), 'D123 storage choice', 'use sqlite')
  assert.deepEqual(await identifierSeeds().seed({ engine: 'e', store, query: ask('storage choice'), limit: 10 }), [])
})

/** Entries that cite an identifier, resemble it and are about it, and what a recall for it puts first. */
async function decisions(identifiers: SeedSource) {
  const engine = engineOf({ identifiers }), cites = await write(engine, 'caching', `${Array(8).fill('what did we decide about storage reads, decide storage').join(' ')} (see D123)`)
  await write(engine, 'D1234 decision', 'D1234 decided what about storage; did decide about storage')
  const about = await write(engine, 'D123 storage', 'sqlite')
  for (const filler of ['alpha', 'beta', 'gamma', 'delta', 'epsilon']) await write(engine, filler, `${filler} about nothing in particular`)
  return { cites, about, first: refs(await engine.recall(ask('what did D123 decide about storage', { limit: 3 })))[0] }
}

test('the entry about an identifier comes before the one that cites it and the one that resembles it', async () => {
  const { about, first } = await decisions(identifierSeeds())
  assert.deepEqual(first, about)
})

test('as one more vote among the others the channel doesn\'t put it first', async () => {
  const { cites, first } = await decisions(identifierSeeds({ pin: false }))
  assert.deepEqual(first, cites)
})

// ——— how much of the query it holds ———

test('an entry with every telling word has a high score, and one with some a lower one', async () => {
  const engine = engineOf()
  for (const [headline, content] of [['all', 'alpha beta gamma delta'], ['some', 'alpha only here'], ['other', 'beta something else'], ['none', 'nothing relevant at all']] as const) await write(engine, headline, content)
  const { items } = await engine.recall(ask('alpha beta gamma', { limit: 10 })), all = scoreOf(items, 'all'), some = scoreOf(items, 'some')
  assert.ok(all > 0.99)
  within(some, 0.05, 0.8)
  assert.ok(all > some)
})

test('a word that every candidate has doesn\'t make a weak hit strong', async () => {
  const engine = engineOf()
  await write(engine, 'rare', 'the zephyr blew')
  for (let n = 0; n < 5; n++) await write(engine, `common ${n}`, `the day ${n} went by`)
  const { items } = await engine.recall(ask('the zephyr', { limit: 10 }))
  assert.ok(scoreOf(items, 'rare') > 0.99)
  assert.ok(items.filter((item) => item.headline !== 'rare').every((item) => item.score! < 0.15))
})

test('a recall without a query has no scores', async () => {
  const engine = engineOf()
  await write(engine, 'one', 'alpha')
  assert.equal(only((await engine.recall(ask())).items).score, undefined)
})

// ——— the passage that answers ———

const filler = 'lorem ipsum dolor sit amet. '.repeat(150)

test('with `matching` it returns the passage and not the entry', async () => {
  const engine = engineOf(), content = `${filler}The row ABC1d was migrated on friday. ${filler}`
  await write(engine, 'migration log', content)
  const item = only((await engine.recall(ask('ABC1d migrated', { limit: 3, detail: 'matching', spanChars: 200 }))).items), { text, start, contentLength } = item.span!
  assert.equal(item.content, undefined)
  assert.ok(text.includes('ABC1d') && text.includes('migrated'))
  within(text.length, 1, 200)
  assert.equal(contentLength, content.length)
  assert.equal(content.slice(start, start + text.length), text)
  assert.ok(start > 0 && start + text.length < content.length)
})

test('the other details have no passage, and `full` returns the whole content', async () => {
  const engine = engineOf(), content = `${filler}The row ABC1d was migrated on friday. `
  await write(engine, 'migration log', content)
  const headline = only((await engine.recall(ask('ABC1d', { detail: 'headline' }))).items), full = only((await engine.recall(ask('ABC1d', { detail: 'full' }))).items)
  assert.equal(headline.span, undefined)
  assert.equal(full.span, undefined)
  assert.equal(full.content, content)
})

test('an authoritative entry stays whole beside its passage', async () => {
  const engine = engineOf(), content = 'The production database is db-prod-2 in eu-west-1, and the failover is db-prod-3.'
  await engine.remember(say(content, { grade: 'authoritative' }))
  const item = only((await engine.recall(ask('failover', { detail: 'matching', spanChars: 20 }))).items)
  assert.equal(item.content, content)
  assert.ok(item.span!.text.includes('failover'))
})

test('the character budget counts the passage', async () => {
  const engine = engineOf()
  for (let n = 0; n < 4; n++) await write(engine, `log ${n}`, `${filler}marker${n} ${filler}`)
  assert.equal((await engine.recall(ask('marker0 marker1 marker2 marker3', { limit: 4, charBudget: 700, detail: 'matching', spanChars: 300 }))).items.length, 2)
})

// ——— how long an entry can be ———

test('content past the bound is refused, and content of that length is kept', async () => {
  const engine = engineOf({ options: { maxContentChars: 20 } })
  await engine.remember(say('a'.repeat(20)))
  await assert.rejects(engine.remember(say('a'.repeat(21), { grade: 'authoritative' })), (error: Error) => error instanceof ArgumentError && error.message.includes('splitChunks'))
  only((await engine.recall(ask())).items)
})

test('there is no bound by default, and one below 1 is refused, as is a passage of no characters', async () => {
  assert.equal(resolveOptions().maxContentChars, undefined)
  assert.throws(() => engineOf({ options: { maxContentChars: 0 } }), ArgumentRangeError)
  await assert.rejects(engineOf().recall({ taskKey: 't', spanChars: 0 }), ArgumentRangeError)
})
