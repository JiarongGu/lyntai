// An engine put together with nothing said, with parts of one's own, and as a member of a composite.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { composeMemory } from '../../../src/core/composition.ts'
import { compositeMemory } from '../../../src/core/composite.ts'
import { curatedMemory } from '../../../src/core/curated.ts'
import type { MemoryEngine } from '../../../src/core/engine.ts'
import { defaultMemory, defaultParts, memoryEngines } from '../../../src/core/factory.ts'
import { graphMemory, type GraphOptions, type GraphParts } from '../../../src/core/graph/engine.ts'
import { dsr, lexicalSeeds, noOpinion, perWrite, salienceRetention, semanticSeeds, structuralSalience, subjectSeeds, type Forgetting, type Salience } from '../../../src/core/policies/index.ts'
import type { Signals } from '../../../src/core/records.ts'
import { memoryVectors } from '../../../src/core/vectors.ts'
import { memoryCurated, memoryGraph } from '../../../src/stores/memory.ts'
import { wordEmbedder } from '../engine-fakes.ts'
import { close } from '../policies/helpers.ts'
import { ask, byWrites, headlines, itemWith, nodeAt, only, refOf, say, sqliteGraph } from './helpers.ts'

test('a graph engine works with nothing but a store', async () => {
  const engine = memoryEngines([compositeMemory('project', [graphMemory('project/graph', memoryGraph())])]).get('project/graph')
  await engine.remember(say('the build gate runs seven checks'))
  const recalled = await engine.recall(ask('gate'))
  only(recalled.items)
  assert.deepEqual(recalled.ran, ['graph'])
})

test('two engines have options of their own', async () => {
  const across = async (name: string, reinforceOn: GraphOptions['reinforceOn']) => {
    const engine = graphMemory(name, memoryGraph(), { reinforceOn }), reference = await refOf(engine, 'the deploy pipeline requires manual approval')
    for (let i = 0; i < 8; i++) await engine.remember(say(`unrelated filler entry number ${i}`))
    const kept = async () => (await engine.expand({ reference, hops: 0 })).items[0]!.retrievability, before = await kept()
    assert.ok((await engine.recall(ask('deploy pipeline'))).items.length > 0)
    return { before, after: await kept() }
  }
  const learns = await across('learns/graph', { recall: true, expand: true }), frozen = await across('frozen/graph', { recall: false, expand: false })
  assert.ok(learns.before < 1)
  close(learns.after, 1, 9)
  close(frozen.after, frozen.before, 9)
})

test('each engine has the channels it was given', async () => {
  const store = memoryGraph(), vectors = memoryVectors(), embedder = wordEmbedder(), semantic = semanticSeeds({ embedder, vectors })
  const channels = async (name: string, parts: GraphParts): Promise<string[]> => {
    const engine = graphMemory(name, store, undefined, { embedder, vectors, ...parts })
    await engine.remember(say('the deploy key rotates monthly'))
    return only((await engine.recall(ask('deploy key', { explain: true }))).candidates!).ranks.map((rank) => rank.source).sort()
  }
  assert.deepEqual(await channels('lessons/graph', { seeds: [semantic] }), ['semantic'])
  assert.deepEqual(await channels('diary/graph', { seeds: [lexicalSeeds(), subjectSeeds(), semantic] }), ['lexical', 'semantic'])
})

const marked: Salience = { provenance: 2 ** 32, signals: ({ content }): Signals => (content.includes('salient') ? { salience: 4 } : {}) }
const lasting: [string, (parts: GraphParts) => MemoryEngine][] = [
  ['the parts that the ready one gives its graph', (parts) => graphMemory('project/graph', memoryGraph(), undefined, { ...defaultParts(), ...parts })],
  ['the ready one', (parts) => defaultMemory({ name: 'project', graph: memoryGraph(), parts: { ...defaultParts(), ...parts } })],
]
for (const [what, open] of lasting) {
  test(`what stands out is kept for longer: ${what}`, async () => {
    const engine = open({ ...byWrites, salience: [marked] })
    await engine.remember(say('the salient one'))
    for (let i = 0; i < 40; i++) await engine.remember(say(`interference ${i}`))
    const { items } = await engine.recall(ask(undefined, { limit: 50 }))
    assert.ok(itemWith({ items }, 'the salient one').retrievability > items.find((item) => item.headline === 'interference 0')!.retrievability)
  })
}

test('the same options give salience and its retention the same ceiling', () => {
  const options = { maxSalience: 7, noveltyWeight: 100 }
  close(structuralSalience(options).signals(say('x'), { engine: 'project/graph', novelty: 1, comparableCount: 50, similarCount: 0 }).salience!, 7, 6)
  close(salienceRetention(options).maxStabilityFactor, 7, 6)
})

test('the default ranking adds up ranks', async () => {
  const engine = graphMemory('project/graph', sqliteGraph(), undefined, { ...defaultParts(), ...byWrites })
  await engine.remember(say('gizmo gizmo gizmo firmware calibration record'))
  for (let i = 0; i < 9; i++) await engine.remember(say(`unrelated filler note ${i}`))
  await engine.remember(say('the firmware calibration team logs a gizmo update note'))
  assert.deepEqual(headlines(await engine.recall(ask('gizmo', { limit: 5 }))), ['the firmware calibration team logs a gizmo update note', 'gizmo gizmo gizmo firmware calibration record'])
})

async function afterInterference(parts: GraphParts) {
  const store = memoryGraph(), engine = graphMemory('m/graph', store, undefined, { ...defaultParts(), aging: [perWrite()], ...parts }), reference = await refOf(engine, 'a fact')
  for (let i = 0; i < 60; i++) await engine.remember(say(`interference ${i}`))
  const state = await nodeAt(store, reference)
  return { state, item: itemWith(await engine.recall(ask('a fact')), 'a fact') }
}

test('a curve of one\'s own takes the place of the default', async () => {
  const constant: Forgetting = { initialStability: 20, provenance: 2 ** 32, retrievability: () => 0.42, reinforce: (state) => state, candidateCutoff: () => Infinity, derivedGrade: () => undefined }
  close((await afterInterference({ forgetting: constant })).item.retrievability, 0.42, 12)
})

test('the default curve is the power law', async () => {
  const { item, state } = await afterInterference({})
  assert.ok(item.retrievability < 1)
  close(item.retrievability, dsr().retrievability(state), 12)
})

test('the ready one asks the annotator and the judge that it was given', async () => {
  const annotated: string[] = [], judged: string[] = []
  const engine = memoryEngines([defaultMemory({
    name: 'm', graph: memoryGraph(),
    parts: {
      async annotate({ write }) { annotated.push(write.content); return { subjects: ['owner'] } },
      async verify({ query }) { judged.push(query); return noOpinion },
    },
  })]).get('m/memory')
  await engine.remember(say('the spouse is called Alice'))
  assert.ok((await engine.recall(ask('spouse'))).items.length > 0)
  assert.deepEqual(annotated, ['the spouse is called Alice'])
  assert.deepEqual(judged, ['spouse'])
})

// ——— as a member ———

test('a graph beside a catalog of exact facts: both are told, each in its section', async () => {
  const facts = curatedMemory('project/glossary', memoryCurated(), { kind: 'glossary' }), graph = graphMemory('project/graph', memoryGraph()), project = compositeMemory('project', [facts, graph])
  await facts.remember(say('the build gate is dev.mjs verify', { grade: 'authoritative' }))
  for (let i = 0; i < 50; i++) await graph.remember(say(`gate related chatter number ${i} at some length`))
  const composed = await composeMemory(project, 'BASE', ask('gate'), { budget: 600, authoritativeCharacters: 200 })
  assert.ok(composed.startsWith('BASE'))
  assert.ok(composed.includes('the build gate is dev.mjs verify'))
  assert.ok(composed.includes('## Recalled context (associative'))
})

test('an expansion goes through a composite to the graph', async () => {
  const graph = graphMemory('project/graph', memoryGraph()), project = compositeMemory('project', [curatedMemory('project/curated', memoryCurated()), graph])
  const reference = await refOf(graph, 'a long fact whose content is withheld until it is expanded')
  assert.ok((await project.expand({ reference })).items[0]!.content!.includes('withheld until it is expanded'))
})
