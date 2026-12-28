// How well a memory recalls over a made-up history, and what each part of it is worth there. The numbers are of this corpus alone:
// they are here to show when something moves them.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { dsr, multiplicative, neutralSalience, perWrite, rankFusion, structuralSalience, type Ranking, type Salience } from '../../../src/core/policies/index.ts'
import type { MemoryRef } from '../../../src/core/records.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { defaultShape, expansionsOf, generateCorpus, idAnywhereIn, idOf, writesOf, type CorpusShape } from '../../corpus/corpus.ts'
import { qualityOf, replay, type NoiseShare, type RecallQuality } from '../../corpus/replay.ts'
import { wordEmbedder } from '../engine-fakes.ts'
import { close } from '../policies/helpers.ts'
import { byWrites, nodeAt, oracle, sqliteGraph } from './helpers.ts'

const limit = 10, seed = 4242
const told = (arms: Record<string, NoiseShare>): string => Object.entries(arms).map(([name, { miss, pollution }]) => `${name}: miss ${miss.toFixed(4)}, pollution ${pollution.toFixed(4)}`).join('; ')

test('the defaults recall as well as they did', async () => {
  const engine = graphMemory('default-guard', sqliteGraph(), undefined, { aging: [perWrite()], forgetting: dsr(), ranking: rankFusion() }), qualities: RecallQuality[] = []
  await replay(engine, generateCorpus(defaultShape, 12345), { limit, afterQuery: (query, recalled) => { qualities.push(qualityOf(recalled, query.relevantIds, limit, query.supportNeeded)) } })
  const average = (key: keyof RecallQuality) => qualities.reduce((sum, quality) => sum + quality[key], 0) / qualities.length, missRate = average('missRate'), pollutionRate = average('pollutionRate')
  assert.ok(Math.abs(missRate - 0.103448) < 0.002, `missRate ${missRate}`)
  assert.ok(Math.abs(pollutionRate - 0.857931) < 0.002, `pollutionRate ${pollutionRate}`)
})

// ——— salience ———

type Arm = 'plain' | 'vectors' | 'salience'
async function salienceArm(shape: Partial<CorpusShape>, arm: Arm): Promise<NoiseShare & { salientWrites: number }> {
  const store = memoryGraph(), engine = graphMemory('e', store, undefined, { ...byWrites, ...(arm !== 'plain' && { embedder: wordEmbedder(), vectors: memoryVectors() }), salience: [arm === 'salience' ? structuralSalience() : neutralSalience()] })
  let salientWrites = 0
  const share = await replay(engine, generateCorpus(shape, seed), { limit, idOf: idAnywhereIn, afterWrite: async (reference) => { if ((await nodeAt(store, reference)).signals.salience! > 1) salientWrites++ } })
  return { ...share, salientWrites }
}
const diverse: Partial<CorpusShape> = { noiseKind: 'diverse' }, tolerance = 0.02

test('salience doesn\'t keep junk of many kinds at the cost of what matters', async () => {
  const [tVectors, tSalience, dVectors, dSalience] = [await salienceArm({}, 'vectors'), await salienceArm({}, 'salience'), await salienceArm(diverse, 'vectors'), await salienceArm(diverse, 'salience')], table = told({ tVectors, tSalience, dVectors, dSalience })
  assert.ok(dSalience.salientWrites > 0, table)
  assert.equal(dVectors.salientWrites, 0)
  assert.ok(dSalience.miss - dVectors.miss <= tolerance, table)
  assert.ok(dSalience.pollution - dVectors.pollution <= tolerance, table)
  // on junk that a recall can reach at all it does bring more of it
  assert.ok(tSalience.pollution - tVectors.pollution > tolerance, table)
})

test('vectors move the quality of a recall here, and salience less', async () => {
  const [plain, vectors, salience] = [await salienceArm({}, 'plain'), await salienceArm({}, 'vectors'), await salienceArm({}, 'salience')], table = told({ plain, vectors, salience })
  assert.ok(vectors.miss - plain.miss > 0.1, table)
  assert.ok(Math.abs(salience.miss - vectors.miss) < Math.abs(vectors.miss - plain.miss), table)
})

test('junk of many kinds never comes with a recall, so it can\'t spoil one', async () => {
  for (const arm of ['plain', 'salience'] as const) {
    const { miss, pollution } = await salienceArm(diverse, arm)
    close(pollution, 0, 10)
    assert.ok(miss < 1)
  }
})

test('junk of one kind comes with a recall all the time', async () => {
  assert.ok((await salienceArm({}, 'plain')).pollution > 0.2)
})

test('an empty list of saliences is the default, and only the neutral one turns it off', async () => {
  const salientWrites = async (salience: Salience[]): Promise<number> => {
    const store = memoryGraph(), engine = graphMemory('e', store, undefined, { ...byWrites, embedder: wordEmbedder(), vectors: memoryVectors(), salience })
    let count = 0
    for (const { write } of writesOf(generateCorpus({}, seed))) if ((await nodeAt(store, (await engine.remember(write)).reference)).signals.salience! > 1) count++
    return count
  }
  assert.ok(await salientWrites([]) > 0)
  assert.equal(await salientWrites([neutralSalience()]), 0)
})

test('what salience costs with many candidates is bounded', async () => {
  const many = { candidateCount: 40 }, [off, on] = [await salienceArm(many, 'vectors'), await salienceArm(many, 'salience')], table = told({ off, on })
  assert.ok(on.salientWrites > 0)
  assert.equal(off.salientWrites, 0)
  assert.ok(on.miss - off.miss <= 0.15, table)
  assert.ok(on.pollution - off.pollution <= 0.25, table)
})

// ——— which reads count as a use ———

const both = { recall: true, expand: true }, recallOnly = { recall: true, expand: false }, expandOnly = { recall: false, expand: true }, neither = { recall: false, expand: false }
const useArm = (reinforceOn: GraphOptions['reinforceOn'], reinforceGain: number, expandRatio = 3): Promise<NoiseShare> =>
  replay(graphMemory('e', memoryGraph(), { reinforceOn }, { ...byWrites, forgetting: dsr({ reinforceGain }) }), generateCorpus({ expandRatio }, 909), { limit })

test('to count only opened entries as used does better here than the default, with and without growth', async () => {
  const [all, recalled, opened, none] = [await useArm(both, 2), await useArm(recallOnly, 2), await useArm(expandOnly, 2), await useArm(neither, 2)], [allPlain, openedPlain] = [await useArm(both, 0), await useArm(expandOnly, 0)]
  const table = told({ all, recalled, opened, none, allPlain, openedPlain })
  assert.ok(all.expansions > 0)
  assert.ok(opened.miss < all.miss && opened.pollution < all.pollution, table)
  assert.ok(openedPlain.miss < allPlain.miss && openedPlain.pollution < allPlain.pollution, table)
  assert.ok(opened.pollution < none.pollution && opened.miss < none.miss, table)
  assert.ok(Math.abs(all.miss - recalled.miss) < 0.02, table)
})

test('where nobody opens an entry it does worse, which is why it isn\'t the default', async () => {
  assert.deepEqual(expansionsOf(generateCorpus({}, 909)), [])
  const all = await useArm(both, 0, 0), opened = await useArm(expandOnly, 0, 0)
  assert.ok(opened.pollution > all.pollution, told({ all, opened }))
})

// ——— a judge, and the ranking ———

/** With a judge that is always right, or without one. */
async function judgedArm(isJudged: boolean, reinforceGain = 0, verificationDepth?: number, parts?: GraphParts): Promise<NoiseShare> {
  const { verify, teach } = oracle(), engine = graphMemory('e', memoryGraph(), { verificationDepth }, { ...byWrites, forgetting: dsr({ reinforceGain }), ...(isJudged && { verify }), ...parts })
  return replay(engine, generateCorpus({}, seed), { limit, beforeQuery: ({ text, relevantIds }, written) => teach(text, relevantIds.flatMap((id) => written.get(id) ?? [])) })
}

test('a judge that is always right makes recall better, with and without growth', async () => {
  const [plain, judged, growing, growingJudged] = [await judgedArm(false), await judgedArm(true), await judgedArm(false, 2), await judgedArm(true, 2)], table = told({ plain, judged, growing, growingJudged })
  assert.ok(judged.miss < plain.miss, table)
  assert.ok(growingJudged.miss < growing.miss, table)
  assert.ok(judged.pollution < plain.pollution, table)
})

test('how deep a judge looks matters up to four times the page, which is the default', async () => {
  const plain = await judgedArm(false), byDepth: Record<string, NoiseShare> = {}
  for (const depth of [10, 20, 40, 80, 5000]) byDepth[depth] = await judgedArm(true, 0, depth)
  const table = told({ plain, ...byDepth }), missAt = (depth: number) => byDepth[depth]!.miss
  assert.ok(missAt(40) < missAt(10), table)
  assert.ok(plain.miss - missAt(40) > 2 * (plain.miss - missAt(10)), table)
  close(missAt(80), missAt(40), 10)
  close(missAt(5000), missAt(40), 10)
  assert.ok(byDepth[40]!.pollution < plain.pollution, table)
  assert.deepEqual(await judgedArm(true), byDepth[40])
})

test('it isn\'t the ranking that loses the answers which could be reached', async () => {
  const arm = (ranking: Ranking) => judgedArm(false, 0, undefined, { ranking }), fused = await arm(rankFusion()), multiplied = await arm(multiplicative())
  close(fused.miss, multiplied.miss, 10)
  close(fused.pollution, multiplied.pollution, 10)
  assert.ok(fused.miss > 0.4, told({ fused, multiplied }))
})

test('every answer that is missed was among the candidates, and came too late for the page', async () => {
  const engine = graphMemory('e', memoryGraph(), undefined, { ...byWrites, forgetting: dsr() }), ids = new Map<string, string>()
  const namesOf = async (query: string, most: number) => (await engine.recall({ taskKey: 'corpus', scope: 'sim', query, limit: most })).items.map(({ reference }: { reference: MemoryRef }) => ids.get(reference.id))
  let missed = 0, unreachable = 0
  for (const step of generateCorpus({}, seed)) {
    if (step.kind === 'write') ids.set((await engine.remember(step.write)).reference.id, idOf(step.write.content))
    if (step.kind !== 'query' || step.relevantIds.length === 0) continue
    const onPage = await namesOf(step.text, limit), anywhere = await namesOf(step.text, 5000), late = step.relevantIds.filter((id) => !onPage.includes(id))
    missed += late.length
    unreachable += late.filter((id) => !anywhere.includes(id)).length
  }
  assert.ok(missed > 0)
  assert.equal(unreachable, 0)
})
