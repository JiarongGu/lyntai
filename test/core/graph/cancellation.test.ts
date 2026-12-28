import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, memoryGraph, memoryVectors, perWrite, vectorCollection, type VectorStore } from '../../../src/index.ts'

const place = { taskKey: 't', scope: 's' }, late = { ...place, content: 'late' }
const abort = { name: 'AbortError' }

async function scenario() {
  let time = Date.parse('2026-01-01T00:00:00Z')
  const now = () => new Date(time), store = memoryGraph({ now }), inner = memoryVectors()
  const stop = new AbortController(), cancel = { signal: stop.signal }
  const hooks: { upsert?: () => Promise<void>; get?: () => void; embed?: () => void; verify?: () => void } = {}
  const vectors: VectorStore = {
    ...inner,
    async upsert(...args) { await hooks.upsert?.(); return inner.upsert(...args) },
    get(...args) { hooks.get?.(); return inner.get!(...args) },
  }
  const engine = graphMemory('e', store, {}, {
    now, vectors, aging: [perWrite()],
    embedder: { model: 'm', async embed(texts) { hooks.embed?.(); return texts.map(t => [t.length, 1]) } },
    async verify({ candidates }) { hooks.verify?.(); return { judged: true, relevantIds: candidates.map(c => c.id) } },
  })
  for (const content of ['tea one', 'tea two', 'tea three']) await engine.remember({ ...place, content })
  const rows = () => store.seed('e', 't', undefined, undefined, 100)
  const payloads = async () => (await inner.search(vectorCollection('e', 't', 's'), Float32Array.of(1, 1), 100)).map(row => row.payload).sort()
  return { store, engine, hooks, cancel, rows, payloads, stop: () => stop.abort(), later: () => { time += 864_000_000 } }
}

for (const action of ['prune', 'forget task', 'forget scope']) test(action + ' can stop before the writer releases the lock', { timeout: 5000 }, async () => {
  const { engine, hooks, cancel, rows, payloads, stop, later } = await scenario()
  const gate = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>()
  hooks.upsert = () => { reached.resolve(); return gate.promise }
  const writing = engine.remember(late)
  await reached.promise
  later()
  try {
    const pending = action === 'prune' ? engine.prune('t', { olderThan: 86400000 }, cancel) : engine.forget('t', action === 'forget scope' ? 's' : undefined, cancel)
    stop()
    await assert.rejects(pending, abort)
  } finally { gate.resolve(); await writing }
  assert.equal(rows().length, 4)
  assert.deepEqual(await payloads(), rows().map(r => r.content).sort())
  await engine.forget('t')
  assert.deepEqual(rows(), [])
})

test('a prune that stops after deleting one entry clears its vector and leaves the rest', async () => {
  const { engine, store, rows, payloads, stop, later, cancel } = await scenario()
  const remove = store.deleteIfUnchanged!.bind(store)
  store.deleteIfUnchanged = (...args) => { const ids = remove(...args); stop(); return ids }
  later()
  await assert.rejects(engine.prune('t', { olderThan: 86400000 }, cancel), abort)
  assert.equal(rows().length, 2)
  assert.deepEqual(await payloads(), rows().map(r => r.content).sort())
})

for (const action of ['remember', 'supersede', 'relink', 'recall']) test(action + ' stops at the next store call without changing the graph', async () => {
  const { engine, store, hooks, stop, rows, payloads, cancel } = await scenario()
  const before = store.exportTask!('e', 't', undefined)
  const first = rows()[0]!
  hooks.embed = action === 'relink' || action === 'recall' ? undefined : stop
  hooks.get = action === 'relink' ? stop : undefined
  hooks.verify = stop
  const work = action === 'remember' ? engine.remember(late, cancel)
    : action === 'supersede' ? engine.supersede({ successor: late, predecessors: [{ entry: { engine: 'e', id: String(first.id) }, expectedRevision: String(first.revision) }], reason: 'moved' }, cancel)
      : action === 'relink' ? engine.relink('t', {}, cancel) : engine.recall({ ...place, query: 'tea' }, cancel)
  await assert.rejects(work, abort)
  assert.deepEqual(store.exportTask!('e', 't', undefined), before)
  assert.deepEqual(await payloads(), ['tea one', 'tea three', 'tea two'])
})
