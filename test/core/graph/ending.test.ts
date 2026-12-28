// To end an entry and say why, and to note that one was checked again, which can end it too.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import { endOf, limits, type MemoryItem, type MemoryRef, type MemoryWrite, type Reading } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords } from '../engine-fakes.ts'
import { nodeAt, only } from '../recall/helpers.ts'
import { abilities, contents, day, exported, fact, jan, jul, later, mar, pick, plainStore, reading, thrown } from './helpers.ts'

const engineOn = (store: GraphStore = memoryGraph(), name = 'end', now = () => jul): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()], now, log: () => {} })
const remembered = async (engine: GraphMemory, content: string, write?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(fact(content, write))).reference
/** A store with only these abilities, and what else a test gives it. */
const storeWith = (names: readonly (keyof GraphStore)[], more: Partial<GraphStore> = {}, inner = memoryGraph()): GraphStore => plainStore({ ...pick(inner, names), ...more }, inner)
const endedAs = ({ validity }: MemoryItem) => [validity!.endedReason, endOf(validity!)]

// ——— ending ———

const lives = (validity?: Reading) => reading('lives', validity)

test('an ended entry leaves the current reading, stays whole in the history and isn\'t refreshed', async () => {
  const store = memoryGraph(), engine = engineOn(store), paris = await remembered(engine, 'lives in Paris'), before = await nodeAt(store, paris)
  assert.equal((await engine.end('t', paris, { reason: 'moved away', at: mar })).outcome, 'ended')
  assert.deepEqual((await engine.recall(lives())).items, [])
  const history = only((await engine.recall(lives('history'))).items), after = await nodeAt(store, paris)
  assert.equal(history.content, 'lives in Paris')
  assert.deepEqual(endedAs(history), ['moved away', mar])
  assert.deepEqual([after.stability, after.content], [before.stability, before.content])
  assert.deepEqual(contents(await engine.recall(lives(later(jan, 5 * day)))), ['lives in Paris'])
})

test('with a successor it ends when that one began, unless it is told otherwise', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), berlin = await remembered(engine, 'lives in Berlin', { validFrom: mar })
  await engine.end('t', paris, { reason: 'replaced', successor: berlin })
  const { validity } = only((await engine.recall(lives('history'))).items.filter((item) => item.content === 'lives in Paris'))
  assert.deepEqual([validity!.supersededAt, validity!.supersededBy], [mar, berlin])
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Berlin'])
})

test('it refuses what taking the place of an entry is refused for', async () => {
  const engine = engineOn(), [paris, berlin, rome] = [await remembered(engine, 'lives in Paris', { validFrom: mar }), await remembered(engine, 'lives in Berlin', { validFrom: mar }), await remembered(engine, 'lives in Rome', { validFrom: mar })]
  const elsewhere = await remembered(engine, 'lives in Oslo', { taskKey: 'other' })
  const wrong: [MemoryRef, Parameters<GraphMemory['end']>[2]][] = [
    [paris, { reason: '  ' }], [{ engine: 'another', id: paris.id }, { reason: 'x' }], [elsewhere, { reason: 'x' }], [{ engine: 'end', id: '9999' }, { reason: 'x' }],
    [paris, { reason: 'x', at: jan }], [paris, { reason: 'x', successor: paris }], [paris, { reason: 'x', successor: elsewhere }],
  ]
  for (const [entry, ending] of wrong) await assert.rejects(engine.end('t', entry, ending), thrown(ArgumentError))
  await engine.end('t', paris, { reason: 'replaced', successor: berlin })
  await assert.rejects(engine.end('t', paris, { reason: 'replaced again', successor: rome }), thrown(Error, berlin.id))
})

test('an end that is recorded already changes nothing, and says so', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris')
  await engine.end('t', paris, { reason: 'moved away', at: mar })
  assert.equal((await engine.end('t', paris, { reason: 'a different reason', at: jul })).outcome, 'already-ended')
  assert.deepEqual(endedAs(only((await engine.recall(lives('history'))).items)), ['moved away', mar])
})

const revisionOf = async (engine: GraphMemory, content = 'lives in Paris'): Promise<string | undefined> => only((await engine.recall(lives())).items.filter((item) => item.content === content)).revision

test('an end applies only to the revision it was decided on', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), reviewed = await revisionOf(engine)
  assert.notEqual(reviewed, undefined)
  await remembered(engine, 'lives in Paris', { headline: 'reviewed claim, reworded after the review' })
  const stale = await engine.end('t', paris, { reason: 'outdated', expectedRevision: reviewed })
  assert.equal(stale.outcome, 'changed')
  assert.notEqual(stale.revision, reviewed)
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Paris'])
  const fresh = await revisionOf(engine)
  assert.equal(fresh, stale.revision)
  assert.equal((await engine.end('t', paris, { reason: 'outdated', expectedRevision: fresh })).outcome, 'ended')
  await assert.rejects(engine.end('t', paris, { reason: 'x', expectedRevision: 'not a revision' }), thrown(ArgumentError))
})

test('a retry after the successor is stored keeps its identity, and needs a decision on the entry as it is now', async () => {
  const engine = engineOn(), paris = await remembered(engine, 'lives in Paris'), reviewed = await revisionOf(engine), berlin = await remembered(engine, 'lives in Berlin', { validFrom: mar, metadata: { source: 'form' } })
  await remembered(engine, 'lives in Paris', { headline: 'changed under the reviewer' })
  const replace = async (expectedRevision: string | undefined) => (await engine.end('t', paris, { reason: 'replaced', successor: berlin, expectedRevision })).outcome
  assert.equal(await replace(reviewed), 'changed')
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Berlin', 'lives in Paris'])
  assert.deepEqual(await remembered(engine, 'lives in Berlin', { validFrom: mar }), berlin)
  assert.equal(only((await engine.recall(lives())).items.filter((item) => item.reference.id === berlin.id)).metadata!.source, 'form')
  assert.equal(await replace(reviewed), 'changed')
  assert.equal(await replace(await revisionOf(engine)), 'ended')
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Berlin'])
})

test('an end that fails leaves both entries as they are, and the retry ends it', async () => {
  const inner = memoryGraph()
  let hasFailed = false
  const engine = engineOn(storeWith(abilities.ending, {
    end(name, end) {
      if (hasFailed) return inner.end(name, end)
      hasFailed = true
      throw new Error('the connection dropped')
    },
  }, inner))
  const paris = await remembered(engine, 'lives in Paris'), successor = await remembered(engine, 'lives in Berlin', { validFrom: mar }), ending = { reason: 'replaced', successor, expectedRevision: await revisionOf(engine) }
  await assert.rejects(engine.end('t', paris, ending), thrown(Error, 'the connection dropped'))
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Berlin', 'lives in Paris'])
  assert.equal((await engine.end('t', paris, ending)).outcome, 'ended')
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Berlin'])
})

test('a store without the ability refuses, and doesn\'t end an entry unguarded', async () => {
  const engine = engineOn(storeWith(abilities.timed)), paris = await remembered(engine, 'lives in Paris')
  await assert.rejects(engine.end('t', paris, { reason: 'x' }), thrown(UnsupportedError))
  await assert.rejects(engine.end('t', paris, { reason: 'x', expectedRevision: '1' }), thrown(UnsupportedError))
  assert.deepEqual(contents(await engine.recall(lives())), ['lives in Paris'])
})

test('a composite sends an end to the engine that the reference names, and refuses where that can\'t', async () => {
  const graph = engineOn(memoryGraph(), 'blend/graph'), blend = compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), graph]), paris = await remembered(graph, 'lives in Paris')
  assert.equal((await blend.end('t', paris, { reason: 'moved away', at: mar })).outcome, 'ended')
  assert.deepEqual((await blend.recall(lives())).items, [])
  assert.equal(only((await blend.recall(lives('history'))).items).validity!.endedReason, 'moved away')
  await assert.rejects(blend.end('t', { engine: 'blend/lex', id: '1' }, { reason: 'x' }), thrown(UnsupportedError))
})

test('an entry whose end is planned is current until then', async () => {
  let now = jul
  const engine = engineOn(memoryGraph(), 'end', () => now), paris = await remembered(engine, 'lives in Paris'), moving = new Date('2026-08-01T00:00:00Z')
  assert.equal((await engine.end('t', paris, { reason: 'moving in August', at: moving })).outcome, 'ended')
  assert.deepEqual(endedAs(only((await engine.recall(lives())).items)), ['moving in August', moving])
  assert.equal((await engine.end('t', paris, { reason: 'another reason' })).outcome, 'already-ended')
  now = later(moving, -1)
  assert.equal((await engine.recall(lives())).items.length, 1)
  now = moving
  assert.deepEqual((await engine.recall(lives())).items, [])
  assert.equal((await engine.recall(lives('history'))).items.length, 1)
})

test('an end and its reason are carried by an export', async () => {
  const source = engineOn(), target = engineOn()
  await source.end('t', await remembered(source, 'lives in Paris'), { reason: 'moved away', at: mar })
  await target.import('t', 's', await exported(source))
  assert.deepEqual(endedAs(only((await target.recall(lives('history'))).items)), ['moved away', mar])
  assert.deepEqual((await target.recall(lives())).items, [])
})

// ——— checking again ———

const vault = (validity?: Reading) => reading('vault', validity), red = 'the vault door is red', check: Partial<MemoryWrite> = { recheck: 'run-check-1' }
const dueIn = (engine: Pick<GraphMemory, 'due'>, since = jul): Promise<MemoryItem[]> => engine.due('t', since, { scope: 's' })

test('a stored re-check comes back with what is due, and is never read by the library', async () => {
  const engine = engineOn()
  await remembered(engine, red, { recheck: 'see the door log, entry 17' })
  await remembered(engine, 'the vault key is brass')
  const item = only(await dueIn(engine))
  assert.deepEqual([item.content, item.recheck, item.confirmedAt], [red, 'see the door log, entry 17', undefined])
  assert.notEqual(item.revision, undefined)
  await remembered(engine, red)
  assert.equal(only(await dueIn(engine)).recheck, 'see the door log, entry 17')
})

test('a check that held notes the time, changes nothing that a reader sees, and the entry is no longer due', async () => {
  const store = memoryGraph(), engine = engineOn(store), door = await remembered(engine, red, check), { stability, recallCount, headline } = await nodeAt(store, door)
  assert.equal((await engine.confirm('t', door, { outcome: 'held', at: mar })).outcome, 'stamped')
  const after = await nodeAt(store, door)
  assert.deepEqual([after.confirmedAt, after.stability, after.recallCount, after.headline], [mar, stability, recallCount, headline])
  assert.deepEqual(contents(await engine.recall(vault())), [red])
  assert.deepEqual(await dueIn(engine, mar), [])
  assert.equal((await dueIn(engine, later(mar, day))).length, 1)
  assert.equal((await engine.confirm('t', door, { outcome: 'held', at: jan })).outcome, 'unchanged')
  assert.deepEqual(only(await dueIn(engine)).confirmedAt, mar)
})

test('a check that failed ends the entry at that time with its note, which the history tells', async () => {
  const engine = engineOn(), door = await remembered(engine, red, check)
  assert.equal((await engine.confirm('t', door, { outcome: 'failed', at: mar, note: 'the door log says blue' })).outcome, 'ended')
  assert.deepEqual((await engine.recall(vault())).items, [])
  assert.deepEqual(await dueIn(engine), [])
  assert.deepEqual(endedAs(only((await engine.recall(vault('history'))).items)), ['the door log says blue', mar])
  assert.equal((await engine.recall(vault(later(jan, 10 * day)))).items.length, 1)
  assert.equal((await engine.confirm('t', door, { outcome: 'failed', at: jul, note: 'again' })).outcome, 'already-ended')
  await engine.confirm('t', await remembered(engine, 'the vault key is brass', check), { outcome: 'failed', note: 'gone' })
  assert.deepEqual(endOf(only((await engine.recall(vault('history'))).items.filter((item) => item.content!.includes('key'))).validity!), jul)
})

test('a check that failed needs its note', async () => {
  const engine = engineOn(), door = await remembered(engine, red, check)
  await assert.rejects(engine.confirm('t', door, { outcome: 'failed', note: '  ' }), thrown(ArgumentError))
  assert.deepEqual(contents(await engine.recall(vault())), [red])
  assert.equal((await dueIn(engine)).length, 1)
})

test('a check applies only to the revision that was due', async () => {
  const engine = engineOn(), door = await remembered(engine, red, check), expectedRevision = only(await dueIn(engine)).revision
  await remembered(engine, red, { ...check, headline: 'reworded under the checker' })
  const failed = await engine.confirm('t', door, { outcome: 'failed', at: mar, note: 'blue', expectedRevision }), held = await engine.confirm('t', door, { outcome: 'held', at: mar, expectedRevision })
  assert.deepEqual([failed.outcome, held.outcome], ['changed', 'changed'])
  assert.equal(held.revision, failed.revision)
  assert.equal((await engine.recall(vault())).items.length, 1)
  assert.equal(only(await dueIn(engine)).confirmedAt, undefined)
  assert.equal((await engine.confirm('t', door, { outcome: 'failed', at: mar, note: 'blue', expectedRevision: failed.revision })).outcome, 'ended')
})

test('a re-check has its bound, and a store that can\'t hold it refuses rather than drop it', async () => {
  const engine = engineOn(), bare = engineOn(storeWith(abilities.ending))
  await assert.rejects(engine.remember(fact(red, { recheck: 'x'.repeat(limits.recheckChars + 1) })), thrown(ArgumentError))
  assert.deepEqual((await engine.recall(vault())).items, [])
  await assert.rejects(bare.remember(fact(red, check)), thrown(UnsupportedError))
  const door = await remembered(bare, red)
  await assert.rejects(bare.confirm('t', door, { outcome: 'held' }), thrown(UnsupportedError))
  await assert.rejects(dueIn(bare), thrown(UnsupportedError))
})

test('a composite sends a check to the member that has the entry, and asks every member that can what is due', async () => {
  const graph = engineOn(memoryGraph(), 'blend/graph'), blend = compositeMemory('blend', [lexicalMemory('blend/lex', fakeWords()), graph]), door = await remembered(graph, red, check)
  assert.equal((await dueIn(blend)).length, 1)
  assert.equal((await blend.confirm('t', door, { outcome: 'held', at: mar })).outcome, 'stamped')
  assert.equal((await blend.confirm('t', door, { outcome: 'failed', at: jul, note: 'blue' })).outcome, 'ended')
  await assert.rejects(blend.confirm('t', { engine: 'blend/lex', id: '1' }, { outcome: 'held' }), thrown(UnsupportedError))
})

test('what records a check can\'t run one: it names no process and no network', () => {
  const names = (source: string) => /child_process|\bspawn\b|\bexec(?:File)?\(|\bfetch\b|node:(?:https?|net|tls|dgram)|WebSocket/.test(source)
  assert.ok(names('const run = spawn(command)'))
  assert.ok(!names('const verdict = await check(text)'))
  for (const file of ['graph/changing.ts', 'gate.ts']) {
    const source = readFileSync(join(import.meta.dirname, '../../../src/core', file), 'utf8')
    assert.ok(source.length > 1000, file)
    assert.ok(!names(source), file)
  }
})

test('a re-check and the time of the last one are carried by an export', async () => {
  const source = engineOn(), target = engineOn()
  await source.confirm('t', await remembered(source, red, { recheck: 'door log 17' }), { outcome: 'held', at: mar })
  await target.import('t', 's', await exported(source))
  const due = only(await dueIn(target))
  assert.deepEqual([due.recheck, due.confirmedAt], ['door log 17', mar])
})
