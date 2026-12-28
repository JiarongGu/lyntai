// A judge in a recall: what it is shown, what its verdict does to the page, and what the memory learns of it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GraphOptions, GraphParts } from '../../../src/core/graph/engine.ts'
import { resolveOptions } from '../../../src/core/graph/options.ts'
import { dsr, nothingRelevant, type Verify } from '../../../src/core/policies/index.ts'
import type { MemoryRecall } from '../../../src/core/records.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { close } from '../policies/helpers.ts'
import { ask, capturingJudge, engineOver, headlines, idOf, nodeAt, only, oracle, refOf, refs, say, sqliteGraph } from './helpers.ts'

// ——— what it is shown ———

const long = 'marker7 the deployment checklist covers the approval step, the rollback plan, the on-call rotation, the schema migration order, and the sign-off that has to happen before any of it reaches production, with marker7 appearing again at the very end.'

test('it is shown the full content beside a headline that is cut', async () => {
  const judge = capturingJudge(), engine = engineOver(memoryGraph(), { verify: judge.verify })
  await engine.remember(say(long))
  await engine.recall(ask('marker7', { limit: 10 }))
  const { content, headline } = only(judge.last!.candidates)
  assert.equal(content, long)
  assert.ok(headline.length < long.length)
})

async function deployments() {
  const judge = capturingJudge(), engine = engineOver(sqliteGraph(), { verify: judge.verify })
  for (const content of ['the deploy pipeline needs approval before release', 'the deploy pipeline runs migrations first', 'unrelated note about the office kettle']) await engine.remember(say(content))
  const { items } = await engine.recall(ask('deploy pipeline'))
  return { items, candidates: judge.last!.candidates }
}

test('every candidate has the relevance that the recall worked out', async () => {
  const { items, candidates } = await deployments()
  assert.ok(candidates.length > 0)
  for (const { id, relevance } of candidates) close(only(items.filter((item) => item.reference.id === id)).relevance, relevance, 6)
})

test('that relevance tells candidates apart, and they come in order of it', async () => {
  const scores = (await deployments()).candidates.map((candidate) => candidate.relevance)
  assert.ok(scores.some((score) => score > 0))
  assert.ok(new Set(scores).size >= 2)
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i]! <= scores[i - 1]! + 1e-9)
})

// ——— a judge that fails ———

test('a judge that times out has no opinion, and the recall goes on', async () => {
  const engine = engineOver(memoryGraph(), { verify: async () => { throw new DOMException('the request timed out', 'TimeoutError') }, log: () => {} })
  await engine.remember(say('marker9 the deployment checklist'))
  assert.ok((await engine.recall(ask('marker9', { limit: 10 }))).items.length > 0)
})

test('a caller who stops the recall while it judges is told so', async () => {
  const stop = new AbortController(), seen = 'the judge saw that the caller stopped', engine = engineOver(memoryGraph(), { verify: async () => { stop.abort(new Error(seen)); throw stop.signal.reason } })
  await engine.remember(say('marker9 the deployment checklist'))
  await assert.rejects(engine.recall(ask('marker9', { limit: 10 }), { signal: stop.signal }), { message: seen })
})

// ——— what a verdict does to the page ———

const facts = ['deployment note one covers response caching', 'deployment note two covers index rebuilds', 'deployment note three covers schema migrations', 'deployment note four covers rollback drills']
const endorsing = (...wanted: string[]): Verify => async ({ candidates }) => {
  const relevantIds = candidates.filter(({ headline }) => wanted.includes(headline)).map(({ id }) => id)
  return relevantIds.length === 0 ? nothingRelevant : { relevantIds, judged: true }
}
async function judged(verify: Verify | undefined, limit: number, { options, exact, explain }: { options?: GraphOptions; exact?: string; explain?: boolean } = {}): Promise<MemoryRecall> {
  const engine = engineOver(sqliteGraph(), { verify }, options)
  for (const fact of facts) await engine.remember(say(fact))
  if (exact !== undefined) await engine.remember(say(exact, { grade: 'authoritative' }))
  return engine.recall(ask('deployment note', { limit, explain }))
}
/** The page without a judge. */
const ordinary = async (): Promise<[string, string, string, string]> => {
  const page = headlines(await judged(undefined, 10))
  assert.equal(page.length, 4)
  return page as [string, string, string, string]
}
const fuse: GraphOptions = { verdictCombination: 'fuse' }

test('what it endorses comes first, and nothing is left out', async () => {
  const [first, second, third, fourth] = await ordinary()
  assert.deepEqual(headlines(await judged(endorsing(third), 10)), [third, first, second, fourth])
})

test('what it endorses past the limit gets onto the page', async () => {
  const [, , , fourth] = await ordinary(), page = headlines(await judged(endorsing(fourth), 2))
  assert.equal(page.length, 2)
  assert.equal(page[0], fourth)
})

test('a judge that endorses what comes first anyway changes nothing', async () => {
  const page = await ordinary()
  assert.deepEqual(headlines(await judged(endorsing(page[0]), 10)), page)
})

test('a judge that filters and rejects everything leaves no items, and says that nothing answers', async () => {
  const recalled = await judged(endorsing('no entry carries this headline'), 10, { options: { verificationFilters: true } })
  assert.deepEqual(recalled.items, [])
  assert.equal(recalled.answered, false)
})

test('by default what answers is put before the rest', () => assert.equal(resolveOptions().verdictCombination, 'partition'))

test('fused, what ranks low and is endorsed doesn\'t take the place of the first', async () => {
  const [first, , , fourth] = await ordinary()
  assert.equal(headlines(await judged(endorsing(fourth), 10))[0], fourth)
  const fused = headlines(await judged(endorsing(fourth), 10, { options: fuse }))
  assert.deepEqual(fused.slice(0, 2), [first, fourth])
  assert.equal(fused.length, 4)
})

test('fused, what it endorses past the limit still gets onto the page', async () => {
  const [, , , fourth] = await ordinary(), page = headlines(await judged(endorsing(fourth), 2, { options: fuse }))
  assert.equal(page.length, 2)
  assert.ok(page.includes(fourth))
})

test('fused, a judge that endorses the first changes nothing', async () => {
  const page = await ordinary()
  assert.deepEqual(headlines(await judged(endorsing(page[0]), 10, { options: fuse })), page)
})

test('without a judge it makes no difference how a verdict counts', async () => {
  assert.deepEqual(headlines(await judged(undefined, 10, { options: fuse })), await ordinary())
})

test('fused and filtering, the page is filled with what it endorses', async () => {
  const [, , third, fourth] = await ordinary()
  assert.deepEqual(headlines(await judged(endorsing(third, fourth), 2, { options: { ...fuse, verificationFilters: true } })), [third, fourth])
})

test('fused and filtering, what was pulled onto the page is explained before the reserved places', async () => {
  const [, , , fourth] = await ordinary(), exact = 'the deployment freeze starts on friday'
  const recalled = await judged(endorsing(fourth), 2, { options: { ...fuse, verificationFilters: true }, exact, explain: true })
  assert.deepEqual(headlines(recalled), [fourth, exact])
  assert.deepEqual(refs(recalled).map(({ id }) => only(recalled.candidates!.filter((candidate) => candidate.reference.id === id)).position), [2, 3])
})

test('fused, an endorsement that isn\'t on the page doesn\'t make it an answer', async () => {
  const [first, , , fourth] = await ordinary(), recalled = await judged(endorsing(fourth), 1, { options: fuse })
  assert.deepEqual(headlines(recalled), [first])
  assert.equal(recalled.answered, false)
})

// ——— what is learned of it ———

test('a recall says whether a judge found an answer, and nothing where there was none', async () => {
  const store = memoryGraph(), judge = oracle(), engine = engineOver(store, { verify: judge.verify }), reference = await refOf(engine, 'the deploy pipeline needs approval')
  const answered = async (parts?: GraphParts) => {
    const recalled = await engineOver(store, parts).recall(ask('deploy'))
    assert.ok(recalled.items.length > 0)
    return recalled.answered
  }
  judge.teach('deploy', [reference])
  assert.equal(await answered({ verify: judge.verify }), true)
  judge.teach('deploy', [])
  assert.equal(await answered({ verify: judge.verify }), false)
  assert.equal(await answered(), undefined)
})

test('an entry it rejects is noted as a failure, and not refreshed', async () => {
  const store = memoryGraph(), judge = oracle(), engine = engineOver(store, { forgetting: dsr({ reinforceGain: 2 }), verify: judge.verify })
  const kept = await refOf(engine, 'the deploy pipeline needs approval'), dropped = await refOf(engine, 'the deploy rota changes monthly')
  for (let i = 0; i < 6; i++) await engine.remember(say(`unrelated filler entry number ${i}`))
  judge.teach('deploy', [kept])
  const before = await nodeAt(store, dropped)
  assert.ok(refs(await engine.recall(ask('deploy', { limit: 10 }))).some(({ id }) => id === dropped.id))
  const verdictOn = ({ id }: { id: string }) => only(store.reviews('e').filter((row) => row.nodeId === Number(id))).verified
  assert.equal(verdictOn(dropped), false)
  assert.equal(verdictOn(kept), true)
  const after = await nodeAt(store, dropped)
  close(after.ages.ordinal, before.ages.ordinal, 9)
  close(after.stability, before.stability, 9)
  assert.ok(store.get('e', idOf(kept))!.stability > 20)
})

test('without a judge every use is noted as not judged, and not as a failure', async () => {
  const store = memoryGraph(), engine = engineOver(store, { forgetting: dsr({ reinforceGain: 2 }) })
  await engine.remember(say('the deploy pipeline needs approval'))
  assert.ok((await engine.recall(ask('deploy', { limit: 10 }))).items.length > 0)
  assert.deepEqual(store.reviews('e').map((row) => row.verified), [undefined])
})
