// Recall by what an entry is about, where no word of the question is in it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lexicalSeeds, subjectSeeds } from '../../../src/core/policies/index.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { annotatorOf, ask, engineOver, headlines, say, sqliteGraph } from './helpers.ts'

const chinese = '太太是麻醉师', english = 'she works as an anaesthetist'
const engineOf = (subjects: Record<string, string[]>, { k = 5, store = sqliteGraph() }: { k?: number; store?: GraphStore } = {}) => engineOver(store, { annotate: annotatorOf(subjects).annotate, seeds: [lexicalSeeds(), subjectSeeds({ k })] })
/** What a query finds in a memory with this one entry. */
async function found(content: string, subject: string, query: string, { k, scope = 's' }: { k?: number; scope?: string } = {}): Promise<string[]> {
  const engine = engineOf({ [content]: [subject] }, { k })
  await engine.remember(say(content))
  return headlines(await engine.recall(ask(query, { scope, limit: 10 })))
}

test('a recall finds an entry by the subject it was noted under', async () => {
  assert.deepEqual(await found(chinese, '配偶', '配偶'), [chinese])
})

test('without the channel the same query finds nothing', async () => {
  assert.deepEqual(await found(chinese, '配偶', '配偶', { k: 0 }), [])
})

test('it works in a language with spaces too', async () => {
  assert.deepEqual(await found(english, 'spouse', 'what does my spouse do'), [english])
})

test('a subject inside a longer word finds nothing', async () => {
  assert.deepEqual(await found(english, 'spouse', 'espouse a plan'), [])
})

test('what is found by subject stays within the limit', async () => {
  const subjects = Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`太太的第${i}件事`, ['配偶']])), engine = engineOf(subjects)
  for (const content of Object.keys(subjects)) await engine.remember(say(content))
  assert.equal((await engine.recall(ask('配偶', { limit: 2 }))).items.length, 2)
})

test('a subject that the query doesn\'t name finds nothing', async () => {
  assert.deepEqual(await found(chinese, '配偶', '部署密钥在哪里'), [])
})

test('the channel doesn\'t look into another scope', async () => {
  assert.deepEqual(await found(chinese, '配偶', '配偶', { scope: 'other' }), [])
})

test('a recall without a query reads no subjects', async () => {
  const inner = memoryGraph(), calls = { known: 0, bySubject: 0 }
  const store: GraphStore = {
    ...inner,
    knownSubjects(...asked) { calls.known++; return inner.knownSubjects(...asked) },
    nodesBySubject(...asked) { calls.bySubject++; return inner.nodesBySubject(...asked) },
  }
  const engine = engineOf({ [chinese]: ['配偶'] }, { store })
  await engine.remember(say(chinese))
  await engine.remember(say('unrelated material'))
  const before = { ...calls }
  assert.equal((await engine.recall(ask(undefined, { limit: 10 }))).items.length, 2)
  assert.deepEqual(calls, before)
  await engine.recall(ask('配偶', { limit: 10 }))
  assert.ok(calls.bySubject > before.bySubject)
})
