// What must never be lost: an authoritative fact through a long history, and an entry that somebody changed while a prune was running.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { dsr, perWrite, rankFusion } from '../../../src/core/policies/index.ts'
import type { EntryStore, GraphNodeWrite, GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { generateCorpus, languages, type CorpusStep } from '../../corpus/corpus.ts'
import { replay } from '../../corpus/replay.ts'
import { say } from '../engine-fakes.ts'
import { idOf, only, refOf, sqliteGraph } from '../recall/helpers.ts'
import { day, later, pick, plainStore } from './helpers.ts'

// ——— through a history ———

const seed = 12345, limit = 10
const engineOn = (name: string, store: GraphStore = sqliteGraph()): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()], forgetting: dsr(), ranking: rankFusion() })

/** What each question for the authoritative facts gave. */
async function probesOf(steps: readonly CorpusStep[]): Promise<{ relevant: readonly string[]; got: readonly string[] }[]> {
  const probes: { relevant: readonly string[]; got: readonly string[] }[] = []
  await replay(engineOn('authoritative'), steps, {
    limit, afterQuery({ relevantIds: relevant }, got) { if (relevant.length > 0 && relevant.every((id) => id.startsWith('authoritative'))) probes.push({ relevant, got }) },
  })
  return probes
}

for (const language of languages) {
  test(`an authoritative fact comes through a whole history: ${language}`, async () => {
    const probes = await probesOf(generateCorpus({ authoritativeCount: 3, language }, seed))
    assert.ok(probes.length > 0)
    for (const { relevant, got } of probes) assert.deepEqual(relevant.filter((id) => !got.includes(id)), [])
  })
}

test('the same facts are lost without their grade', async () => {
  const steps = generateCorpus({ authoritativeCount: 3 }, seed).map((step): CorpusStep => (step.kind === 'write' ? { ...step, write: { ...step.write, grade: undefined } } : step)), last = (await probesOf(steps)).at(-1)!
  assert.ok(last.relevant.length > 0)
  assert.ok(!last.got.some((id) => last.relevant.includes(id)))
})

for (const language of ['english', 'chinese'] as const) {
  test(`what is recalled together is linked: ${language}`, async () => {
    const store = sqliteGraph(), cluster: number[] = [], all: number[] = []
    await replay(engineOn('edge-census', store), generateCorpus({ attributeCount: 3, language }, seed), {
      limit,
      async afterWrite(reference) {
        const id = idOf(reference), { content } = (await store.get('edge-census', id))!
        all.push(id)
        if (content.split(' ')[1]!.startsWith('attribute')) cluster.push(id)
      },
    })
    assert.equal(new Set(cluster).size, 3)
    assert.ok((await store.edges('edge-census', all, ['recalled-with'])).length > 0)
  })
}

// ——— while a prune is running ———

const [vault, office, lunch] = ['the vault code is 4711', 'the office is on floor 3', 'lunch was soup']
const everything = 2 ** 31 - 1
/** All that isn't kept for another reason is past this age. */
const allPast = { scope: 's', minRetrievability: 0, olderThan: 0 }
const promoted = (write: GraphNodeWrite): GraphNodeWrite => ({ ...write, grade: 'authoritative', gradeStated: true })
const left = async (store: GraphStore) => (await store.seed('e', 't', 's', undefined, 10)).map((node) => node.content).sort()

interface Watched {
  store: GraphStore
  inner: EntryStore
  written: Map<number, GraphNodeWrite>
  /** What somebody else does at these moments. */
  afterScan?: (() => unknown) | undefined
  beforeGet?: ((id: number) => unknown) | undefined
  afterGet?: ((id: number) => unknown) | undefined
}
function watched(more: readonly (keyof GraphStore)[] = []): Watched {
  const inner = memoryGraph(), written = new Map<number, GraphNodeWrite>(), self: Watched = {
    inner, written,
    store: plainStore({
      ...pick(inner, more),
      upsert(write) {
        const id = inner.upsert(write)
        written.set(id, write)
        return id
      },
      async seed(engine, taskKey, scope, query, most) {
        const read = inner.seed(engine, taskKey, scope, query, most), { afterScan } = self
        if (query === undefined && most === everything && afterScan) {
          self.afterScan = undefined
          await afterScan()
        }
        return read
      },
      async get(engine, id) {
        await self.beforeGet?.(id)
        const read = inner.get(engine, id)
        await self.afterGet?.(id)
        return read
      },
    }, inner),
  }
  return self
}

test('an entry that was made a fact, or that ended, after the prune had read the scope stays', async () => {
  const other = watched(), { store, inner, written } = other, engine = graphMemory('e', store, undefined, { aging: [perWrite()], now: () => later(new Date(), day) })
  for (const text of [vault, office, lunch]) await engine.remember(say(text))
  other.afterScan = async () => {
    await inner.upsert(promoted(only([...written.values()].filter(({ content }) => content === vault))))
    const { id } = only((await inner.seed('e', 't', 's', undefined, 5)).filter(({ content }) => content === office))
    await inner.supersede('e', [{ superseded: id, at: new Date() }])
  }
  assert.equal(await engine.prune('t', allPast), 1)
  assert.deepEqual(await left(store), [office, vault])
})

test('an entry that was made a fact while a later one is judged stays', async () => {
  const other = watched(), { store, inner, written } = other, engine = graphMemory('e', store, undefined, { aging: [perWrite()], now: () => later(new Date(), day) })
  for (const text of [vault, lunch]) await engine.remember(say(text))
  let first: number | undefined
  other.beforeGet = async (id) => {
    if (first === undefined) { first = id; return }
    await inner.upsert(promoted(written.get(first)!))
    other.beforeGet = undefined
  }
  await engine.prune('t', allPast)
  assert.equal(only(await store.seed('e', 't', 's', undefined, 10)).grade, 'authoritative')
})

for (const [does, isUsed] of [['used', true], ['written again', false]] as const) {
  test(`an entry that is ${does} between being judged and being deleted stays`, async () => {
    const other = watched(['deleteIfUnchanged']), { store, inner, written } = other, engine = graphMemory('e', store, undefined, { aging: [perWrite()] }), target = idOf(await refOf(engine, vault))
    for (const text of [lunch, office]) await engine.remember(say(text))
    other.afterGet = async (id) => {
      if (id !== target) return
      other.afterGet = undefined
      if (isUsed) await inner.touch('e', [{ id, stability: 7 }])
      else await inner.upsert(written.get(target)!)
    }
    await engine.prune('t', { scope: 's', minRetrievability: 1 })
    assert.ok((await left(store)).includes(vault))
    assert.ok(!(await left(store)).includes(lunch))
  })
}
