// What every engine has to do, whatever it keeps its entries in.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../src/core/composite.ts'
import { curatedMemory } from '../../src/core/curated.ts'
import type { MemoryEngine } from '../../src/core/engine.ts'
import { UnsupportedError } from '../../src/core/errors.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../src/core/lexical.ts'
import { semanticMemory, type SemanticMemory } from '../../src/core/semantic.ts'
import type { WordStore } from '../../src/core/stores.ts'
import { walkEngine } from '../../src/core/walk.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { allOf, fakeCurated, fakeSemantic, fakeWords, itemOf } from './engine-fakes.ts'

const scope = 's', written = { kind: 'standing', source: 'operator' }
const has = (items: { headline: string }[], text: string): boolean => items.some(({ headline }) => headline.includes(text))
const least = -(2 ** 31)

/** As many entries of each grade that the engine holds. */
async function fill(engine: MemoryEngine, taskKey: string, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    if (engine.supported.includes('associative')) await engine.remember({ taskKey, scope, content: `bounded entry number ${i} about deployment`, grade: 'associative' })
    if (engine.supported.includes('authoritative')) await engine.remember({ taskKey, scope, content: `exact deployment fact number ${i}`, grade: 'authoritative' })
  }
}

async function keepsMetadata(engine: MemoryEngine, taskKey: string, carries: boolean): Promise<void> {
  await engine.remember({ taskKey, scope, content: 'the rollback window is thirty minutes', metadata: written })
  const found = (await engine.recall({ taskKey, scope, query: 'rollback' })).items.filter(({ headline }) => headline.includes('rollback'))
  assert.equal(found.length, 1)
  assert.deepEqual(found[0]!.metadata, carries ? written : undefined)
}

function contract(kind: string, make: () => MemoryEngine, { carries, expands = false }: { carries: boolean; expands?: boolean }): void {
  const fact = (sentence: string, check: (engine: MemoryEngine, taskKey: string) => Promise<void>) => test(`${kind}: ${sentence}`, () => check(make(), 'k'))

  fact('what is remembered is recalled', async (engine, taskKey) => {
    await engine.remember({ taskKey, scope, content: 'the deploy pipeline needs approval' })
    assert.ok(has((await engine.recall({ taskKey, scope, query: 'pipeline' })).items, 'approval'))
  })
  fact('every item carries the name of the engine', async (engine, taskKey) => {
    await engine.remember({ taskKey, scope, content: 'ownership is recorded on the reference' })
    const { items } = await engine.recall({ taskKey, scope, query: 'ownership' })
    assert.ok(items.length > 0)
    for (const { reference } of items) assert.ok(reference.engine.startsWith(engine.name.split('/')[0]!))
  })
  fact('a recall says what took part in it', async (engine, taskKey) => {
    await engine.remember({ taskKey, scope, content: 'tiers are reported' })
    assert.notDeepEqual((await engine.recall({ taskKey, scope, query: 'tiers' })).ran, [])
  })
  fact('a grade it can\'t hold is refused and not stored as another', async (engine, taskKey) => {
    if (engine.supported.length === 2) return
    const grade = engine.supported.includes('authoritative') ? 'associative' as const : 'authoritative' as const
    await assert.rejects(engine.remember({ taskKey, scope, content: 'graded write', grade }), UnsupportedError)
  })
  fact('an entry written without a grade is returned with one', async (engine, taskKey) => {
    await engine.remember({ taskKey, scope, content: 'grade resolves on read' })
    const { items } = await engine.recall({ taskKey, scope, query: 'resolves' })
    assert.ok(items.length > 0)
    for (const { grade } of items) assert.ok(grade === 'associative' || grade === 'authoritative')
  })
  fact('authoritative items always carry their full content', async (engine, taskKey) => {
    if (!engine.supported.includes('authoritative')) return
    await engine.remember({ taskKey, scope, content: 'the build gate is dev.mjs verify', grade: 'authoritative' })
    const exact = (await engine.recall({ taskKey, scope, query: 'gate' })).items.filter(({ grade }) => grade === 'authoritative')
    assert.ok(exact.length > 0)
    for (const { content } of exact) assert.equal(content, 'the build gate is dev.mjs verify')
  })
  fact('full detail returns the content of every item', async (engine, taskKey) => {
    const content = 'the deployment pipeline requires two approvals before it will promote a build to production, and the second approver may not be the author of the change being promoted'
    assert.ok(content.length > 120)
    await engine.remember({ taskKey, scope, content })
    const { items } = await engine.recall({ taskKey, scope, query: 'approvals', detail: 'full' })
    assert.ok(items.some((item) => item.content === content))
    assert.ok(items.every((item) => item.content !== undefined))
  })
  fact('a blank query doesn\'t throw', async (engine, taskKey) => {
    assert.ok(Array.isArray((await engine.recall({ taskKey, scope, query: '   ' })).items))
  })
  fact('a call that was stopped throws', async (engine, taskKey) => {
    await assert.rejects(engine.recall({ taskKey, scope, query: 'anything' }, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  })
  fact('a recall returns at most the limit', async (engine, taskKey) => {
    await fill(engine, taskKey, 6)
    assert.ok((await engine.recall({ taskKey, scope, query: 'deployment' })).items.length > 0)
    const { items } = await engine.recall({ taskKey, scope, query: 'deployment', limit: 2 })
    assert.ok(items.length > 0 && items.length <= 2)
  })
  fact('a limit of zero or less returns no items', async (engine, taskKey) => {
    await fill(engine, taskKey, 3)
    assert.ok((await engine.recall({ taskKey, scope, query: 'deployment', limit: 2 })).items.length > 0)
    for (const limit of [0, -1, least]) for (const query of ['deployment', undefined]) assert.deepEqual((await engine.recall({ taskKey, scope, query, limit })).items, [], `${limit} ${query}`)
  })
  fact('a write that states valid time is kept or refused, and never stored without it', async (engine, taskKey) => {
    const june = new Date('2026-06-01T00:00:00Z'), write = { taskKey, scope, content: 'the lease runs until june', validTo: june }, ask = { taskKey, scope, query: 'lease' }
    if (!engine.holdsValidity) {
      await assert.rejects(engine.remember(write), UnsupportedError)
      assert.deepEqual((await engine.recall(ask)).items, [])
      return
    }
    await engine.remember(write)
    assert.equal((await engine.recall({ ...ask, validity: new Date('2026-05-31T00:00:00Z') })).items.length, 1)
    assert.equal((await engine.recall({ ...ask, validity: june })).items.length, 0)
    const history = (await engine.recall({ ...ask, validity: 'history' })).items
    assert.equal(history.length, 1)
    assert.deepEqual(history[0]!.validity!.to, june)
  })
  fact(`metadata is ${carries ? 'returned' : 'absent'}`, (engine, taskKey) => keepsMetadata(engine, taskKey, carries))
  fact('metadata is there after an expansion as well', async (engine, taskKey) => {
    const { reference } = await engine.remember({ taskKey, scope, content: 'the rollback window is thirty minutes', metadata: written })
    if (!engine.expand) return assert.ok(!expands)
    const { items } = await engine.expand({ reference })
    if (!expands) return assert.deepEqual(items, [])
    assert.deepEqual(items.filter((item) => item.reference.id === reference.id).map(({ metadata }) => metadata), [carries ? written : undefined])
  })
  fact('a walk has at least one step and never throws', async (engine, taskKey) => {
    await engine.remember({ taskKey, scope, content: 'the rollback window is thirty minutes' })
    const steps = await allOf(walkEngine(engine, { taskKey, scope, query: 'rollback' }))
    assert.ok(steps.length > 0)
    assert.deepEqual(steps.map(({ number }) => number), steps.map((_, i) => i + 1))
  })
}

contract('words', () => lexicalMemory('lex', fakeWords()), { carries: false })
contract('meaning', () => semanticMemory('sem', fakeSemantic()), { carries: false })
contract('graph', () => graphMemory('graph', memoryGraph()), { carries: true, expands: true })
contract('composite', () => compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), curatedMemory('blend/cur', fakeCurated(), { kind: 'glossary' })]), { carries: false })
contract('catalog', () => curatedMemory('cur', fakeCurated(), { kind: 'glossary' }), { carries: true })

for (const limit of [0, -2]) {
  const ask = { taskKey: 't', scope, query: 'entry' }
  const checks = async (engine: MemoryEngine) => {
    assert.equal((await engine.recall({ ...ask, limit: 1 })).items.length, 1)
    assert.deepEqual((await engine.recall({ ...ask, limit })).items, [])
  }

  test(`words: a limit of ${limit} returns nothing from a store that ignores it`, async () => {
    const store: WordStore = { remember() {}, recall: (taskKey) => [{ id: 1, taskKey, scope, content: 'an entry', createdAt: new Date(0) }], forget() {}, prune: () => 0 }
    await checks(lexicalMemory('lex', store))
  })
  test(`meaning: a limit of ${limit} returns nothing from a store that ignores it`, async () => {
    const semantic: SemanticMemory = { async remember() {}, recall: async () => [{ content: 'an entry', score: 0.9 }], async forget() {} }
    await checks(semanticMemory('sem', semantic))
  })
  test(`composite: a limit of ${limit} cuts a member that ignored it to nothing`, async () => {
    const member: MemoryEngine = { name: 'blend/own', supported: ['associative'], remember: async () => { throw new UnsupportedError() }, recall: async () => ({ items: [itemOf('blend/own', '1', { headline: 'an entry', content: 'an entry' })], ran: ['lexical'] }) }
    await checks(compositeMemory('blend', [member]))
  })
}

test('a composite doesn\'t strip metadata from a member that carries it', async () => {
  await keepsMetadata(compositeMemory('blend', [curatedMemory('blend/cur', fakeCurated(), { kind: 'glossary' }), lexicalMemory('blend/lex', fakeWords())]), 'k', true)
})

test('a recall of a catalog without a query returns only the section of the engine and honors the limit', async () => {
  const store = fakeCurated(), glossary = curatedMemory('cur/glossary', store, { kind: 'glossary' }), style = curatedMemory('cur/style', store, { kind: 'style' }), exact = { taskKey: 't', scope, grade: 'authoritative' as const }
  await glossary.remember({ ...exact, content: 'a glossary fact' })
  await glossary.remember({ ...exact, content: 'another glossary fact' })
  await style.remember({ ...exact, content: 'a style rule' })
  assert.deepEqual((await glossary.recall({ taskKey: 't', scope })).items.map(({ content }) => content), ['a glossary fact', 'another glossary fact'])
  assert.equal((await glossary.recall({ taskKey: 't', scope, limit: 1 })).items.length, 1)
})
