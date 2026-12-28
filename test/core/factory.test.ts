// Engines by name, the one that is ready to use, and what is found that can never run.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory, type WriteRouting } from '../../src/core/composite.ts'
import { promptComposer } from '../../src/core/composition.ts'
import { curatedMemory } from '../../src/core/curated.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { ArgumentError, ArgumentRangeError } from '../../src/core/errors.ts'
import { defaultMemory, inspectWiring, memoryEngines } from '../../src/core/factory.ts'
import { coreOf, GraphMemory, graphMemory, type GraphParts } from '../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../src/core/lexical.ts'
import { noAnnotation, noOpinion, type Annotate, type SeedSource, type Verify } from '../../src/core/policies/contracts.ts'
import { lexicalSeeds, semanticSeeds } from '../../src/core/policies/index.ts'
import type { Grade } from '../../src/core/records.ts'
import { semanticMemory } from '../../src/core/semantic.ts'
import { memoryVectors } from '../../src/core/vectors.ts'
import { memoryGraph, memoryWords } from '../../src/stores/memory.ts'
import { both, fakeCurated, fakeSemantic, fakeWords, noting, RecordingEngine, wordEmbedder } from './engine-fakes.ts'

const log = () => {}
const words = (name: string, member = 'lexical') => compositeMemory(name, [lexicalMemory(`${name}/${member}`, fakeWords())])

// ——— by name ———

test('an engine is ready to use with nothing but a store', async () => {
  const engine = defaultMemory({ words: memoryWords() })
  assert.equal(memoryEngines([engine]).get().name, 'default')
  assert.equal((await engine.remember({ taskKey: 't', scope: 's', content: 'the ferry leaves at nine' })).reference.engine, 'default/memory')
})

test('it takes the graph where there is one, and words where there is none', () => {
  assert.ok(defaultMemory({ graph: memoryGraph(), words: memoryWords() }).members[0] instanceof GraphMemory)
  assert.ok(!(defaultMemory({ words: memoryWords() }).members[0] instanceof GraphMemory))
  assert.throws(() => defaultMemory({}), /`graph` or `words`/)
  assert.throws(() => defaultMemory({ words: memoryWords(), name: ' ' }), ArgumentError)
  assert.throws(() => defaultMemory({ words: memoryWords(), title: 'x' } as object), ArgumentError)
})

test('what is out of the ordinary lasts longer in it, unless its parts say otherwise', () => {
  const state = { age: 40, recallCount: 0, stability: 20, difficulty: 5, strength: 0, strengthAge: 0 }
  const lasting = (parts?: GraphParts) => {
    const { forgetting } = coreOf(defaultMemory({ graph: memoryGraph(), ...(parts && { parts }) }).members[0] as GraphMemory)
    return forgetting.retrievability({ ...state, signals: { salience: 2 } }) > forgetting.retrievability({ ...state, signals: {} })
  }
  assert.equal(lasting(), true)
  assert.equal(lasting({ retention: undefined }), true)
  assert.equal(lasting({ retention: [] }), false)
})

test('engines are found by name, and several can be there', () => {
  const engines = memoryEngines([words('chat'), words('project')])
  assert.equal(engines.get('chat').name, 'chat')
  assert.equal(engines.get('project').name, 'project')
  assert.deepEqual(engines.names, ['chat', 'chat/lexical', 'project', 'project/lexical'])
})

test('a single engine is the default whatever its name', () => {
  assert.equal(memoryEngines([words('project')]).get().name, 'project')
})

test('with two engines and no default one a name is needed', () => {
  assert.throws(() => memoryEngines([words('chat'), words('project')]).get(), (error: Error) => error instanceof ArgumentRangeError && error.message.includes('there are 2'))
  assert.throws(() => memoryEngines([]).get(), ArgumentRangeError)
})

test('members are found by their own names', () => {
  assert.equal(memoryEngines([words('project')]).find('project/lexical')!.name, 'project/lexical')
})

test('an unknown name throws and lists what is there', () => {
  assert.throws(() => memoryEngines([words('chat')]).get('nope'), (error: Error) => error instanceof ArgumentRangeError && error.message.includes('chat'))
  assert.equal(memoryEngines([words('chat')]).find('nope'), undefined)
})

test('two engines of the same name fail', () => {
  assert.throws(() => memoryEngines([words('chat'), words('chat')]), /chat/)
})

test('two members of the same name fail, and others of the same kind are fine', () => {
  const store = fakeWords(), catalog = fakeCurated()
  assert.throws(() => compositeMemory('project', [lexicalMemory('project/lexical', store), lexicalMemory('project/lexical', store)]), /project\/lexical/)
  const engines = memoryEngines([
    compositeMemory('project', [lexicalMemory('project/lexical', store), lexicalMemory('project/second', store), curatedMemory('project/glossary', catalog, { kind: 'glossary' }), curatedMemory('project/style', catalog, { kind: 'style' })]),
  ], { log })
  for (const name of ['lexical', 'second', 'glossary', 'style']) assert.ok(engines.find(`project/${name}`))
})

test('a composite keeps budget for its authoritative member', async () => {
  const store = fakeWords(), project = compositeMemory('project', [curatedMemory('project/glossary', fakeCurated(), { kind: 'glossary' }), lexicalMemory('project/lexical', store)])
  await memoryEngines([project]).get('project/glossary').remember({ taskKey: 't', scope: 's', content: 'the build gate is dev.mjs verify', grade: 'authoritative' })
  for (let i = 0; i < 100; i++) await store.remember('t', 's', `gate related noise number ${i} at some length`)
  const composed = await promptComposer(project, { budget: 400, authoritativeCharacters: 200 }).compose('BASE', { taskKey: 't', scope: 's', query: 'gate' })
  assert.ok(composed.includes('the build gate is dev.mjs verify'))
  assert.ok(composed.includes('## Known facts (authoritative)'))
})

// ——— what can never run ———

const blend = (writeRouting: WriteRouting, ...members: MemoryEngine[]) => compositeMemory('project', members, { writeRouting })
const member = (name: string, supported: readonly Grade[]) => new RecordingEngine(name, supported)
const graph = (parts?: GraphParts) => graphMemory('project/graph', memoryGraph(), undefined, parts)
const verify: Verify = async () => noOpinion, annotate: Annotate = async () => noAnnotation
const embedding = (...seeds: SeedSource[]): GraphParts => ({ embedder: wordEmbedder(), vectors: memoryVectors(), ...(seeds.length > 0 && { seeds }) })

test('a member whose grades are all taken by one before it is reported', () => {
  const found = inspectWiring([blend('first-capable', member('project/graph', both), member('project/semantic', ['associative']))])
  assert.deepEqual(found.map(({ problem, engine }) => [problem, engine]), [['unwritable-member', 'project/semantic']])
  assert.ok(found[0]!.message.includes('project/semantic') && found[0]!.message.includes('every-capable'))
})

test('facts and then a graph is nothing to report', () => {
  assert.deepEqual(inspectWiring([blend('first-capable', member('project/glossary', ['authoritative']), member('project/graph', both))]), [])
})

test('where a write goes to every member none of them is out of reach', () => {
  assert.deepEqual(inspectWiring([blend('every-capable', member('project/graph', both), member('project/semantic', ['associative']))]), [])
})

test('a judge that no engine asks is reported, and an annotator as well', () => {
  const [judge, ...others] = inspectWiring([blend('first-capable', curatedMemory('project/glossary', fakeCurated(), { kind: 'glossary' }))], { verify })
  assert.deepEqual([judge!.problem, judge!.engine, others.length], ['verification-unconsulted', undefined, 0])
  assert.ok(judge!.message.includes('`verify`') && judge!.message.includes('graphMemory'))
  const annotator = inspectWiring([blend('first-capable', semanticMemory('project/semantic', fakeSemantic()))], { annotate })
  assert.deepEqual(annotator.map(({ problem }) => problem), ['annotation-unconsulted'])
  assert.ok(annotator[0]!.message.includes('`annotate`'))
})

test('an engine that isn\'t known here may ask them, so nothing is said', () => {
  const found = inspectWiring([blend('first-capable', curatedMemory('project/glossary', fakeCurated(), { kind: 'glossary' }), member('project/mine', ['associative']))], { verify, annotate })
  assert.deepEqual(found, [])
})

test('a graph that embeds every write and never searches by meaning is reported', () => {
  for (const engines of [[blend('first-capable', graph(embedding()))], [graph(embedding(lexicalSeeds()))]]) {
    const found = inspectWiring(engines)
    assert.deepEqual(found.map(({ problem }) => problem), ['embeds-without-semantic-seeding'])
    assert.ok(found[0]!.message.includes('semanticSeeds()'))
  }
})

test('with the channel by meaning, or without an embedder, it isn\'t', () => {
  const embedder = wordEmbedder(), vectors = memoryVectors()
  assert.deepEqual(inspectWiring([blend('first-capable', graph({ embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors })] }))]), [])
  assert.deepEqual(inspectWiring([blend('first-capable', graph())]), [])
})

test('a graph that annotates and never searches by subject is reported', () => {
  const found = inspectWiring([blend('first-capable', graph({ annotate, seeds: [lexicalSeeds()] }))])
  assert.deepEqual(found.map(({ problem }) => problem), ['annotates-without-subject-seeding'])
  assert.ok(found[0]!.message.includes('subjectSeeds()'))
})

test('with the default channels, or without an annotator, it isn\'t', () => {
  assert.deepEqual(inspectWiring([blend('first-capable', graph({ annotate }))]), [])
  assert.deepEqual(inspectWiring([blend('first-capable', graph({ seeds: [lexicalSeeds()] }))]), [])
})

const channel = (name: string, kind?: SeedSource['kind']): SeedSource => ({ name, ...(kind && { kind }), seed: async () => [] })

test('a channel of one\'s own counts by its kind, and one that names none might be any', () => {
  assert.deepEqual(inspectWiring([graph(embedding(lexicalSeeds(), channel('acme-vectors', 'semantic')))]), [])
  assert.deepEqual(inspectWiring([graph(embedding(lexicalSeeds(), channel('mystery')))]), [])
})

test('what is found of a graph names it, in a fixed order', () => {
  const found = inspectWiring([graph({ ...embedding(lexicalSeeds()), annotate })])
  assert.deepEqual(found.map(({ problem, engine }) => [problem, engine]), [['embeds-without-semantic-seeding', 'project/graph'], ['annotates-without-subject-seeding', 'project/graph']])
})

const catalog = (name: string, kind = 'glossary') => compositeMemory(name, [curatedMemory(`${name}/${kind}`, fakeCurated(), { kind })])

test('`strict` turns what was found into an error, and without it the engines are there', () => {
  assert.throws(() => memoryEngines([catalog('chat')], { strict: true, verify, log }), (error: Error) => error.message.includes('`verify`') && error.message.includes('1 problem'))
  assert.throws(() => memoryEngines([catalog('lenient'), catalog('strict', 'style')], { strict: true, verify, log }))
  assert.equal(memoryEngines([compositeMemory('chat', [graphMemory('chat/graph', memoryGraph(), undefined, { verify })])], { strict: true, verify }).get('chat').name, 'chat')
  const engines = memoryEngines([catalog('chat')], { verify, log })
  assert.equal(engines.get('chat').name, 'chat')
  assert.deepEqual(engines.findings.map(({ problem }) => problem), ['verification-unconsulted'])
  assert.deepEqual(memoryEngines([compositeMemory('chat', [graphMemory('chat/graph', memoryGraph())])], { strict: true }).findings, [])
})

test('what was found is told as a warning', () => {
  const { log, notices } = noting(), { findings } = memoryEngines([catalog('chat')], { verify, log })
  assert.deepEqual(notices, [{ level: 'warning', message: `memory wiring: ${findings[0]!.message}` }])
})

test('the ready one tells of a judge that nothing in it would ask', () => {
  const { log, notices } = noting()
  defaultMemory({ words: memoryWords(), parts: { verify }, log })
  assert.equal(notices.length, 1)
  defaultMemory({ graph: memoryGraph(), parts: { verify }, log })
  assert.equal(notices.length, 1)
})
