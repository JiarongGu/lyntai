import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import {
  applyEviction, evictionOf, graphMemory, graphSql, likeClause, linkFromRow, metadataFromJson, metadataToJson,
  metadataValue, nodeFromRow, rescope, reviewFromRow, sqliteStores, type MemoryNodeRow,
} from '../../src/index.ts'

test('a relational adapter can load and search a node using the shared queries', async () => {
  const db = new DatabaseSync(':memory:')
  const stores = sqliteStores(db)
  try {
    const engine = 'journal', place = { taskKey: 't', scope: 's' }
    const memory = graphMemory(engine, stores.graph)
    const metadata = { who: 'Kit', when: 'morning' }
    const entry = await memory.remember({ ...place, content: 'tea 茶室', grade: 'authoritative', metadata, occurrence: 'first' })
    await memory.remember({ ...place, content: 'coffee' })
    const { Position, Ordinal, Chars, EncodedAt } = db.prepare(graphSql.totals).get({ engine })!
    const clock = { engine, position: Position!, ordinal: Ordinal!, chars: Chars! }
    const id = Number(entry.reference.id)
    const row = db.prepare(graphSql.nodeById).get({ ...clock, id })!
    assert.equal(db.prepare(graphSql.nodeById).get({ ...clock, id, engine: 'other' }), undefined)
    const mapped = Object.fromEntries(Object.entries(row).map(([k, v]) => [
      k[0]!.toLowerCase() + k.slice(1), k.endsWith('At') && typeof v === 'string' ? new Date(v) : v,
    ])) as unknown as MemoryNodeRow
    const node = nodeFromRow(mapped, new Date(Date.parse(String(EncodedAt)) + 86_400_000))
    assert.equal(node.id, id)
    assert.equal(node.occurrence, 'first')
    assert.equal(node.grade, 'authoritative')
    assert.deepEqual(node.metadata, metadata)
    assert.equal(node.ages.ordinal, 1)
    assert.ok(node.ages.elapsedDays >= 1)
    assert.equal(node.strengthAges.elapsedDays, 0)
    assert.equal(node.relevance, 0)
    const clause = likeClause('茶室', ['n.headline', 'n.content'])
    const seeds = db.prepare(graphSql.seedMatching(clause)).all({ ...clock, ...place, ...clause.parameters, limit: 4, authoritative: 2 })
    assert.deepEqual(seeds.map(r => [r.Id, r.Matched]), [[id, 1]])
  } finally {
    stores.close()
    if (db.isOpen) db.close()
  }
})

test('edge age uses the encoding clock and an absent verification differs from a negative one', () => {
  const createdAt = new Date('2026-01-01T00:00:00Z')
  const edge = { fromId: 11, toId: 8, kind: 'refers', weight: 0.5, age: 2, ordinalAge: 3, volumeAge: 40, connects: 0, strengthenedAt: createdAt }
  assert.deepEqual(linkFromRow(edge, new Date('2026-01-01T12:00:00Z')), {
    from: 11, to: 8, kind: 'refers', weight: 0.5, age: 2, ages: { ordinal: 3, volume: 40, elapsedDays: 0.5 }, connects: false,
  })
  const review = { id: 1, engine: 'journal', nodeId: 11, batchId: 'b', createdAt, preAge: 2, preStability: 1, preDifficulty: 4,
    preStrength: 1, preStrengthAge: 2, postStability: 3, postDifficulty: 4, provenanceRetrievability: 8 }
  assert.deepEqual(reviewFromRow({ ...review, reviewGrade: null }, null), review)
  assert.deepEqual(reviewFromRow({ ...review, reviewGrade: 0 }, false), { ...review, reviewGrade: 0, verified: false })
})

test('failed conditional writes report the state read after the attempt', () => {
  const state = { revision: 4, endedReason: 'replaced', supersededBy: 9, successorLives: 1 }
  for (const classify of [graphSql.classify, graphSql.classifyConfirm]) {
    assert.deepEqual(classify(), { outcome: 'missing' })
    assert.deepEqual(classify(state, 3), { outcome: 'changed', revision: 4 })
  }
  assert.deepEqual(graphSql.classify(state, 4, 7), { outcome: 'refused', revision: 4 })
  assert.deepEqual(graphSql.classify(state, 4, 9), { outcome: 'already-ended', revision: 4 })
  assert.deepEqual(graphSql.classifyConfirm(state, 4), { outcome: 'ended', revision: 4 })
  assert.deepEqual(graphSql.classifyConfirm({ ...state, endedReason: null }, 4), { outcome: 'unchanged', revision: 4 })
})

test('scope edits distinguish leave, clear and move, and metadata reads only stored keys', () => {
  assert.equal(rescope(null, 'before'), 'before')
  assert.equal(rescope('', 'before'), undefined)
  assert.equal(rescope('after', 'before'), 'after')
  const metadata = metadataFromJson(metadataToJson({ owner: 'Lin' }))!
  assert.equal(metadataValue({ metadata }, 'owner'), 'Lin')
  assert.equal(metadataValue({ metadata }, 'constructor'), undefined)
})

test('applyEviction spares a write during clock rollback and avoids unnecessary I/O', async () => {
  const now = new Date(10)
  const rows = [1, 2, 3].map(id => ({ id, createdAt: new Date(id), lastAccessedAt: now, length: 1 }))
  const cancel = { signal: new AbortController().signal }
  await applyEviction(evictionOf({ maxEntriesPerScope: 0 }), now, () => assert.fail(), () => assert.fail())
  await applyEviction(evictionOf(), now, () => rows, () => assert.fail())
  const deleted: number[] = []
  await applyEviction(evictionOf({ maxEntriesPerScope: 2 }), now, async token => {
    assert.equal(token, cancel)
    return rows
  }, (ids, token) => {
    assert.equal(token, cancel)
    deleted.push(...ids)
  }, 1, cancel)
  assert.deepEqual(deleted, [2])
})
