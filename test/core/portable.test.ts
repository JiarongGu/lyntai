// A task of a graph engine as text: what a line holds, which are refused, and that an entry arrives with all that was known of it.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { compositeMemory } from '../../src/core/composite.ts'
import { curatedMemory } from '../../src/core/curated.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { InvalidDataError, UnsupportedError } from '../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../src/core/graph/engine.ts'
import { jsonNumber, vectorCollection } from '../../src/core/keys.ts'
import { perWrite, similarityLinking, subjectLinking } from '../../src/core/policies/index.ts'
import { fieldsOf, graphLines, portableLine, readGraphLines, readPortable, type CarriedNode } from '../../src/core/portable.ts'
import type { ImportResult, MemoryRecall } from '../../src/core/records.ts'
import type { AgeSample, GraphExport, GraphLink, GraphNode, GraphStore } from '../../src/core/store.ts'
import { memoryVectors } from '../../src/core/vectors.ts'
import { fileGraph } from '../../src/stores/files/index.ts'
import { memoryCurated, memoryGraph } from '../../src/stores/memory.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'

const none: AgeSample = { ordinal: 0, volume: 0, elapsedDays: 0 }
const nodeOf = (id: number, more: Partial<GraphNode> = {}): GraphNode => ({
  id, engine: 'engine', taskKey: 't', scope: 's', headline: 'head', content: 'fact', grade: 'associative', createdAt: new Date('2026-01-02T03:04:05Z'), recallCount: 0, stability: 2, difficulty: 5, age: 0, ages: none, relevance: 0, degree: 0,
  strength: 0, strengthAge: 0, strengthAges: none, signals: {}, provenanceRetrievability: 0, provenanceSalience: 0, ...more,
})
const linkOf = (from: number, to: number, kind: string, weight: number, [age, ordinal, volume, elapsedDays]: [number, number, number, number]): GraphLink => ({ from, to, kind, weight, age, ages: { ordinal, volume, elapsedDays }, connects: true })
const textOf = (nodes: GraphNode[], links: GraphLink[] = [], subjects: GraphExport['subjects'] = new Map()): string => [...graphLines('engine', { nodes, links, subjects })].join('')
const nodesIn = async (text: string): Promise<CarriedNode[]> => readGraphLines(await readPortable([text]), 'engine').nodes

// ——— lines ———

test('policy bits up to 62 travel as integer tokens and round trip without rounding', async () => {
  const bits = (1n << 62n) + 1n
  const text = textOf([nodeOf(1, { provenanceRetrievability: bits, provenanceSalience: bits + 2n })])
  assert.match(text, /"provenanceRetrievability":4611686018427387905/)
  const { node } = (await nodesIn(text))[0]!
  assert.equal(node.provenanceRetrievability, bits)
  assert.equal(node.provenanceSalience, bits + 2n)
})

test('half a surrogate pair is written as the replacement character in every text', async () => {
  const text = textOf([nodeOf(1, { content: 'a\ud800', scope: 's\udc00', headline: 'h\ud800x', metadata: { 'k\ud800': 'v\udfff' } })], [], new Map([[1, ['sub\ud800']]]))
  const [{ node }, ...others] = await nodesIn(text) as [CarriedNode, ...CarriedNode[]]
  assert.equal(others.length, 0)
  assert.equal(node.content, 'a\ufffd')
  assert.equal(node.scope, 's\ufffd')
  assert.equal(node.headline, 'h\ufffdx')
  assert.equal(node.metadata!['k\ufffd'], 'v\ufffd')
  assert.deepEqual(node.subjects, ['sub\ufffd'])
})

test('a whole pair travels whole', async () => {
  assert.deepEqual((await nodesIn(textOf([nodeOf(1, { content: 'a\u{1f600}b' })]))).map(({ node }) => node.content), ['a\u{1f600}b'])
})

for (const bad of [NaN, Infinity]) {
  test(`a stability of ${bad} is refused before the first line is written`, () => {
    assert.throws(() => graphLines('engine', { nodes: [nodeOf(1), nodeOf(2, { stability: bad })], links: [], subjects: new Map() }), (error: Error) => error instanceof InvalidDataError && error.message.includes('Nothing was written'))
  })
}

test('a link weight that isn\'t finite is refused before the first line is written', () => {
  assert.throws(() => graphLines('engine', { nodes: [nodeOf(1), nodeOf(2)], links: [linkOf(1, 2, 'about', NaN, [0, 0, 0, 0])], subjects: new Map() }), InvalidDataError)
})

test('an entry with an empty scope and headline makes the round trip', async () => {
  const [{ node }] = await nodesIn(textOf([nodeOf(1, { scope: '', headline: '' })])) as [CarriedNode]
  assert.deepEqual([node.scope, node.headline, node.content], ['', '', 'fact'])
})

test('a line with no scope at all is refused', async () => {
  await assert.rejects(nodesIn(textOf([nodeOf(1)]).replace('"scope":"s",', '')), InvalidDataError)
})

test('a round trip keeps every field it wrote', async () => {
  const text = textOf([nodeOf(1, { content: 'first', metadata: { source: 'owner' } }), nodeOf(2, { content: 'second', stability: 7.5 })], [linkOf(1, 2, 'about', 2, [1, 2, 3, 0.5])], new Map([[2, ['db']]]))
  const { nodes, links } = readGraphLines(await readPortable(text.split('\n')), 'engine')
  assert.deepEqual(nodes.map(({ node }) => node.content), ['first', 'second'])
  assert.equal(nodes[1]!.node.stability, 7.5)
  assert.equal(nodes[0]!.node.metadata!.source, 'owner')
  assert.deepEqual(nodes[1]!.node.subjects, ['db'])
  assert.deepEqual(links, [linkOf(1, 2, 'about', 2, [1, 2, 3, 0.5])])
})

test('what somebody says of a link, and how its target stood, travel with it', async () => {
  const link: GraphLink = { ...linkOf(1, 2, 'reminds-of', 1, [0, 0, 0, 0]), connects: false, note: 'both leaked', seen: '2|', derived: true }, text = textOf([], [link])
  assert.ok(text.endsWith('"elapsedAge":0,"connects":false,"note":"both leaked","seen":"2|","derived":true}\n'))
  assert.deepEqual(readGraphLines(await readPortable([text]), 'engine').links, [link])
})

test('a line is written as the .NET library writes it', () => {
  const node = nodeOf(7, {
    content: '下雨 <b>&\'"+`\\\t\u007f', metadata: { 10: 'x', 9: 'y', a: 'z' }, signals: { salience: 2.5, lost: NaN }, createdAt: new Date('2026-10-24T09:30:00.250Z'), recallCount: 3, stability: 1e-6, difficulty: 5, age: 1e18,
    ages: { ordinal: 12, volume: 1234.5, elapsedDays: 1 / 3 }, provenanceRetrievability: 2, provenanceSalience: 1, validFrom: new Date('2026-10-24T00:00:00Z'), supersededAt: new Date('2026-10-25T00:00:00.007Z'), supersededBy: 9, endedReason: 'moved', occurrence: '#1',
  })
  assert.equal(textOf([node], [], new Map([[7, ['rain', 'cellar']]])), String.raw`{"v":3,"record":"graph","engine":"engine","id":7,"taskKey":"t","scope":"s","headline":"head","content":"\u4E0B\u96E8 \u003Cb\u003E\u0026\u0027\u0022\u002B\u0060\\\t\u007F","grade":"Associative",`
    + String.raw`"metadata":{"10":"x","9":"y","a":"z"},"signals":{"salience":2.5},"subjects":["rain","cellar"],"createdAt":"2026-10-24T09:30:00.25+00:00","recallCount":3,"stability":1E-06,"difficulty":5,"provenanceRetrievability":2,"provenanceSalience":1,`
    + String.raw`"age":1E+18,"ordinalAge":12,"volumeAge":1234.5,"elapsedAge":0.3333333333333333,"validFrom":"2026-10-24T00:00:00+00:00","supersededAt":"2026-10-25T00:00:00.007+00:00","supersededBy":9,"endedReason":"moved","occurrence":"#1"}` + '\n')
})

test('numbers are written with as few digits as read back alike, and with an exponent as the .NET library has it', () => {
  const written: [number, string][] = [
    [0, '0'], [-0, '-0'], [1, '1'], [-2.5, '-2.5'], [0.1, '0.1'], [0.0001, '0.0001'], [0.00012, '0.00012'], [0.00001, '1E-05'], [-1.25e-7, '-1.25E-07'], [1e-300, '1E-300'], [100, '100'], [99999999999999, '99999999999999'], [100000000000000, '100000000000000'],
    [999999999999999, '999999999999999'], [1e15, '1000000000000000'], [1.5e16, '15000000000000000'], [12345678901234568, '12345678901234568'], [1e17, '1E+17'], [123456789012345680, '1.2345678901234568E+17'], [1.5e300, '1.5E+300'], [1 / 3, '0.3333333333333333'], [1234567890123.4567, '1234567890123.4568'],
  ]
  for (const [value, text] of written) assert.equal(jsonNumber(value), text)
})

test('lines are taken with or without their breaks, or as one text', async () => {
  const [a, b] = [portableLine('curated', 'g', fieldsOf({ kind: 'k' })), portableLine('curated', 'g', fieldsOf({ kind: 'l' }))] as [string, string]
  for (const source of [[a, b], [a.trimEnd(), b.trimEnd()], a + b, [a + b], `${a.trimEnd()}\r\n${b}`]) assert.deepEqual((await readPortable(source)).map(({ number, body }) => [number, body.kind]), [[1, 'k'], [2, 'l']])
  assert.deepEqual((await readPortable(`\n${a}\n\n${b}`)).map(({ number }) => number), [2, 5])
})

// ——— carrying a memory ———

const name = 'project/graph'
const parts: GraphParts = { aging: [perWrite()] }
const engineOf = (store: GraphStore, more: GraphParts = parts): GraphMemory => graphMemory(name, store, undefined, more)
const scratch = join(import.meta.dirname, '../../.tmp', `portable-${process.pid}`)
let folders = 0
after(() => rmSync(scratch, { recursive: true, force: true }))
const backends: Record<string, () => GraphStore> = {
  'this process': () => memoryGraph(),
  'a folder': () => { const folder = join(scratch, String(++folders)); mkdirSync(folder, { recursive: true }); return fileGraph(folder) },
  SQLite: () => sqliteStores(':memory:').graph,
}

async function seeded(store: GraphStore): Promise<GraphMemory> {
  const engine = engineOf(store), written = []
  for (let i = 0; i < 6; i++) written.push(await engine.remember({ taskKey: 't', scope: 's', content: `deploy fact number ${i} about the pipeline` }))
  written.push(await engine.remember({ taskKey: 't', scope: 's', content: 'the production database is db-prod-2', grade: 'authoritative', metadata: { source: 'owner' } }))
  await engine.recall({ taskKey: 't', scope: 's', query: 'deploy fact number 4', limit: 3 })
  await engine.link(written[0]!.reference, written[5]!.reference, { kind: 'about', weight: 2, symmetric: true })
  await store.recordSubjects(name, Number(written[1]!.reference.id), ['pipeline', 'deploy'])
  await store.recordSubjects(name, Number(written[6]!.reference.id), ['database'])
  for (let i = 0; i < 30; i++) await engine.remember({ taskKey: 't', scope: 'noise', content: `unrelated note ${i}` })
  await engine.recall({ taskKey: 't', scope: 's', query: 'deploy fact number 5', limit: 2 })
  return engine
}

async function exported(engine: MemoryEngine, taskKey: string, scope?: string): Promise<string> {
  let text = ''
  await engine.export!(taskKey, scope, (line) => { text += line })
  return text
}
const imported = (engine: MemoryEngine, taskKey: string, scope: string | undefined, text: string): Promise<ImportResult> => engine.import!(taskKey, scope, [text])

/** All that is known of a task, without the IDs that differ from one store to the next. */
async function stateOf(store: GraphStore, taskKey: string, scope?: string): Promise<unknown[]> {
  const { nodes, links, subjects } = await store.exportTask!(name, taskKey, scope), content = new Map(nodes.map((node) => [node.id, node.content]))
  return [
    ...nodes.map((n) => [n.scope, n.headline, n.content, n.grade, n.recallCount, n.stability, n.difficulty, n.age, n.ages.ordinal, n.ages.volume, n.provenanceRetrievability, n.provenanceSalience, Object.entries(n.signals).sort(), n.metadata?.source, n.degree, n.strength, [...subjects.get(n.id) ?? []].sort()]),
    ...links.map((l) => [content.get(l.from), content.get(l.to), l.kind, l.weight, l.age, l.ages.ordinal]),
  ]
}
const pageOf = ({ items }: MemoryRecall) => items.map((item) => [item.headline, item.grade, item.retrievability.toFixed(9)])

for (const [backend, open] of Object.entries(backends)) {
  test(`a round trip in ${backend} keeps decay, links, subjects and what is buried, and recalls alike`, async () => {
    const [from, to] = [open(), open()], source = await seeded(from), into = engineOf(to), text = await exported(source, 't', 's')
    const records = text.trimEnd().split('\n').map((line) => (JSON.parse(line) as { record: string }).record), links = records.filter((record) => record === 'link').length
    assert.equal(records.filter((record) => record === 'graph').length, 7)
    assert.ok(links >= 2)
    assert.deepEqual(await imported(into, 't', 's', text), { imported: 7, alreadyPresent: 0, links, linksDropped: 0 })
    assert.deepEqual(await stateOf(to, 't', 's'), await stateOf(from, 't', 's'))
    const counts = await source.count('t', { scope: 's', minRetrievability: 0.5 })
    assert.ok(counts!.buried! >= 1 && counts!.buried! <= 5)
    assert.deepEqual(await into.count('t', { scope: 's', minRetrievability: 0.5 }), counts)
    const query = { taskKey: 't', scope: 's', query: 'pipeline deploy fact', limit: 5 }
    assert.deepEqual(pageOf(await into.recall(query)), pageOf(await source.recall(query)))
    await from.close?.()
    await to.close?.()
  })
}

const pairs = Object.keys(backends).flatMap((a) => Object.keys(backends).filter((b) => b !== a).map((b) => [a, b] as const))
for (const [a, b] of pairs) {
  test(`a memory moves from ${a} to ${b} with its state`, async () => {
    const [from, to] = [backends[a]!(), backends[b]!()], source = await seeded(from), into = engineOf(to)
    await imported(into, 't', 's', await exported(source, 't', 's'))
    assert.deepEqual(await stateOf(to, 't', 's'), await stateOf(from, 't', 's'))
    assert.deepEqual(await into.count('t', { scope: 's', minRetrievability: 0.5 }), await source.count('t', { scope: 's', minRetrievability: 0.5 }))
    await from.close?.()
    await to.close?.()
  })
}

test('importing twice adds nothing, and never refreshes an entry that is there', async () => {
  const text = await exported(await seeded(memoryGraph()), 't', 's'), store = memoryGraph(), into = engineOf(store)
  const held = Number((await into.remember({ taskKey: 't', scope: 's', content: 'deploy fact number 0 about the pipeline' })).reference.id)
  await into.remember({ taskKey: 't', scope: 'other', content: 'something of the target\'s own' })
  const of = ({ recallCount, stability, age, ages, headline }: GraphNode) => ({ recallCount, stability, age, ordinal: ages.ordinal, headline }), before = of(store.get(name, held)!)
  const first = await imported(into, 't', 's', text), state = await stateOf(store, 't'), second = await imported(into, 't', 's', text)
  assert.deepEqual([first.imported, first.alreadyPresent], [6, 1])
  assert.deepEqual(second, { imported: 0, alreadyPresent: 7, links: 0, linksDropped: 0 })
  assert.deepEqual(await stateOf(store, 't'), state)
  assert.deepEqual(of(store.get(name, held)!), before)
})

test('a link to an entry that isn\'t in the file is dropped and counted', async () => {
  const source = engineOf(memoryGraph(), { ...parts, linking: [similarityLinking(), subjectLinking()] })
  const a = await source.remember({ taskKey: 't', scope: 'a', content: 'kept in scope a' }), b = await source.remember({ taskKey: 't', scope: 'b', content: 'left behind in scope b' }), a2 = await source.remember({ taskKey: 't', scope: 'a', content: 'also in scope a' })
  await source.link(a.reference, b.reference, { symmetric: true })
  await source.link(a.reference, a2.reference)
  assert.deepEqual(await imported(engineOf(memoryGraph()), 't', undefined, await exported(source, 't', 'a')), { imported: 2, alreadyPresent: 0, links: 1, linksDropped: 1 })
})

test('an import lands under the task it names, and a named scope takes every line', async () => {
  const text = await exported(await seeded(memoryGraph()), 't'), store = memoryGraph()
  assert.equal((await imported(engineOf(store), 'x', 'only', text)).imported, 37)
  assert.equal(store.count(name, 'x', 'only').entries, 37)
  assert.equal(store.count(name, 't', undefined).entries, 0)
})

test('an engine with vectors indexes what it imports', async () => {
  const text = await exported(await seeded(memoryGraph()), 't', 's'), vectors = memoryVectors(), store = memoryGraph()
  const embedder = { model: 'length', embed: async (texts: string[]) => texts.map((one) => [one.length, 1, 0.5]) }
  await imported(engineOf(store, { ...parts, embedder, vectors }), 't', 's', text)
  const ids = store.seed(name, 't', 's', undefined, 2 ** 31 - 1).map((node) => String(node.id))
  assert.equal((await vectors.get(vectorCollection(name, 't', 's'), ids)).length, 7)
})

test('over a store that can\'t carry the state the engine refuses, and a composite names it', async () => {
  const { exportTask: _, importNodes: _i, importLinks: _l, ...store } = memoryGraph(), engine = engineOf(store)
  await engine.remember({ taskKey: 't', scope: 's', content: 'a fact' })
  await assert.rejects(exported(engine, 't'), UnsupportedError)
  await assert.rejects(imported(engine, 't', undefined, ''), UnsupportedError)
  const curated = memoryCurated()
  curated.add({ kind: 'memory', content: 'a curated fact', taskKey: 't' })
  const result = await compositeMemory('p', [curatedMemory('p/notes', curated), engine], { log: () => {} }).export('t', undefined, () => {})
  assert.equal(result.exported, 1)
  assert.deepEqual(result.skipped, [name])
})

test('a composite exports and imports its graph member beside a curated one', async () => {
  const curated = memoryCurated()
  curated.add({ kind: 'memory', content: 'a curated fact', taskKey: 't', scope: 's' })
  const from = compositeMemory('p', [curatedMemory('p/notes', curated), await seeded(memoryGraph())]), into = compositeMemory('p', [curatedMemory('p/notes', memoryCurated()), engineOf(memoryGraph())])
  let text = ''
  const out = await from.export('t', 's', (line) => { text += line }), result = await into.import('t', 's', [text])
  assert.equal(out.exported, 8)
  assert.ok(out.links > 0)
  assert.deepEqual([result.imported, result.alreadyPresent, result.links], [8, 0, out.links])
})

const good = '{"v":1,"record":"graph","engine":"g","id":1,"scope":"s","headline":"h","content":"c","grade":"Associative","createdAt":"2026-10-24T00:00:00+00:00","recallCount":0,"stability":5,"difficulty":5,"age":1,"ordinalAge":1,"volumeAge":1,"elapsedAge":0}'
const second = good.replace('"id":1', '"id":2')

test('a composite\'s refusal names the line that an editor shows', async () => {
  const into = compositeMemory('p', [curatedMemory('p/notes', memoryCurated()), engineOf(memoryGraph())]), mine = (line: string) => line.replace('"engine":"g"', `"engine":"${name}"`)
  const curated = '{"v":1,"record":"curated","engine":"p/notes","kind":"memory","content":"c","enabled":true}', file = ['', mine(good), '', curated, '', mine(second.replace('"stability":5', '"stability":"x"'))].join('\n')
  await assert.rejects(into.import('t', undefined, [file]), (error: Error) => error instanceof InvalidDataError && error.message.includes('line 6 '))
})

const link = (kind: string, weight: string) => `{"v":1,"record":"link","engine":"g","from":1,"to":1,"kind":${kind},"weight":${weight},"age":0,"ordinalAge":0,"volumeAge":0,"elapsedAge":0}`
const refused: [string, string][] = [
  [second.replace('"stability":5', '"stability":"x"'), 'stability'],
  [second.replace('"grade":"Associative"', '"grade":"Inherit"'), 'grade'],
  [second.replace('"createdAt":"2026-10-24T00:00:00+00:00"', '"createdAt":5'), 'createdAt'],
  [second.replace('"createdAt":"2026-10-24T00:00:00+00:00"', '"createdAt":null'), 'createdAt'],
  [second.replace('"age":1', '"age":null'), 'age'],
  [second.replace('"age":1', '"age":-3'), '"age"'],
  [second.replace('"volumeAge":1', '"volumeAge":-1'), 'volumeAge'],
  [link('""', '-2'), 'weight'],
  [good.replace('"content":"c"', '"content":"d"'), 'id'],
  [link('""', '"heavy"'), 'weight'],
  ['{"v":1,"record":"curated","engine":"g","kind":"memory","content":"c","enabled":true}', 'curated'],
  [link('5', '1'), '"kind"'],
  [second.replace('"elapsedAge":0}', '"elapsedAge":0,"endedReason":5}'), 'endedReason'],
  [second.replace('"elapsedAge":0}', '"elapsedAge":0,"endedReason":"moved away"}'), 'endedReason'],
  [second.replace('"elapsedAge":0}', '"elapsedAge":0,"recheck":{"on":"friday"}}'), 'recheck'],
  [second.replace('"elapsedAge":0}', '"elapsedAge":0,"occurrence":" "}'), 'occurrence'],
  [second.replace('"v":1', '"v":4'), 'versions 1 to 3'],
]
for (const [i, [bad, named]] of refused.entries()) {
  test(`a line that can't be honoured refuses the whole file and writes nothing: ${i + 1}, ${named}`, async () => {
    const store = memoryGraph()
    await assert.rejects(imported(engineOf(store), 't', undefined, `${good}\n${bad}\n`), (error: Error) => error instanceof InvalidDataError && error.message.includes(named))
    assert.equal(store.count(name, 't', undefined).entries, 0)
  })
}

test('a time is read as JSON has it, and one that isn\'t there is refused', async () => {
  const at = async (time: string) => (await nodesIn(good.replace('"2026-10-24T00:00:00+00:00"', JSON.stringify(time))))[0]!.node.createdAt.toISOString()
  assert.equal(await at('2026-10-24T08:00:00.1234567+08:00'), '2026-10-24T00:00:00.123Z')
  assert.equal(await at('2026-10-24T00:00Z'), '2026-10-24T00:00:00.000Z')
  assert.equal(await at('2024-02-29'), new Date(2024, 1, 29).toISOString())
  for (const wrong of ['2026-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-10-24T25:00:00Z', '24.10.2026', '2026-10-24 00:00:00Z']) await assert.rejects(at(wrong), InvalidDataError)
})
