// A catalog as text: what a task exports, and what becomes of it elsewhere.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../src/core/composite.ts'
import { curatedMemory, metadataValue, type CuratedOptions } from '../../src/core/curated.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { ArgumentError, InvalidDataError } from '../../src/core/errors.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import type { CuratedStore } from '../../src/core/stores.ts'
import { memoryCurated, memoryGraph } from '../../src/stores/memory.ts'
import { RecordingEngine } from './engine-fakes.ts'
import { curatedStores } from './engine-stores.ts'

async function seeded(store: CuratedStore = memoryCurated()): Promise<CuratedStore> {
  await store.add({ kind: 'memory', content: 'the release gate is verify', taskKey: 't', scope: 'a', metadata: { source: 'owner' } })
  await store.add({ kind: 'memory', content: 'wrap prose at 110 columns', enabled: false, taskKey: 't', scope: 'a' })
  await store.add({ kind: 'memory', content: 'scope b only', taskKey: 't', scope: 'b' })
  await store.add({ kind: 'memory', content: 'another task', taskKey: 'u', scope: 'a' })
  await store.add({ kind: 'memory', content: 'applies everywhere' })
  await store.add({ kind: 'style', content: 'another section', taskKey: 't', scope: 'a' })
  return store
}
async function exported(engine: MemoryEngine, taskKey: string, scope?: string): Promise<string[]> {
  const lines: string[] = []
  await engine.export!(taskKey, scope, (line) => { lines.push(line) })
  return lines
}
const notes = (store: CuratedStore, options?: CuratedOptions) => curatedMemory('notes', store, options)
const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line) as { v: number; content: string; grade: string })
const counted = (imported: number, alreadyPresent: number) => ({ imported, alreadyPresent, links: 0, linksDropped: 0 })

test('an export of a task and a scope holds exactly its entries', async () => {
  const lines = parsed(await exported(notes(await seeded()), 't', 'a'))
  assert.deepEqual(lines.map(({ content }) => content).sort(), ['the release gate is verify', 'wrap prose at 110 columns'])
  assert.ok(lines.every(({ v }) => v === 1))
})

test('without a scope it holds every scope of the task, and nothing of another', async () => {
  const contents = parsed(await exported(notes(await seeded()), 't')).map(({ content }) => content)
  assert.equal(contents.length, 3)
  assert.ok(!contents.includes('another task') && !contents.includes('applies everywhere'))
})

test('there is no export or import without a task', async () => {
  await assert.rejects(exported(notes(memoryCurated()), ''), ArgumentError)
  await assert.rejects(notes(memoryCurated()).import(' ', undefined, []), ArgumentError)
})

test('a line has its fields in a fixed order', async () => {
  const store = memoryCurated({ now: () => new Date('2026-01-01T00:00:00Z') })
  store.add({ kind: 'memory', content: 'exact', taskKey: 't', scope: 'a', metadata: { b: '1', a: '2' } })
  assert.deepEqual(await exported(notes(store), 't'), [
    '{"v":1,"record":"curated","engine":"notes","taskKey":"t","scope":"a","kind":"memory","content":"exact","enabled":true,"grade":"Authoritative","metadata":{"a":"2","b":"1"},"createdAt":"2026-01-01T00:00:00+00:00","updatedAt":"2026-01-01T00:00:00+00:00","revision":1}\n',
  ])
})

for (const target of ['memory', 'file'] as const) {
  test(`from SQLite to ${target}, the content, section, switch and metadata arrive, and the grade can be read`, async (t) => {
    const destination = curatedStores[target](t), grade: CuratedOptions['grade'] = (entry) => (metadataValue(entry, 'source') === 'owner' ? 'authoritative' : 'associative')
    const lines = await exported(notes(await seeded(curatedStores.sqlite(t)), { grade }), 't', 'a')
    assert.deepEqual(await notes(destination).import('t', 'a', lines), counted(2, 0))
    const all = await destination.list({ taskKey: 't', scope: 'a' }), gate = all.find(({ content }) => content === 'the release gate is verify')!, prose = all.find(({ content }) => content === 'wrap prose at 110 columns')!
    assert.equal(all.length, 2)
    assert.deepEqual([gate.kind, gate.enabled, gate.metadata], ['memory', true, { source: 'owner' }])
    assert.deepEqual([prose.enabled, prose.metadata], [false, undefined])
    assert.deepEqual(new Map(parsed(lines).map(({ content, grade }) => [content, grade])), new Map([['the release gate is verify', 'Authoritative'], ['wrap prose at 110 columns', 'Associative']]))
    assert.ok(all.every(({ revision }) => revision === 1))
    assert.equal(await destination.update(gate.id, { content: 'edited' }, 1), 'updated')
  })
}

test('importing twice adds nothing, and what is there stays as it is', async () => {
  const lines = await exported(notes(await seeded()), 't', 'a'), target = memoryCurated(), engine = notes(target)
  const held = target.add({ kind: 'memory', content: 'the release gate is verify', enabled: false, taskKey: 't', scope: 'a', metadata: { source: 'target' } })
  assert.deepEqual(await engine.import('t', 'a', lines), counted(1, 1))
  assert.deepEqual(await engine.import('t', 'a', lines), counted(0, 2))
  assert.equal(target.list({ taskKey: 't', scope: 'a' }).length, 2)
  const kept = target.get(held)!
  assert.deepEqual([kept.enabled, kept.metadata], [false, { source: 'target' }])
})

test('a scope named for the import receives every line, and without one each keeps its own', async () => {
  const lines = await exported(notes(await seeded()), 't'), one = memoryCurated(), other = memoryCurated()
  await notes(one).import('x', 'only', lines)
  assert.deepEqual(one.list().map(({ taskKey, scope }) => [taskKey, scope]), [['x', 'only'], ['x', 'only'], ['x', 'only']])
  await notes(other).import('x', undefined, lines)
  assert.deepEqual(other.list().map(({ taskKey, scope }) => `${taskKey}/${scope}`).sort(), ['x/a', 'x/a', 'x/b'])
})

for (const [bad, told] of [
  ['not json', 'line 2'], ['{"v":2,"record":"curated","engine":"notes","kind":"memory","content":"c","enabled":true}', 'version 2'], ['{"record":"curated","engine":"notes","kind":"memory","content":"c","enabled":true}', 'line 2'],
  ['{"v":1,"record":"graph","engine":"notes","kind":"memory","content":"c","enabled":true}', 'graph'], ['{"v":1,"record":"curated","engine":"notes","kind":"style","content":"c","enabled":true}', 'style'],
  ['{"v":1,"record":"curated","engine":"notes","kind":"memory","enabled":true}', 'content'],
] as const) {
  test(`a line that can't be honored refuses the whole file: ${told}, ${bad.slice(0, 30)}`, async () => {
    const target = memoryCurated(), good = '{"v":1,"record":"curated","engine":"notes","kind":"memory","content":"fine","enabled":true}'
    await assert.rejects(notes(target).import('t', undefined, [good, bad]), (error: Error) => error instanceof InvalidDataError && error.message.includes(told))
    assert.deepEqual(target.list(), [])
  })
}

test('an engine of every section exports them all, and imports each into its own', async () => {
  const all = { kind: null }, target = memoryCurated()
  await notes(target, all).import('t', 'a', await exported(notes(await seeded(), all), 't', 'a'))
  assert.deepEqual(target.list().map(({ kind }) => kind).sort(), ['memory', 'memory', 'style'])
})

// ——— through a composite ———

test('a composite exports the members that can, names the others, and imports each line by its member', async () => {
  const source = await seeded(), lines: string[] = [], log = () => {}
  const blend = compositeMemory('p', [curatedMemory('p/notes', source), curatedMemory('p/style', source, { kind: 'style' }), new RecordingEngine('p/graph')], { log })
  assert.deepEqual(await blend.export('t', 'a', (line) => { lines.push(line) }), { exported: 3, links: 0, skipped: ['p/graph'] })
  const target = memoryCurated(), into = compositeMemory('p', [curatedMemory('p/notes', target), curatedMemory('p/style', target, { kind: 'style' })])
  assert.deepEqual(await into.import('t', 'a', lines), counted(3, 0))
  assert.equal(target.list({ kind: 'style' }).length, 1)
  await assert.rejects(compositeMemory('q', [curatedMemory('q/notes', target)]).import('t', 'a', lines), (error: Error) => error instanceof InvalidDataError && error.message.includes('p/notes'))
})

test('a member\'s refusal names the line of the whole file', async () => {
  const lineOf = (engine: string, kind: string) => `{"v":1,"record":"curated","engine":"${engine}","kind":"${kind}","content":"c","enabled":true}`, target = memoryCurated()
  const into = compositeMemory('p', [curatedMemory('p/notes', target), curatedMemory('p/style', target, { kind: 'style' })])
  await assert.rejects(into.import('t', 'a', [lineOf('p/style', 'style'), '', lineOf('p/notes', 'memory'), '', lineOf('p/style', 'memory')]), /line 5 belongs to section 'memory'/)
})

test('entries of a graph and of a catalog go into one file, and back', async () => {
  const make = () => compositeMemory('p', [curatedMemory('p/notes', memoryCurated()), graphMemory('p/graph', memoryGraph())]), from = make(), to = make(), lines: string[] = []
  await from.remember({ taskKey: 't', scope: 's', content: 'the release gate is verify', grade: 'authoritative' })
  for (const content of ['the ferry leaves at nine', 'the ferry is late']) await from.remember({ taskKey: 't', scope: 's', content, grade: 'associative' })
  const { exported: count, links, skipped } = await from.export('t', undefined, (line) => { lines.push(line) })
  assert.deepEqual([count, skipped], [3, []])
  assert.deepEqual(await to.import('t', undefined, lines), { imported: 3, alreadyPresent: 0, links, linksDropped: 0 })
  assert.equal((await to.recall({ taskKey: 't', scope: 's', query: 'ferry' })).items.length, 2)
  assert.deepEqual(await to.import('t', undefined, lines), { imported: 0, alreadyPresent: 3, links: 0, linksDropped: 0 })
})
