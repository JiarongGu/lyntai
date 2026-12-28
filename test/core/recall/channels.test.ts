// What each channel says of an entry, and what is said of one that no channel found.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { resolveOptions } from '../../../src/core/graph/options.ts'
import type { Embedder } from '../../../src/core/models.ts'
import { lexicalSeeds, multiplicative, semanticSeeds, subjectSeeds, type Candidate, type Ranking, type SeedSource } from '../../../src/core/policies/index.ts'
import { rankIn } from '../../../src/core/records.ts'
import type { GraphNode, GraphStore } from '../../../src/core/store.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { annotatorOf, ask, idOf, only, probe, refOf, refs, say, sqliteGraph, withoutSequence } from './helpers.ts'

const rankOf = (candidate: Candidate, source = 'lexical'): number | undefined => rankIn(candidate.ranks, source)
const betas = async (engine: GraphMemory) => { for (const content of ['beta gamma delta epsilon', 'beta gamma', 'beta']) await engine.remember(say(content)) }
const relevances = (nodes: GraphNode[]): Set<number> => new Set(nodes.map((node) => node.relevance))

test('what is found by words is ranked by the relevance the store gives it', async () => {
  const store = sqliteGraph(), found = probe(), engine = graphMemory('e', store, undefined, { ranking: found.ranking })
  await betas(engine)
  await engine.recall(ask('beta gamma', { limit: 10 }))
  const seeded = await store.seed('e', 't', 's', 'beta gamma', 10 * resolveOptions().candidateMultiplier)
  assert.equal(seeded.length, 3)
  assert.ok(relevances(seeded).size > 1)
  for (const [i, node] of seeded.toSorted((a, b) => b.relevance - a.relevance).entries()) assert.equal(rankOf(found.of(node.id)), i + 1)
})

test('a channel whose matches are all alike gives no ranks', async () => {
  const flat = memoryGraph(), graded = sqliteGraph(), ofFlat = probe(), ofGraded = probe()
  for (const [store, { ranking }] of [[flat, ofFlat], [graded, ofGraded]] as const) {
    const engine = graphMemory('e', store, undefined, { ranking })
    await betas(engine)
    await engine.recall(ask('beta gamma', { limit: 10 }))
  }
  assert.equal(relevances(flat.seed('e', 't', 's', 'beta gamma', 40)).size, 1)
  assert.ok(relevances(await graded.seed('e', 't', 's', 'beta gamma', 40)).size > 1)
  assert.ok(ofFlat.seen.length > 0 && ofFlat.seen.every(({ ranks }) => ranks.length === 0))
  assert.ok(ofGraded.seen.some((candidate) => rankOf(candidate) !== undefined))
})

test('an authoritative entry that comes first by its grade and doesn\'t match has no rank by words', async () => {
  const store = memoryGraph(), found = probe(), engine = graphMemory('e', store, undefined, { ranking: found.ranking })
  const exact = await refOf(engine, 'the vault passphrase is kept off site', { grade: 'authoritative' }), matched = await refOf(engine, 'beta rollout begins monday')
  await engine.recall(ask('beta', { limit: 10 }))
  const seeded = store.seed('e', 't', 's', 'beta', 40)
  assert.equal(seeded[0]!.id, idOf(exact))
  assert.equal(seeded[0]!.matched, false)
  only(seeded.filter((node) => node.matched === true))
  assert.deepEqual(found.of(idOf(exact)).ranks, [])
  assert.equal(rankOf(found.of(idOf(matched))), 1)
})

/** One text and everything else, at right angles. */
const embedderOf = (text: string): Embedder => ({ model: 'scripted', embed: async (texts) => texts.map((one) => (one === text ? [1, 0] : [0, 1])) })

test('an entry that two channels found has the rank of both', async () => {
  const target = 'beta rollout begins monday', vectors = memoryVectors(), embedder = embedderOf(target), found = probe()
  const engine = graphMemory('e', memoryGraph(), undefined, { ranking: found.ranking, embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors })] })
  const both = await refOf(engine, target)
  await engine.remember(say('unrelated kitchen roster note'))
  await engine.recall(ask(target, { limit: 10 }))
  const candidate = found.of(idOf(both))
  assert.equal(rankOf(candidate), 1)
  assert.equal(rankOf(candidate, 'semantic'), 1)
  assert.equal(candidate.ranks.length, 2)
})

test('what was reached over a link has no ranks', async () => {
  const store = memoryGraph(), found = probe(), engine = graphMemory('e', store, { hops: 1 }, { ranking: found.ranking })
  const anchor = idOf(await refOf(engine, 'beta rollout begins monday')), walked = idOf(await refOf(engine, 'unrelated kitchen roster note'))
  store.linkMany('e', [{ from: anchor, to: walked, kind: 'resembles', weight: 1, symmetric: true }])
  await engine.recall(ask('beta', { limit: 10 }))
  assert.equal(found.of(walked).hop, 1)
  assert.deepEqual(found.of(walked).ranks, [])
  assert.notDeepEqual(found.of(anchor).ranks, [])
})

test('the default channels are by words and by subject, and not by meaning', async () => {
  const asked: string[] = [], embedder = embedderOf('x'), engine = graphMemory('e', memoryGraph(), undefined, { embedder, vectors: memoryVectors(), lenses: { all: { seeds: ({ name }) => { asked.push(name); return true } } } })
  await engine.recall(ask('anything', { lens: 'all' }))
  assert.deepEqual(asked.sort(), ['lexical', 'subject'])
})

test('the channel by subject reads five entries for each, and looks for 256 of them', async () => {
  const inner = memoryGraph(), limits: number[] = [], fact = 'she works as an anaesthetist'
  const store: GraphStore = {
    ...inner,
    knownSubjects(engine, taskKey, scope, limit) { limits.push(limit); return inner.knownSubjects(engine, taskKey, scope, limit) },
    nodesBySubject(engine, taskKey, scope, subject, limit) { limits.push(limit); return inner.nodesBySubject(engine, taskKey, scope, subject, limit) },
  }
  const engine = graphMemory('e', store, undefined, { annotate: annotatorOf({ [fact]: ['spouse'] }).annotate })
  await engine.remember(say(fact))
  limits.length = 0
  await engine.recall(ask('what does my spouse do'))
  assert.deepEqual(limits, [256, 5])
})

test('two channels of one name are refused, and not counted twice', () => {
  assert.throws(() => graphMemory('e', memoryGraph(), undefined, { seeds: [lexicalSeeds(), lexicalSeeds()] }), (error: Error) => error instanceof ArgumentError && error.message.includes('lexical'))
})

test('a channel that returns an entry twice gives it one rank', async () => {
  const store = memoryGraph(), found = probe(), id = idOf(await refOf(graphMemory('e', store), 'beta rollout begins monday'))
  const repeating: SeedSource = {
    name: 'repeating',
    async seed({ store: from, engine }) {
      const node = await from.get(engine, id), scored = node && { ...node, relevance: 0.9, matched: true }
      return scored ? [scored, scored] : []
    },
  }
  await graphMemory('e', store, undefined, { ranking: found.ranking, seeds: [repeating] }).recall(ask('beta', { limit: 10 }))
  assert.deepEqual(found.of(id).ranks, [{ source: 'repeating', rank: 1, relevance: 0.9 }])
})

test('a channel by subject that finds exactly one entry still gives it no rank', async () => {
  const fact = 'she works as an anaesthetist', found = probe(), engine = graphMemory('e', sqliteGraph(), undefined, { ranking: found.ranking, annotate: annotatorOf({ [fact]: ['spouse'] }).annotate, seeds: [subjectSeeds()] })
  const reference = await refOf(engine, fact), recalled = await engine.recall(ask('what does my spouse do', { limit: 10 })), candidate = only(found.seen)
  assert.deepEqual(refs(recalled), [reference])
  assert.equal(candidate.node.id, idOf(reference))
  assert.equal(candidate.node.matched, undefined)
  assert.deepEqual(candidate.ranks, [])
})

test('entries that are alike share a rank, and the next one skips the places they took', async () => {
  const store = sqliteGraph(), found = probe(), seeding = graphMemory('e', store), ids: number[] = []
  for (const content of ['alpha', 'bravo', 'charlie']) ids.push(idOf(await refOf(seeding, content)))
  const [a, b, c] = ids as [number, number, number], scored = async (id: number, relevance: number): Promise<GraphNode> => ({ ...(await store.get('e', id))!, relevance, matched: true })
  const nodes = [await scored(c, 0.4), await scored(a, 0.9), await scored(b, 0.9)]
  await graphMemory('e', store, undefined, { ranking: found.ranking, seeds: [{ name: 'scored', seed: async () => nodes }] }).recall(ask('anything', { limit: 10 }))
  assert.deepEqual([a, b, c].map((id) => rankOf(found.of(id), 'scored')), [1, 1, 3])
})

// ——— what no channel found ———

async function linkedPair(ranking?: Ranking) {
  const store = memoryGraph(), engine = graphMemory('e', store, undefined, { ranking, linking: withoutSequence() })
  const anchor = await refOf(engine, 'alpha migration rollout begins'), walked = await refOf(engine, 'unrelated note about the kitchen roster')
  store.linkMany('e', [{ from: idOf(anchor), to: idOf(walked), kind: 'resembles', weight: 1, symmetric: true }])
  return { store, engine, anchor, walked }
}

test('an entry reached over a link says neither that it matched nor how well', async () => {
  const { store, anchor, walked } = await linkedPair()
  assert.equal(store.seed('e', 't', 's', 'alpha', 10)[0]!.id, idOf(anchor))
  const { node } = only(store.neighbours('e', 't', { ids: [idOf(anchor)], limitPerKind: 10 }).filter((one) => one.node.id === idOf(walked)))
  assert.equal(node.matched, undefined)
  assert.equal(node.relevance, 0)
})

test('an entry that matched comes before one that the query never did', async () => {
  const { engine, walked } = await linkedPair(), found = refs(await engine.recall(ask('alpha', { limit: 10 })))
  assert.ok(found.length > 0)
  assert.notDeepEqual(found[0], walked)
})

test('an entry reached over a link isn\'t lost where scores are multiplied', async () => {
  const { engine, walked } = await linkedPair(multiplicative())
  assert.ok(refs(await engine.recall(ask('alpha', { limit: 10 }))).some((reference) => reference.id === walked.id))
})
