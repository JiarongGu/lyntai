// When entries held, carried to another memory as text.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { perWrite } from '../../../src/core/policies/index.ts'
import type { MemoryQuery, MemoryRef, Reading } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { say } from '../engine-fakes.ts'
import { graphStores, type StoreName } from '../engine-stores.ts'
import { only, refOf } from '../recall/helpers.ts'
import { abilities, contents, day, exported, feb, jan, jul, jun, later, linesOf, mar, pick, plainStore, thrown } from './helpers.ts'

const name = 'project/graph'
const engineOn = (store: GraphStore = memoryGraph()): GraphMemory => graphMemory(name, store, undefined, { aging: [perWrite()], now: () => jul, log: () => {} })
const ask = (query: string, more: Partial<MemoryQuery> = {}): MemoryQuery => ({ taskKey: 't', scope: 's', query, ...more })

async function seeded(engine: GraphMemory): Promise<{ paris: MemoryRef; bicycle: MemoryRef }> {
  const paris = await refOf(engine, 'lives in Paris', { validFrom: jan })
  await engine.remember(say('lives in Berlin', { validFrom: mar, supersedes: [paris] }))
  await engine.remember(say('lives in Lyon', { validFrom: feb, validTo: mar }))
  return { paris, bicycle: await refOf(engine, 'owns a bicycle') }
}
async function seededText(): Promise<string> {
  const engine = engineOn()
  await seeded(engine)
  return exported(engine)
}

/** When each entry held, by its content, and the content of what took its place. */
async function intervals(store: GraphStore): Promise<Record<string, { from?: Date; to?: Date; at?: Date; by?: string }>> {
  const nodes = await store.seed(name, 't', 's', undefined, 100), of = new Map(nodes.map((node) => [node.id, node.content]))
  return Object.fromEntries(nodes.map(({ content, validFrom: from, validTo: to, supersededAt: at, supersededBy }) => [content, { from, to, at, by: supersededBy === undefined ? undefined : of.get(supersededBy) }]))
}

/** A store that goes away before it has noted which entry took the place of which, until it is back. */
function cutShort(): { store: GraphStore; back(): void } {
  const inner = memoryGraph()
  let isAway = true
  return {
    back() { isAway = false },
    store: plainStore({
      ...pick(inner, abilities.carrying),
      supersede(engine, supersessions) {
        if (isAway) throw new Error('the store went away before the successor was named')
        return inner.supersede(engine, supersessions)
      },
    }, inner),
  }
}

for (const backend of ['memory', 'file', 'sqlite'] satisfies StoreName[]) {
  test(`every interval and every successor comes back, and both memories read alike: ${backend}`, async (t) => {
    const [from, to] = [graphStores[backend](t), graphStores[backend](t)], [source, target] = [engineOn(from), engineOn(to)]
    await seeded(source)
    assert.equal((await target.import('t', 's', await exported(source))).imported, 4)
    const expected = await intervals(from)
    assert.deepEqual(await intervals(to), expected)
    assert.equal(expected['lives in Paris']!.by, 'lives in Berlin')
    for (const validity of ['current', 'history', jan, later(feb, 10 * day), mar] satisfies Reading[]) {
      const query = ask('lives bicycle', { limit: 10, detail: 'full', validity })
      assert.deepEqual(contents(await target.recall(query)), contents(await source.recall(query)))
    }
  })
}

test('only a line that says when something held has the newer version of the format', async () => {
  const engine = engineOn(), { paris, bicycle } = await seeded(engine)
  await engine.link(paris, bicycle, { weight: 2 })
  const lines = linesOf(await exported(engine)), of = (content: string) => only(lines.filter((line) => line.record === 'graph' && line.content === content)), time = (value: unknown) => new Date(value as string)
  assert.deepEqual(['lives in Paris', 'lives in Berlin', 'lives in Lyon', 'owns a bicycle'].map((content) => of(content).v), [2, 2, 2, 1])
  assert.deepEqual(time(of('lives in Paris').validFrom), jan)
  assert.deepEqual(time(of('lives in Paris').supersededAt), mar)
  assert.ok(!('validTo' in of('lives in Paris')))
  assert.deepEqual(time(of('lives in Lyon').validTo), mar)
  assert.equal(of('lives in Paris').supersededBy, of('lives in Berlin').id)
  const links = lines.filter((line) => line.record === 'link')
  assert.ok(links.length > 0)
  assert.ok(links.every((line) => line.v === 1))
})

test('a file in which nothing says when it held is exactly what it was before', async () => {
  const engine = engineOn()
  await engine.remember(say('lives in Paris'))
  await engine.remember(say('owns a bicycle'))
  const lines = linesOf(await exported(engine))
  assert.equal(lines.filter((line) => line.record === 'graph').length, 2)
  for (const line of lines) {
    assert.equal(line.v, 1)
    for (const added of ['validFrom', 'validTo', 'supersededAt', 'supersededBy']) assert.ok(!(added in line), added)
  }
})

test('where the file doesn\'t hold the successor, the entry stays ended and names none', async () => {
  const engine = engineOn(), paris = await refOf(engine, 'lives in Paris', { validFrom: jan })
  await engine.remember(say('lives in Berlin', { scope: 'elsewhere', validFrom: mar, supersedes: [paris] }))
  const store = memoryGraph(), target = engineOn(store)
  await target.import('t', 's', await exported(engine, 's'))
  assert.deepEqual(Object.values(await intervals(store)), [{ from: jan, to: undefined, at: mar, by: undefined }])
  assert.deepEqual((await target.recall(ask('lives'))).items, [])
})

test('importing twice adds nothing, and never changes what is there already', async () => {
  const text = await seededText(), store = memoryGraph(), target = engineOn(store)
  await target.remember(say('lives in Paris', { validFrom: feb, validTo: jun }))
  const first = await target.import('t', 's', text), second = await target.import('t', 's', text)
  assert.deepEqual([first.imported, first.alreadyPresent], [3, 1])
  assert.deepEqual([second.imported, second.alreadyPresent], [0, 4])
  const held = await intervals(store), { by: _, ...paris } = held['lives in Paris']!
  assert.deepEqual(paris, { from: feb, to: jun, at: undefined })
  assert.deepEqual(held['lives in Berlin']!.from, mar)
})

test('a store that can carry entries and not hold their times refuses the file, and imports nothing', async () => {
  const inner = memoryGraph(), store = plainStore(pick(inner, abilities.carrying), inner), target = engineOn(store)
  await assert.rejects(target.import('t', 's', await seededText()), thrown(UnsupportedError, '`supersede`'))
  assert.deepEqual(await store.seed(name, 't', undefined, undefined, 10), [])
  const untimed = engineOn()
  await untimed.remember(say('owns a bicycle'))
  assert.equal((await target.import('t', 's', await exported(untimed))).imported, 1)
})

test('a composite carries the times of a member', async () => {
  const member = engineOn(), store = memoryGraph(), target = compositeMemory('p', [engineOn(store)])
  await seeded(member)
  assert.equal((await target.import('t', 's', await exported(compositeMemory('p', [member])))).imported, 4)
  assert.equal((await intervals(store))['lives in Paris']!.by, 'lives in Berlin')
})

test('an import that is cut short before it names a successor leaves the entry ended, and never open', async () => {
  const { store } = cutShort(), target = engineOn(store)
  await assert.rejects(target.import('t', 's', await seededText()), thrown(Error, 'went away'))
  const paris = only(await store.seed(name, 't', 's', 'Paris', 10))
  assert.deepEqual(paris.supersededAt, mar)
  assert.equal(paris.supersededBy, undefined)
  assert.deepEqual((await target.recall(ask('Paris'))).items, [])
})

test('importing again names the successor that the first attempt didn\'t get to', async () => {
  const { store, back } = cutShort(), target = engineOn(store), text = await seededText()
  await assert.rejects(target.import('t', 's', text), thrown(Error, 'went away'))
  back()
  const retry = await target.import('t', 's', text)
  await target.import('t', 's', text)
  assert.deepEqual([retry.imported, retry.alreadyPresent], [0, 4])
  const find = async (query: string) => only((await store.seed(name, 't', 's', query, 10)).filter((node) => node.content === `lives in ${query}`)), paris = await find('Paris')
  assert.deepEqual([paris.supersededAt, paris.supersededBy], [mar, (await find('Berlin')).id])
})
