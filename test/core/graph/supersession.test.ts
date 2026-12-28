// To store an entry and end those it replaces as one change, each only as it was read.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentError, KeyConflictError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphParts } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite, type Aging } from '../../../src/core/policies/index.ts'
import type { MemoryRecall, MemoryRef, MemoryWrite, Reading, Supersession } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords, say, wordEmbedder } from '../engine-fakes.ts'
import { idOf, only } from '../recall/helpers.ts'
import { abilities, contents, day, fact, jan, jul, later, mar, pick, plainStore, reading, thrown, took, writeHostile } from './helpers.ts'

const name = 'supersede'
const engineOn = (store: GraphStore = memoryGraph(), parts: GraphParts = {}, called = name): GraphMemory => graphMemory(called, store, undefined, { aging: [perWrite()], now: () => jul, log: () => {}, ...parts })
const ask = (validity?: Reading) => reading('lives works', validity)
const remembered = async (engine: GraphMemory, content: string, write?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(fact(content, write))).reference
const historyOf = async (engine: Pick<GraphMemory, 'recall'>): Promise<MemoryRecall> => engine.recall(ask('history'))
const itemOf = (recall: MemoryRecall, { id }: MemoryRef) => only(recall.items.filter((item) => item.reference.id === id))

type Predecessor = Supersession['predecessors'][number]
/** An entry with the revision it has now. */
const read = async (engine: GraphMemory, entry: MemoryRef): Promise<Predecessor> => ({ entry, expectedRevision: itemOf(await historyOf(engine), entry).revision! })

test('one call stores the successor and ends every predecessor, each guarded by its revision', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), london = await remembered(engine, 'works in London')
  const result = await engine.supersede({ successor: fact('lives and works in Rome', { validFrom: mar }), predecessors: [await read(engine, paris), await read(engine, london)], reason: 'relocated' })
  assert.equal(result.applied, true)
  assert.deepEqual(contents(await engine.recall(ask())), ['lives and works in Rome'])
  assert.ok(result.predecessors.every(({ outcome }) => outcome === 'ended'))
  const history = await historyOf(engine)
  assert.equal(history.items.length, 3)
  for (const one of [paris, london]) assert.deepEqual(itemOf(history, one).validity, { from: jan, supersededAt: mar, supersededBy: result.successor, endedReason: 'relocated' })
  assert.deepEqual(contents(await engine.recall(ask(later(jan, 5 * day)))), ['lives in Paris', 'works in London'])
  assert.ok(took(result, 'graph'))
})

test('one stale revision stores nothing, and the result says which predecessor moved', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), london = await remembered(engine, 'works in London'), reviewed = [await read(engine, paris), await read(engine, london)]
  await remembered(engine, 'works in London', { headline: 'reworded after the review' })
  const result = await engine.supersede({ successor: fact('lives and works in Rome', { validFrom: mar }), predecessors: reviewed, reason: 'relocated' })
  assert.equal(result.applied, false)
  assert.equal(result.successor, undefined)
  assert.deepEqual(result.predecessors.map(({ outcome }) => outcome), ['unmoved', 'changed'])
  assert.equal(result.predecessors[1]!.revision, (await read(engine, london)).expectedRevision)
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Paris', 'works in London'])
  assert.equal((await historyOf(engine)).items.length, 2)
})

test('repeated with its key, a call answers that it applied and names the successor', async () => {
  const engine = engineOn(), request: Supersession = { successor: fact('lives in Rome', { validFrom: mar }), predecessors: [await read(engine, await remembered(engine, 'lives in Paris'))], reason: 'moved', operationKey: 'sup-1' }
  const first = await engine.supersede(request), again = await engine.supersede(request)
  assert.equal(first.receipt!.replayed, false)
  assert.deepEqual([first.receipt!.kind, first.receipt!.reference], ['supersede', first.successor])
  assert.equal(again.applied, true)
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual([again.successor, again.revision], [first.successor, first.revision])
  assert.equal(only(again.predecessors).outcome, 'ended')
  assert.deepEqual(again.ran, [])
  assert.equal((await historyOf(engine)).items.length, 2)
  assert.equal((await engine.supersede({ ...request, operationKey: undefined })).applied, false)
  await assert.rejects(engine.supersede({ ...request, reason: 'a different reason' }), thrown(KeyConflictError))
  assert.equal((await engine.receipt('t', 'sup-1'))!.key, 'sup-1')
})

test('repeated after a predecessor was deleted, it still answers its receipt', async () => {
  const store = memoryGraph(), engine = engineOn(store), paris = await remembered(engine, 'lives in Paris'), london = await remembered(engine, 'works in London')
  const request: Supersession = { successor: fact('lives and works in Rome', { validFrom: mar }), predecessors: [await read(engine, paris), await read(engine, london)], reason: 'moved', operationKey: 'sup-gone' }
  const first = await engine.supersede(request)
  store.delete(name, [idOf(london)])
  const again = await engine.supersede(request)
  assert.equal(again.applied, true)
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual(again.successor, first.successor)
  assert.deepEqual(again.predecessors.map(({ outcome }) => outcome), ['ended', 'missing'])
})

test('a call that is refused doesn\'t move the age on', async () => {
  let advances = 0
  const counting: Aging = { kind: 'derivable', advance() { advances++; return { position: 1, encoding: 1 } }, age: () => 0 }
  const engine = engineOn(memoryGraph(), { aging: [counting] }), paris = await remembered(engine, 'lives in Paris'), reviewed = await read(engine, paris)
  await remembered(engine, 'lives in Paris', { headline: 'reworded after the review' })
  const before = advances, request = (predecessor: Predecessor): Supersession => ({ successor: fact('lives in Rome', { validFrom: mar }), predecessors: [predecessor], reason: 'moved' })
  assert.equal((await engine.supersede(request(reviewed))).applied, false)
  assert.equal(advances, before)
  assert.equal((await engine.supersede(request(await read(engine, paris)))).applied, true)
  assert.equal(advances, before + 1)
})

test('it refuses what a write that states the same is refused for, and writes nothing', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), other = await remembered(engine, 'lives in Oslo', { taskKey: 'u' }), reviewed = await read(engine, paris), rome = fact('lives in Rome', { validFrom: mar })
  const wrong: Partial<Supersession>[] = [
    { reason: ' ' }, { predecessors: [] }, { successor: { ...rome, supersedes: [paris] } }, { successor: { ...rome, operationKey: 'inside' } }, { predecessors: [{ entry: other, expectedRevision: '0' }] },
    { predecessors: [{ entry: { engine: 'elsewhere', id: '1' }, expectedRevision: '0' }] }, { predecessors: [{ ...reviewed, expectedRevision: 'not-a-number' }] }, { successor: fact('lives in Rome', { validFrom: later(jan, -5 * day) }) },
  ]
  for (const part of wrong) await assert.rejects(engine.supersede({ successor: rome, predecessors: [reviewed], reason: 'moved', ...part }), thrown(ArgumentError))
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Paris'])
  assert.equal((await historyOf(engine)).items.length, 1)
})

test('a predecessor that has another successor already refuses before anything is stored', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), rome = await remembered(engine, 'lives in Rome', { validFrom: mar, supersedes: [paris] })
  await assert.rejects(engine.supersede({ successor: fact('lives in Oslo', { validFrom: later(mar, 30 * day) }), predecessors: [await read(engine, paris)], reason: 'moved' }), thrown(Error, `'${rome.id}'`))
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Rome'])
})

test('a store that can\'t do both in one step refuses, and never stores one and then ends the other', async () => {
  const engine = engineOn(plainStore()), { reference } = await engine.remember(say('lives in Paris'))
  assert.equal(engine.holdsSupersession, false)
  await assert.rejects(engine.supersede({ successor: fact('lives in Rome'), predecessors: [{ entry: reference, expectedRevision: '0' }], reason: 'moved' }), thrown(UnsupportedError))
  assert.equal((await engine.recall({ taskKey: 't', scope: 's', query: 'lives' })).items.length, 1)
  assert.equal(engineOn().holdsSupersession, true)
})

test('vectors that can\'t be written leave the call applied', async () => {
  const engine = engineOn(memoryGraph(), { embedder: wordEmbedder(), vectors: writeHostile().vectors }), paris = await remembered(engine, 'lives in Paris')
  const result = await engine.supersede({ successor: fact('lives in Rome', { validFrom: mar }), predecessors: [await read(engine, paris)], reason: 'moved' })
  assert.equal(result.applied, true)
  assert.ok(!took(result, 'similarity'))
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Rome'])
})

test('a composite sends the call to the member that has the predecessors', async () => {
  const graph = engineOn(memoryGraph(), {}, 'blend/graph'), blend = compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), graph]), paris = await remembered(graph, 'lives in Paris')
  assert.equal(blend.holdsSupersession, true)
  await remembered(graph, 'works in London')
  const result = await blend.supersede({ successor: fact('lives in Rome', { validFrom: mar }), predecessors: [await read(graph, paris)], reason: 'moved', operationKey: 'sup-blend' })
  assert.equal(result.applied, true)
  assert.equal(result.successor!.engine, 'blend/graph')
  assert.deepEqual(contents(await blend.recall(ask())), ['lives in Rome', 'works in London'])
  assert.equal((await blend.receipt('t', 'sup-blend'))?.kind, 'supersede')
  const elsewhere = { entry: { engine: 'blend/lex', id: '1' }, expectedRevision: '0' }, ending = (...predecessors: Predecessor[]) => blend.supersede({ successor: fact('lives in Oslo', { validFrom: mar }), predecessors, reason: 'moved' })
  await assert.rejects(ending({ entry: paris, expectedRevision: '0' }, elsewhere), thrown(ArgumentError))
  await assert.rejects(ending(elsewhere), thrown(UnsupportedError))
})

test('a write that states what it takes the place of works as before', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), rome = await engine.remember(fact('lives in Rome', { validFrom: mar, supersedes: [paris] }))
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Rome'])
  assert.equal(rome.receipt, undefined)
  assert.equal(idOf(paris), idOf(rome.reference) - 1)
})

for (const fails of [false, true]) {
  test(`such a write never leaves both entries current, ${fails ? 'if its one step fails' : 'though the ending alone would fail'}`, async () => {
    const inner = memoryGraph(), store = plainStore({
      ...pick(inner, abilities.superseding),
      supersede() { throw new Error('ending the entry failed after its successor was stored') },
      ...(fails && { supersedeWith() { throw new Error('the store failed within its transaction') } }),
    }, inner)
    const engine = engineOn(store), paris = await remembered(engine, 'lives in Paris'), writing = engine.remember(fact('lives in Rome', { validFrom: mar, supersedes: [paris] }))
    if (fails) await assert.rejects(writing, thrown(Error, 'within its transaction'))
    else await writing
    assert.deepEqual(contents(await engine.recall(ask())), [fails ? 'lives in Paris' : 'lives in Rome'])
    assert.equal((await historyOf(engine)).items.length, fails ? 1 : 2)
  })
}
