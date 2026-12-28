import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  fileCurated, fileGraph, fileWords, memoryCurated, memoryGraph, memoryVectors, memoryWords, sqliteStores,
  type GraphNodeWrite,
} from '../../src/index.ts'
import { postgresStores } from '../../src/postgres.ts'
import { folder } from '../help.ts'

const entry: GraphNodeWrite = {
  taskKey: 't', scope: 's', engine: 'm', headline: 'tea', content: 'tea', grade: 'associative', advance: 1, initialStability: 2,
}
const cancel = { signal: AbortSignal.abort(new Error('cancelled before entry')) }
const abort = /cancelled before entry/

for (const backend of ['memory', 'files', 'sqlite', 'postgres']) test(backend + ' checks cancellation before writing to graph and persistent stores', async t => {
  const stores = backend === 'memory' ? { graph: memoryGraph(), words: memoryWords(), curated: memoryCurated(), vectors: memoryVectors() }
    : backend === 'files' ? { graph: fileGraph(folder(t)), words: fileWords(folder(t)), curated: fileCurated(folder(t)), vectors: undefined }
    : backend === 'postgres' ? postgresStores({ query: async () => assert.fail('issued a query'), connect: async () => assert.fail('opened a connection') })
    : sqliteStores(':memory:')
  const { graph, words, curated, vectors } = stores
  try {
    await assert.rejects(async () => graph.upsert(entry, cancel), abort)
    await assert.rejects(async () => graph.link('m', 1, 2, undefined, 1, false, cancel), abort)
    await assert.rejects(async () => graph.exportTask('m', 't', undefined, cancel), abort)
    if (backend === 'memory') {
      await words.remember('t', 's', 'tea', undefined, cancel)
      await curated.add({ content: 'tea', kind: 'note' }, cancel)
      await vectors!.upsert('t', '1', Float32Array.of(1), 'tea', cancel)
      assert.equal((await words.recall('t')).length, 1)
      assert.equal((await curated.list()).length, 1)
      assert.equal((await vectors!.search('t', Float32Array.of(1), 1)).length, 1)
      return
    }
    await assert.rejects(async () => words.remember('t', 's', 'tea', undefined, cancel), abort)
    await assert.rejects(async () => curated.add({ content: 'tea', kind: 'note' }, cancel), abort)
    if (vectors) await assert.rejects(async () => vectors.upsert('t', '1', Float32Array.of(1), 'tea', cancel), abort)
    if (backend === 'postgres') return
    assert.deepEqual(await words.recall('t'), [])
    assert.deepEqual(await curated.list(), [])
    assert.deepEqual(await graph.seed('m', 't', 's', undefined, 5), [])
    const a = await graph.upsert(entry), b = await graph.upsert({ ...entry, content: 'coffee' })
    await graph.link('m', a, b, 'related', 0.3, true)
    const { links } = await graph.exportTask('m', 't', undefined)
    assert.deepEqual(links.map(l => [l.from, l.to, l.kind, l.weight]).sort(), [[a, b, 'related', 0.3], [b, a, 'related', 0.3]])
  } finally {
    if ('close' in stores) stores.close()
    else for (const store of [graph, words, curated]) if ('close' in store) store.close()
  }
})
