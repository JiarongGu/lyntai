// When an entry holds: what a recall and an expansion give at which time, and what ends when another takes its place.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { renderMemory } from '../../../src/core/composition.ts'
import { engineTools } from '../../../src/core/engine-tools.ts'
import { ArgumentError, UnsupportedError } from '../../../src/core/errors.ts'
import type { MemoryEngine } from '../../../src/core/engine.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import type { MemoryQuery, MemoryRecall, MemoryRef, Reading } from '../../../src/core/records.ts'
import { validityOf, type GraphNode, type GraphStore } from '../../../src/core/store.ts'
import { walkEngine } from '../../../src/core/walk.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords, say } from '../engine-fakes.ts'
import { idOf, nodeAt, only } from '../recall/helpers.ts'
import { contents, day, fact, feb, jan, jul, jun, later, mar, plainStore, reading, thrown } from './helpers.ts'

interface Rig {
  engine: GraphMemory
  store: GraphStore
  today: Date
}

function build({ store = memoryGraph(), name = 'valid', derivable = true }: { store?: GraphStore; name?: string; derivable?: boolean } = {}): Rig {
  const rig = { store, today: jul } as Rig
  rig.engine = graphMemory(name, store, undefined, { aging: derivable ? [perWrite()] : [], now: () => rig.today, log: () => {} })
  return rig
}
const ask = (validity?: Reading, query = 'lives'): MemoryQuery => reading(query, validity)
const remembered = async ({ engine }: Rig, ...write: Parameters<typeof say>): Promise<MemoryRef> => (await engine.remember(say(...write))).reference

async function moved(rig: Rig): Promise<{ paris: MemoryRef; berlin: MemoryRef }> {
  const paris = await remembered(rig, 'lives in Paris', { validFrom: jan }), berlin = await remembered(rig, 'lives in Berlin', { validFrom: mar, supersedes: [paris] })
  return { paris, berlin }
}
const itemOf = ({ items }: MemoryRecall, content: string) => only(items.filter((item) => item.content === content))

// ——— what a recall reads ———

test('a recall reads the facts valid now by default', async () => {
  const rig = build()
  await moved(rig)
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Berlin'])
})

test('a reading of the past returns what held then, from its start and up to its end', async () => {
  const rig = build()
  await moved(rig)
  const at = async (instant: Date) => contents(await rig.engine.recall(ask(instant)))
  assert.deepEqual(await at(later(jan, -1)), [])
  assert.deepEqual(await at(jan), ['lives in Paris'])
  assert.deepEqual(await at(feb), ['lives in Paris'])
  assert.deepEqual(await at(later(mar, -1)), ['lives in Paris'])
  assert.deepEqual(await at(mar), ['lives in Berlin'])
  assert.deepEqual(await at(jun), ['lives in Berlin'])
})

test('the history returns every entry, each with when it held and what took its place', async () => {
  const rig = build(), { paris, berlin } = await moved(rig), recall = await rig.engine.recall(ask('history'))
  assert.deepEqual(contents(recall), ['lives in Berlin', 'lives in Paris'])
  assert.deepEqual(itemOf(recall, 'lives in Paris').validity, { from: jan, supersededAt: mar, supersededBy: berlin })
  assert.deepEqual(itemOf(recall, 'lives in Berlin').validity, { from: mar })
  assert.notDeepEqual(paris, berlin)
})

test('a fact that has not started is pending, and a planned change takes effect at its start', async () => {
  const rig = build()
  rig.today = feb
  await moved(rig)
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Paris'])
  rig.today = mar
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Berlin'])
})

test('a fact without times is valid at every reading, and reads as it always did', async () => {
  const rig = build()
  await remembered(rig, 'lives in Paris')
  await remembered(rig, 'lives near the river')
  const current = await rig.engine.recall(ask()), past = await rig.engine.recall(ask(new Date('1999-01-01T00:00:00Z'))), all = await rig.engine.recall(ask('history'))
  assert.deepEqual(contents(current), ['lives in Paris', 'lives near the river'])
  assert.deepEqual(contents(past), contents(current))
  assert.deepEqual(contents(all), contents(current))
  assert.ok(current.items.every((item) => item.validity === undefined))
  assert.ok((await rig.store.seed('valid', 't', 's', undefined, 10)).every((node) => validityOf(node) === undefined))
})

test('a stated end with no successor ends a fact without naming one', async () => {
  const rig = build()
  await remembered(rig, 'lives in Paris', { validFrom: jan, validTo: jun })
  assert.deepEqual(contents(await rig.engine.recall(ask(mar))), ['lives in Paris'])
  assert.deepEqual(contents(await rig.engine.recall(ask())), [])
})

test('what takes the place of another and states no start begins when it is written, and repeating it moves nothing', async () => {
  const rig = build()
  rig.today = feb
  const paris = await remembered(rig, 'lives in Paris', { validFrom: jan }), write = say('lives in Berlin', { supersedes: [paris] }), berlin = (await rig.engine.remember(write)).reference
  rig.today = mar
  await rig.engine.remember(write)
  assert.deepEqual((await nodeAt(rig.store, berlin)).validFrom, feb)
  assert.deepEqual((await nodeAt(rig.store, paris)).supersededAt, feb)
  assert.deepEqual(contents(await rig.engine.recall(ask(later(feb, -day)))), ['lives in Paris'])
  assert.deepEqual(contents(await rig.engine.recall(ask(feb))), ['lives in Berlin'])
})

test('a late write for an earlier period overlaps what was recorded first, and nothing is hidden', async () => {
  const rig = build()
  await moved(rig)
  await remembered(rig, 'lives in Lyon', { validFrom: feb, validTo: mar })
  assert.deepEqual(contents(await rig.engine.recall(ask(later(feb, 14 * day)))), ['lives in Lyon', 'lives in Paris'])
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Berlin'])
})

test('a late write can take the place of an entry that still holds, at an earlier time', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { validFrom: jan })
  await remembered(rig, 'lives in Lyon', { validFrom: feb, supersedes: [paris] })
  assert.deepEqual((await nodeAt(rig.store, paris)).supersededAt, feb)
  assert.deepEqual(contents(await rig.engine.recall(ask(later(jan, 30 * day)))), ['lives in Paris'])
  assert.deepEqual(contents(await rig.engine.recall(ask(feb))), ['lives in Lyon'])
})

test('an entry has one successor, and a second claim is refused before anything is written', async () => {
  const rig = build(), { paris } = await moved(rig), before = await rig.store.seed('valid', 't', undefined, undefined, 50)
  await assert.rejects(rig.engine.remember(say('lives in Lyon', { validFrom: feb, supersedes: [paris] })), thrown(Error, 'lives in Berlin'))
  assert.equal((await rig.store.seed('valid', 't', undefined, undefined, 50)).length, before.length)
  assert.deepEqual((await nodeAt(rig.store, paris)).supersededAt, mar)
})

test('two claims valid at one instant are both returned, and the engine picks neither', async () => {
  const rig = build()
  await remembered(rig, 'lives in Paris', { validFrom: jan })
  await remembered(rig, 'lives in Berlin', { validFrom: jan })
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Berlin', 'lives in Paris'])
})

test('a text that is almost the same is never read as taking the place of the other', async () => {
  const rig = build()
  await remembered(rig, 'lives in Paris', { validFrom: jan })
  await remembered(rig, 'lives in Paris, France', { validFrom: mar })
  await remembered(rig, 'lives in Paris these days')
  assert.equal((await rig.engine.recall(ask())).items.length, 3)
  assert.ok((await rig.store.seed('valid', 't', 's', undefined, 10)).every((node) => node.supersededAt === undefined))
})

// ——— what becomes of an entry that ended ———

test('an entry whose place was taken stays whole, can be counted and opened, and is not pruned', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { validFrom: jan, headline: 'the old address', metadata: { source: 'form' } })
  await remembered(rig, 'lives in Berlin', { validFrom: mar, supersedes: [paris] })
  const node = await nodeAt(rig.store, paris)
  assert.deepEqual([node.content, node.headline, node.metadata!.source], ['lives in Paris', 'the old address', 'form'])
  assert.equal((await rig.engine.count('t'))!.entries, 2)
  assert.equal(await rig.engine.prune('t', { minRetrievability: 0 }), 0)
  const itself = only((await rig.engine.expand({ reference: paris })).items.filter((item) => item.reference.id === paris.id))
  assert.equal(itself.content, 'lives in Paris')
  assert.deepEqual(itself.validity!.supersededAt, mar)
})

for (const derivable of [true, false]) {
  test(`a prune that removes an ordinary entry leaves the ended one, with an age ${derivable ? 'worked out' : 'kept'}`, async () => {
    const rig = build({ derivable }), { paris } = await moved(rig), bicycle = await remembered(rig, 'owns a bicycle')
    for (let i = 0; i < 300; i++) await remembered(rig, `filler ${i}`, { scope: 'filler' })
    assert.ok(await rig.engine.prune('t', { scope: 's', minRetrievability: 0.9 }) >= 1)
    assert.equal(await rig.store.get('valid', idOf(bicycle)), undefined)
    assert.deepEqual((await nodeAt(rig.store, paris)).supersededAt, mar)
  })
}

const used = ({ recallCount, stability, age }: GraphNode) => ({ recallCount, stability, age })

test('neither a recall of the history nor opening it refreshes an entry that ended', async () => {
  const rig = build(), { paris } = await moved(rig), before = await nodeAt(rig.store, paris)
  await rig.engine.recall(ask('history'))
  await rig.engine.expand({ reference: paris })
  assert.deepEqual(used(await nodeAt(rig.store, paris)), used(before))
})

test('taking the place of an entry buries nothing, refreshes nothing and ages nothing else', async () => {
  const rig = build(), entries = [await remembered(rig, 'lives in Paris', { validFrom: jan }), await remembered(rig, 'owns a bicycle')]
  const before = await Promise.all(entries.map((entry) => nodeAt(rig.store, entry)))
  await remembered(rig, 'lives in Berlin', { validFrom: mar, supersedes: [entries[0]!] })
  for (const [i, entry] of entries.entries()) {
    const now = await nodeAt(rig.store, entry), then = before[i]!
    assert.deepEqual({ ...used(now), difficulty: now.difficulty }, { ...used(then), difficulty: then.difficulty, age: then.age + 1 })
    assert.equal(now.ages.ordinal, then.ages.ordinal + 1)
  }
})

test('an authoritative fact whose place was taken leaves the current page, and the place kept for it goes too', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { grade: 'authoritative', validFrom: jan })
  await remembered(rig, 'lives in Berlin', { grade: 'authoritative', validFrom: mar, supersedes: [paris] })
  const current = await rig.engine.recall(ask()), history = await rig.engine.recall(ask('history'))
  assert.deepEqual(contents(current), ['lives in Berlin'])
  assert.deepEqual(contents(history), ['lives in Berlin', 'lives in Paris'])
  assert.ok(history.items.every((item) => item.grade === 'authoritative'))
})

test('in the history, times change no order, no retention and no relevance', async () => {
  const [timed, plain] = [build(), build()]
  await moved(timed)
  await remembered(plain, 'lives in Paris')
  await remembered(plain, 'lives in Berlin')
  for (const rig of [timed, plain]) for (let i = 0; i < 6; i++) await remembered(rig, `lives next to neighbour number ${i}`)
  const page = ({ items }: MemoryRecall) => items.map((item) => [item.headline, item.retrievability.toFixed(9), item.relevance.toFixed(9)]), asked: MemoryQuery = { taskKey: 't', scope: 's', query: 'lives', limit: 20 }
  const history = page(await timed.engine.recall({ ...asked, validity: 'history' }))
  assert.equal(history.length, 8)
  assert.deepEqual(history, page(await plain.engine.recall(asked)))
})

test('forgetting removes ended entries too: they are kept as evidence, and not protected', async () => {
  const rig = build(), { paris, berlin } = await moved(rig)
  await rig.engine.forget('t', 's')
  assert.deepEqual(await rig.store.seed('valid', 't', undefined, undefined, 10), [])
  for (const { id } of [paris, berlin]) assert.equal(await rig.store.get('valid', Number(id)), undefined)
})

test('once a successor is deleted, what it ended stays ended, and another can take over', async () => {
  const rig = build(), { paris, berlin } = await moved(rig)
  await rig.store.delete('valid', [idOf(berlin)])
  assert.deepEqual(contents(await rig.engine.recall(ask())), [])
  const lyon = await remembered(rig, 'lives in Lyon', { validFrom: jun, supersedes: [paris] }), { supersededBy, supersededAt } = await nodeAt(rig.store, paris)
  assert.deepEqual([supersededBy, supersededAt], [idOf(lyon), jun])
})

// ——— along links ———

async function hub(): Promise<Rig & Record<'hub' | 'ended' | 'live', MemoryRef>> {
  const rig = build(), hub = await remembered(rig, 'the address book'), ended = await remembered(rig, 'lives in Paris', { validFrom: jan, validTo: mar }), live = await remembered(rig, 'lives in Berlin', { validFrom: mar })
  await rig.engine.link(hub, ended, { symmetric: true })
  await rig.engine.link(hub, live, { symmetric: true })
  return { ...rig, hub, ended, live }
}
const has = (items: readonly MemoryRef[], one: MemoryRef): boolean => items.some(({ id }) => id === one.id)

test('an expansion admits neighbors by the reading, and always returns the entry asked for', async () => {
  const { engine, hub: at, ended, live } = await hub()
  const opened = async (reference: MemoryRef, validity: Reading) => (await engine.expand({ reference, hops: 1, detail: 'full', validity })).items.map((item) => item.reference), inOrder = (refs: MemoryRef[]) => refs.sort((a, b) => idOf(a) - idOf(b))
  assert.deepEqual(inOrder(await opened(at, 'current')), [at, live])
  assert.deepEqual(inOrder(await opened(at, 'history')), [at, ended, live])
  assert.deepEqual((await opened(ended, 'current'))[0], ended)
})

test('a walk takes the reading of its query into every expansion', async () => {
  const { engine, ended } = await hub()
  async function held(from: MemoryEngine, query: MemoryQuery): Promise<MemoryRef[]> {
    let held: MemoryRef[] = []
    for await (const step of walkEngine(from, query)) held = step.items.map((item) => item.reference)
    return held
  }
  const query: MemoryQuery = { taskKey: 't', scope: 's', query: 'address book' }
  assert.ok(!has(await held(engine, query), ended))
  assert.ok(has(await held(engine, { ...query, validity: 'history' }), ended))
})

test('a recall still follows links through an entry that ended', async () => {
  const rig = build(), ended = await remembered(rig, 'lives in Paris', { validFrom: jan, validTo: mar })
  await rig.engine.link(ended, await remembered(rig, 'the river cruise booking'), { symmetric: true })
  assert.deepEqual(contents(await rig.engine.recall(ask(undefined, 'Paris'))), ['the river cruise booking'])
})

test('the explanation names a candidate that the reading left out', async () => {
  const rig = build(), { paris, berlin } = await moved(rig), { candidates = [] } = await rig.engine.recall({ ...ask(), explain: true }), of = (one: MemoryRef) => only(candidates.filter(({ reference }) => reference.id === one.id))
  const left = of(paris)
  assert.equal(left.outcome, 'outside-validity')
  assert.equal(left.score, undefined)
  assert.equal(left.position, undefined)
  assert.equal(of(berlin).outcome, 'returned')
})

test('the explanation still lists the candidates when the reading leaves nothing', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { validFrom: jan, validTo: mar }), { items, candidates = [] } = await rig.engine.recall({ ...ask(), explain: true })
  assert.deepEqual(items, [])
  assert.equal(only(candidates.filter(({ reference }) => reference.id === paris.id)).outcome, 'outside-validity')
})

// ——— what is refused ———

test('a stated end before the start is refused', async () => {
  const { engine } = build()
  await assert.rejects(engine.remember(say('lives in Paris', { validFrom: mar, validTo: jan })), thrown(ArgumentError))
  assert.equal((await engine.count('t'))!.entries, 0)
})

test('what a write takes the place of is an entry of this engine in its own task', async () => {
  const rig = build(), other = build({ store: rig.store, name: 'other' }), paris = await remembered(rig, 'lives in Paris', { validFrom: jan }), elsewhere = await remembered(rig, 'lives in Rome', { taskKey: 'other-task' })
  const taking = ({ engine }: Rig, supersedes: MemoryRef) => engine.remember(say('lives in Berlin', { validFrom: mar, supersedes: [supersedes] }))
  await assert.rejects(taking(other, paris), thrown(ArgumentError))
  for (const named of [elsewhere, { engine: 'valid', id: '999999' }, { engine: 'valid', id: 'not-a-number' }]) await assert.rejects(taking(rig, named), thrown(ArgumentError))
  for (const one of [paris, elsewhere]) assert.equal((await nodeAt(rig.store, one)).supersededAt, undefined)
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Paris'])
  assert.deepEqual(await rig.store.seed('other', 't', undefined, undefined, 10), [])
})

test('an entry can\'t take its own place', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { validFrom: jan })
  await assert.rejects(rig.engine.remember(say('lives in Paris', { validFrom: jan, supersedes: [paris] })), thrown(ArgumentError))
  assert.equal((await nodeAt(rig.store, paris)).supersededAt, undefined)
})

test('a store that can\'t hold times refuses the write and stores nothing', async () => {
  const { engine, store } = build({ store: plainStore() })
  assert.equal(engine.holdsValidity, false)
  await assert.rejects(engine.remember(say('lives in Paris', { validFrom: jan })), thrown(UnsupportedError))
  await assert.rejects(engine.remember(say('lives in Paris', { validTo: jun })), thrown(UnsupportedError))
  const { reference } = await engine.remember(say('lives in Paris'))
  await assert.rejects(engine.remember(say('lives in Berlin', { supersedes: [reference] })), thrown(UnsupportedError))
  assert.equal((await store.seed('valid', 't', 's', undefined, 10)).length, 1)
  assert.deepEqual(contents(await engine.recall(ask())), ['lives in Paris'])
  assert.deepEqual(contents(await engine.recall(ask(jan))), ['lives in Paris'])
})

test('engines that share a store each hold their own times', async () => {
  const store = memoryGraph(), [a, b] = [build({ store, name: 'a' }), build({ store, name: 'b' })]
  await remembered(b, 'lives in Paris', { validFrom: jan })
  await moved(a)
  assert.deepEqual(contents(await a.engine.recall(ask())), ['lives in Berlin'])
  assert.deepEqual(contents(await b.engine.recall(ask())), ['lives in Paris'])
})

test('an entry can\'t end before it began', async () => {
  const rig = build(), paris = await remembered(rig, 'lives in Paris', { validFrom: mar }), stored = async () => (await rig.store.seed('valid', 't', undefined, undefined, 10)).length
  await assert.rejects(rig.engine.remember(say('lives in Berlin', { validFrom: jan, supersedes: [paris] })), thrown(ArgumentError))
  assert.equal(await stored(), 1)
  rig.today = feb
  await assert.rejects(rig.engine.remember(say('lives in Lyon', { supersedes: [paris] })), thrown(Error, 'nothing was ended', `Entry '${paris.id}' began at`))
  assert.equal((await nodeAt(rig.store, paris)).supersededAt, undefined)
  assert.equal(await stored(), 1)
  rig.today = jun
  await rig.engine.remember(say('lives in Rome', { supersedes: [paris] }))
  assert.deepEqual((await nodeAt(rig.store, paris)).supersededAt, jun)
})

test('a write in the words of an entry that ended can\'t take the place of another, and says so', async () => {
  const rig = build(), { paris, berlin } = await moved(rig)
  await assert.rejects(rig.engine.remember(say('lives in Paris', { validFrom: jun, supersedes: [berlin] })), thrown(Error, 'nothing was ended', `entry '${paris.id}', which has ended`))
  assert.equal((await nodeAt(rig.store, berlin)).supersededAt, undefined)
  const { supersededBy, supersededAt } = await nodeAt(rig.store, paris)
  assert.deepEqual([supersededBy, supersededAt], [idOf(berlin), mar])
  assert.deepEqual(contents(await rig.engine.recall(ask())), ['lives in Berlin'])
})

// ——— several engines as one ———

const words = () => lexicalMemory('blend/lex', fakeWords())

test('a composite sends a write that states times to the member that holds them', async () => {
  const blend = compositeMemory('blend', [words(), build().engine])
  assert.equal((await blend.remember(say('lives in Paris', { validFrom: jan, validTo: jun }))).reference.engine, 'valid')
  assert.equal(blend.holdsValidity, true)
  assert.deepEqual((await blend.recall(ask())).items, [])
  assert.equal((await blend.recall(ask(feb))).items.length, 1)
})

for (const writeRouting of ['first-capable', 'every-capable'] as const) {
  test(`a write that takes the place of an entry goes to the one member that has it, with ${writeRouting}`, async () => {
    const store = memoryGraph(), [first, second] = [build({ store, name: 'blend/first' }), build({ store, name: 'blend/second' })], blend = compositeMemory('blend', [first.engine, second.engine], { writeRouting })
    const paris = await remembered(second, 'lives in Paris', { validFrom: jan })
    assert.equal((await blend.remember(say('lives in Berlin', { validFrom: mar, supersedes: [paris] }))).reference.engine, 'blend/second')
    assert.deepEqual(store.seed('blend/first', 't', undefined, undefined, 10), [])
    assert.deepEqual((await nodeAt(store, paris)).supersededAt, mar)
    await assert.rejects(blend.remember(say('lives in Rome', { validFrom: jun, supersedes: [{ engine: 'blend/nowhere', id: '1' }] })), thrown(ArgumentError))
    assert.deepEqual(store.seed('blend/first', 't', undefined, undefined, 10), [])
  })
}

test('a composite refuses times where no member holds them, and where a write goes to every member and one doesn\'t', async () => {
  const lexical = words(), none = compositeMemory('none', [lexical]), mixed = compositeMemory('mixed', [build().engine, lexical], { writeRouting: 'every-capable' })
  assert.equal(none.holdsValidity, false)
  await assert.rejects(none.remember(fact('lives in Paris')), thrown(UnsupportedError))
  await assert.rejects(mixed.remember(fact('lives in Paris')), thrown(UnsupportedError, 'blend/lex'))
  assert.deepEqual((await mixed.recall(ask('history'))).items, [])
})

// ——— as it is told ———

test('a rendered entry says when it held, so one that ended isn\'t read as current', async () => {
  const rig = build()
  await moved(rig)
  const { text } = renderMemory('', (await rig.engine.recall(ask('history'))).items)
  assert.ok(text.includes('- lives in Paris (valid from 2026-01-01 until 2026-03-01, superseded)'))
  assert.ok(text.includes('- lives in Berlin (valid from 2026-03-01)'))
})

test('an entry without times is rendered as it is', async () => {
  const rig = build()
  await remembered(rig, 'lives in Paris')
  assert.equal(renderMemory('', (await rig.engine.recall(ask())).items).text, '## Recalled context (associative — may be stale or partial)\n- lives in Paris')
})

test('the tool tells of times only where an entry has them', async () => {
  const rig = build()
  await moved(rig)
  await remembered(rig, 'lives near the river')
  const [recall] = engineTools(rig.engine, { prefix: 'valid', taskKey: 't', scope: 's' }), { items } = JSON.parse(await recall!.run('{"query":"lives","limit":10}')) as { items: Record<string, string>[] }
  assert.equal(items.length, 2)
  const of = (headline: string) => only(items.filter((item) => item.headline === headline))
  assert.deepEqual(new Date(of('lives in Berlin').validFrom!), mar)
  for (const name of ['validFrom', 'validTo', 'supersededBy']) assert.ok(!(name in of('lives near the river')))
})
