// The order of what a recall found: by ranks, by a product, and by two rankings together.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { compositeRanking, multiplicative, rankFusion, type Candidate, type CompositeRankingOptions, type RankFusionOptions, type Ranking } from '../../../src/core/policies/index.ts'
import { competitionRanks } from '../../../src/core/policies/ranking.ts'
import { rankIn } from '../../../src/core/records.ts'
import { rankingContract } from './contracts.ts'
import { candidateOf, close, within } from './helpers.ts'

const context = { limit: 10, engine: 'test' }, most = Number.MAX_VALUE
const rank = (ranking: Ranking, ...found: Candidate[]) => ranking(found, context)
const idsOf = (ranked: ReturnType<Ranking>) => ranked.map(({ candidate }) => candidate.node.id)
const scoreOf = (ranked: ReturnType<Ranking>, id: number) => ranked.find(({ candidate }) => candidate.node.id === id)!.score
/** Only the score of 2 can be a finite number here. */
const keepsTheHealthy = (ranked: ReturnType<Ranking>) => {
  assert.ok(ranked.every(({ score }) => Number.isFinite(score)))
  assert.ok(idsOf(ranked).includes(2))
}
const refuses = (make: (options: Record<string, number>) => unknown, name: string, values: number[]) => {
  for (const value of values) test(`${make.name} ${name} ${value} is refused`, () => assert.throws(() => make({ [name]: value }), (error) => error instanceof ArgumentRangeError && error.message.includes(name)))
}
const takes = (make: (options: Record<string, number>) => unknown, name: string, values: number[]) => {
  for (const value of values) test(`${make.name} ${name} ${value} is taken`, () => assert.doesNotThrow(() => make({ [name]: value })))
}
const badWeights = [-0.1, -1, NaN, Infinity, -Infinity], badFloors = [-0.1, 1, 2, NaN, Infinity, -Infinity]

// ——— by ranks ———

rankingContract('rankFusion', rankFusion())

test('a weighted sum that overflows does not empty a healthy recall', () => {
  const ranking = rankFusion({ k: 0.5, relevanceWeight: most, retrievabilityWeight: most, salienceWeight: 0, hopWeight: 0 })
  keepsTheHealthy(rank(ranking, candidateOf(1, { relevance: 0.9, retrievability: 0.9 }), candidateOf(2, { relevance: 0.5, retrievability: 0.5 })))
})

test('a score is the weighted sum of the reciprocal ranks', () => {
  const ranked = rank(rankFusion({ salienceWeight: 1 }), candidateOf(1, { relevance: 0.9, retrievability: 0.3, hop: 2, signals: { salience: 5 } }), candidateOf(2, { relevance: 0.6, retrievability: 0.9, signals: { salience: 3 } }),
    candidateOf(3, { relevance: 0.1, retrievability: 0.5, hop: 1, signals: { salience: 1 } }))
  close(scoreOf(ranked, 2), 2 / 61 + 2 / 62, 9)
  assert.equal(idsOf(ranked)[0], 2)
})

test('over forty candidates the scores stay within a factor of two', () => {
  const ranked = rank(rankFusion(), ...Array.from({ length: 40 }, (_, i) => candidateOf(i + 1, { relevance: 40 - i, retrievability: 40 - i, hop: i, signals: { salience: 40 - i } })))
  assert.equal(ranked.length, 40)
  within(ranked[0]!.score / ranked.at(-1)!.score, 1.5, 2)
})

test('what wins by every signal comes first, and what loses by every one comes last', () => {
  const ranked = rank(rankFusion(), candidateOf(3, { relevance: 0.1, retrievability: 0.1, hop: 6, signals: { salience: 1 } }), candidateOf(2, { relevance: 0.5, retrievability: 0.5, hop: 3, signals: { salience: 3 } }),
    candidateOf(1, { relevance: 0.9, retrievability: 0.9, signals: { salience: 5 } }))
  assert.deepEqual(idsOf(ranked), [1, 2, 3])
})

test('fewer hops come first', () => {
  const ranking = rankFusion({ hopWeight: 1, relevanceWeight: 0, retrievabilityWeight: 0, salienceWeight: 0 })
  assert.equal(idsOf(rank(ranking, candidateOf(2, { hop: 5 }), candidateOf(1)))[0], 1)
})

test('signals that are all alike change nothing of the order', () => {
  const found = [1, 2, 3, 4, 5].map((id) => candidateOf(id, { relevance: 6 - id, retrievability: 6 - id }))
  assert.deepEqual(idsOf(rank(rankFusion({ salienceWeight: 1, hopWeight: 1 }), ...found)), [1, 2, 3, 4, 5])
  assert.deepEqual(idsOf(rank(rankFusion({ relevanceWeight: 1, retrievabilityWeight: 1, salienceWeight: 0, hopWeight: 0 }), ...found)), [1, 2, 3, 4, 5])
})

test('equal values share a rank, and the next one skips the places they took', () => {
  const ranked = rank(rankFusion({ relevanceWeight: 1, retrievabilityWeight: 0, salienceWeight: 0, hopWeight: 0 }), ...[0.9, 0.9, 0.5, 0.1].map((relevance, i) => candidateOf(i + 1, { relevance })))
  assert.equal(scoreOf(ranked, 1), scoreOf(ranked, 2))
  close(scoreOf(ranked, 3), 1 / 63, 9)
  close(scoreOf(ranked, 4), 1 / 64, 9)
})

test('competitionRanks ranks either way, with NaN below every number', () => {
  assert.deepEqual(competitionRanks([0.5, 0.9, 0.5, 0.1], false), [2, 1, 2, 4])
  assert.deepEqual(competitionRanks([0.5, 0.9, 0.5, 0.1], true), [2, 4, 2, 1])
  assert.deepEqual(competitionRanks([NaN, 1, -Infinity, NaN], false), [3, 1, 2, 3])
  assert.deepEqual(competitionRanks([NaN, 1, -Infinity, NaN], true), [1, 4, 3, 1])
  assert.deepEqual(competitionRanks([], true), [])
})

test('a candidate whose retention or relevance is no number is left out even without a floor', () => {
  assert.deepEqual(idsOf(rank(rankFusion(), candidateOf(1, { retrievability: NaN }), candidateOf(2))), [2])
  assert.deepEqual(idsOf(rank(rankFusion(), candidateOf(1, { relevance: NaN }), candidateOf(2, { relevance: 0.5 }))), [2])
})

test('the defaults of rankFusion are 60, weights of one except salience and diagnosticity, and no floor', () => {
  const found = [1, 2, 3, 4].map((i) => candidateOf(i, { relevance: i, retrievability: 1 / i, hop: i % 3, degree: i, signals: { salience: 5 - i } }))
  assert.deepEqual(rank(rankFusion(), ...found), rank(rankFusion({ k: 60, relevanceWeight: 1, retrievabilityWeight: 1, salienceWeight: 0, hopWeight: 1, diagnosticityWeight: 0, relativeFloor: 0 }), ...found))
})

for (const [off, field] of [['relevanceWeight', 'relevance'], ['retrievabilityWeight', 'retrievability'], ['salienceWeight', 'signals'], ['hopWeight', 'hop'], ['diagnosticityWeight', 'degree']] as const) {
  test(`a signal with ${off} zero is not ranked`, () => {
    let reads = 0
    const counted = <T extends object>(of: T): T => (field in of ? Object.defineProperty(of, field, { get: () => { reads++; return field === 'signals' ? {} : 1 } }) : of)
    const found = Array.from({ length: 100 }, (_, i) => { const candidate = candidateOf(i + 1); return counted({ ...candidate, node: counted(candidate.node) }) })
    const readsOf = (options: RankFusionOptions) => { reads = 0; rank(rankFusion({ salienceWeight: 1, diagnosticityWeight: 1, ...options }), ...found); return reads }
    assert.ok(readsOf({}) - readsOf({ [off]: 0 }) >= 100)
  })
}

refuses(rankFusion, 'k', [0, -1, NaN, Infinity, -Infinity])
takes(rankFusion, 'k', [0.001, 1000])
for (const weight of ['relevanceWeight', 'retrievabilityWeight', 'salienceWeight', 'hopWeight', 'diagnosticityWeight']) refuses(rankFusion, weight, badWeights)
refuses(rankFusion, 'relativeFloor', badFloors)
takes(rankFusion, 'relativeFloor', [0])
takes(rankFusion, 'salienceWeight', [0])

test('all weights of rankFusion at zero are refused, and one above it is enough', () => {
  const off = { relevanceWeight: 0, retrievabilityWeight: 0, salienceWeight: 0, hopWeight: 0 }
  assert.throws(() => rankFusion(off), ArgumentError)
  assert.equal(rank(rankFusion({ ...off, hopWeight: 1 }), candidateOf(1)).length, 1)
})

const byDegree = { diagnosticityWeight: 1, relevanceWeight: 0, retrievabilityWeight: 0, salienceWeight: 0, hopWeight: 0 }
test('the number of links changes nothing by default', () => {
  const ranked = rank(rankFusion(), candidateOf(1, { degree: 50 }), candidateOf(2, { degree: 1 }))
  close(ranked[0]!.score, ranked[1]!.score, 12)
})
test('with a diagnosticityWeight one with many links comes after one with few', () => {
  const ranked = rank(rankFusion(byDegree), candidateOf(1, { degree: 50 }), candidateOf(2, { degree: 1 }))
  assert.equal(idsOf(ranked)[0], 2)
  assert.ok(ranked[0]!.score > ranked[1]!.score)
})
test('one without links comes first then', () => assert.equal(idsOf(rank(rankFusion(byDegree), candidateOf(1, { degree: 9 }), candidateOf(2, { degree: 0 })))[0], 2))

// ——— by the ranks in each channel ———

const byChannels = rankFusion({ retrievabilityWeight: 0, hopWeight: 0 })
const found = (id: number, relevance: number, retrievability: number, ...ranks: [source: string, rank: number][]) => candidateOf(id, { relevance, retrievability, ranks: ranks.map(([source, rank]) => ({ source, rank })) })

test('what one channel finds first is not beaten by a late find of another that only has larger values', () => {
  assert.equal(idsOf(rank(byChannels, found(1, 0.9, 0.5, ['lexical', 9]), found(2, 0.74, 0.5, ['semantic', 1])))[0], 2)
})
test('what two channels find comes before what one of them finds', () => {
  assert.equal(idsOf(rank(byChannels, found(2, 0.5, 0.5, ['lexical', 1]), found(1, 0.5, 0.5, ['lexical', 1], ['semantic', 1])))[0], 1)
})
test('what no channel found gets nothing for its relevance and stays', () => assert.deepEqual(idsOf(rank(byChannels, found(1, 0.9, 0.9), found(2, 0.1, 0.1, ['lexical', 1]))), [2, 1]))
test('where nothing has a rank the relevance itself orders', () => assert.deepEqual(idsOf(rank(rankFusion(), found(1, 0.2, 0.9), found(2, 0.95, 0.1))), [2, 1]))

test('the rank in a channel is found by its name', () => {
  const ranks = [{ source: 'lexical', rank: 3 }, { source: 'semantic', rank: 1 }]
  assert.equal(rankIn(ranks, 'semantic'), 1)
  assert.equal(rankIn(ranks, 'lexical'), 3)
  assert.equal(rankIn(ranks, 'subject'), undefined)
  assert.equal(rankIn([], 'lexical'), undefined)
})

// ——— by a product ———

rankingContract('multiplicative', multiplicative({ salienceRankWeight: 0.3 }))

test('a salience boost that overflows does not empty a healthy recall', () => {
  keepsTheHealthy(rank(multiplicative({ salienceRankWeight: most }), candidateOf(1, { signals: { salience: 10 } }), candidateOf(2, { relevance: 0.9, retrievability: 0.9 })))
})
test('a score is the product of all four', () => {
  close(rank(multiplicative({ hopAttenuation: 0.5, salienceRankWeight: 0 }), candidateOf(1, { relevance: 0.8, retrievability: 0.5, hop: 2 }))[0]!.score, 0.1, 9)
})
test('what nothing was asked of counts as relevant', () => {
  close(rank(multiplicative(), candidateOf(1, { relevance: 0, retrievability: 0.5, hop: 1, matched: undefined }))[0]!.score, 0.25, 9)
  close(rank(multiplicative(), candidateOf(1, { relevance: 0, retrievability: 0.5, hop: 1, matched: false }))[0]!.score, 0, 9)
})
test('every hop counts again', () => {
  const ranked = rank(multiplicative({ hopAttenuation: 0.5, relativeFloor: 0 }), candidateOf(1), candidateOf(2, { hop: 2 }))
  close(scoreOf(ranked, 1), 1, 9)
  close(scoreOf(ranked, 2), 0.25, 9)
})
test('salience changes nothing by default, and lifts an entry once it has a weight', () => {
  const both = [candidateOf(1, { retrievability: 0.5, signals: { salience: 4 } }), candidateOf(2, { retrievability: 0.5 })], ranked = rank(multiplicative(), ...both)
  close(scoreOf(ranked, 1), scoreOf(ranked, 2), 9)
  assert.equal(idsOf(rank(multiplicative({ salienceRankWeight: 1 }), ...both))[0], 1)
})
test('the floor leaves out what is far below the best', () => {
  assert.deepEqual(idsOf(rank(multiplicative({ relativeFloor: 0.1 }), candidateOf(1), candidateOf(2, { retrievability: 0.01 }))), [1])
})
test('a floor of zero keeps all that score above zero or at it, and nothing below', () => {
  const ranking = multiplicative({ relativeFloor: 0 })
  assert.equal(rank(ranking, candidateOf(1), candidateOf(2, { retrievability: 0.0001 })).length, 2)
  assert.deepEqual(idsOf(rank(ranking, ...[-0.5, 0.5, 0].map((relevance, i) => candidateOf(i + 1, { relevance })))), [2, 3])
})
test('the defaults of multiplicative are 0.5 per hop, a floor of 0.02 and no salience', () => {
  const all = [1, 2, 3, 4].map((i) => candidateOf(i, { retrievability: 0.07 ** (i - 1), hop: i % 3, signals: { salience: i } })), ranked = rank(multiplicative(), ...all)
  assert.deepEqual(ranked, rank(multiplicative({ hopAttenuation: 0.5, relativeFloor: 0.02, salienceRankWeight: 0 }), ...all))
  assert.ok(ranked.length < all.length)
})
refuses(multiplicative, 'hopAttenuation', [0, -0.5, 1.5, NaN, Infinity, -Infinity])
takes(multiplicative, 'hopAttenuation', [0.01, 1])
refuses(multiplicative, 'relativeFloor', badFloors)
takes(multiplicative, 'relativeFloor', [0])
refuses(multiplicative, 'salienceRankWeight', [-0.1, -1e-9, NaN, Infinity, -Infinity])
takes(multiplicative, 'salienceRankWeight', [0])

// ——— two together ———

const composite = (options?: CompositeRankingOptions) => compositeRanking([multiplicative(), rankFusion()], options)
/** Ranks what it knows in this order, with these scores. */
const as = (...order: [id: number, score: number][]): Ranking => (candidates) => order.flatMap(([id, score]) => candidates.filter(({ node }) => node.id === id).map((candidate) => ({ candidate, score })))
const three = [candidateOf(1), candidateOf(2), candidateOf(3)], rising = as([3, 100], [2, 50], [1, 10]), falling = as([1, 100], [2, 50], [3, 10])

rankingContract('compositeRanking', composite())

test('a combined sum that overflows does not empty a healthy recall', () => {
  const order = as([1, 1], [2, 0.5])
  keepsTheHealthy(rank(compositeRanking([order, order], { k: 0.5, primaryWeight: most, secondaryWeight: most }), candidateOf(1), candidateOf(2)))
})
test('the combined order differs from that of either', () => {
  const ids = idsOf(rank(compositeRanking([falling, rising]), ...three))
  assert.notDeepEqual(ids, idsOf(rank(falling, ...three)))
  assert.notDeepEqual(ids, idsOf(rank(rising, ...three)))
})
test('which of them is the first one matters where it has more weight', () => {
  const options = { primaryWeight: 2, secondaryWeight: 1 }
  assert.deepEqual(idsOf(rank(compositeRanking([falling, rising], options), ...three)), [1, 2, 3])
  assert.deepEqual(idsOf(rank(compositeRanking([rising, falling], options), ...three)), [3, 2, 1])
})
test('where all are alike the later entry comes first', () => {
  const ranked = rank(composite(), ...three, candidateOf(4))
  for (const { score } of ranked) close(score, ranked[0]!.score, 12)
  assert.deepEqual(idsOf(ranked), [4, 3, 2, 1])
})
test('the second one can decide what the first one cannot tell apart', () => {
  assert.equal(idsOf(rank(compositeRanking([multiplicative(), rankFusion({ salienceWeight: 1 })]), candidateOf(1, { signals: { salience: 10 } }), candidateOf(2)))[0], 1)
})
test('what the floor of one leaves out is still ranked', () => {
  const strict = multiplicative({ relativeFloor: 0.5 }), both = [candidateOf(1), candidateOf(2, { retrievability: 0.001 })]
  assert.deepEqual(idsOf(rank(strict, ...both)), [1])
  assert.deepEqual(idsOf(rank(compositeRanking([strict, rankFusion()]), ...both)), [1, 2])
})
test('one that leaves everything out changes nothing', () => assert.deepEqual(idsOf(rank(compositeRanking([as(), falling]), ...three)), [1, 2, 3]))
test('a missing ranking is refused', () => {
  const missing = undefined as unknown as Ranking
  assert.throws(() => compositeRanking([missing, rankFusion()]), ArgumentError)
  assert.throws(() => compositeRanking([multiplicative(), missing]), ArgumentError)
})
refuses(composite, 'k', [0, -1, NaN, Infinity, -Infinity])
takes(composite, 'k', [0.001, 1000])
refuses(composite, 'primaryWeight', badWeights)
refuses(composite, 'secondaryWeight', badWeights)
takes(composite, 'secondaryWeight', [0])
refuses(composite, 'relativeFloor', badFloors)
test('both weights at zero are refused, and one above it is enough', () => {
  assert.throws(() => composite({ primaryWeight: 0, secondaryWeight: 0 }), ArgumentError)
  assert.equal(rank(composite({ primaryWeight: 0, secondaryWeight: 1 }), candidateOf(1)).length, 1)
})
test('the defaults of compositeRanking are 60, weights of one and no floor', () => {
  const all = [1, 2, 3, 4].map((i) => candidateOf(i, { retrievability: 1 / i, relevance: i }))
  assert.deepEqual(rank(composite(), ...all), rank(composite({ k: 60, primaryWeight: 1, secondaryWeight: 1, relativeFloor: 0 }), ...all))
})
test('a misspelled option is refused by each of them', () => {
  for (const make of [rankFusion, multiplicative, composite] as ((options: object) => Ranking)[]) assert.throws(() => make({ floor: 0.5 }), ArgumentError)
})
