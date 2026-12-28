import assert from 'node:assert/strict'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { fileWords, graphMemory, memoryGraph, memoryWords, semanticStore, sqliteStores, type ReviewWrite } from '../../src/index.ts'
import { timeOf } from '../../src/stores/files/record.ts'
import { openDatabase } from '../../src/stores/sqlite/database.ts'
import { migrations } from '../../src/stores/sqlite/migrations.ts'
import { TestFolder } from './folder.ts'

test('a SQLite file opened by the stores has a 30 second busy timeout', t => {
  const path = join(new TestFolder(t).path, 'busy.db')
  const { database } = openDatabase(path)
  try {
    assert.equal(database.prepare('PRAGMA busy_timeout').get()!.timeout, 30_000)
  } finally { database.close() }
})

test('SQLite feature subsets install exactly their own migrations and expose their own stores', () => {
  for (const feature of ['Memory', 'CuratedMemory', 'Governance'] as const) {
    const db = new DatabaseSync(':memory:')
    try {
      const stores = sqliteStores(db, { features: [feature] })
      assert.equal('words' in stores, feature === 'Memory')
      assert.equal('graph' in stores, feature === 'Memory')
      assert.equal('vectors' in stores, feature === 'Governance')
      assert.equal('curated' in stores, feature === 'CuratedMemory')
      const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all().map(row => row.name)
      assert.equal(tables.includes('lyntai_memory_node'), feature === 'Memory')
      assert.equal(tables.includes('lyntai_vector'), feature === 'Governance')
      assert.equal(tables.includes('lyntai_curated_memory'), feature === 'CuratedMemory')
      const versions = db.prepare('SELECT Version AS v FROM lyntai_version_info').all().map(row => row.v)
      assert.deepEqual(new Set(versions), new Set(migrations.filter(m => m.feature === feature).map(m => m.version)))
      stores.close()
    } finally { db.close() }
  }
})

test('manual SQLite schema and an empty selection create no tables', () => {
  for (const options of [{ migrate: false }, { features: [] }]) {
    const db = new DatabaseSync(':memory:')
    try {
      const stores = sqliteStores(db, options)
      assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all(), [])
      stores.close()
    } finally { db.close() }
  }
})

test('a catalog and vector store can use separate SQLite files and reopen independently', async t => {
  const path = new TestFolder(t).path, catalog = join(path, 'catalog.db'), index = join(path, 'vector.db')
  const embedder = { model: 'm', async embed(texts: string[]) { return texts.map(t => t === 'tea' ? [1, 0] : [0, 1]) } }
  for (const writing of [true, false]) {
    const a = sqliteStores(catalog, { features: ['CuratedMemory'] }), b = sqliteStores(index, { features: ['Governance'] })
    try {
      const semantic = semanticStore({ embedder, vectors: b.vectors })
      if (writing) {
        a.curated.add({ kind: 'drink', content: 'tea' })
        await semantic.remember('t', 's', 'coffee')
        await semantic.remember('t', 's', 'tea')
      }
      assert.equal(a.curated.get(1)!.content, 'tea')
      assert.equal((await semantic.recall('t', 's', 'tea'))[0]!.content, 'tea')
    } finally { a.close(); b.close() }
  }
})

test('SQLite preserves the good prefix of a rejected batch of standalone reviews', () => {
  const stores = sqliteStores(':memory:')
  try {
    const row: ReviewWrite = { nodeId: 1, batchId: 'b', preAge: 1, preStability: 1, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: 1, postDifficulty: 5 }
    for (const field of ['preAge', 'reviewGrade']) {
      assert.throws(() => stores.graph.recordReviews(field, [row, { ...row, [field]: NaN }, row], 100))
      assert.equal(stores.graph.reviews(field).length, 1)
    }
  } finally { stores.close() }
})

test('short SQLite searches uppercase long s', () => {
  const stores = sqliteStores(':memory:')
  try {
    stores.words.remember('t', 's', 'ſecret garden')
    for (const query of ['s', 'S', 'se']) assert.equal(stores.words.recall('t', 's', query).length, 1)
  } finally { stores.close() }
})

test('an invalid expiry consumes no ID, and a configured recall limit is used only by default', t => {
  const folder = new TestFolder(t)
  folder.root.close()
  for (const words of [memoryWords({ recallLimit: 1 }), fileWords(folder.path, { recallLimit: 1 })]) {
    try {
      for (const ttl of [Infinity, NaN, 8.64e15]) assert.throws(() => words.remember('t', 's', 'lost', ttl))
      for (const text of ['a', 'b']) words.remember('t', 's', text)
      assert.equal(words.recall('t').length, 1)
      assert.deepEqual(words.recall('t', 's', undefined, 2).map(r => r.id).sort(), [1, 2])
    } finally { words.close?.() }
  }
})

test('an edited UTF-16 .MD file keeps its ID and an overflowing next-id is ignored', t => {
  const folder = new TestFolder(t)
  folder.root.close()
  const first = fileWords(folder.path)
  first.remember('t', 's', 'green tea')
  first.close!()
  const file = folder.only('memory'), upper = file.replace(/\.md$/, '.MD')
  writeFileSync(file, Buffer.from('\ufeff' + readFileSync(file, 'utf8'), 'utf16le'))
  renameSync(file, upper)
  writeFileSync(join(folder.path, 'memory', 'next-id'), '100000000000000000000')
  const reopened = fileWords(folder.path)
  try {
    assert.equal(reopened.recall('t')[0]!.content, 'green tea')
    for (const text of ['green tea', 'black tea', 'coffee']) reopened.remember('t', 's', text)
    assert.deepEqual(reopened.recall('t').map(r => r.id).sort(), [1, 2, 3])
  } finally { reopened.close!() }
})

test('edited file dates use local midnight and refuse nonexistent calendar days', () => {
  assert.equal(timeOf('2026-01-01'), new Date(2026, 0, 1).getTime())
  for (const bad of ['2026-02-30', '12', '+010000-01-01T00:00:00Z']) assert.throws(() => timeOf(bad))
})

test('portable dates keep years 1 to 99 and reject loose number and offset spellings', async () => {
  const now = () => new Date('0079-08-24T00:00:00Z')
  const source = graphMemory('g', memoryGraph({ now }), {}, { now })
  await source.remember({ taskKey: 't', scope: 's', content: 'Pompeii' })
  const lines: string[] = []
  await source.export('t', undefined, line => { lines.push(line) })
  const text = lines.join('')
  assert.match(text, /0079-08-24/)
  const target = graphMemory('g', memoryGraph())
  await target.import('t', undefined, ['\u0085', text])
  await target.export('t', undefined, line => { assert.match(line, /0079-08-24/) })
  for (const bad of [text.replace('"id":1', '"id":1.0'), text.replace('+00:00', '+0800')]) {
    assert.notEqual(bad, text)
    await assert.rejects(target.import('t', undefined, [bad]))
  }
})

test('a new in-memory entry survives eviction even after a clock rollback', () => {
  let at = 100
  const store = memoryWords({ now: () => new Date(at), eviction: { maxEntriesPerScope: 1 } })
  store.remember('t', 's', 'first')
  at = 1
  store.remember('t', 's', 'second')
  assert.deepEqual(store.recall('t').map(r => r.content), ['second'])
})

test('SQLite with Governance alone stores and recalls a semantic memory', async () => {
  const stores = sqliteStores(':memory:', { features: ['Governance'] })
  try {
    const embedder = { model: 'test', async embed(texts: string[]) { return texts.map(() => [1, 0]) } }
    const memory = semanticStore({ embedder, vectors: stores.vectors })
    await memory.remember('t', 's', 'cancel subscription anytime')
    const hits = await memory.recall('t', 's', 'how to cancel', { k: 1 })
    assert.deepEqual(hits.map(hit => hit.content), ['cancel subscription anytime'])
  } finally { stores.close() }
})

test('the default SQLite feature set provides a working vector store', async () => {
  const stores = sqliteStores(':memory:')
  try {
    assert.deepEqual(await stores.vectors.listCollections(''), [])
  } finally { stores.close() }
})
