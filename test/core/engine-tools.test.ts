// The tools of an engine: what a model can read and write by them, what it is told, and what stays with the application.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { promptComposer } from '../../src/core/composition.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { engineTools, engineWriteTools, mostRecalled, refIn, refText, toolPrefix, withToolScope, type EngineToolsOptions, type EngineWriteToolsOptions } from '../../src/core/engine-tools.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../../src/core/errors.ts'
import type { Approver } from '../../src/core/gate.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../src/core/graph/engine.ts'
import { lexicalSeeds, perWrite, semanticSeeds } from '../../src/core/policies/index.ts'
import type { Expansion, MemoryItem, MemoryQuery, MemoryRef } from '../../src/core/records.ts'
import { memoryVectors } from '../../src/core/vectors.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import type { Tool } from '../../src/types.ts'
import { itemOf, mapEmbedder, RecordingEngine, say } from './engine-fakes.ts'
import { graphStores, type StoreName } from './engine-stores.ts'

const name = 'project/graph', january = new Date('2026-01-01T00:00:00Z')
const named = (tools: Tool[], end: string): Tool => tools.find((tool) => tool.name.endsWith(`_${end}`))!

interface Told {
  ref: string
  headline: string
  content: string | null
  revision: string
  relations?: object[]
  cosine?: number
  reach?: { steps: number; from: string; via: string }
}
/** All that a tool can answer. Each test asks for what it expects. */
interface Answer {
  ran: string
  items: Told[]
  error: string
  ref: string
  status: string
  message: string
  mayUpdate: { headline: string; revision: string; basis: string }[]
  currentRevisions: Record<string, string>
}
const answer = async (tool: Tool, given: unknown): Promise<Answer> => JSON.parse(await tool.run(given)) as Answer

// ——— reading ———

function reading(options: Partial<EngineToolsOptions> = {}, engine: MemoryEngine = graphMemory(name, memoryGraph())) {
  const tools = engineTools(engine, { taskKey: 't', scope: 's', ...options })
  return { engine, tools, recall: named(tools, 'recall'), expand: named(tools, 'expand') }
}

test('the name of an engine becomes one that a tool can have', () => {
  assert.deepEqual(reading().tools.map((tool) => tool.name), ['project_graph_recall', 'project_graph_expand'])
  assert.deepEqual(['/Ab/', '记忆/图', 'a😀b', '٣x', '²'].map(toolPrefix), ['ab', '记忆_图', 'a__b', '٣x', ''])
})

test('two engines have tools of different names', () => {
  const names = ['chat', 'project'].flatMap((one) => reading({}, new RecordingEngine(one)).tools.map((tool) => tool.name))
  assert.equal(new Set(names).size, 4)
})

test('a recall gives headlines and a ref, and says that there is more to read', async () => {
  const { engine, recall } = reading()
  await engine.remember(say('the build gate runs seven checks'))
  const { ran, items: [item] } = await answer(recall, '{"query":"gate"}')
  assert.equal(ran, 'Graph')
  assert.ok(item!.headline.includes('build gate'))
  assert.equal(item!.content, null)
  assert.ok(item!.ref.startsWith('project/graph::'))
})

test('expand takes the ref that a recall gave, and returns the full text', async () => {
  const { engine, recall, expand } = reading()
  await engine.remember(say('the build gate runs seven checks and stops at the first failure'))
  const { items: [item] } = await answer(recall, { query: 'gate' })
  assert.ok((await expand.run({ ref: item!.ref })).includes('stops at the first failure'))
})

test('expand refuses the ref of another task, and that counts as no use', async () => {
  const store = memoryGraph(), { engine, expand } = reading({ taskKey: 'mine' }, graphMemory(name, store))
  const { reference: other } = await engine.remember(say('the vault key lives in the other task', { taskKey: 'theirs' })), { reference: own } = await engine.remember(say('the build gate runs seven checks', { taskKey: 'mine' }))
  const before = store.get(name, Number(other.id))!, refused = await expand.run({ ref: refText(other) })
  assert.ok(refused.includes('error') && !refused.includes('vault key'))
  assert.ok((await expand.run({ ref: refText(own) })).includes('seven checks'))
  const after = store.get(name, Number(other.id))!
  assert.deepEqual([after.recallCount, after.stability], [before.recallCount, before.stability])
})

test('a turn can be on another task than the tools were made with, and only that turn is', async () => {
  const { engine, recall, expand } = reading({ taskKey: 'default-task' }), text = 'belongs to conversation 42'
  const { reference } = await engine.remember(say(text, { taskKey: 'conversation-42' })), find = () => recall.run('{"query":"conversation"}'), open = () => expand.run({ ref: refText(reference) })
  assert.ok(!(await find()).includes(text) && (await open()).includes('error'))
  await withToolScope('conversation-42', 's', async () => {
    assert.ok((await find()).includes(text))
    assert.ok((await open()).includes(text))
  })
  assert.ok(!(await find()).includes(text))
  assert.throws(() => withToolScope(' ', undefined, () => {}), ArgumentError)
})

/** Keeps what it was asked, and finds nothing. */
function asking(): MemoryEngine & { queries: MemoryQuery[]; expansions: Expansion[] } {
  const queries: MemoryQuery[] = [], expansions: Expansion[] = []
  return {
    name: 'x', supported: ['associative'], queries, expansions, remember: async () => { throw new UnsupportedError() },
    async recall(query) { queries.push(query); return { items: [], ran: [] } }, async expand(expansion) { expansions.push(expansion); return { items: [], ran: [] } },
  }
}

test('expand gives the engine the task it is bound to', async () => {
  const engine = asking()
  await reading({ scope: undefined }, engine).expand.run('{"ref":"x::1","hops":2}')
  assert.deepEqual(engine.expansions, [{ reference: { engine: 'x', id: '1' }, hops: 2, taskKey: 't', lens: undefined }])
})

test('expand without a ref explains itself', async () => {
  const { error } = await answer(reading().expand, '{}')
  assert.ok(error.includes('\'ref\''))
  assert.ok((await answer(reading({}, new RecordingEngine('flat')).expand, { ref: 'flat::1' })).error.includes('cannot be expanded'))
})

test('a ref names its entry whatever the name of the engine is', () => {
  const reference = { engine: 'project/graph', id: '42' }
  assert.deepEqual(refIn(refText(reference)), reference)
  assert.deepEqual(refIn('a::b::7'), { engine: 'a::b', id: '7' })
  for (const text of ['', ' ', '::1', 'a::', 'a:1', undefined]) assert.equal(refIn(text), undefined)
})

test('arguments that aren\'t JSON are none', async () => {
  assert.deepEqual((await answer(reading().recall, 'not json at all')).items, [])
})

test('a limit of the wrong type throws before reading', async () => {
  const engine = asking(), { recall } = reading({}, engine)
  for (const limit of ['3', '5', null]) await assert.rejects(recall.run({ query: 'x', limit }), TypeError)
  await recall.run('{"query":"x","limit":1E0}')
  assert.equal(engine.queries.pop()!.limit, undefined)
  assert.equal(engine.queries.length, 0)
})

test('the number of items a model asks for has its bounds', async () => {
  const engine = asking(), { recall } = reading({}, engine)
  for (const limit of [600_000_000, -5, 7, -(2 ** 31), 2 ** 31, 1.5]) await recall.run({ query: 'x', limit })
  await recall.run({ query: 'x' })
  assert.deepEqual(engine.queries.map(({ limit }) => limit), [mostRecalled, 1, 7, 1, undefined, undefined, undefined])
  assert.equal(mostRecalled, 50)
})

test('an empty argument is one that was left out', async () => {
  const engine = asking()
  await reading({ scope: 'registered' }, engine).recall.run('{"query":"x","scope":""}')
  await reading({ scope: undefined }, engine).recall.run('{"query":""}')
  assert.deepEqual(engine.queries.map(({ scope, query }) => [scope, query]), [['registered', 'x'], [undefined, undefined]])
})

for (const limit of [600_000_000, 2 ** 31 - 1, Infinity]) {
  test(`a graph recalls the entry that matches with a limit of ${limit}`, async () => {
    const engine = graphMemory('g', memoryGraph())
    await engine.remember(say('the ferry leaves at nine'))
    assert.equal((await engine.recall({ taskKey: 't', scope: 's', query: 'ferry', limit })).items.length, 1)
  })
}

for (const limit of [0, -3]) {
  test(`with a limit of ${limit} no channel is asked for anything`, async () => {
    const limits: number[] = [], engine = graphMemory('g', memoryGraph(), undefined, { seeds: [{ name: 'recording', seed: async (request) => { limits.push(request.limit); return [] } }] })
    assert.deepEqual((await engine.recall({ taskKey: 't', scope: 's', query: 'ferry', limit })).items, [])
    assert.deepEqual(limits, [])
    await engine.recall({ taskKey: 't', scope: 's', query: 'ferry', limit: 5 })
    assert.ok(limits.length > 0)
  })
}

test('an entry is told with all there is to it, in this order', async () => {
  const item: MemoryItem = {
    ...itemOf('e', '7', { headline: 'lives in "Paris"', content: '住在巴黎', grade: 'authoritative', degree: 2, retrievability: 0.1245, metadata: { source: 'form', secret: 'x' }, revision: '3' }),
    validity: { from: january, to: new Date('2026-03-01T10:20:30.120Z'), supersededAt: new Date('2026-02-01T00:00:00Z'), supersededBy: { engine: 'e', id: '9' }, endedReason: 'moved' },
    relations: [{ relation: 'disputes', other: { engine: 'e', id: '8' }, assertedByThis: true }], reach: { steps: 2, origin: { engine: 'e', id: '1' }, from: { engine: 'e', id: '5' }, kind: '', weight: 1 },
  }
  const engine: MemoryEngine = { ...asking(), name: 'e', recall: async () => ({ items: [item], ran: ['similarity', 'graph'], candidates: [{ reference: item.reference, outcome: 'returned', hop: 0, ranks: [{ source: 'semantic', rank: 1, relevance: 0.87654 }] }] }) }
  const { tools } = reading({ showMetadata: ['source', 'missing'], lookupTool: true }, engine)
  const told = '"ref":"e::7","headline":"lives in \\"Paris\\"","content":"住在巴黎","grade":"Authoritative","metadata":{"source":"form"},"links":2,"retrievability":0.124,"validFrom":"2026-01-01T00:00:00+00:00","validTo":"2026-03-01T10:20:30.12+00:00",'
    + '"supersededAt":"2026-02-01T00:00:00+00:00","supersededBy":"e::9","endedReason":"moved","relations":[{"relation":"disputes","other":"e::8","assertedByThis":true}],"revision":"3","reach":{"steps":2,"from":"e::5","via":"untyped"}'
  assert.equal(await named(tools, 'recall').run({}), `{"ran":"Graph, Similarity","items":[{${told}}]}`)
  assert.equal(await named(tools, 'lookup').run({ query: 'x' }), `{"ran":"Graph, Similarity","items":[{${told},"cosine":0.877}]}`)
  assert.equal(await reading({}, asking()).recall.run({}), '{"ran":"None","items":[]}')
})

// ——— lenses ———

const linked = (parts: GraphParts = {}) => graphMemory('tools', memoryGraph(), { hops: 1 }, { aging: [perWrite()], linking: [], ...parts })
async function pair(kind?: string): Promise<{ engine: GraphMemory; a: MemoryRef }> {
  const engine = linked(), { reference: a } = await engine.remember(say('alpha')), { reference: b } = await engine.remember(say('beta'))
  await engine.link(a, b, { kind })
  return { engine, a }
}
const told = ({ items }: Answer, headline: string): Told => items.find((item) => item.headline === headline)!

test('a lens makes the recall tool read in its way', async () => {
  const { engine } = await pair('reminds-of')
  assert.ok((await reading({}, engine).recall.run({ query: 'alpha' })).includes('beta'))
  assert.ok(!(await reading({ recallLens: 'lookup' }, engine).recall.run({ query: 'alpha' })).includes('beta'))
})

test('an entry that was reached over a link says how', async () => {
  const typed = await pair('reminds-of'), untyped = await pair()
  const opened = await answer(reading({}, typed.engine).expand, { ref: refText(typed.a) }), plain = await answer(reading({}, untyped.engine).expand, { ref: refText(untyped.a) })
  assert.deepEqual(told(opened, 'beta').reach, { steps: 1, from: refText(typed.a), via: 'reminds-of' })
  assert.equal(told(plain, 'beta').reach!.via, 'untyped')
  assert.ok(!('reach' in told(opened, 'alpha')))
})

test('the lookup tool says how close each result is', async () => {
  const embedder = mapEmbedder({ 'where is the key': [1, 0, 0], 'the key hangs by the door': [0.8, 0.6, 0] }), vectors = memoryVectors()
  const engine = linked({ embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors })] })
  await engine.remember(say('the key hangs by the door'))
  const found = await answer(named(reading({ lookupTool: true }, engine).tools, 'lookup'), { query: 'where is the key' })
  assert.equal(told(found, 'the key hangs by the door').cosine, 0.8)
})

test('a composer that reads by lookup changes nothing', async () => {
  const engine = linked(), held = async () => { const lines: string[] = []; await engine.export('t', undefined, (line) => { lines.push(line) }); return lines.join('') }
  await engine.remember(say('alpha'))
  await engine.remember(say('alpha beta'))
  const before = await held(), composer = promptComposer(engine, { lens: 'lookup' })
  for (let i = 0; i < 2; i++) assert.ok((await composer.compose('base', { taskKey: 't', scope: 's', query: 'alpha' })).includes('alpha'))
  assert.equal(await held(), before)
})

test('a composer with an unknown lens throws', async () => {
  const engine = linked()
  await engine.remember(say('alpha'))
  await assert.rejects(promptComposer(engine, { lens: 'nope' }).compose('base', { taskKey: 't', scope: 's', query: 'alpha' }), ArgumentRangeError)
})

// ——— writing ———

const approves: Approver = async () => ({ approved: true })

/** The tools of a host, over one engine. */
function hosted(options: Partial<EngineWriteToolsOptions> = {}, engine: GraphMemory = graphMemory(name, memoryGraph())) {
  const { recall } = reading({}, engine), tools = engineWriteTools(engine, { taskKey: 't', scope: 's', ...options }), all = async () => (await answer(recall, { query: 'client', limit: 50 })).items
  return {
    engine, recall, remember: named(tools, 'remember'), end: named(tools, 'end'),
    /** The ref and the revision of the one entry that has this in it. */
    async read(text: string): Promise<{ ref: string; revision: string }> {
      const { ref, revision } = (await all()).find(({ headline }) => headline.includes(text))!
      return { ref, revision }
    },
    live: async (): Promise<string[]> => (await all()).map(({ headline }) => headline).sort(),
  }
}
const paris = 'the client lives in Paris', berlin = 'the client lives in Berlin', ask = (query: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, ...more })

test('reading tools write nothing, and the writing ones take neither a task nor a grade', () => {
  assert.ok(!reading({ lookupTool: true }).tools.some((tool) => /_(remember|end)$/.test(tool.name)))
  const { remember, end } = hosted()
  for (const { parameters } of [remember, end]) assert.ok(!/"grade"|"task/.test(JSON.stringify(parameters)))
  assert.ok(!('scope' in end.parameters.properties))
})

test('what is remembered is associative, stamped and in the task of the host, and tells what it may update', async () => {
  const { engine, remember, live } = hosted({ metadata: { by: 'agent-7' } })
  await engine.remember(say(paris))
  const result = await answer(remember, { content: berlin, task: 'other', grade: 'authoritative', scope: 'elsewhere' })
  const [written] = (await engine.recall(ask('Berlin', { detail: 'full' }))).items
  assert.deepEqual([written!.grade, written!.metadata], ['associative', { by: 'agent-7' }])
  assert.equal(result.ref, refText(written!.reference))
  assert.deepEqual(result.mayUpdate.map(({ headline, basis }) => [headline, basis]), [[paris, 'Lexical']])
  assert.ok(result.mayUpdate[0]!.revision)
  assert.equal((await live()).length, 2)
})

test('the task is that of the turn, and a scope is taken from the model only where the host lets it', async () => {
  const { engine, remember } = hosted(), oslo = 'the client lives in Oslo'
  await withToolScope('conversation-9', 's', () => remember.run({ content: oslo }))
  assert.equal((await engine.recall(ask('Oslo', { taskKey: 'conversation-9' }))).items.length, 1)
  assert.equal((await engine.recall(ask('Oslo'))).items.length, 0)
  await hosted({ modelMayNameScope: true }, engine).remember.run({ content: oslo, scope: 'elsewhere' })
  assert.equal((await engine.recall(ask('Oslo', { scope: 'elsewhere' }))).items.length, 1)
})

test('texts and lists that are too long are refused before anything is written', async () => {
  const { engine, remember, end } = hosted({ maxContentChars: 40, maxRefs: 2 }), long = 'x'.repeat(41), content = 'the client lives in Oslo', error = async (tool: Tool, given: object) => (await answer(tool, given)).error
  assert.ok((await error(remember, { content: long })).includes('at most 40'))
  assert.ok((await error(remember, { content, headline: long })).includes('\'headline\' is 41'))
  assert.ok((await error(remember, { content, supersedes: [{ ref: 'a:1', revision: '1' }], reason: long })).includes('\'reason\' is 41'))
  assert.ok((await error(remember, { content, evidence: long })).includes('\'evidence\' is 41'))
  assert.ok((await error(remember, { content, disputes: ['a:1', 'a:2', 'a:3'] })).includes('\'disputes\' lists 3'))
  assert.ok((await error(end, { ref: 'a:1', revision: '1', reason: long })).includes('\'reason\' is 41'))
  assert.deepEqual((await engine.recall(ask('Oslo'))).items, [])
})

test('disputing and amending need nobody\'s approval, and a bad ref is told as an error', async () => {
  const { recall, remember, read } = hosted()
  await remember.run({ content: paris })
  const { ref } = await read('Paris')
  assert.ok((await answer(remember, { content: berlin, disputes: [ref] })).ref)
  assert.ok((await answer(recall, { query: 'client' })).items.every(({ relations }) => relations))
  assert.ok((await answer(remember, { content: 'x', disputes: ['nonsense'] })).error.includes('not a ref'))
  assert.ok((await answer(remember, { content: 'x', disputes: [7] })).error.includes('\'disputes\''))
  assert.ok((await answer(remember, { content: 'the client has a dog', amends: ['project/graph::9999'] })).error.includes('has no entry'))
})

test('without an approver a new entry stands beside the one it would replace, and nothing ends', async () => {
  const { remember, end, read, live } = hosted()
  await remember.run({ content: paris })
  const target = await read('Paris')
  assert.equal((await answer(remember, { content: berlin, supersedes: [target], reason: 'moved' })).status, 'NoApprover')
  assert.deepEqual(await live(), [berlin, paris])
  assert.equal((await answer(end, { ...target, reason: 'moved' })).status, 'NoApprover')
  assert.equal((await live()).length, 2)
})

test('what is approved is applied, and stays readable as history with its reason', async () => {
  const { engine, remember, end, read, live } = hosted({ approvers: [approves] })
  await remember.run({ content: paris })
  await remember.run({ content: 'the client has a dog' })
  const target = await read('Paris'), dog = await read('dog')
  assert.equal((await answer(remember, { content: berlin, supersedes: [target], reason: 'moved' })).status, 'Applied')
  assert.equal((await answer(end, { ...dog, reason: 'the dog died' })).status, 'Applied')
  assert.deepEqual(await live(), [berlin])
  const history = (await engine.recall(ask('client', { validity: 'history', limit: 20 }))).items, reasonOf = (text: string) => history.find(({ headline }) => headline.includes(text))!.validity!.endedReason
  assert.deepEqual([reasonOf('Paris'), reasonOf('dog')], ['moved', 'the dog died'])
})

test('replacing needs a reason and a revision', async () => {
  const { remember } = hosted()
  assert.ok((await answer(remember, { content: berlin, supersedes: [{ ref: 'project/graph::1', revision: '1' }] })).error.includes('\'reason\''))
  assert.ok((await answer(remember, { content: berlin, supersedes: ['project/graph::1'], reason: 'moved' })).error.includes('\'revision\''))
})

test('of an entry that changed the model is told the revision, and a second successor or a foreign ref is refused', async () => {
  const { engine, remember, end, read, live } = hosted({ approvers: [approves] })
  await remember.run({ content: paris })
  const target = await read('Paris')
  await engine.remember(say(paris, { headline: `${paris} (reworded)` }))
  const stale = await answer(end, { ...target, reason: 'moved' }), fresh = stale.currentRevisions[target.ref]!
  assert.equal(stale.status, 'Changed')
  assert.notEqual(fresh, target.revision)
  assert.equal((await live()).length, 1)

  const { reference: one } = await engine.remember(say(berlin)), { reference: other } = await engine.remember(say('the client lives in Rome'))
  assert.equal((await answer(end, { ref: target.ref, revision: fresh, reason: 'moved', by: refText(one) })).status, 'Applied')
  const { revision } = (await engine.recall(ask('Paris', { validity: 'history' }))).items.find(({ reference }) => refText(reference) === target.ref)!
  const second = await answer(end, { ref: target.ref, revision, reason: 'moved again', by: refText(other) })
  assert.equal(second.status, 'Refused')
  assert.ok(second.message.includes('one successor'))

  const { reference: elsewhere } = await engine.remember(say('the client lives in Oslo', { taskKey: 'other-task' }))
  for (const ref of [refText(elsewhere), 'another-engine::1']) assert.equal((await answer(end, { ref, revision: '1', reason: 'x' })).status, 'Refused')
  assert.equal((await engine.recall(ask('Oslo', { taskKey: 'other-task' }))).items.length, 1)
})

test('an entry of another task is refused in the words of one that isn\'t there', async () => {
  const { engine, remember, end } = hosted(), { reference } = await engine.remember(say('the client lives in Oslo', { taskKey: 'other-task' }))
  const { message: foreign } = await answer(end, { ref: refText(reference), revision: '1', reason: 'x' }), { message: missing } = await answer(end, { ref: `${name}::99999`, revision: '1', reason: 'x' })
  assert.ok(!foreign.includes('other-task'))
  assert.equal(foreign.replace(reference.id, '#'), missing.replace('99999', '#'))
  assert.ok(!(await remember.run({ content: 'the client lives in Rome', reason: 'moved', supersedes: [{ ref: refText(reference), revision: '1' }] })).includes('other-task'))
})

/** Once over each store that an engine can have. */
function overEach(sentence: string, check: (engine: GraphMemory) => Promise<void>, stores: readonly StoreName[] = ['memory', 'file', 'sqlite']): void {
  for (const kind of stores) {
    test(`${sentence} (${kind})`, async (t) => check(graphMemory(name, graphStores[kind](t))))
  }
}
const key = 'the client\'s deploy key rotates monthly', office = 'the client\'s office is in Oslo', full = ask('client', { detail: 'full' })
const withText = (items: MemoryItem[], text: string) => items.find(({ content }) => content!.includes(text))!

overEach('repeating the text of an authoritative entry keeps its grade', async (engine) => {
  const { remember } = hosted({}, engine)
  await engine.remember(say(key, { grade: 'authoritative' }))
  for (const content of [key, office]) await remember.run({ content })
  const { items } = await engine.recall(full)
  assert.deepEqual([withText(items, 'deploy').grade, withText(items, 'Oslo').grade], ['authoritative', 'associative'])
})

overEach('stating when a fact held is refused by default', async (engine) => {
  const { remember } = hosted({}, engine)
  await engine.remember(say(paris, { validFrom: january }))
  assert.ok(!('validFrom' in remember.parameters.properties) && !('validTo' in remember.parameters.properties))
  for (const given of [{ content: paris, validTo: '2026-02-01T00:00:00Z' }, { content: 'the client lives in Rome', validFrom: '2026-02-01T00:00:00Z' }]) assert.ok((await answer(remember, given)).error.includes('project_graph_end'))
  const history = (await engine.recall(ask('client', { validity: 'history' }))).items
  assert.deepEqual(history.map(({ validity }) => validity), [{ from: january }])
})

overEach('it is taken where the host lets a model do so', async (engine) => {
  const { remember } = hosted({ modelMayStateValidity: true }, engine)
  assert.ok('validFrom' in remember.parameters.properties && 'validTo' in remember.parameters.properties)
  assert.ok((await answer(remember, { content: 'the client lives in Rome', validFrom: '2026-01-01T00:00:00Z', validTo: '2099-01-01T00:00:00Z' })).ref)
  assert.deepEqual((await engine.recall(ask('Rome'))).items[0]!.validity, { from: january, to: new Date('2099-01-01T00:00:00Z') })
})

overEach('repeating the text of an entry of the host keeps its metadata', async (engine) => {
  const { remember } = hosted({ metadata: { by: 'agent-7' } }, engine)
  await engine.remember(say(key, { metadata: { source: 'runbook' } }))
  for (const content of [key, office]) await remember.run({ content })
  const { items } = await engine.recall(full)
  assert.deepEqual([withText(items, 'deploy').metadata, withText(items, 'Oslo').metadata], [{ source: 'runbook' }, { by: 'agent-7' }])
})

overEach('repeating the text of an entry leaves its revision', async (engine) => {
  const { remember, end, read } = hosted({ approvers: [approves], metadata: { by: 'agent-7' } }, engine)
  await engine.remember(say(key, { grade: 'authoritative', validFrom: january }))
  const before = await read('deploy key')
  await remember.run({ content: key })
  assert.equal((await read('deploy key')).revision, before.revision)
  assert.equal((await answer(end, { ...before, reason: 'rotated weekly now' })).status, 'Applied')
}, ['memory', 'file'])

for (const [field, value, start] of [
  ['validFrom', 'next tuesday', '\'validFrom\' is \'next tuesday\''], ['validTo', '2026-13-45T00:00:00Z', '\'validTo\' is \'2026-13-45T00:00:00Z\''], ['validFrom', 20260101, '\'validFrom\' is \'20260101\''],
  ['validTo', { year: 2026 }, '\'validTo\' is \'{"year":2026}\''], ['validFrom', '', '\'validFrom\' is \'\''], ['validTo', '   ', '\'validTo\' is \'   \''],
] as const) {
  test(`a time that can't be read is refused by name: ${JSON.stringify(value)}`, async () => {
    const { engine, remember } = hosted({ modelMayStateValidity: true }), { error } = await answer(remember, JSON.stringify({ content: 'the client lives in Rome', [field]: value }))
    assert.ok(error.startsWith(start), error)
    assert.ok(error.includes('not an ISO 8601 instant such as 2026-11-15T09:30:00Z'))
    assert.deepEqual((await engine.recall(ask('Rome', { validity: 'history' }))).items, [])
  })
}

test('a long one is quoted in part', async () => {
  const { error } = await answer(hosted({ modelMayStateValidity: true }).remember, { content: 'the client lives in Rome', validFrom: '9'.repeat(5000) })
  assert.ok(error.startsWith('\'validFrom\' is \'999') && error.length < 300)
})

test('a time that is null is one that was left out', async () => {
  const { engine, remember } = hosted({ modelMayStateValidity: true })
  assert.ok((await answer(remember, { content: 'the client lives in Rome', validFrom: null, validTo: '2099-01-01T00:00:00Z' })).ref)
  assert.deepEqual((await engine.recall(ask('Rome'))).items[0]!.validity, { to: new Date('2099-01-01T00:00:00Z') })
})

test('where times are the host\'s, one that can\'t be read is refused as a time', async () => {
  const { error } = await answer(hosted().remember, { content: 'the client lives in Rome', validTo: 'soon' })
  assert.ok(error.includes('project_graph_end') && !error.includes('ISO 8601'))
})

test('a time is read with its offset, and as UTC without one', async () => {
  const noon = '2026-06-01T12:00:00.000Z', { engine, remember } = hosted({ modelMayStateValidity: true })
  const texts: [string, string][] = [
    ['2026-06-01T12:00:00Z', noon], ['2026-06-01T12:00', noon], ['2026-06-01 12:00:00', noon], [' 2026-06-01t12:00:00z ', noon], ['2026-06-01T20:00:00+08:00', noon], ['2026-06-01T20:00:00+0800', noon], ['2026-06-01T06:30:00-05:30', noon], ['2026-06-01T20:00:00 +8', noon],
    ['2026-06-01T12:00:00.1239999Z', '2026-06-01T12:00:00.123Z'], ['2026-06-01', '2026-06-01T00:00:00.000Z'], ['2026-6-1', '2026-06-01T00:00:00.000Z'], ['2026-06', '2026-06-01T00:00:00.000Z'], ['2028-02-29', '2028-02-29T00:00:00.000Z'], ['0001-01-01', '0001-01-01T00:00:00.000Z'],
  ]
  for (const [i, [validFrom, expected]] of texts.entries()) {
    await remember.run({ content: `timed fact ${i}x`, validFrom })
    assert.equal((await engine.recall(ask(`${i}x`, { validity: 'history' }))).items[0]?.validity?.from?.toISOString(), expected, validFrom)
  }
  for (const validFrom of ['2026', '20260601', '2026-02-29', '2026-06-01T24:00:00Z', '2026-06-01T12:00:60Z', '2026-06-01T12:60:00Z', '2026-06-01T12:00:00+14:01', '2026-06-01T12:00:00+08:60', '2026-06-01T12', '0000-01-01', '2026-W23-1']) {
    assert.match((await answer(remember, { content: 'x', validFrom })).error ?? '', /ISO 8601/, validFrom)
  }
})

for (const [at, start] of [['yesterday', '\'at\' is \'yesterday\''], [1767225600, '\'at\' is \'1767225600\''], ['', '\'at\' is \'\'']] as const) {
  test(`an end at a time that can't be read ends nothing: ${JSON.stringify(at)}`, async () => {
    const { remember, end, read } = hosted({ approvers: [approves] })
    await remember.run({ content: paris })
    const target = await read('Paris'), { error } = await answer(end, { ...target, reason: 'moved', at })
    assert.ok(error.startsWith(start) && error.includes('not an ISO 8601 instant'))
    assert.equal((await read('Paris')).revision, target.revision)
  })
}

const july = () => new Date('2026-07-01T00:00:00Z')

test('an end can\'t lie ahead, and without a time it is now', async () => {
  const { remember, end, read } = hosted({ approvers: [approves], now: july })
  await remember.run({ content: paris })
  const target = await read('Paris'), error = async (at: string) => (await answer(end, { ...target, reason: 'moving', at })).error
  assert.ok((await error('2099-02-30T00:00:00Z')).includes('not an ISO 8601 instant'))
  assert.ok((await error('2026-08-01T00:00:00Z')).includes('\'at\' is 2026-08-01T00:00:00.0000000+00:00, after now (2026-07-01T00:00:00.0000000+00:00)'))
  assert.equal((await read('Paris')).revision, target.revision)
  assert.equal((await answer(end, { ...target, reason: 'moved', at: null })).status, 'Applied')
})

test('an end in the past is taken', async () => {
  const { remember, end, read } = hosted({ approvers: [approves], now: july })
  await remember.run({ content: paris })
  assert.equal((await answer(end, { ...await read('Paris'), reason: 'moved in June', at: '2026-06-01T00:00:00Z' })).status, 'Applied')
})

test('a suggestion that fails costs the list alone, and 0 leaves the list out', async () => {
  const engine = Object.assign(new RecordingEngine('flat'), { findUpdates: async () => { throw new Error('down') } }), remember = (candidateLimit?: number) => named(engineWriteTools(engine, { taskKey: 't', scope: 's', candidateLimit }), 'remember')
  assert.deepEqual(await answer(remember(), { content: 'a' }), { ref: 'flat::1', mayUpdate: [] })
  assert.deepEqual(await answer(remember(0), { content: 'b' }), { ref: 'flat::2' })
})

test('what the engine refuses the model is told, and a failing store the application', async () => {
  const refusing = Object.assign(new RecordingEngine('flat'), { remember: async () => { throw new UnsupportedError('not here') } }), failing = Object.assign(new RecordingEngine('flat'), { remember: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) } })
  const remember = (engine: MemoryEngine) => named(engineWriteTools(engine, { taskKey: 't', scope: 's' }), 'remember')
  assert.deepEqual(await answer(remember(refusing), { content: 'a' }), { error: 'not here' })
  await assert.rejects(remember(failing).run({ content: 'a' }), { code: 'ENOSPC' })
})

test('tools need a task, and an option that isn\'t there is an error', () => {
  const engine = new RecordingEngine('flat')
  assert.throws(() => engineTools(engine, { taskKey: ' ' }), ArgumentError)
  assert.throws(() => engineWriteTools(engine, { taskKey: 't', scope: '' }), ArgumentError)
  assert.throws(() => engineTools(engine, { taskKey: 't', lense: 'x' } as EngineToolsOptions), ArgumentError)
})
