// What stays and what fades as a memory is used for long: over many rounds, a large import and a whole made-up history.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { burstDampened, dsr, perWrite, type Forgetting } from '../../../src/core/policies/index.ts'
import type { MemoryRecall } from '../../../src/core/records.ts'
import type { GraphNode, GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { defaultShape, generateCorpus, idOf as corpusIdOf, queriesOf, writesOf, type CorpusStep } from '../../corpus/corpus.ts'
import { replay } from '../../corpus/replay.ts'
import { close } from '../policies/helpers.ts'
import { ask, byWrites, engineOver, nodeAt, only, refOf, say, sqliteGraph } from './helpers.ts'

// ——— rounds of noise around what is used ———

const durables = 10, rounds = 20
const durable = (i: number) => `item durable${i} is a fact worth keeping about the system`
async function live(engine: GraphMemory, from: number, to: number): Promise<void> {
  for (let round = from; round < to; round++) {
    for (let i = 0; i < 10; i++) await engine.remember(say(`item noise${round}x${i} was mentioned once, never again`))
    for (let i = 0; i < durables; i++) await engine.recall(ask(`durable${i}`))
  }
}
async function lived(): Promise<GraphMemory> {
  const engine = engineOver()
  for (let i = 0; i < durables; i++) await engine.remember(say(durable(i)))
  await live(engine, 0, rounds)
  return engine
}
const broad = (engine: GraphMemory): Promise<MemoryRecall> => engine.recall(ask('item', { limit: 30 }))
const countOf = ({ items }: MemoryRecall, marks: readonly string[]): number => marks.filter((mark) => items.some((item) => item.headline.includes(mark))).length
const durableMarks = Array.from({ length: durables }, (_, i) => `durable${i}`)

test('what is used keeps its place in a crowded recall', async () => {
  assert.ok(countOf(await broad(await lived()), durableMarks) >= durables * 0.9)
})

test('what was said once, long ago, is buried', async () => {
  const early = Array.from({ length: rounds / 2 }, (_, round) => Array.from({ length: 10 }, (_, i) => `noise${round}x${i}`)).flat()
  assert.equal(countOf(await broad(await lived()), early), 0)
})

test('what is buried is there, and faint, when it is asked for', async () => {
  assert.ok(only((await (await lived()).recall(ask('noise0x0'))).items).retrievability < 0.3)
})

test('the weakest of what is used is stronger than the strongest of the old noise', async () => {
  const engine = await lived(), keptOf = async (query: string) => (await engine.recall(ask(query, { limit: 50 }))).items.map((item) => item.retrievability)
  assert.ok(Math.min(...await keptOf('durable')) > Math.max(0, ...await keptOf('noise0x')))
})

test('it stays that way for twice as long', async () => {
  const engine = await lived()
  await live(engine, rounds, rounds * 2)
  assert.ok(countOf(await broad(engine), durableMarks) >= durables * 0.9)
})

async function afterImport(engine: GraphMemory): Promise<number[]> {
  for (let i = 0; i < durables; i++) await engine.remember(say(durable(i)))
  for (let i = 0; i < 500; i++) await engine.remember(say(`item paragraph ${i} of a long ingested file`))
  const kept: number[] = []
  for (const mark of durableMarks) kept.push(only((await engine.recall(ask(mark))).items).retrievability)
  return kept
}

test('a large import doesn\'t wash out what was known before', async () => {
  const kept = await afterImport(graphMemory('sim', memoryGraph()))
  assert.ok(kept.every((left) => left > 0.25), String(kept))
})

test('the same import washes it out where every write counts in full', async () => {
  const kept = await afterImport(engineOver())
  assert.ok(kept.every((left) => left < 0.25), String(kept))
})

// ——— which reads refresh ———

async function approval(reinforceOn: GraphOptions['reinforceOn']) {
  const store = memoryGraph(), engine = engineOver(store, { forgetting: dsr({ reinforceGain: 2 }) }, { reinforceOn }), reference = await refOf(engine, 'the deploy pipeline requires manual approval')
  for (let i = 0; i < 10; i++) await engine.remember(say(`unrelated filler entry number ${i}`))
  return { engine, reference, now: () => nodeAt(store, reference) }
}
function isUnmoved(after: GraphNode, before: GraphNode): void {
  close(after.ages.ordinal, before.ages.ordinal, 9)
  close(after.stability, before.stability, 9)
}

test('where only opening counts, a recall leaves an entry as it is, and opening it refreshes it', async () => {
  const { engine, reference, now } = await approval({ recall: false, expand: true }), before = await now()
  assert.ok((await engine.recall(ask('deploy pipeline'))).items.length > 0)
  isUnmoved(await now(), before)
  await engine.expand({ reference })
  const after = await now()
  close(after.ages.ordinal, 0, 9)
  assert.ok(after.stability > before.stability)
})

test('where only a recall counts, opening an entry leaves it as it is', async () => {
  const { engine, reference, now } = await approval({ recall: true, expand: false }), before = await now()
  await engine.expand({ reference })
  isUnmoved(await now(), before)
})

// ——— over a whole history ———

test('the age that is worked out from the writes is the one that was kept, all along', async () => {
  const store = sqliteGraph(), engine = graphMemory('identity', store, undefined, byWrites), aging = perWrite(), ids: number[] = []
  let queries = 0, found = 0
  for (const step of generateCorpus(defaultShape, 20260810)) {
    if (step.kind === 'write') ids.push(Number((await engine.remember(step.write)).reference.id))
    if (step.kind === 'query') {
      found += (await engine.recall({ taskKey: 'corpus', scope: 'sim', query: step.text })).items.length
      queries++
    }
    for (const id of ids) {
      const { age, ages } = (await store.get('identity', id))!
      close(aging.age(ages), age, 9)
    }
  }
  assert.ok(ids.length > 0 && queries > 0 && found > 0)
})

const growing = (): Forgetting => dsr({ reinforceGain: 2 })

test('the cutoff that prune goes by keeps everything that is still above its floor', async () => {
  const store = sqliteGraph(), curve = growing(), floor = 0.05
  await replay(engineOver(store, { forgetting: curve }), generateCorpus(defaultShape, 12345), { limit: 10 })
  const cutoff = curve.candidateCutoff(floor), nodes = (await store.seed('e', 'corpus', 'sim', undefined, 2 ** 31 - 1)).filter((node) => node.grade !== 'authoritative' && node.stability > 0)
  assert.ok(nodes.length > 50)
  assert.deepEqual(nodes.filter((node) => curve.retrievability(node) >= floor && node.age / node.stability > cutoff).map((node) => node.headline), [])
})

test('every entry that was recalled for its own question has grown, and most were', async () => {
  const store = sqliteGraph(), curve = growing(), engine = engineOver(store, { forgetting: curve }), relevant = new Set<string>(), recalled = new Map<string, string>()
  await replay(engine, generateCorpus(defaultShape, 12345), {
    limit: 10,
    afterQuery({ relevantIds }, got, items) {
      for (const id of relevantIds) {
        relevant.add(id)
        const at = got.indexOf(id)
        if (at >= 0) recalled.set(id, items[at]!.reference.id)
      }
    },
  })
  assert.ok(relevant.size > 10)
  const frozen: string[] = []
  for (const [name, id] of recalled) if ((await nodeAt(store, { engine: 'e', id })).stability <= curve.initialStability * 1.0001) frozen.push(name)
  assert.deepEqual(frozen, [])
  assert.ok(relevant.size - recalled.size < Math.trunc(relevant.size / 2))
})

/** How well the many earlier entries of a habit and the few recent ones are remembered. */
interface Habit { earlier: number[]; recent: number[] }
async function habitOf(store: GraphStore, steps: readonly CorpusStep[]): Promise<Habit> {
  const curve = dsr(), nodes = await store.seed('gist-support', 'corpus', 'sim', undefined, writesOf(steps).length + 10)
  const of = (name: string) => nodes.filter((node) => corpusIdOf(node.content).startsWith(name)).map((node) => curve.retrievability(node))
  return { earlier: of('routineA'), recent: of('routineB') }
}

test('whether many old entries weigh more than a few recent ones depends on how fast they came', async () => {
  const steps = generateCorpus({ routineCount: 12 }, 12345), last = queriesOf(steps).findLast(({ relevantIds }) => relevantIds.some((id) => id.startsWith('routine')))!, sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
  assert.ok(last.relevantIds.length > 0 && last.relevantIds.every((id) => id.startsWith('routineB')))
  const run = async (perEntry: number): Promise<{ before: Habit; after: Habit }> => {
    let at = 0, before: Habit | undefined
    const now = () => new Date(at), store = memoryGraph({ now }), engine = graphMemory('gist-support', store, undefined, { aging: [burstDampened({ now })], now })
    for (const step of steps) {
      if (step.kind === 'write') {
        at += perEntry
        await engine.remember(step.write)
      } else if (step.kind === 'query') {
        if (step === last) before = await habitOf(store, steps)
        await engine.recall({ taskKey: 'corpus', scope: 'sim', query: step.text, limit: 10 })
      }
    }
    return { before: before!, after: await habitOf(store, steps) }
  }
  const burst = await run(100), stepped = await run(10_000)
  for (const { before, after } of [burst, stepped]) {
    // the question at the end refreshes the recent ones whole
    close(sum(after.recent), after.recent.length, 6)
    assert.ok(before.earlier.length > before.recent.length)
    assert.ok(Math.min(...before.recent) > Math.max(...before.earlier))
  }
  assert.ok(sum(burst.before.earlier) > sum(burst.before.recent))
  assert.ok(sum(stepped.before.recent) > sum(stepped.before.earlier))
})
