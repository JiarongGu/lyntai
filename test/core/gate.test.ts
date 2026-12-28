// What a proposal to end or replace an entry comes to: nothing without somebody's word, and nothing to an entry that isn't as it was read.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../src/core/errors.ts'
import { changeGate, type Approver, type ChangeDecision, type ChangeRequest, type ChangeTarget } from '../../src/core/gate.ts'
import { graphMemory, type GraphMemory } from '../../src/core/graph/engine.ts'
import { perWrite } from '../../src/core/policies/index.ts'
import type { MemoryRecall, MemoryWrite } from '../../src/core/records.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { RecordingEngine } from './engine-fakes.ts'

const name = 'gate', january = new Date('2026-01-01T00:00:00Z')
const engineOf = (): GraphMemory => graphMemory(name, memoryGraph(), undefined, { aging: [perWrite()], now: () => new Date('2026-07-01T00:00:00Z') })
const fact = (content: string, more: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 't', scope: 's', content, validFrom: january, ...more })
const ask = { taskKey: 't', scope: 's', query: 'lives', detail: 'full' as const }
const live = ({ items }: MemoryRecall) => items.map(({ content }) => content!).sort()
const read = async (engine: GraphMemory, content: string): Promise<ChangeTarget> => {
  const item = (await engine.recall(ask)).items.find((one) => one.content === content)!
  return { reference: item.reference, revision: item.revision! }
}
/** Answers the same each time, and keeps what it was asked. */
function approver(answer: () => ChangeDecision | undefined): Approver & { seen: ChangeRequest[] } {
  const seen: ChangeRequest[] = []
  return Object.assign(async (request: ChangeRequest) => { seen.push(request); return answer() }, { seen })
}
const approving = () => approver(() => ({ approved: true }))
const paris = 'the client lives in Paris', berlin = 'the client lives in Berlin'

test('without an approver nothing ends, and a new entry is stored beside the other', async () => {
  const engine = engineOf(), gate = changeGate([])
  await engine.remember(fact(paris))
  const target = await read(engine, paris)
  assert.equal((await gate.end(engine, { taskKey: 't', entry: target.reference, revision: target.revision, reason: 'moved' })).status, 'no-approver')
  assert.deepEqual(live(await engine.recall(ask)), [paris])
  const superseded = await gate.supersede(engine, { write: fact(berlin), targets: [target], reason: 'moved' })
  assert.equal(superseded.status, 'no-approver')
  assert.ok(superseded.successor)
  const history = await engine.recall({ ...ask, validity: 'history' })
  assert.deepEqual(live(history), [berlin, paris])
  assert.ok(history.items.every(({ validity }) => validity?.supersededBy === undefined))
})

test('a denial says why and changes nothing, and the first one decides', async () => {
  const engine = engineOf(), first = approver(() => ({ approved: false, reason: 'the source record still says Paris' })), second = approving()
  await engine.remember(fact(paris))
  const { reference, revision } = await read(engine, paris)
  const result = await changeGate([first, second]).end(engine, { taskKey: 't', entry: reference, revision, reason: 'moved', evidence: 'an email' })
  assert.equal(result.status, 'denied')
  assert.ok(result.message.includes('source record still says Paris'))
  assert.equal(second.seen.length, 0)
  assert.deepEqual(live(await engine.recall(ask)), [paris])
})

test('an approver that throws or answers nothing refuses', async () => {
  const engine = engineOf()
  await engine.remember(fact(paris))
  const { reference, revision } = await read(engine, paris)
  for (const one of [approver(() => { throw new Error('down') }), approver(() => undefined)]) {
    assert.equal((await changeGate([one]).end(engine, { taskKey: 't', entry: reference, revision, reason: 'moved' })).status, 'denied')
  }
  assert.deepEqual(live(await engine.recall(ask)), [paris])
})

test('an approval ends what was read, and the approver sees exactly what was proposed', async () => {
  const engine = engineOf(), one = approving()
  await engine.remember(fact(paris))
  const target = await read(engine, paris)
  const result = await changeGate([one]).supersede(engine, { write: fact(berlin), targets: [target], reason: 'moved', evidence: 'the form of 2026-03-01' })
  assert.equal(result.status, 'applied')
  assert.equal(one.seen.length, 1)
  const { kind, taskKey, claim, reason, evidence, targets } = one.seen[0]!
  assert.deepEqual({ kind, taskKey, claim, reason, evidence, targets }, { kind: 'supersede', taskKey: 't', claim: berlin, reason: 'moved', evidence: 'the form of 2026-03-01', targets: [target] })
  assert.deepEqual(live(await engine.recall(ask)), [berlin])
  const { validity } = (await engine.recall({ ...ask, validity: 'history' })).items.find(({ content }) => content === paris)!
  assert.deepEqual([validity!.supersededBy, validity!.endedReason], [result.successor, 'moved'])
})

test('an approval of an entry that has changed since changes nothing, and one of the current revision does', async () => {
  const engine = engineOf(), gate = changeGate([approving()])
  await engine.remember(fact(paris))
  const { reference, revision } = await read(engine, paris)
  await engine.remember(fact(paris, { headline: 'reworded after it was read' }))
  const stale = await gate.end(engine, { taskKey: 't', entry: reference, revision, reason: 'moved' })
  assert.equal(stale.status, 'changed')
  assert.deepEqual(live(await engine.recall(ask)), [paris])
  assert.deepEqual(stale.revisions!.map((one) => one.reference), [reference])
  assert.equal((await gate.end(engine, { taskKey: 't', entry: reference, revision: stale.revisions![0]!.revision, reason: 'moved' })).status, 'applied')
  assert.deepEqual((await engine.recall(ask)).items, [])

  // the new entry is the same one when it is proposed again
  const rome = 'the client lives in Rome', oslo = fact('the client lives in Oslo')
  await engine.remember(fact(rome))
  const target = await read(engine, rome)
  await engine.remember(fact(rome, { headline: 'changed again' }))
  const first = await gate.supersede(engine, { write: oslo, targets: [target], reason: 'moved' })
  const retry = await gate.supersede(engine, { write: oslo, targets: first.revisions!, reason: 'moved' })
  assert.deepEqual([first.status, retry.status], ['changed', 'applied'])
  assert.deepEqual(first.successor, retry.successor)
})

test('a reference that the engine didn\'t give for this task is refused in words', async () => {
  const engine = engineOf(), gate = changeGate([approving()])
  await engine.remember(fact(paris))
  const { reference: elsewhere } = await engine.remember(fact('the client lives in Oslo', { taskKey: 'other' }))
  for (const entry of [elsewhere, { engine: 'another-engine', id: '1' }, { engine: name, id: '9999' }]) {
    const { status, message } = await gate.end(engine, { taskKey: 't', entry, revision: '1', reason: 'moved' })
    assert.equal(status, 'refused')
    assert.ok(message.startsWith('Refused:'), message)
  }
  assert.equal((await gate.end(engine, { taskKey: 't', entry: elsewhere, revision: ' ', reason: 'moved' })).status, 'refused')
  assert.equal((await gate.end(engine, { taskKey: 't', entry: elsewhere, revision: '1', reason: '' })).status, 'refused')
  assert.equal((await gate.supersede(engine, { write: fact(berlin), targets: [], reason: 'moved' })).status, 'refused')
  assert.deepEqual(live(await engine.recall(ask)), [paris])
})

test('an approver sees what takes the place, when, and the write as it is stored', async () => {
  const engine = engineOf(), one = approving(), gate = changeGate([one]), theirDog = 'the client\'s dog lives with them'
  await engine.remember(fact(paris))
  await engine.remember(fact(theirDog))
  const target = await read(engine, paris), dog = await read(engine, theirDog)
  const write = fact(berlin, { headline: 'Berlin', metadata: { by: 'agent-7' }, validFrom: new Date('2026-03-01T00:00:00Z') }), at = new Date('2026-04-01T00:00:00Z')
  const superseded = await gate.supersede(engine, { write, targets: [target], reason: 'moved' })
  const ended = await gate.end(engine, { taskKey: 't', entry: dog.reference, revision: dog.revision, reason: 'rehomed', by: superseded.successor, at })
  assert.deepEqual([superseded.status, ended.status], ['applied', 'applied'])
  const [supersede, end] = one.seen
  assert.deepEqual([supersede!.successor, supersede!.at], [superseded.successor, undefined])
  assert.equal(supersede!.write, write)
  assert.deepEqual([end!.successor, end!.at, end!.write, end!.claim], [superseded.successor, at, undefined, undefined])
})

test('an end before the entry began is refused before anybody is asked', async () => {
  const engine = engineOf(), one = approving()
  await engine.remember(fact(paris))
  const { reference, revision } = await read(engine, paris)
  const { status, message } = await changeGate([one]).end(engine, { taskKey: 't', entry: reference, revision, reason: 'moved', at: new Date('2025-12-31T00:00:00Z') })
  assert.equal(status, 'refused')
  assert.ok(message.includes('began at 2026-01-01T00:00:00.0000000+00:00, after the 2025-12-31T00:00:00.0000000+00:00'))
  assert.equal(one.seen.length, 0)
  assert.deepEqual(live(await engine.recall(ask)), [paris])
})

test('a claim that is an ended entry can\'t replace anything, and nobody is asked', async () => {
  const engine = engineOf(), one = approving(), gate = changeGate([one])
  await engine.remember(fact(paris))
  const open = await read(engine, paris)
  assert.equal((await gate.supersede(engine, { write: fact(berlin), targets: [open], reason: 'moved' })).status, 'applied')
  const reopened = await gate.supersede(engine, { write: fact(paris), targets: [await read(engine, berlin)], reason: 'moved back' })
  assert.equal(reopened.status, 'refused')
  assert.deepEqual(reopened.successor, open.reference)
  assert.equal(one.seen.length, 1)
  assert.deepEqual(live(await engine.recall(ask)), [berlin])
})

test('ending what has ended says so, and an engine that can\'t end refuses', async () => {
  const engine = engineOf(), gate = changeGate([approving()])
  const { reference } = await engine.remember(fact(paris)), end = async () => gate.end(engine, { taskKey: 't', entry: reference, revision: (await engine.viewOf('t').revisionOf(reference))!, reason: 'moved' })
  assert.deepEqual([(await end()).status, (await end()).status], ['applied', 'already-ended'])
  const { status, message } = await gate.end(new RecordingEngine('flat'), { taskKey: 't', entry: { engine: 'flat', id: '1' }, revision: '1', reason: 'moved' })
  assert.equal(status, 'refused')
  assert.ok(message.includes('\'flat\' cannot end'))
})

test('a write that already says what it supersedes is a mistake', async () => {
  await assert.rejects(changeGate([approving()]).supersede(engineOf(), { write: fact(berlin, { supersedes: [{ engine: name, id: '1' }] }), targets: [], reason: 'moved' }), ArgumentError)
})

test('an error of the store comes through, and isn\'t told as a refusal', async () => {
  const broken = Object.assign(new RecordingEngine('broken'), { end: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) } })
  await assert.rejects(changeGate([approving()]).end(broken, { taskKey: 't', entry: { engine: 'broken', id: '1' }, revision: '1', reason: 'moved' }), { code: 'ENOSPC' })
})
