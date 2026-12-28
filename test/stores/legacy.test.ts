// A database written and closed by openMemory at 1ef85b2. Keep the database itself, including its indexes.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { graphMemory, sqliteStores as openStores } from '../../src/index.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'
import { folder } from '../help.ts'

test('a file written by 1ef85b2 keeps the entries, their numbers, history, notes and links across upgrade and restart', async t => {
  const bytes = gunzipSync(readFileSync(new URL('../files/1ef85b2.db.gz', import.meta.url)))
  const file = join(folder(t), 'legacy.db')
  writeFileSync(file, bytes)
  for (const readOnly of [true, false]) {
    const stores = sqliteStores(file, { readOnly })
    try {
      const {graph} = stores
      const rows = graph.list('memory', 'book', {})
      assert.deepEqual(rows.map(r => [r.id,r.content]), [[1,'Tea at noon'],[3,'三点在茶室喝茶'],[4,'Bring the blue cups'],[5,'Tea for two'],[6,'Tea for two']])
      const first = rows[0]!
      assert.equal(first.metadata?.kind, 'plan')
      assert.equal(first.metadata?.by, 'index')
      assert.equal(first.metadata?.['said.by'], 'Lee')
      assert.equal(first.metadata?.source, 'card')
      assert.equal(first.supersededBy, 3)
      assert.equal(first.endedReason, 'train delay')
      assert.equal(rows[1]!.recheck, 'confirm')
      assert.equal(rows[1]!.grade, 'authoritative')
      assert.equal(rows[3]!.metadata?.['said.derived'], '1')
      assert.equal(graph.find('memory','book','kitchen','Tea for two',undefined)?.id,6)
      assert.equal(graph.get('memory/own',2)?.content, 'afternoon')
      assert.deepEqual(graph.edges('memory',[5],['comes-from']).map(e => e.to).sort(),[3,4])
      assert.deepEqual(graph.edges('memory',[4],['with']).map(e => e.to),[3])
      assert.deepEqual(graph.notes('memory','book','memo').map(n => JSON.parse(n.value)),[{time:3}])
      const engine = graphMemory('memory',graph)
      assert.equal((await engine.recall({taskKey:'book',lens:'lookup',query:'茶室'})).items[0]?.reference.id,'3')
    } finally { stores.close() }
    if (!readOnly) break
    assert.ok(readFileSync(file).equals(bytes))
  }
  const reopened = sqliteStores(file)
  try {
    assert.equal(reopened.graph.get('memory',5)?.content,'Tea for two')
    const engine = graphMemory('memory',reopened.graph)
    assert.equal((await engine.remember({ taskKey:'book',scope:'kitchen',content:'Tea for two' })).reference.id,'6')
    // An upsert can consume an AUTOINCREMENT value even when the text was already present.
    assert.ok(Number((await engine.remember({ taskKey:'book',scope:'kitchen',content:'New words' })).reference.id) > 6)
  } finally { reopened.close() }
})

for (const name of ['first','middle','main','named','replaced']) test(name + ' can be read without changing a byte, upgraded and read again', t => {
  const file = join(folder(t), name + '.db')
  const db = new DatabaseSync(file)
  db.exec(readFileSync(new URL('../files/' + name + '.sql', import.meta.url),'utf8'))
  db.close()
  const bytes = readFileSync(file)
  const entries = (readOnly: boolean) => {
    const stores = sqliteStores(file,{readOnly})
    try { return stores.graph.exportTask('memory','me',undefined) }
    finally { stores.close() }
  }
  const expected = entries(true)
  assert.ok(readFileSync(file).equals(bytes))
  assert.deepEqual(entries(false),expected)
  assert.deepEqual(entries(true),expected)
})

test('the public graph reads old links with the standard graph fields and preserves the original file', t => {
  const file = join(folder(t), 'old.db')
  const bytes = gunzipSync(readFileSync(new URL('../files/1ef85b2.db.gz', import.meta.url)))
  writeFileSync(file, bytes)
  const stores = openStores(file, { readOnly: true })
  try {
    const graph = stores.graph
    const links = graph.exportTask('memory', 'book', undefined).links
    assert.ok(links.some(link => link.kind === 'comes-from' && link.from === 5))
    for (const link of links) assert.deepEqual(Object.keys(link).sort(), ['age', 'ages', 'connects', 'from', 'kind', 'to', 'weight'])
    for (const neighbour of graph.neighbours('memory', 'book', { ids: [5], limitPerKind: 10 })) {
      assert.equal('note' in neighbour, false)
    }
    assert.equal('notes' in graph, false)
    const legacy = { from: 5, to: 3, derived: true }
    assert.throws(() => graph.linkMany('memory', [legacy]), /derived/)
  } finally {
    stores.close()
  }
  assert.ok(readFileSync(file).equals(bytes))
})
