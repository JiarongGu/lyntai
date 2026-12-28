// `explain`: what became of every candidate of a recall.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { graphMemory, type GraphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { lexicalSeeds, nothingRelevant, rankFusion, semanticSeeds, type Ranking, type Verify } from '../../../src/core/policies/index.ts'
import { rankIn, refKey, type CandidateOutcome, type RecallCandidate, type SeedRank } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { cosine, memoryVectors } from '../../../src/core/vectors.ts'
import { staticEngine, wordEmbedder } from '../engine-fakes.ts'
import { close } from '../policies/helpers.ts'
import { ask, byWrites, headlines, only, refOf, refs, say, sqliteGraph } from './helpers.ts'

const query = 'deployment note'
const facts = ['deployment note one covers response caching', 'deployment note two covers index rebuilds', 'deployment note three covers schema migrations', 'deployment note four covers rollback drills']
async function filled({ name = 'explain', store = sqliteGraph(), options, parts }: { name?: string; store?: GraphStore; options?: GraphOptions; parts?: GraphParts } = {}): Promise<GraphMemory> {
  const engine = graphMemory(name, store, options, { ...byWrites, ...parts })
  for (const fact of facts) await engine.remember(say(fact))
  return engine
}
const those =(candidates: readonly RecallCandidate[] | undefined, outcome: CandidateOutcome): RecallCandidate[] => candidates!.filter((candidate) => candidate.outcome === outcome)
const isNamed = (some: readonly { reference: { id: string } }[], { reference }: RecallCandidate): boolean => some.some((one) => one.reference.id === reference.id)

test('by default nothing is told', async () => {
  const recalled = await (await filled()).recall(ask(query, { limit: 2 }))
  assert.ok(recalled.items.length > 0)
  assert.ok(!('candidates' in recalled))
})

test('explaining doesn\'t change what a recall returns', async () => {
  const plain = await (await filled()).recall(ask(query, { limit: 2 })), { candidates, ...explained } = await (await filled()).recall(ask(query, { limit: 2, explain: true }))
  assert.deepEqual(headlines(explained), headlines(plain))
  assert.deepEqual(explained.ran, plain.ran)
  assert.equal(explained.answered, plain.answered)
  assert.ok(candidates)
})

test('a candidate past the limit is told to be cut by it', async () => {
  const { items, candidates } = await (await filled()).recall(ask(query, { limit: 2, explain: true })), cut = those(candidates, 'cut-by-limit')
  assert.equal(candidates!.length, facts.length)
  assert.equal(those(candidates, 'returned').length, 2)
  assert.deepEqual(cut.map((candidate) => candidate.position), [3, 4])
  for (const candidate of cut) {
    assert.notEqual(rankIn(candidate.ranks, 'lexical'), undefined)
    assert.ok(!isNamed(items, candidate))
  }
})

test('an item that was returned has its rank, its distance, its score and its place', async () => {
  const recalled = await (await filled()).recall(ask(query, { limit: 2, explain: true })), returned = those(recalled.candidates, 'returned')
  assert.deepEqual(returned.map((candidate) => candidate.reference), refs(recalled))
  assert.deepEqual(returned.map((candidate) => candidate.position), [1, 2])
  for (const { ranks, hop, score, verified } of returned) {
    assert.ok(rankIn(ranks, 'lexical')! >= 1)
    assert.equal(hop, 0)
    assert.notEqual(score, undefined)
    assert.equal(verified, undefined)
  }
})

test('each rank has the value that its channel ranked by', async () => {
  const embedder = wordEmbedder(), vectors = memoryVectors(), engine = await filled({ parts: { embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors })] } })
  const { items, candidates } = await engine.recall(ask(query, { explain: true, detail: 'full' })), [asked, ...embedded] = (await embedder.embed([query, ...facts], 'document')).map((vector) => Float32Array.from(vector))
  const vectorOf = new Map(items.map((item) => [item.reference.id, embedded[facts.indexOf(item.content!)]!])), bySource = new Map<string, SeedRank[]>()
  for (const { reference, ranks } of candidates!) {
    for (const rank of ranks) {
      if (rank.source === 'semantic') close(rank.relevance!, Math.min(Math.max(cosine(asked!, vectorOf.get(reference.id)!), 0), 1), 6)
      bySource.set(rank.source, [...bySource.get(rank.source) ?? [], rank])
    }
  }
  assert.deepEqual([...bySource.keys()].sort(), ['lexical', 'semantic'])
  for (const ranks of bySource.values()) {
    assert.ok(ranks.every((rank) => rank.relevance !== undefined))
    assert.deepEqual(ranks.toSorted((a, b) => a.rank - b.rank).map((rank) => rank.relevance), ranks.toSorted((a, b) => b.relevance! - a.relevance!).map((rank) => rank.relevance))
  }
})

test('what was reached over a link says how far away it is, and names no channel', async () => {
  const engine = await filled(), stranger = await refOf(engine, 'an unrelated remark about lunch'), anchor = refs(await engine.recall(ask(query, { limit: 1 })))[0]!
  await engine.link(anchor, stranger, { symmetric: true })
  const { candidates } = await engine.recall(ask(query, { limit: 10, explain: true })), neighbour = only(candidates!.filter((candidate) => candidate.reference.id === stranger.id))
  assert.equal(neighbour.hop, 1)
  assert.deepEqual(neighbour.ranks, [])
})

test('a candidate that the ranking left out is told to be, without a score', async () => {
  const dropping: Ranking = (candidates, context) => rankFusion()(candidates.filter(({ node }) => node.headline !== facts[0]), context)
  const { items, candidates } = await (await filled({ parts: { ranking: dropping } })).recall(ask(query, { limit: 10, explain: true })), floored = only(those(candidates, 'floored'))
  assert.equal(floored.score, undefined)
  assert.equal(floored.position, undefined)
  assert.ok(!isNamed(items, floored))
})

test('what a judge left out is told, with what it said of each', async () => {
  const verify: Verify = async ({ candidates }) => {
    const relevantIds = candidates.filter((candidate) => candidate.headline === facts[2]).map(({ id }) => id)
    return relevantIds.length === 0 ? nothingRelevant : { relevantIds, judged: true }
  }
  const { candidates } = await (await filled({ options: { verificationFilters: true }, parts: { verify } })).recall(ask(query, { limit: 10, explain: true }))
  assert.equal(only(candidates!.filter((candidate) => candidate.verified === true)).outcome, 'returned')
  assert.deepEqual(candidates!.filter((candidate) => candidate.verified === false).map((candidate) => candidate.outcome), Array.from({ length: facts.length - 1 }, () => 'filtered-by-verifier'))
})

test('a candidate that didn\'t fit the character budget is told to be cut by it', async () => {
  const { items, candidates } = await (await filled()).recall(ask(query, { limit: 10, charBudget: 50, explain: true }))
  only(items)
  assert.equal(those(candidates, 'cut-by-budget').length, facts.length - 1)
})

test('a recall that found nothing explains itself with an empty list', async () => {
  const recalled = await graphMemory('explain', sqliteGraph(), undefined, byWrites).recall(ask(query, { explain: true }))
  assert.deepEqual(recalled.items, [])
  assert.deepEqual(recalled.candidates, [])
})

test('a composite passes on the candidates of its members, and tells what it cut itself', async () => {
  const store = sqliteGraph(), blend = compositeMemory('blend', [await filled({ name: 'blend/a', store }), await filled({ name: 'blend/b', store })])
  const recalled = await blend.recall(ask(query, { limit: 2, explain: true })), candidates = recalled.candidates!
  assert.equal(candidates.length, 2 * facts.length)
  for (const name of ['blend/a', 'blend/b']) assert.equal(candidates.filter((candidate) => candidate.reference.engine === name).length, facts.length)
  assert.deepEqual(those(candidates, 'returned').map((candidate) => refKey(candidate.reference)).sort(), refs(recalled).map(refKey).sort())
  assert.equal(those(candidates, 'cut-by-limit').length, 2 * facts.length - 2)
})

test('a composite whose members can\'t explain says nothing', async () => {
  const blend = compositeMemory('blend', [staticEngine('blend/x', [{ reference: { engine: 'blend/x', id: '1' }, headline: 'h', content: 'h', grade: 'associative', relevance: 1, retrievability: 1, degree: 0 }])])
  const recalled = await blend.recall({ taskKey: 't', query: 'h', explain: true })
  only(recalled.items)
  assert.ok(!('candidates' in recalled))
})
