// The stores in SQLite: what every store has to do, and what is SQLite's alone, such as its indexes and how a transaction ends.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { evictionOf, survivors } from '../../src/core/eviction.ts'
import { InvalidDataError } from '../../src/core/errors.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import type { Notice } from '../../src/core/models.ts'
import { dsr } from '../../src/core/policies/index.ts'
import type { GraphNodeWrite } from '../../src/core/store.ts'
import { foldCase, likeClause } from '../../src/core/text/search-terms.ts'
import { cosine } from '../../src/core/vectors.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'
import type { SqliteOptions, SqliteStores } from '../../src/stores/sqlite/index.ts'
import { sqlOf, timeText } from '../../src/stores/sqlite/sql.ts'
import { capEvictSql } from '../../src/stores/cap.ts'
import { curatedStoreContract } from './curated-contract.ts'
import { graphStoreContract } from './graph-contract.ts'
import { vectorStoreContract } from './vector-contract.ts'
import { wordStoreContract } from './word-contract.ts'

const scratch = resolve(import.meta.dirname, '../../.tmp')
mkdirSync(scratch, { recursive: true })
const folder = mkdtempSync(join(scratch, 'sqlite-'))
const opened: { close(): void }[] = []
after(() => {
  for (const each of opened) each.close()
  rmSync(folder, { recursive: true, force: true })
})
let count = 0
const newPath = (): string => join(folder, `${++count}.db`)

function open(path = newPath(), options: SqliteOptions = {}): SqliteStores & { path: string; db: DatabaseSync } {
  const stores = sqliteStores(path, options)
  // another connection, to look at what the stores have written
  const db = new DatabaseSync(path)
  const all = { ...stores, path, db, close: () => { stores.close(); if (db.isOpen) db.close() } }
  opened.push(all)
  return all
}

graphStoreContract('sqlite', (now) => sqliteStores(newPath(), { now }).graph)
wordStoreContract('sqlite', (eviction, now) => sqliteStores(newPath(), { eviction, now }).words)
curatedStoreContract('sqlite', () => sqliteStores(newPath()).curated)
vectorStoreContract('sqlite', () => sqliteStores(newPath()).vectors)

const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite =>
  ({ engine: 'e', taskKey: 't', scope: 's', headline: content, content, grade: 'associative', initialStability: 7, advance: 1, ...more })
const contents = (nodes: readonly { content: string }[]): string[] => nodes.map((node) => node.content)

// ——— the graph ———

test('a batch of touches that fails on the way applies none of them', () => {
  const { graph, db } = open()
  const a = graph.upsert(write('alpha'))
  const b = graph.upsert(write('beta'))
  db.exec(`CREATE TRIGGER test_refuse_touch BEFORE UPDATE OF recall_count ON lyntai_memory_node WHEN new.id = ${b} BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  assert.throws(() => graph.touch('e', [{ id: a, stability: 10.5 }, { id: b, stability: 10.5 }]), /refused/)
  const node = graph.get('e', a)!
  assert.deepEqual([node.recallCount, node.stability], [0, 7])
})

test('one SQLite connection holds every part of a write-back', () => {
  // A private in-memory database cannot be reached through another connection.
  const db = new DatabaseSync(':memory:')
  try {
    const { graph } = sqliteStores(db)
    const a = graph.upsert(write('alpha')), b = graph.upsert(write('beta'))
    graph.writeBack('e', {
      touches: [a, b].map(id => ({ id, stability: 9 })),
      edges: [{ from: a, to: b, symmetric: true }], reviewLogCap: 100,
      reviews: [a, b].map(nodeId => ({
        nodeId, batchId: '00000000-0000-4000-8000-000000000001', reviewGrade: 3,
        preAge: 1, preStability: 7, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: 9, postDifficulty: 5,
      })),
    })
    assert.equal(graph.reviews('e').length, 2)
    assert.equal(graph.get('e', a)!.stability, 9)
    assert.ok(graph.get('e', a)!.degree > 0)
  } finally { db.close() }
})

test('a review log that cannot be written costs neither the touches nor the links of a write-back', () => {
  const { graph, db } = open()
  const a = graph.upsert(write('alpha'))
  const b = graph.upsert(write('beta'))
  db.exec("CREATE TRIGGER test_refuse_review BEFORE INSERT ON lyntai_memory_review BEGIN SELECT RAISE(ABORT, 'refused'); END")
  assert.throws(() => graph.writeBack('e', {
    touches: [{ id: a, stability: 9 }], edges: [{ from: a, to: b, symmetric: true }], reviewLogCap: 100,
    reviews: [{ nodeId: a, batchId: '00000000-0000-4000-8000-000000000001', preAge: 1, preStability: 7, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: 9, postDifficulty: 5 }],
  }), /refused/)
  const node = graph.get('e', a)!
  assert.deepEqual([node.stability, node.degree], [9, 1])
})

test('a Chinese text is found by a part of it', () => {
  const { graph } = open()
  graph.upsert(write('灵台平台负责智能代理的记忆存储'))
  graph.upsert(write('另一条无关的记录'))
  assert.equal(graph.seed('e', 't', 's', '智能代理', 10).length, 1)
})

test('the index stays in step after a delete', () => {
  const { graph, db } = open()
  graph.upsert(write('distinctive phrase here'))
  const matches = () => db.prepare("SELECT count(*) AS n FROM lyntai_memory_node_fts WHERE lyntai_memory_node_fts MATCH 'distinctive'").get()!.n
  assert.equal(matches(), 1)
  graph.forget('e', 't', 's')
  assert.equal(matches(), 0)
})

test('exact facts survive a full page of matches', () => {
  const { graph } = open()
  graph.upsert(write('the user is vegetarian', { grade: 'authoritative' }))
  for (let i = 0; i < 12; i++) graph.upsert(write(`restaurant booking ${i} needs confirming`))
  const hits = graph.seed('e', 't', 's', 'restaurant', 10)
  assert.equal(hits.length, 10)
  assert.ok(hits.find((h) => h.content === 'the user is vegetarian')!.relevance < 1, 'one that matches nothing is not told as the best')
})

test('an exact fact that matches the query keeps the place it earned', () => {
  const { graph } = open()
  graph.upsert(write('the user is vegetarian', { grade: 'authoritative' }))
  for (let i = 0; i < 12; i++) graph.upsert(write(`booking ${i} should mention the vegetarian option once the party size is confirmed`))
  const hits = graph.seed('e', 't', 's', 'vegetarian', 10)
  assert.equal(hits.length, 10)
  assert.ok(hits.find((h) => h.content === 'the user is vegetarian')!.relevance > Math.min(...hits.map((h) => h.relevance)))
})

test('a search one by one puts exact facts before fresher matches', () => {
  const { graph } = open()
  graph.upsert(write("the user's spouse is Alice", { grade: 'authoritative' }))
  for (let i = 0; i < 12; i++) graph.upsert(write(`booking ${i} is confirmed`))
  // too short for the index of trigrams
  const hits = graph.seed('e', 't', 's', 'ok', 5)
  assert.equal(hits.length, 5)
  assert.equal(hits[0]!.content, "the user's spouse is Alice")
})

test('of the exact facts that did not match, the salient ones come first', () => {
  const { graph } = open()
  graph.upsert(write('the salient exact fact', { grade: 'authoritative', signals: { salience: 10 } }))
  for (let i = 0; i < 7; i++) graph.upsert(write(`an exact fact numbered ${i}`, { grade: 'authoritative' }))
  graph.upsert(write('the meeting notes need filing'))
  graph.upsert(write('the meeting ran long'))
  assert.ok(contents(graph.seed('e', 't', 's', 'meeting', 5)).includes('the salient exact fact'))
})

const rowOfAnother = (db: DatabaseSync, content: string): void => {
  db.prepare(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability)
    VALUES ('e', 't', 's', @content, @content, @content, 1, '2020-01-01T00:00:00Z', 0, 0, 7)`).run({ content })
}

test('a row that states no salience has the neutral one', () => {
  const { graph, db } = open()
  rowOfAnother(db, 'a pre-signals row')
  assert.equal(db.prepare('SELECT salience FROM lyntai_memory_node').get()!.salience, 1)
  graph.upsert(write('a judged row', { headline: 'h', signals: { salience: 5 } }))
  assert.deepEqual(contents(graph.seed('e', 't', 's', undefined, 10)), ['a judged row', 'a pre-signals row'])
})

test('a row that states no difficulty has the neutral one, and can be used', () => {
  const { graph, db } = open()
  rowOfAnother(db, 'a pre-difficulty row')
  assert.equal(db.prepare('SELECT difficulty FROM lyntai_memory_node').get()!.difficulty, 5)
  const [node] = graph.seed('e', 't', 's', undefined, 10)
  assert.equal(node!.provenanceRetrievability, 0)
  const { difficulty } = dsr().reinforce(node!)
  assert.ok(difficulty >= 1 && difficulty <= 10, String(difficulty))
})

test('a salience or a difficulty that is no number is written as the neutral one', () => {
  const { graph, db } = open()
  graph.upsert(write('a non-finite judgement', { headline: 'h', signals: { salience: NaN, difficulty: NaN } }))
  assert.deepEqual({ ...db.prepare('SELECT salience, difficulty FROM lyntai_memory_node').get()! }, { salience: 1, difficulty: 5 })
})

test('metadata that is no JSON fails the read, and does not look like none', () => {
  const { graph, curated, db } = open()
  const id = graph.upsert(write('content', { metadata: { role: 'term' } }))
  const entry = curated.add({ kind: 'note', content: 'content', metadata: { role: 'term' } })
  for (const table of ['lyntai_memory_node', 'lyntai_curated_memory']) db.prepare(`UPDATE ${table} SET metadata = ?`).run('{"role": ')
  assert.throws(() => graph.get('e', id), InvalidDataError)
  assert.throws(() => curated.get(entry), InvalidDataError)
})

test('a read from named entries does not take longer with a larger task', () => {
  const { graph, db } = open()
  const ids = Array.from({ length: 12 }, (_, i) => graph.upsert(write(`linked ${i}`)))
  graph.linkMany('e', ids.slice(1).map((id, i) => ({ from: id, to: ids[i]!, kind: 'k' })))
  for (let i = 0; i < 200; i++) graph.upsert(write(`unrelated ${i}`, { scope: 'other' }))
  db.close()

  // the plan is what a count of instructions stands for, which Node doesn't give
  const seen: string[] = []
  const planned = new DatabaseSync(':memory:')
  const copy = sqliteStores(planned).graph
  const prepare = planned.prepare.bind(planned)
  planned.prepare = (sql) => { seen.push(sql); return prepare(sql) }
  copy.neighbours('e', 't', { ids: [1, 2], limitPerKind: 10 })
  copy.linksAmong('e', 't', [1, 2], ['k'])
  copy.preceding('e', 't', { beforeId: 6, scope: 's' })
  copy.edges('e', [1])
  copy.get('e', 1)
  for (const sql of seen) {
    const plan = prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((row) => String(row.detail))
    assert.ok(!plan.some((step) => /^SCAN (?:n|t|a|b|e|x|lyntai_\w+)\b/.test(step) && !/^SCAN x$/.test(step)), `${sql}\n${plan.join('\n')}`)
  }
  planned.close()
})

test('deleting an entry searches for its subjects by an index', () => {
  const { db } = open()
  const plan = db.prepare('EXPLAIN QUERY PLAN DELETE FROM lyntai_memory_subject WHERE node_id = 1').all().map((row) => String(row.detail))
  assert.ok(!plan.some((step) => step.startsWith('SCAN')), plan.join())
  assert.ok(plan.some((step) => /USING.*node_id=\?/.test(step)), plan.join())
})

// ——— what openMemory asks for ———

test('entries are listed by what is noted of them, in the order they were written', () => {
  const { graph } = open()
  const [a, b, c] = [
    graph.upsert(write('good night', { metadata: { story: 'move', by: 'Mei' } })), graph.upsert(write('good night', { occurrence: 'chat/2', metadata: { story: 'trip' }, recheck: 'ask' })), graph.upsert(write('elsewhere', { scope: 'o', metadata: { by: 'Mei' } })),
  ]
  const listed = (which: Parameters<typeof graph.list>[2]) => graph.list('e', 't', which).map((node) => node.id)
  assert.deepEqual(listed({}), [a, b, c])
  assert.deepEqual(listed({ content: 'good night' }), [a, b])
  assert.deepEqual(listed({ scope: 's', occurrence: 'chat/2' }), [b])
  assert.deepEqual(listed({ metadata: { by: 'Mei' } }), [a, c])
  assert.deepEqual(listed({ metadata: { story: true } }), [a, b])
  assert.deepEqual(listed({ metadata: { story: 'move', by: true } }), [a])
  assert.deepEqual(listed({ ids: [c!, a!, 99] }), [a, c])
  assert.deepEqual(listed({ rechecked: true }), [b])
  assert.deepEqual(graph.list('e', 'other', {}), [])
})

test('a link keeps what is said of it until something else is said', () => {
  const { graph } = open()
  const [a, b] = [graph.upsert(write('alpha')), graph.upsert(write('beta'))]
  graph.linkMany('e', [{ from: a, to: b, kind: 'about', note: 'both of tea', seen: 'r1', derived: true }])
  graph.linkMany('e', [{ from: a, to: b, kind: 'about' }])
  const link = () => graph.edges('e', [b])[0]!
  assert.deepEqual([link().note, link().seen, link().derived, link().weight], ['both of tea', 'r1', true, 2])
  assert.equal(graph.neighbours('e', 't', { ids: [a], limitPerKind: 5 })[0]!.note, 'both of tea')
  graph.linkMany('e', [{ from: a, to: b, kind: 'about', note: 'of coffee', derived: false }])
  assert.deepEqual([link().note, link().seen, link().derived], ['of coffee', 'r1', undefined])
  assert.deepEqual(graph.edges('e', [a], ['other']), [])

  const { links } = graph.exportTask('e', 't', undefined)
  const moved = open().graph
  moved.upsert(write('alpha')), moved.upsert(write('beta'))
  assert.equal(moved.importLinks('e', links), 1)
  assert.equal(moved.edges('e', [1])[0]!.note, 'of coffee')
  graph.unlink('e', [{ from: a, to: b, kind: 'other' }, { from: a, to: b, kind: 'about' }])
  assert.deepEqual(graph.edges('e', [a]), [])
})

test('an entry is put right, and its revision moves on only if something changed', () => {
  const { graph } = open()
  const id = graph.upsert(write('good night', { metadata: { by: 'Mei' }, signals: { salience: 2, difficulty: 7 } }))
  const other = graph.upsert(write('good night', { occurrence: 'o2' }))
  const held = () => graph.get('e', id)!
  graph.restate('e', id, { headline: 'night', grade: 'authoritative', metadata: { by: 'Otto' } })
  assert.deepEqual([held().headline, held().grade, held().metadata, held().revision], ['night', 'authoritative', { by: 'Otto' }, 1])
  graph.restate('e', id, { headline: 'night', signals: { salience: 4 }, provenanceSalience: 8 })
  assert.deepEqual([held().signals, held().difficulty, held().provenanceSalience, held().revision], [{ salience: 4 }, 7, 8, 1], 'how salient it is, is nothing that it says')
  graph.restate('e', id, { metadata: null })
  assert.deepEqual([held().metadata, held().revision], [undefined, 2])
  assert.throws(() => graph.restate('e', id, { occurrence: 'o2' }), /the same as entry/)
  graph.restate('e', id, { occurrence: 'o3' })
  assert.deepEqual([graph.find('e', 't', 's', 'good night', 'o3')?.id, graph.find('e', 't', 's', 'good night', undefined), graph.find('e', 't', 's', 'good night', 'o2')?.id], [id, undefined, other])
  assert.equal(graph.seed('e', 't', 's', 'night', 10).length, 2)
  graph.restate('e', 99, { headline: 'x' })
})

test('the same words with another metadata value refresh the entry', () => {
  const { graph } = open()
  const said = graph.upsert(write('tea at ten', { metadata: { 'said.kind': 'fact' } }))
  assert.equal(graph.upsert(write('tea at ten')), said)
  assert.equal(graph.upsert(write('tea at ten', { metadata: { 'said.kind': 'fact', 'said.derived': '1' } })), said)
  assert.equal(graph.upsert(write('tea at ten', { metadata: { 'said.kind': 'fact', by: 'Mei' } })), said)
})

test('an end is taken back, and one that the writer had stated stays', () => {
  const { graph } = open()
  const [june, july] = [new Date('2026-06-01T00:00:00Z'), new Date('2026-07-01T00:00:00Z')]
  const [ended, replaced, next] = [graph.upsert(write('a', { validFrom: new Date(0) })), graph.upsert(write('b', { validTo: july })), graph.upsert(write('c'))]
  graph.end('e', { id: ended!, reason: 'over', at: june })
  graph.supersede('e', [{ superseded: replaced!, by: next, at: june }])
  assert.deepEqual(graph.replacedBy('e', [next!]).map((node) => node.id), [replaced])
  for (const id of [ended, replaced, next]) graph.reopen('e', id!)
  const [a, b, c] = [ended, replaced, next].map((id) => graph.get('e', id!)!)
  assert.deepEqual([a!.validFrom, a!.validTo, a!.endedReason, a!.revision], [new Date(0), undefined, undefined, 2])
  assert.deepEqual([b!.validTo, b!.supersededBy, b!.supersededAt, b!.revision, c!.revision], [july, undefined, undefined, 2, 0])
})

test('numbers are set aside, and none is given twice', () => {
  const { graph } = open()
  assert.equal(graph.numbered(), 0)
  assert.equal(graph.numbered(40), 40)
  assert.equal(graph.upsert(write('alpha')), 41)
  assert.equal(graph.numbered(7), 41)
  graph.delete('e', [41])
  assert.equal(graph.numbered(), 41)
  assert.equal(graph.numbered(50), 50)
  assert.equal(graph.upsert(write('beta')), 51)
})

test('notes are kept by task and name, and go with the whole task', () => {
  const { graph } = open()
  graph.note('e', 't', 'dreaming/1', 'a'), graph.note('e', 't', 'Dreaming/2', 'b'), graph.note('e', 't', 'dreaming/0', 'c'), graph.note('e', 'other', 'dreaming/1', 'd')
  assert.deepEqual(graph.notes('e', 't', 'dreaming/'), [{ name: 'dreaming/0', value: 'c' }, { name: 'dreaming/1', value: 'a' }])
  graph.note('e', 't', 'dreaming/1', 'z'), graph.note('e', 't', 'dreaming/0', undefined)
  assert.deepEqual(graph.notes('e', 't', ''), [{ name: 'Dreaming/2', value: 'b' }, { name: 'dreaming/1', value: 'z' }])
  graph.forget('e', 't', 's')
  assert.equal(graph.notes('e', 't', '').length, 2, 'a scope has none')
  graph.forget('e', 't', undefined)
  assert.deepEqual([graph.notes('e', 't', ''), graph.notes('e', 'other', '').length], [[], 1])
})

test('several changes are made as one, and a part that was refused is taken back alone', () => {
  const { graph, db } = open()
  assert.throws(() => graph.transaction(() => { graph.upsert(write('alpha')); graph.note('e', 't', 'n', 'v'); throw new Error('no') }), /no/)
  assert.deepEqual([graph.list('e', 't', {}), graph.notes('e', 't', '')], [[], []])

  const kept = graph.transaction(() => {
    const id = graph.upsert(write('beta'))
    assert.equal(db.prepare('SELECT count(*) AS n FROM lyntai_memory_node').get()!.n, 0, 'nobody else sees it yet')
    assert.throws(() => graph.transaction(() => { graph.upsert(write('gamma')); throw new Error('inner') }), /inner/)
    // this one writes nothing, though it had begun to
    assert.equal(graph.supersedeWith(write('delta'), [{ id: 99 }], 'x', new Date(), undefined).applied, false)
    return id
  })
  assert.deepEqual(graph.list('e', 't', {}).map((node) => [node.id, node.content]), [[kept, 'beta']])
})

// ——— words ———

test('a short query is searched for one by one', () => {
  const { words } = open(undefined, { eviction: { maxEntriesPerScope: 3 }, recallLimit: 10 })
  words.remember('task', 's', 'alpha ab beta')
  words.remember('task', 's', 'gamma delta')
  assert.deepEqual(contents(words.recall('task', undefined, 'ab')), ['alpha ab beta'])
})

test('a time without an end keeps everything', () => {
  const { graph, words, db } = open()
  graph.upsert(write('alpha'))
  assert.throws(() => words.remember('t', 's', 'beta', Infinity))
  words.remember('t', 's', 'beta')
  assert.equal(db.prepare('SELECT expires_at FROM lyntai_memory_entry').get()!.expires_at, null)
  assert.deepEqual([graph.prune('e', 't', undefined, undefined, Infinity), words.prune(undefined, Infinity), words.recall('t').length], [0, 0, 1])
})

test('the database itself refuses the same text twice', () => {
  const { words, db } = open()
  words.remember('t', 's', 'the same fact')
  assert.throws(() => db.exec("INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) VALUES ('t', 's', 'the same fact', 'x')"), /UNIQUE/)
})

for (const eviction of [{ maxEntriesPerScope: 2 }, { maxEntriesPerScope: 2, mode: 'least-used' }, { maxEntriesPerScope: Infinity, maxCharsPerScope: 10 }] as const) {
  test(`the text being written survives a bound that was lowered (${JSON.stringify(eviction)})`, () => {
    const path = newPath()
    const now = () => new Date(Date.UTC(2026, 6, 18, 12))
    const before = sqliteStores(path, { now, eviction: { maxEntriesPerScope: Infinity } })
    for (let i = 1; i <= 4; i++) before.words.remember('k', 's', `fact-${i}`)
    before.close()
    const { words } = open(path, { now, eviction, recallLimit: 100 })
    words.remember('k', 's', 'fact-1')
    const kept = contents(words.recall('k'))
    assert.ok(kept.includes('fact-1'))
    assert.ok(kept.length <= 2, `the scope was cut to its bound, and not left at ${kept.length}`)
  })
}

/** A generator with a seed, so that a failure can be repeated. */
function randomOf(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor(state / 2 ** 32 * below)
  }
}

test('the statement for the cap keeps exactly what the shared rule keeps', () => {
  const { db } = open()
  const { run, all, get, whole } = sqlOf(db)
  const random = randomOf(20261028)
  const now = new Date(Date.UTC(2026, 6, 17, 12))
  const minutes = (n: number) => new Date(now.getTime() + n * 60_000)
  const insert = (taskKey: string, scope: string, seeds: Seed[]) => seeds.map((seed, i) => get<{ id: number }>(`INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at, last_accessed_at, expires_at)
    VALUES (@taskKey, @scope, @content, @createdAt, @lastAccessedAt, @expiresAt) RETURNING id`, { taskKey, scope, content: `fact ${i}`, ...seed })!.id)
  const idsOf = (taskKey: string, scope: string) => all<{ id: number }>('SELECT id FROM lyntai_memory_entry WHERE task_key = @taskKey AND scope = @scope ORDER BY id', { taskKey, scope }).map((row) => row.id)
  interface Seed { createdAt: Date; lastAccessedAt?: Date; expiresAt?: Date }
  // in one transaction, for its speed alone
  whole(() => { for (let round = 0; round < 400; round++) {
    const mode = round % 2 === 0 ? 'oldest' : 'least-used'
    const seeds = Array.from({ length: 1 + random(30) }, (): Seed => ({ createdAt: minutes(-random(6)), lastAccessedAt: random(3) === 0 ? undefined : minutes(-random(6)), expiresAt: [now, minutes(-1 - random(5)), minutes(1 + random(5)), undefined][random(4)] }))
    const cap = 1 + random(35)
    const task = `t${round}`
    const ids = insert(task, 's', seeds)
    insert(task, 'other', seeds)
    insert(`${task}x`, 's', seeds)
    run(capEvictSql(mode), { taskKey: task, scope: 's', cap, now })
    const expected = survivors(evictionOf({ maxEntriesPerScope: cap, mode }), ids.map((id, i) => ({ id, createdAt: seeds[i]!.createdAt, lastAccessedAt: seeds[i]!.lastAccessedAt ?? seeds[i]!.createdAt, expiresAt: seeds[i]!.expiresAt, length: 1 })), now)
    assert.deepEqual(idsOf(task, 's'), [...expected].sort((a, b) => a - b), `round ${round}: ${mode}, cap ${cap}, ${seeds.length} rows`)
    assert.deepEqual([idsOf(task, 'other').length, idsOf(`${task}x`, 's').length], [seeds.length, seeds.length])
  } })
})

for (const mode of ['oldest', 'least-used'] as const) {
  test(`a scope at its cap or under it loses nothing, not even what has expired (${mode})`, () => {
    const { db } = open()
    const { run, all } = sqlOf(db)
    const now = new Date(Date.UTC(2026, 6, 17, 12))
    const minutes = (n: number) => new Date(now.getTime() + n * 60_000)
    for (const [i, [createdAt, lastAccessedAt, expiresAt]] of [[minutes(-3), undefined, minutes(-1)], [minutes(-2), minutes(-1), undefined], [minutes(-1), undefined, minutes(5)]].entries()) {
      run("INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at, last_accessed_at, expires_at) VALUES ('under', 's', @content, @createdAt, @lastAccessedAt, @expiresAt)", { content: `fact ${i}`, createdAt, lastAccessedAt, expiresAt })
    }
    for (const cap of [4, 3, 2 ** 31 - 1]) {
      run(capEvictSql(mode), { taskKey: 'under', scope: 's', cap, now })
      assert.equal(all('SELECT id FROM lyntai_memory_entry').length, 3, String(cap))
    }
  })
}

test('a scope far over its cap is cut to it by one statement', () => {
  const { db } = open()
  const { run, all } = sqlOf(db)
  const now = new Date(Date.UTC(2026, 6, 17, 12))
  for (let i = 0; i < 20; i++) run("INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) VALUES ('over', 's', @content, @at)", { content: `fact ${i}`, at: new Date(now.getTime() - i * 60_000) })
  run(capEvictSql('oldest'), { taskKey: 'over', scope: 's', cap: 5, now })
  assert.deepEqual(all<{ id: number }>('SELECT id FROM lyntai_memory_entry ORDER BY id').map((row) => row.id), [1, 2, 3, 4, 5])
})

/** More than SQLite takes as parameters of one statement. */
const many = 33_000
function crowded(options: SqliteOptions, lastAccessedAt: Date): ReturnType<typeof open> {
  const stores = open(undefined, options)
  sqlOf(stores.db).run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${many})
    INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at, last_accessed_at) SELECT 't', 's', 'bulk entry ' || i, @now, @lastAccessedAt FROM n`, { now: options.now!(), lastAccessedAt })
  return stores
}

test('a budget of characters is held in a scope with more texts than a statement has parameters', () => {
  const now = new Date(Date.UTC(2026, 6, 17, 12))
  const { words } = crowded({ now: () => now, eviction: { maxEntriesPerScope: Infinity, maxCharsPerScope: 200 }, recallLimit: many + 10 }, now)
  words.remember('t', 's', 'one more entry')
  const left = contents(words.recall('t', 's', undefined, many + 10))
  assert.ok(left.length >= 1 && left.length <= 40, String(left.length))
  assert.ok(left.includes('one more entry'))
})

test('a recall of more texts than a statement has parameters notes the use of each', () => {
  const now = new Date(Date.UTC(2026, 6, 17, 12))
  const { words, db } = crowded({ now: () => now, eviction: { maxEntriesPerScope: many + 100, mode: 'least-used' }, recallLimit: many + 10 }, new Date(now.getTime() - 86_400_000))
  const hits = words.recall('t', 's', 'bulk entry', many + 10)
  assert.ok(hits.length > 32_766, String(hits.length))
  assert.equal(db.prepare('SELECT count(*) AS n FROM lyntai_memory_entry WHERE last_accessed_at = ?').get(timeText(now))!.n, hits.length)
})

for (const words of [1500, 5000]) {
  test(`the clause for a query of ${words} words runs`, () => {
    const { db } = open()
    const { all, run } = sqlOf(db)
    run("INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) VALUES ('t', 's', 'the first word00000 and word00001', '2026-07-17T12:00:00+00:00')")
    const { predicate, matchCount, parameters } = likeClause(Array.from({ length: words }, (_, i) => `word${String(i).padStart(5, '0')}`).join(' '), 'm.content')
    assert.equal(all(`SELECT m.id FROM lyntai_memory_entry m WHERE ${predicate} ORDER BY ${matchCount} DESC`, parameters).length, 1)
  })
}

test('a full-text index that fails is told of, and the texts are searched one by one', () => {
  const notices: Notice[] = []
  const { graph, words, curated, db } = open(undefined, { log: (notice) => notices.push(notice) })
  graph.upsert(write('the deploy pipeline'))
  words.remember('t', 's', 'the deploy pipeline')
  curated.add({ kind: 'k', content: 'the deploy pipeline' })
  for (const table of ['lyntai_memory_node_fts', 'lyntai_memory_fts', 'lyntai_curated_fts']) db.exec(`DROP TABLE ${table}`)
  assert.deepEqual([graph.seed('e', 't', 's', 'pipeline', 5).length, words.recall('t', 's', 'pipeline').length, curated.search('pipeline').length], [1, 1, 1])
  assert.equal(notices.length, 3)
  assert.ok(notices.every(({ level, message, error }) => level === 'warning' && /full-text search/.test(message) && error instanceof Error))
})

test('a recall that fails returns nothing and says so, and a graph that fails throws', () => {
  const notices: Notice[] = []
  const { graph, words, curated, db } = open(undefined, { log: (notice) => notices.push(notice) })
  for (const table of ['lyntai_memory_node', 'lyntai_memory_entry', 'lyntai_curated_memory']) db.exec(`DROP TABLE ${table}`)
  assert.deepEqual([words.recall('t'), curated.search('ab')], [[], []])
  assert.deepEqual(notices.map((notice) => notice.level), ['warning', 'warning'])
  assert.throws(() => graph.seed('e', 't', 's', undefined, 5), /no such table/)
  assert.throws(() => words.remember('t', 's', 'x'), /no such table/)
})

// ——— vectors ———

const vectorFrom = (random: (below: number) => number, length: number, scale: number): Float32Array => Float32Array.from({ length }, () => (random(2 ** 30) / 2 ** 30 - 0.5) * scale)

test('a search scores exactly as the cosine of the core does', () => {
  const { vectors } = open()
  const random = randomOf(7)
  const stored = new Map(Array.from({ length: 60 }, (_, i) => [`v${String(i).padStart(2, '0')}`, vectorFrom(random, 24, 10 ** (random(12) - 7))]))
  for (const [id, vector] of stored) vectors.upsert('scan', id, vector, `payload ${Number(id.slice(1))}`)
  const query = vectorFrom(random, 24, 1)
  const hits = vectors.search('scan', query, 60)
  assert.equal(hits.length, 60)
  for (const { id, payload, score } of hits) assert.deepEqual([score, payload], [cosine(query, stored.get(id)!), `payload ${Number(id.slice(1))}`])
  assert.deepEqual(hits.map((hit) => hit.id), [...hits].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).map((hit) => hit.id))
})

test('only the best are kept, and they are those that a full sort keeps', () => {
  const { vectors } = open()
  const random = randomOf(11)
  const stored = Array.from({ length: 80 }, (_, i) => ({ id: `t${String(i).padStart(2, '0')}`, vector: Float32Array.of(random(3), random(3), 1) }))
  for (const { id, vector } of stored) vectors.upsert('ties', id, vector, 'p')
  const query = Float32Array.of(1, 2, 1)
  const expected = stored.map(({ id, vector }) => ({ id, score: cosine(query, vector) })).sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1)).slice(0, 7)
  assert.deepEqual(vectors.search('ties', query, 7).map((hit) => hit.id), expected.map((hit) => hit.id))
})

const textOnly = (db: DatabaseSync, collection: string, id: string, vector: string): void => void db.prepare("INSERT INTO lyntai_vector (collection, vec_id, vector, payload) VALUES (?, ?, ?, 'p')").run(collection, id, vector)

test('a row whose text is no vector comes last and does not fail the search', () => {
  const { vectors, db } = open()
  vectors.upsert('bad', 'good', Float32Array.of(1, 0, 0), 'g')
  textOnly(db, 'bad', 'broken', 'not json')
  assert.deepEqual(vectors.search('bad', Float32Array.of(1, 0, 0), 5).map((hit) => [hit.id, hit.score]), [['good', 1], ['broken', 0]])
})

test('a row that has only the text scores and reads back as one with the bytes', () => {
  const { vectors, db } = open()
  const random = randomOf(3)
  const query = vectorFrom(random, 32, 1)
  const written = Array.from({ length: 40 }, () => vectorFrom(random, 32, 10 ** (random(12) - 7)))
  for (const [i, vector] of written.entries()) {
    const n = String(i).padStart(2, '0')
    vectors.upsert('mixed', `new${n}`, vector, 'p')
    textOnly(db, 'mixed', `old${n}`, db.prepare("SELECT vector FROM lyntai_vector WHERE vec_id = ?").get(`new${n}`)!.vector as string)
  }
  const hits = vectors.search('mixed', query, 80)
  assert.equal(hits.length, 80)
  for (const { id, score } of hits) assert.equal(score, cosine(query, written[Number(id.slice(3))]!), id)
  assert.deepEqual(vectors.get('mixed', ['old07', 'new07']).map((entry) => entry.vector), [written[7], written[7]])
})

test('a write stores the bytes and keeps the text', () => {
  const { vectors, db } = open()
  const vector = Float32Array.of(1.5, -2.25, 0, 3e-8)
  vectors.upsert('c', 'a', vector, 'p')
  const { blob, text } = db.prepare('SELECT vector_blob AS blob, vector AS text FROM lyntai_vector').get() as { blob: Uint8Array; text: string }
  const bytes = new DataView(blob.buffer, blob.byteOffset, blob.byteLength)
  assert.deepEqual(Array.from({ length: blob.byteLength / 4 }, (_, i) => bytes.getFloat32(i * 4, true)), [...vector])
  assert.equal(text, '[1.5,-2.25,0,3e-8]')
  vectors.upsert('c', 'a', Float32Array.of(0, 1, 0), 'p')
  assert.equal(vectors.search('c', Float32Array.of(0, 1, 0), 1)[0]!.score, 1, 'and writing again replaces both')
})

test('bytes that are no whole numbers come last and do not fail the search', () => {
  const { vectors, db } = open()
  vectors.upsert('c', 'good', Float32Array.of(1, 0, 0), 'g')
  db.exec("INSERT INTO lyntai_vector (collection, vec_id, vector, payload, vector_blob) VALUES ('c', 'torn', '[1,0,0]', 'b', x'0102030405')")
  assert.deepEqual(vectors.search('c', Float32Array.of(1, 0, 0), 5).map((hit) => [hit.id, hit.score]), [['good', 1], ['torn', 0]])
  assert.deepEqual(vectors.get('c', ['torn'])[0]!.vector, Float32Array.of(1, 0, 0), 'where the text is there to read')
})

// ——— nothing is left of what was forgotten ———

const inARow = 'ZQXJKV'
/** As the index of trigrams has it. */
const inTheIndex = 'zqx'

function assertGone({ db, path }: { db: DatabaseSync; path: string }, forget: () => void): void {
  const file = () => {
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    return readFileSync(path)
  }
  const held = file()
  assert.ok(held.includes(inARow) && held.includes(inTheIndex))
  forget()
  const left = file()
  assert.ok(!left.includes(inARow))
  assert.ok(!left.includes(inTheIndex))
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
}

test('an entry that was forgotten leaves none of its words in the file, and the rest is still found', async () => {
  const stores = open()
  const engine = graphMemory('notes', stores.graph)
  for (let i = 0; i < 20; i++) await engine.remember({ taskKey: 'me', scope: 'garden', content: `The garden has ${i} old roses` })
  const said = { taskKey: 'me', scope: 'private', content: `${inARow} is what was said`, metadata: { source: inARow } }
  await engine.remember(said)
  // the longer headline moves the row, and its old copy has to be overwritten too
  await engine.remember({ ...said, headline: `${inARow}, told again at greater length than the first time` })
  await engine.recall({ taskKey: 'me', query: 'what was said' })
  assertGone(stores, () => stores.graph.forget('notes', 'me', 'private'))
  assert.ok((await engine.recall({ taskKey: 'me', query: 'old roses' })).items.length > 0)
})

test('a text that was forgotten leaves none of its words in the file', () => {
  const stores = open()
  for (let i = 0; i < 20; i++) stores.words.remember('me', 'garden', `The garden has ${i} old roses`)
  stores.words.remember('me', 'private', `${inARow} is what was said`)
  assertGone(stores, () => stores.words.forget('me', 'private'))
  assert.ok(stores.words.recall('me', 'garden', 'old roses').length > 0)
})

test('a rebuilt file has nothing of what was deleted one by one, and waits for nobody', () => {
  const path = newPath()
  const database = new DatabaseSync(path, { timeout: 0 })
  const stores = sqliteStores(database)
  for (let i = 0; i < 20; i++) stores.graph.upsert(write(`The garden has ${i} old roses`))
  const id = stores.graph.upsert(write(`${inARow} is what was said`))
  stores.graph.delete('e', [id])
  assert.ok(readFileSync(path).includes(inTheIndex), 'the index still has them')
  database.exec('PRAGMA journal_mode = WAL')
  const other = new DatabaseSync(path)
  other.exec('BEGIN; SELECT * FROM lyntai_memory_node')
  assert.equal(stores.scrub(), false, 'while somebody reads the state before')
  other.exec('COMMIT; BEGIN IMMEDIATE')
  assert.equal(stores.scrub(), false, 'or writes')
  other.exec('COMMIT')
  assert.equal(stores.scrub(), true)
  const file = readFileSync(path)
  assert.ok(!file.includes(inARow) && !file.includes(inTheIndex))
  assert.equal(readFileSync(`${path}-wal`).byteLength, 0)
  assert.equal(stores.graph.seed('e', 't', 's', 'roses', 50).length, 20)
  other.close(), database.close()
})

// ——— opening ———

test('the connection has what the stores rely on', () => {
  const path = newPath()
  const database = new DatabaseSync(path)
  sqliteStores(database).close()
  const of = (pragma: string) => Object.values(database.prepare(`PRAGMA ${pragma}`).get()!)[0]
  assert.deepEqual([of('foreign_keys'), of('secure_delete')], [1, 1])
  assert.ok(database.isOpen, 'and one of your own stays open')
  database.close()
  const { db } = open()
  assert.equal(Object.values(db.prepare('PRAGMA journal_mode').get()!)[0], 'wal')
})

test('a file of your own can hold the memory beside its tables, and is rebuilt only where that harms none of them', () => {
  const app = new DatabaseSync(newPath())
  app.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)')
  const stores = sqliteStores(app)
  stores.graph.upsert(write('The passport is in the drawer.'))
  assert.equal(stores.scrub(), true)
  app.exec('CREATE TABLE loose (text TEXT)')
  assert.throws(() => stores.scrub(), /the rows of table 'loose' have no INTEGER PRIMARY KEY/i)
  app.close()
})

test('a memory can be kept in this process alone', () => {
  const { graph, words, scrub, close } = sqliteStores(':memory:')
  graph.upsert(write('alpha'))
  words.remember('t', 's', 'beta')
  assert.deepEqual([graph.seed('e', 't', 's', 'alpha', 5).length, words.recall('t').length, scrub()], [1, 1, true])
  close()
  close()
  assert.throws(() => graph.get('e', 1), /not open/)
})

test('a file opened for reading alone tells the same, and is not written to', () => {
  const { graph, words, path, close } = open()
  graph.upsert(write('alpha beta'))
  words.remember('t', 's', 'alpha')
  close()
  const bytes = readFileSync(path)
  for (const [at, options] of [[`${pathToFileURL(path).href}?mode=ro`, {}], [`${pathToFileURL(path).href}?immutable=1`, {}], [path, { readOnly: true }]] as const) {
    const reader = sqliteStores(at, options)
    assert.deepEqual([contents(reader.graph.seed('e', 't', 's', 'beta', 5)), contents(reader.words.recall('t')), reader.graph.exportTask('e', 't', undefined).nodes.length, reader.graph.numbered()], [['alpha beta'], ['alpha'], 1, 1])
    for (const change of [() => reader.graph.upsert(write('no')), () => reader.words.remember('t', 's', 'no'), () => reader.curated.add({ kind: 'k', content: 'no' }), () => reader.vectors.upsert('c', 'i', Float32Array.of(1), 'no'), () => reader.graph.transaction(() => reader.graph.note('e', 't', 'n', 'v'))]) {
      assert.throws(change, /readonly database/)
    }
    reader.close()
  }
  assert.ok(readFileSync(path).equals(bytes))
  assert.throws(() => sqliteStores(newPath(), { readOnly: true }), /can't be opened|unable to open/)
  assert.throws(() => sqliteStores(`file:${path.replaceAll('\\', '/')}#1?mode=ro`), /'#' ends the path of a URI/)
  assert.throws(() => sqliteStores(newPath(), { readonly: true } as SqliteOptions), /has no option 'readonly'/)
})

// ——— searching one by one ———

test('a search one by one finds what a LIKE over folded texts finds, in its order', () => {
  // the letters of a group are the same to one of the ways to fold them, and not to all
  const letters = [...'天气咖啡', ...'sSſ', ...'iIıİ', ...'eéÉ', ...'вВᲀ', ...'ßẞ', ...'ᾳᾼ', ...'σςΣ', ...'µμ', ...'ａＡ', ...'ⅷⅧ', ...'აᲐ', '𐐨', '𐐀', '😀', '\ud83d', ...'%_\\"，\0 ']
  const random = randomOf(20261229), textOf = (most: number) => Array.from({ length: 1 + random(most) }, () => letters[random(letters.length)]!).join('')
  const { graph, db } = open(undefined, { log: () => {} })
  const texts = Array.from({ length: 250 }, () => textOf(12))
  graph.transaction(() => { for (const content of texts) graph.upsert(write(content, { headline: random(2) ? content : textOf(6), grade: random(20) ? 'associative' : 'authoritative', signals: { salience: 1 + random(3) } })) })
  // so that no query is answered by the index
  db.exec('DROP TABLE lyntai_memory_node_fts')
  const fold = (text: string) => foldCase(text.replaceAll('ſ', 'S'))
  db.function('fold', (text) => fold(String(text)))
  let matches = 0
  for (let i = 0; i < 300; i++) {
    const chars = Array.from(texts[random(texts.length)]!), at = random(chars.length), query = (random(2) ? chars.slice(at, at + 1 + random(4)).join('') : textOf(5)) + '天'.repeat(i % 2)
    if (query.replaceAll('\0', ' ').trim() === '') continue
    const { predicate, matchCount, parameters } = likeClause(query, ['fold(content)', 'fold(headline)'])
    const expected = db.prepare(`SELECT id, ${predicate} AS matched FROM lyntai_memory_node WHERE grade = 2 OR ${predicate}
      ORDER BY grade = 2 DESC, ${matchCount} DESC, salience DESC, last_recalled_position DESC, id DESC`).all(Object.fromEntries(Object.entries(parameters).map(([name, pattern]) => [name, fold(pattern)])))
    assert.deepEqual(graph.seed('e', 't', 's', query, 1000).map(({ id, matched }) => ({ id, matched: Number(matched) })), expected.map((row) => ({ ...row })), JSON.stringify(query))
    matches += expected.filter((row) => row.matched === 1).length
  }
  assert.ok(matches > 1000, String(matches))
})

test('a search one by one reads each text once, however many words it looks for', () => {
  const database = new DatabaseSync(':memory:')
  let read = 0
  const define = database.function.bind(database) as (name: string, options: object, work: (...values: unknown[]) => unknown) => void
  Object.assign(database, { function: (name: string, options: object, work: (...values: unknown[]) => unknown) => define(name, options, (...values) => { read++; return work(...values) }) })
  const { graph, words, curated, close } = sqliteStores(database)
  for (let i = 0; i < 9; i++) {
    const content = `第${i}天的天气，咖啡`
    graph.upsert(write(content))
    graph.upsert(write(`${content}和茶`, { engine: 'cues', occurrence: `cue:${i + 1}` }))
    words.remember('t', 's', content)
    curated.add({ kind: 'k', content })
  }
  const query = '天气喔咖啡咋晴天'
  for (const [search, texts] of [[() => graph.seed('e', 't', 's', query, 5), 9], [() => graph.seedWithCues!('e', 'cues', 't', 's', query, 5), 18], [() => words.recall('t', 's', query, 5), 9], [() => curated.search(query, { limit: 5 }), 9]] as const) {
    read = 0
    assert.equal(search().length, 5)
    assert.equal(read, texts)
  }
  close(), database.close()
})
