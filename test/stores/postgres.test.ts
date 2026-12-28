// The stores over PostgreSQL: everything that every store has to do, its tables and how these came to be, what only a database that
// somebody else writes to can get wrong, and what its reads cost.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { ArgumentError, ArgumentRangeError, InvalidDataError } from '../../src/core/errors.ts'
import { semanticStore } from '../../src/core/semantic.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import type { Notice } from '../../src/core/models.ts'
import { perWrite } from '../../src/core/policies/aging.ts'
import type { EntryStore, GraphNode, GraphNodeWrite } from '../../src/core/store.ts'
import type { Eviction } from '../../src/core/stores.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { postgresStores } from '../../src/stores/postgres/index.ts'
import type { PostgresOptions, PostgresStores } from '../../src/stores/postgres/index.ts'
import { migrate } from '../../src/stores/postgres/migrations.ts'
import { curatedStoreContract } from './curated-contract.ts'
import { graphStoreContract } from './graph-contract.ts'
import { clientOf, hasVectors, startPostgres } from './postgres-client.ts'
import type { Query } from './postgres-client.ts'
import { vectorStoreContract } from './vector-contract.ts'
import { wordStoreContract } from './word-contract.ts'

const db = await startPostgres()
const client = clientOf(db)
after(() => db.close())

const rowsOf = async <T extends object = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<T[]> => (await db.query<T>(sql, values)).rows
/** The one value of a statement that has one. */
const valueOf = async (sql: string, values?: unknown[]): Promise<unknown> => Object.values((await rowsOf(sql, values))[0]!)[0]

/** A database that nobody made any table in. */
async function emptied(): Promise<void> {
  await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public')
}

async function opened(options: PostgresOptions = {}, on = client): Promise<PostgresStores> {
  const stores = postgresStores(on, options)
  await stores.migrate()
  return stores
}

const write = (engine: string, taskKey: string, content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite =>
  ({ engine, taskKey, scope: 's', headline: content, content, grade: 'associative', initialStability: 7, advance: 1, ...more })
const close = (actual: number, expected: number): void => assert.ok(Math.abs(actual - expected) < 5e-7, `${actual} should be ${expected}`)
const idsOf = (nodes: readonly { id: number }[]): number[] => nodes.map((node) => node.id)

let tasks = 0
/** A task, and an engine if need be, that no other test has. */
const unused = (): string => `own-${++tasks}`

// ——— the tables and how they come to be ———

const versions = [
  202607280003, 202607280009, 202608081215, 202608121100, 202608152310, 202610241721, 202610251239, 202610301000, 202610301100, 202610311319, 202611151010, 202611281825, 202611281851, 202612200637, 202612240226, 202612240257,
  202612250725, 202612280817,
]
const applied = async (): Promise<number[]> => (await rowsOf<{ version: number }>('SELECT version FROM lyntai_version_info ORDER BY version')).map((row) => Number(row.version))

/** All that starts with `lyntai_` but the table of the versions, without the order of the columns, which nothing goes by. */
async function schema(): Promise<string> {
  await db.exec("SET TIME ZONE 'UTC'")
  const lines = async (sql: string): Promise<string[]> => (await rowsOf(sql)).map((row) => Object.values(row).map((value) => value ?? '').join('|'))
  return [
    '== columns ==',
    ...await lines(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name LIKE 'lyntai\\_%' AND table_name NOT IN ('lyntai_version_info', 'lyntai_vector') ORDER BY table_name, column_name`),
    '', '== indexes ==',
    ...await lines(`SELECT tablename, indexname, indexdef FROM pg_indexes
      WHERE schemaname = 'public' AND tablename LIKE 'lyntai\\_%' AND tablename NOT IN ('lyntai_version_info', 'lyntai_vector') ORDER BY tablename, indexname`),
    '', '== foreign_keys ==',
    ...await lines(`SELECT tc.table_name AS a, kcu.column_name AS b, ccu.table_name AS c, ccu.column_name AS d, rc.delete_rule AS e
      FROM information_schema.table_constraints tc
      JOIN information_schema.key_column_usage kcu USING (constraint_schema, constraint_name)
      JOIN information_schema.constraint_column_usage ccu USING (constraint_schema, constraint_name)
      JOIN information_schema.referential_constraints rc USING (constraint_schema, constraint_name)
      WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = 'public' ORDER BY tc.table_name, kcu.column_name`),
  ].join('\n')
}

test('a new database gets the tables, columns, indexes and keys of the .NET library, and what openMemory adds', async () => {
  await emptied()
  await migrate(client)
  assert.equal(await schema(), readFileSync(new URL('postgres-schema.txt', import.meta.url), 'utf8').trimEnd())
  assert.deepEqual(await applied(), versions)
})

test('every object starts with lyntai_, since the database may be that of an application', async () => {
  assert.deepEqual(await rowsOf(`
    SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'lyntai\\_%'
    UNION ALL SELECT sequencename FROM pg_sequences WHERE schemaname = 'public' AND sequencename NOT LIKE 'lyntai\\_%'
    UNION ALL SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname NOT LIKE 'lyntai\\_%' AND indexname NOT LIKE 'ix\\_lyntai\\_%' AND indexname NOT LIKE 'ux\\_lyntai\\_%'`), [])
})

test('migrating again changes nothing', async () => {
  const before = await rowsOf('SELECT * FROM lyntai_version_info ORDER BY version')
  await migrate(client)
  assert.deepEqual(await rowsOf('SELECT * FROM lyntai_version_info ORDER BY version'), before)
})

test('the version table is that of the .NET library, with the names it gives', async () => {
  const [first] = await rowsOf('SELECT version, description, applied_on IS NOT NULL AS dated FROM lyntai_version_info ORDER BY version LIMIT 1')
  assert.deepEqual(first, { version: 202607280003, description: 'M202607280003_Memory', dated: true })
  assert.deepEqual(await rowsOf(`SELECT column_name AS name, data_type AS type, character_maximum_length AS length, is_nullable AS nullable
    FROM information_schema.columns WHERE table_name = 'lyntai_version_info' ORDER BY ordinal_position`), [
    { name: 'version', type: 'bigint', length: null, nullable: 'NO' },
    { name: 'applied_on', type: 'timestamp without time zone', length: null, nullable: 'YES' },
    { name: 'description', type: 'character varying', length: 1024, nullable: 'YES' },
  ])
})

test('the first use makes the tables, once for all who start together, and under a lock', async () => {
  await emptied()
  const seen: string[] = []
  const watched = clientOf(db, { around: (query) => (text, values) => { seen.push(text); return query(text, values) } })
  const [one, other] = [postgresStores(watched), postgresStores(watched)]
  assert.equal(seen.length, 0)
  await Promise.all([one, other, one].flatMap(({ graph, words, curated }) => [graph.get('e', 1), words.recall('t'), curated.list()]))
  assert.equal(seen.filter((text) => text.startsWith('CREATE TABLE lyntai_memory_node ')).length, 1)
  assert.equal(seen[seen.findIndex((text) => text === 'BEGIN') + 1], "SELECT pg_advisory_xact_lock(x'4C796E7461694D31'::bigint)")
  // each of the two asked once whether there was anything to do
  assert.equal(seen.filter((text) => text.includes('pg_advisory_xact_lock')).length, 2)
  assert.deepEqual(await applied(), versions)
})

test('a migration that fails leaves nothing behind, and the next use tries again', async () => {
  await emptied()
  let failures = 1
  const flaky = clientOf(db, { around: (query) => async (text, values) => {
    if (text.startsWith('CREATE TABLE lyntai_memory_receipt') && failures-- > 0) throw new Error('no room left')
    return query(text, values)
  } })
  const { graph } = postgresStores(flaky)
  await assert.rejects(graph.upsert(write('e', 't', 'too early')), /no room left/)
  assert.deepEqual(await rowsOf("SELECT tablename FROM pg_tables WHERE schemaname = 'public'"), [])
  assert.equal(await graph.upsert(write('e', 't', 'in time')), 1)
})

test('with a manual schema the tables wait for migrate', async () => {
  await emptied()
  const { graph, migrate: make } = postgresStores(client, { schema: 'manual' })
  await assert.rejects(graph.get('e', 1), /lyntai_memory_position/)
  await make()
  assert.equal(await graph.get('e', 1), undefined)
})

test('an unknown option and an unknown schema are refused', () => {
  assert.throws(() => postgresStores(client, { evictions: {} } as PostgresOptions), ArgumentError)
  assert.throws(() => postgresStores(client, { schema: 'mine' } as unknown as PostgresOptions), ArgumentError)
})

test('metadata that holds a NUL survives the step that indexes metadata, and is left out of the index', async () => {
  await emptied()
  await migrate(client, 202611281825)
  await db.query(`INSERT INTO lyntai_memory_node (engine, task_key, scope, content, content_hash, headline, grade, stability, last_recalled_position, created_at, metadata)
    VALUES ('e', 't', 's', 'nul', 'h-nul', 'nul', 0, 1, 0, now(), '{"source":"a\\u0000b"}'), ('e', 't', 's', 'plain', 'h-plain', 'plain', 0, 1, 0, now(), '{"source":"web"}')`)
  await migrate(client)
  assert.deepEqual(await rowsOf(`SELECT m.engine || '/' || m.task_key || '/' || n.content AS indexed FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id ORDER BY n.content`), [{ indexed: 'e/t/plain' }])
  assert.equal(await valueOf('SELECT COUNT(*) FROM lyntai_memory_node'), 2)
})

test('weights, difficulties and stabilities that are no finite numbers are healed, and finite rows are kept', async () => {
  await emptied()
  await migrate(client, 202611281851)
  const bad = ['NaN', 'Infinity', '-Infinity']
  const node = async (content: string, stability: string, difficulty: string): Promise<number> => await valueOf(`INSERT INTO lyntai_memory_node
      (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability, difficulty)
    VALUES ('e', 't', 's', $1::text, $1::text, $1::text, 1, now(), 3, 0, $2::text::float8, $3::text::float8) RETURNING id`, [content, stability, difficulty]) as number
  const healed: number[] = []
  for (const [i, stability] of bad.entries()) healed.push(await node(`healed ${i}`, stability, bad[(i + 1) % 3]!))
  const kept = await node('kept', '0.000123', '7.25')
  const link = 'INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position) VALUES ($1, $2, \'\', $3::text::float8, 2)'
  for (const [i, weight] of bad.entries()) await db.query(link, [healed[i], kept, weight])
  await db.query(link, [kept, healed[0], '2.5'])
  const review = `INSERT INTO lyntai_memory_review (engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty)
    VALUES ('e', $1, '00000000-0000-0000-0000-000000000001', now(), 1, $2::text::float8, $3::text::float8, 0, 0, 3, $4::text::float8, $5::text::float8)`
  for (const [i, id] of healed.entries()) await db.query(review, [id, bad[i], bad[(i + 1) % 3], bad[(i + 2) % 3], bad[i]])
  await db.query(review, [kept, '4.5', '6.5', '9.75', '3.5'])

  const { graph } = await opened()

  for (const id of healed) {
    const { stability, difficulty } = (await graph.get('e', id))!
    assert.deepEqual([stability, difficulty], [0, 5])
  }
  const held = (await graph.get('e', kept))!
  assert.deepEqual([held.stability, held.difficulty], [0.000123, 7.25])
  const weights = new Map((await rowsOf<{ from_id: number; weight: number }>('SELECT from_id, weight FROM lyntai_memory_edge')).map((row) => [row.from_id, row.weight]))
  assert.deepEqual([...healed, kept].map((id) => weights.get(id)), [1, 1, 1, 2.5])
  const reviews = new Map((await graph.reviews('e')).map((r) => [r.nodeId, [r.preStability, r.preDifficulty, r.postStability, r.postDifficulty]]))
  assert.deepEqual([...healed, kept].map((id) => reviews.get(id)), [[0, 5, 0, 5], [0, 5, 0, 5], [0, 5, 0, 5], [4.5, 6.5, 9.75, 3.5]])
})

test('links with a name of old get that of today, and a pair that has both keeps the newer', async () => {
  await emptied()
  await migrate(client, 202612240257)
  await db.exec(`
    INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability)
    VALUES ('e', 't', 's', 'a', 'a', 'a', 1, '2026-01-01T00:00:00Z', 1, 0, 1), ('e', 't', 's', 'b', 'b', 'b', 1, '2026-01-01T00:00:00Z', 2, 0, 1);
    INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position)
    VALUES (1, 2, 'similar', 5, 1), (1, 2, 'resembles', 1, 2), (2, 1, 'similar', 3, 1), (1, 2, 'subject', 2, 1), (1, 2, '', 7, 1), (1, 2, 'corrects', 4, 1)`)
  await migrate(client)
  assert.deepEqual((await rowsOf('SELECT from_id, kind, weight FROM lyntai_memory_edge ORDER BY 1, 3')).map((row) => Object.values(row)), [
    [1, 'resembles', 1], [1, 'shares-subject', 2], [1, 'corrects', 4], [1, '', 7], [2, 'resembles', 3],
  ])
})

test('entries written before ages were kept get the ages they would have', async () => {
  await emptied()
  await migrate(client, 202608081215)
  await db.exec(`
    INSERT INTO lyntai_memory_position (engine, position) VALUES ('e', 3);
    INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, stability)
    VALUES ('e', 't', 's', 'a', 'three', 'a', 1, '2026-01-01T00:00:00Z', 1, 1), ('e', 't', 's', 'b', 'seventh', 'b', 1, '2026-01-03T00:00:00Z', 3, 1);
    INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position) VALUES (1, 2, 'k', 1, 1)`)
  const { graph } = await opened()
  const [older, newer] = [(await graph.get('e', 1))!, (await graph.get('e', 2))!]
  assert.deepEqual([older.age, older.ages, older.strengthAges, older.difficulty], [2, { ordinal: 1, volume: 7, elapsedDays: 2 }, { ordinal: 0, volume: 0, elapsedDays: 0 }, 5])
  assert.deepEqual([newer.age, newer.ages], [0, { ordinal: 0, volume: 0, elapsedDays: 0 }])
})

// ——— what every store has to do ———

test('the server is a PostgreSQL', async () => {
  await emptied()
  assert.match(String(await valueOf('SELECT version()')), /PostgreSQL/)
})

// one database for all of them, as an application has it: the task keys differ
graphStoreContract('PostgreSQL', async (now) => (await opened({ now })).graph)

wordStoreContract('PostgreSQL', async (eviction, now) => {
  const { words } = await opened({ eviction, now })
  await db.exec('DELETE FROM lyntai_memory_entry')
  return words
})

curatedStoreContract('PostgreSQL', async () => {
  const { curated } = await opened()
  await db.exec('DELETE FROM lyntai_curated_memory')
  return curated
})

if (hasVectors) {
  vectorStoreContract('PostgreSQL', async () => {
    const { vectors } = await opened()
    await vectors.listCollections('')
    await db.exec('DELETE FROM lyntai_vector')
    return vectors
  })

  test('PostgreSQL: the table of the vectors is made on their first use, once for all who start together', async () => {
    await db.exec('DROP TABLE IF EXISTS lyntai_vector')
    await opened()
    assert.equal(await valueOf("SELECT to_regclass('lyntai_vector')::text"), null)
    await Promise.all(Array.from({ length: 4 }, () => postgresStores(client).vectors.listCollections('')))
    assert.equal(await valueOf("SELECT to_regclass('lyntai_vector')::text"), 'lyntai_vector')
  })
} else test('PostgreSQL: the contract of a store of vectors', { skip: 'needs @electric-sql/pglite-pgvector' }, () => {})

// ——— what only `EntryStore` has, the same as in the store in memory ———

type Entries = Required<Omit<EntryStore, 'transaction' | 'close' | 'seedWithCues' | 'tidy'>>
const openers: [name: string, open: () => Promise<Entries>][] = [['PostgreSQL', async () => (await opened()).graph], ['memory', async () => memoryGraph()]]

function entryFact(title: string, run: (store: Entries, key: string) => Promise<void>): void {
  for (const [name, open] of openers) test(`${name}: ${title}`, async () => run(await open(), unused()))
}
const heldBy = async (store: Entries, engine: string, id: number): Promise<GraphNode> => {
  const node = await store.get(engine, id)
  assert.ok(node, `the store no longer has ${id}`)
  return node
}

entryFact('entries are listed by exact filters, in the order they were first written', async (store, key) => {
  const a = await store.upsert(write('e', key, 'same words', { metadata: { 'said.kind': 'dream', place: 'home' }, recheck: 'ask' }))
  const b = await store.upsert(write('e', key, 'same words', { metadata: { place: 'work' }, occurrence: 'm-1' }))
  const c = await store.upsert(write('e', key, 'other words', { scope: 'elsewhere', metadata: { place: 'home', long: 'x'.repeat(3000) } }))
  await store.upsert(write('e', `${key}-other`, 'same words'))
  await store.upsert(write('other', key, 'same words'))
  await store.upsert(write('e', key, 'same words', { metadata: { 'said.kind': 'dream', place: 'home' } }))
  const listed = async (which: Parameters<Entries['list']>[2]): Promise<number[]> => idsOf(await store.list('e', key, which))
  assert.deepEqual(await listed({}), [a, b, c])
  assert.deepEqual(await listed({ content: 'same words' }), [a, b])
  assert.deepEqual(await listed({ occurrence: 'm-1' }), [b])
  assert.deepEqual(await listed({ scope: 'elsewhere' }), [c])
  assert.deepEqual(await listed({ metadata: { place: 'home' } }), [a, c])
  assert.deepEqual(await listed({ metadata: { place: true, 'said.kind': 'dream' } }), [a])
  assert.deepEqual(await listed({ metadata: { long: 'x'.repeat(3000) } }), [c])
  assert.deepEqual(await listed({ metadata: { long: 'x'.repeat(2999) } }), [])
  assert.deepEqual(await listed({ rechecked: true }), [a])
  assert.deepEqual(await listed({ ids: [c, a, 999_999] }), [a, c])
  assert.deepEqual(await listed({ ids: [c, a], scope: 's', metadata: { place: 'home' } }), [a])
  assert.deepEqual(await listed({ ids: [] }), [])
  assert.deepEqual(await store.list('e', `${key}-other`, { ids: [a] }), [])
})

entryFact('links are read from both ends with what was said of them, and a repeat keeps what it leaves out', async (store, key) => {
  const [a, b, c] = [await store.upsert(write('e', key, 'a')), await store.upsert(write('e', key, 'b')), await store.upsert(write('e', key, 'c'))]
  await store.linkMany('e', [{ from: b, to: a, kind: 'comes-from', note: 'because', seen: 'rev 1', derived: true, connects: false }, { from: a, to: c, kind: 'k', weight: 2 }, { from: c, to: b, kind: 'k' }])
  assert.deepEqual((await store.edges('e', [a])).map((l) => [l.from, l.to, l.kind]), [[a, c, 'k'], [b, a, 'comes-from']])
  assert.deepEqual((await store.edges('e', [a, b], ['k'])).map((l) => [l.from, l.to]), [[a, c], [c, b]])
  assert.deepEqual([await store.edges('e', []), await store.edges('e', [a], []), await store.edges('other', [a])], [[], [], []])
  const said = { from: b, to: a, kind: 'comes-from', weight: 1, age: 0, ages: { ordinal: 0, volume: 0, elapsedDays: 0 }, connects: false, note: 'because', seen: 'rev 1', derived: true }
  assert.deepEqual(await store.edges('e', [a], ['comes-from']), [said])
  await store.linkMany('e', [{ from: b, to: a, kind: 'comes-from', connects: null }])
  assert.deepEqual(await store.edges('e', [a], ['comes-from']), [{ ...said, weight: 2 }])
  await store.linkMany('e', [{ from: b, to: a, kind: 'comes-from', connects: null, accumulate: false, note: 'in short', derived: false }])
  const { derived: _, ...stated } = said
  assert.deepEqual(await store.edges('e', [a], ['comes-from']), [{ ...stated, weight: 2, note: 'in short' }])
  assert.deepEqual((await store.neighbours('e', key, { ids: [b], limitPerKind: 5 })).map((n) => [n.node.id, n.note]), [[a, 'in short']])
  await store.unlink('other', [{ from: b, to: a, kind: 'comes-from' }])
  await store.unlink('e', [{ from: b, to: a, kind: 'k' }, { from: a, to: c, kind: 'k' }])
  assert.deepEqual((await store.edges('e', [a])).map((l) => l.kind), ['comes-from'])
})

entryFact('an export keeps occurrences and link details, and metadata alone refreshes an entry', async (store, key) => {
  const a = await store.upsert(write('e', key, 'flying'))
  const metadata = { 'said.kind': 'dream', 'said.derived': '1' }
  assert.equal(await store.upsert(write('e', key, 'flying', { metadata })), a)
  const b = await store.upsert(write('e', key, 'flying', { metadata, occurrence: 'second' }))
  assert.notEqual(a, b)
  await store.linkMany('e', [{ from: b, to: a, kind: 'comes-from', note: 'n', seen: 's', derived: true }])
  await store.recordSubjects('e', a, ['sky', 'air'])
  const { nodes, links, subjects } = await store.exportTask('e', key, undefined)
  const into = await store.importNodes('e', `${key}-copy`, nodes.map((node) => ({ ...node, subjects: subjects.get(node.id) ?? [] })))
  assert.deepEqual(into.map((each) => each.inserted), [true, true])
  const at = new Map(nodes.map((node, i) => [node.id, into[i]!.id]))
  assert.equal(await store.importLinks('e', links.map((l) => ({ ...l, from: at.get(l.from)!, to: at.get(l.to)! }))), 1)
  const copy = await store.exportTask('e', `${key}-copy`, undefined)
  assert.deepEqual(copy.links.map(({ note, seen, derived }) => ({ note, seen, derived })), [{ note: 'n', seen: 's', derived: true }])
  assert.deepEqual((await store.subjectsOf('e', at.get(a)!)).toSorted(), ['air', 'sky'])
  assert.deepEqual(await store.subjectsOf('other', at.get(a)!), [])
})

entryFact('a restatement changes what it states, moves the revision once, and moves the identity with it', async (store, key) => {
  const id = await store.upsert(write('e', key, 'words', { metadata: { 'said.kind': 'dream', by: 'me' }, signals: { salience: 2, difficulty: 8 }, provenanceSalience: 1 }))
  await store.restate('e', id, { headline: 'short', grade: 'authoritative', occurrence: 'm-1' })
  let node = await heldBy(store, 'e', id)
  assert.deepEqual([node.headline, node.grade, node.occurrence, node.metadata, node.revision, node.signals, node.difficulty], ['short', 'authoritative', 'm-1', { 'said.kind': 'dream', by: 'me' }, 1, { salience: 2, difficulty: 8 }, 8])
  await store.restate('e', id, { headline: 'short', metadata: { 'said.kind': 'dream', by: 'me' } })
  assert.equal((await heldBy(store, 'e', id)).revision, 1)
  await store.restate('e', id, { signals: { salience: 3 }, provenanceSalience: 4 })
  node = await heldBy(store, 'e', id)
  assert.deepEqual([node.revision, node.signals, node.difficulty, node.provenanceSalience], [1, { salience: 3 }, 8, 4])
  await store.restate('e', id, { metadata: null })
  node = await heldBy(store, 'e', id)
  assert.deepEqual([node.revision, Object.hasOwn(node, 'metadata')], [2, false])
  assert.equal((await store.find('e', key, 's', 'words', 'm-1'))?.id, id)
  assert.equal(await store.find('e', key, 's', 'words', undefined), undefined)
  assert.equal(await store.upsert(write('e', key, 'words', { occurrence: 'm-1' })), id)

  const other = await store.upsert(write('e', key, 'words', { occurrence: 'm-2' }))
  await assert.rejects(async () => store.restate('e', other, { headline: 'lost', occurrence: 'm-1' }), ArgumentRangeError)
  assert.deepEqual([(await heldBy(store, 'e', other)).headline, (await heldBy(store, 'e', other)).revision], ['words', 0])
  await store.restate('other', id, { headline: 'not theirs' })
  await store.restate('e', 999_999, { headline: 'nobody' })
  assert.equal((await heldBy(store, 'e', id)).headline, 'words')
})

entryFact('reopening clears an end and what took the place, and leaves an end that was stated before', async (store, key) => {
  const [mar, apr, dec] = [new Date('2026-03-01T00:00:00Z'), new Date('2026-04-01T00:00:00Z'), new Date('2026-12-01T00:00:00Z')]
  const by = await store.upsert(write('e', key, 'successor'))
  const ended = await store.upsert(write('e', key, 'ended'))
  const replaced = await store.upsert(write('e', key, 'replaced', { validTo: dec }))
  const both = await store.upsert(write('e', key, 'replaced, then ended'))
  const open = await store.upsert(write('e', key, 'open', { validTo: dec }))
  await store.end('e', { id: ended, reason: 'over', at: mar })
  await store.end('e', { id: replaced, reason: 'moved', at: mar, by })
  await store.supersede('e', [{ superseded: both, by, at: apr }])
  await store.end('e', { id: both, reason: 'over', at: mar })
  assert.deepEqual(idsOf(await store.replacedBy('e', [by])), [replaced, both])
  assert.deepEqual([await store.replacedBy('e', []), await store.replacedBy('other', [by])], [[], []])
  for (const id of [ended, replaced, both, open]) await store.reopen('e', id)
  const endsOf = async (id: number) => { const n = await heldBy(store, 'e', id); return [n.validTo, n.supersededBy, n.supersededAt, n.endedReason, n.revision] }
  assert.deepEqual(await endsOf(ended), [undefined, undefined, undefined, undefined, 2])
  assert.deepEqual(await endsOf(replaced), [dec, undefined, undefined, undefined, 2])
  assert.deepEqual(await endsOf(both), [undefined, undefined, undefined, undefined, 3])
  assert.deepEqual(await endsOf(open), [dec, undefined, undefined, undefined, 0])
  await store.end('e', { id: ended, reason: 'over again', at: apr })
  await store.reopen('other', ended)
  assert.equal((await heldBy(store, 'e', ended)).endedReason, 'over again')
})

entryFact('IDs that were set aside are never given out', async (store, key) => {
  const id = await store.upsert(write('e', key, 'first'))
  const highest = await store.numbered()
  assert.ok(highest >= id)
  assert.equal(await store.numbered(1), highest)
  assert.equal(await store.numbered(highest + 100), highest + 100)
  assert.equal(await store.numbered(), highest + 100)
  assert.equal(await store.upsert(write('e', key, 'second')), highest + 101)
})

entryFact('notes of a task are kept by name, and go with the whole task', async (store, key) => {
  await store.upsert(write('e', key, 'an entry'))
  for (const [name, value] of [['b%1', 'one'], ['bx1', 'two'], ['a', 'three'], ['Z', '{"json":"\\u0000"}']] as const) await store.note('e', key, name, value)
  await store.note('e', `${key}-other`, 'a', 'theirs')
  await store.note('e', key, 'a', 'four')
  assert.deepEqual(await store.notes('e', key, ''), [{ name: 'Z', value: '{"json":"\\u0000"}' }, { name: 'a', value: 'four' }, { name: 'b%1', value: 'one' }, { name: 'bx1', value: 'two' }])
  assert.deepEqual(await store.notes('e', key, 'b%'), [{ name: 'b%1', value: 'one' }])
  await store.note('e', key, 'b%1', undefined)
  assert.deepEqual([await store.notes('e', key, 'b%'), await store.notes('other', key, '')], [[], []])
  await store.forget('e', key, 's')
  assert.equal((await store.notes('e', key, '')).length, 3)
  await store.forget('e', key, undefined)
  assert.deepEqual([await store.notes('e', key, ''), await store.notes('e', `${key}-other`, '')], [[], [{ name: 'a', value: 'theirs' }]])
})

// ——— what the columns hold ———

for (const [name, neutral] of [['salience', 1], ['difficulty', 5]] as const) test(`a judged ${name} that is no finite number is written as the neutral one`, async () => {
  const { graph } = await opened()
  const key = unused()
  await graph.upsert(write('e', key, 'a judgement that is no number', { signals: { [name]: NaN } }))
  assert.equal(await valueOf(`SELECT ${name} FROM lyntai_memory_node WHERE task_key = $1`, [key]), neutral)
})

test('a stored NaN as stability prunes as one that was never set, and not at once', async () => {
  const { graph } = await opened()
  const key = unused()
  const id = await graph.upsert(write(key, key, 'a NaN put in by hand', { initialStability: 20 }))
  await graph.upsert(write(key, key, 'filler', { scope: 'filler', initialStability: 20, advance: 10 }))
  await db.query("UPDATE lyntai_memory_node SET stability = 'NaN' WHERE id = $1", [id])
  assert.equal(await graph.prune(key, key, 's', 1e-3, undefined), 0)
  assert.equal(await graph.prune(key, key, 's', 1, undefined, 20), 0)
  assert.ok(await graph.get(key, id))
  assert.equal(await graph.prune(key, key, 's', 0.25, undefined, 20), 1)
})

test('metadata that is broken in the database fails the read, rather than reading as none', async () => {
  const { graph, curated } = await opened()
  const [node, entry] = [await graph.upsert(write('e', unused(), 'content', { metadata: { role: 'term' } })), await curated.add({ kind: 'note', content: 'content', metadata: { role: 'term' } })]
  for (const [table, id] of [['lyntai_memory_node', node], ['lyntai_curated_memory', entry]] as const) await db.query(`UPDATE ${table} SET metadata = $1 WHERE id = $2`, ['{"role": ', id])
  await assert.rejects(graph.get('e', node), InvalidDataError)
  await assert.rejects(curated.get(entry), InvalidDataError)
  await db.query('DELETE FROM lyntai_curated_memory WHERE id = $1', [entry])
})

test('what the driver makes of the values of a row does not matter', async () => {
  const textual = (query: Query): Query => async (text, values) => {
    const { rows, rowCount } = await query(text, values)
    return { rowCount, rows: rows.map((row) => Object.fromEntries(Object.entries(row).map(([name, value]) => [name, value === null ? null : String(value)]))) }
  }
  const now = () => new Date('2026-05-01T10:00:00.123Z')
  const plain = await opened({ now })
  const odd = await opened({ now }, clientOf(db, { around: textual }))
  const key = unused()
  const a = await odd.graph.upsert(write(key, key, 'one entry', { metadata: { k: 'v' }, signals: { salience: 1.1 }, validFrom: new Date('2026-01-02T03:04:05.678Z'), grade: 'authoritative' }))
  const b = await odd.graph.upsert(write(key, key, 'another entry'))
  await odd.graph.linkMany(key, [{ from: a, to: b, weight: 0.1, derived: true }])
  await odd.graph.recordReviews(key, [{ nodeId: a, batchId: 'b', preAge: 0.1, preStability: 1, preDifficulty: 2, preStrength: 3, preStrengthAge: 4, postStability: 5, postDifficulty: 6, verified: false }], 10)
  assert.equal(await odd.graph.delete(key, [999_999]), 0)
  for (const read of [
    ({ graph }: PostgresStores) => graph.seed(key, key, undefined, 'one', 10), ({ graph }: PostgresStores) => graph.exportTask(key, key, undefined), ({ graph }: PostgresStores) => graph.reviews(key),
    ({ graph }: PostgresStores) => graph.neighbours(key, key, { ids: [a], limitPerKind: 3 }), ({ graph }: PostgresStores) => graph.count(key, key, undefined),
  ]) assert.deepEqual(await read(odd), await read(plain))
  assert.deepEqual((await plain.graph.get(key, a))!.validFrom, new Date('2026-01-02T03:04:05.678Z'))
})

test('a time at the end of what can be held is kept as such', async () => {
  const { graph } = await opened()
  const key = unused()
  const [last, first] = [new Date(8.64e15), new Date(-8.64e15)]
  const id = await graph.upsert(write(key, key, 'forever', { validFrom: first, validTo: last }))
  assert.deepEqual(await rowsOf('SELECT valid_from::text, valid_to::text FROM lyntai_memory_node WHERE id = $1', [id]), [{ valid_from: '-infinity', valid_to: 'infinity' }])
  const node = (await graph.get(key, id))!
  assert.deepEqual([node.validFrom?.toISOString(), node.validTo?.toISOString()], ['0001-01-01T00:00:00.000Z', '9999-12-31T23:59:59.999Z'])
})

test('an import that was cut off names the successor when it is repeated, though the file has more digits of its time than are kept', async () => {
  const engineOver = (store: EntryStore) => graphMemory('project/graph', store, undefined, { aging: [perWrite()], now: () => new Date('2026-07-01T00:00:00Z') })
  const source = engineOver(memoryGraph())
  const { reference: paris } = await source.remember({ taskKey: 't', scope: 's', content: 'lives in Paris', validFrom: new Date('2026-01-01T00:00:00Z') })
  await source.remember({ taskKey: 't', scope: 's', content: 'lives in Berlin', validFrom: new Date('2026-03-01T00:00:00Z'), supersedes: [paris] })
  const file: string[] = []
  await source.export('t', 's', (line) => void file.push(line))
  // as the .NET library writes a time with all of its digits
  const lines = file.map((line) => line.replaceAll(/2026-03-01T00:00:00(?:\.0+)?(?=\+00:00|Z)/g, '2026-03-01T00:00:00.0000007'))
  assert.ok(lines.join().includes('.0000007'))

  const { graph } = await opened()
  let isCut = true
  const into = engineOver({ ...graph, supersede: async (...call) => { if (isCut) throw new Error('the store went away before the successor was named'); return graph.supersede(...call) } })
  const key = unused()
  await assert.rejects(into.import(key, 's', lines), /went away/)
  isCut = false
  await into.import(key, 's', lines)
  const held = new Map((await graph.seed('project/graph', key, 's', undefined, 10)).map((node) => [node.content, node]))
  assert.ok(held.get('lives in Berlin'))
  assert.equal(held.get('lives in Paris')!.supersededBy, held.get('lives in Berlin')!.id)
})

// ——— all or nothing, and in one order ———

/** The server refuses a NUL in text, so a link of this kind fails after the statements before it have run. */
const refusedKind = 'refused\0kind'

test('a batch of links that fails in the middle writes none of them', async () => {
  const { graph } = await opened()
  const key = unused()
  const [a, b] = [await graph.upsert(write(key, key, 'alpha')), await graph.upsert(write(key, key, 'beta'))]
  await assert.rejects(graph.linkMany(key, [{ from: a, to: b, kind: 'kept', symmetric: true }, { from: a, to: b, kind: refusedKind }]))
  assert.deepEqual(await graph.neighbours(key, key, { ids: [a], limitPerKind: 10 }), [])
  assert.deepEqual(await graph.neighbours(key, key, { ids: [b], limitPerKind: 10 }), [])
})

test('a write-back whose link fails leaves its touches undone', async () => {
  const { graph } = await opened()
  const key = unused()
  const [a, b] = [await graph.upsert(write(key, key, 'alpha')), await graph.upsert(write(key, key, 'beta'))]
  await assert.rejects(graph.writeBack(key, { touches: [{ id: a, stability: 10.5 }], edges: [{ from: a, to: b, kind: 'kept' }, { from: a, to: b, kind: refusedKind }], reviews: [], reviewLogCap: 0 }))
  const node = (await graph.get(key, a))!
  assert.equal(node.recallCount, 0)
  close(node.stability, 7)
  assert.deepEqual(await graph.neighbours(key, key, { ids: [a], limitPerKind: 10 }), [])
})

test('a batch with an entry or a link twice writes both', async () => {
  const { graph } = await opened()
  const key = unused()
  const [a, b] = [await graph.upsert(write(key, key, 'alpha')), await graph.upsert(write(key, key, 'beta'))]
  await graph.writeBack(key, {
    touches: [{ id: b, stability: 3.5 }, { id: a, stability: 11.5 }, { id: b, stability: 4.5 }, { id: a, stability: 12.5 }],
    edges: [{ from: b, to: a, kind: 'k', weight: 2 }, { from: a, to: b, kind: 'k', weight: 1 }, { from: b, to: a, kind: 'k', weight: 4 }], reviews: [], reviewLogCap: 0,
  })
  const [nodeA, nodeB] = [(await graph.get(key, a))!, (await graph.get(key, b))!]
  assert.deepEqual([nodeA.recallCount, nodeA.stability], [2, 12.5])
  assert.deepEqual([nodeB.recallCount, nodeB.stability], [2, 4.5])
  close((await graph.neighbours(key, key, { ids: [a], limitPerKind: 10 }))[0]!.weight, 1)
  close((await graph.neighbours(key, key, { ids: [b], limitPerKind: 10 }))[0]!.weight, 6)
})

// Two transactions that took the same rows in opposite orders would each wait for the other. That takes two connections to see, and
// this shows what keeps it from happening.
test('entries and links are written in one order, whatever order they are given in', async () => {
  const wrote: unknown[][] = []
  const { graph } = await opened({}, clientOf(db, { around: (query) => (text, values = []) => {
    if (text.startsWith('UPDATE lyntai_memory_node')) wrote.push([values.find((value) => typeof value === 'number' && ids.includes(value))])
    if (text.startsWith('INSERT INTO lyntai_memory_edge')) wrote.push(values.slice(0, 3))
    return query(text, values)
  } }))
  const key = unused()
  const ids: number[] = []
  for (let i = 0; i < 8; i++) ids.push(await graph.upsert(write(key, key, `node ${i}`)))
  const orders: unknown[][][] = []
  for (const order of [ids, ids.toReversed()]) {
    wrote.length = 0
    await graph.writeBack(key, { touches: order.map((id) => ({ id, stability: 1e6 + 0.5 })), edges: order.slice(1).map((to, i) => ({ from: order[i]!, to, kind: 'race', symmetric: true })), reviews: [], reviewLogCap: 0 })
    orders.push([...wrote])
  }
  assert.equal(orders[0]!.length, 8 + 14)
  assert.deepEqual(orders[1], orders[0])
  assert.deepEqual(orders[0]!.slice(0, 8), ids.map((id) => [id]))
})

test('a conditional delete keeps an entry that somebody writes to, without waiting, and deletes it afterwards', async () => {
  const statements: string[] = []
  let isHeld = true
  const { graph } = await opened({}, clientOf(db, { around: (query) => async (text, values) => {
    if (text.includes('NOWAIT')) statements.push(text)
    // what the server answers while another connection has the row
    if (isHeld && text.includes('FROM lyntai_memory_node ') && text.includes('NOWAIT')) return query("DO $$ BEGIN RAISE EXCEPTION 'could not obtain lock on row' USING ERRCODE = 'lock_not_available'; END $$")
    return query(text, values)
  } }))
  const key = unused()
  const id = await graph.upsert(write(key, key, 'held by a write in flight'))
  const judged = (await graph.get(key, id))!
  assert.deepEqual(await graph.deleteIfUnchanged(key, [judged]), [])
  assert.ok(await graph.get(key, id))
  isHeld = false
  statements.length = 0
  assert.deepEqual(await graph.deleteIfUnchanged(key, [judged, judged]), [id])
  assert.deepEqual(statements.map((text) => /FROM (\w+)/.exec(text)![1]), ['position', 'node', 'edge', 'subject', 'receipt', 'node_meta'].map((table) => `lyntai_memory_${table}`))
})

test('a statement that fails is not hidden by a connection that is lost with it, and such a connection is given back as broken', async () => {
  await opened()
  const released: (boolean | undefined)[] = []
  const lost = {
    query: client.query,
    connect: async () => {
      const connection = await client.connect()
      let isLost = false
      return {
        async query(text: string, values?: Parameters<Query>[1]) {
          if (text.includes('INSERT INTO lyntai_memory_position')) isLost = true
          if (isLost) throw new Error(`lost at ${text.slice(0, 8)}`)
          return connection.query(text, values)
        },
        release(broken?: boolean) { released.push(broken); void db.query('ROLLBACK').then(() => connection.release()) },
      }
    },
  }
  await assert.rejects(postgresStores(lost, { schema: 'manual' }).graph.upsert(write('e', unused(), 'never')), /lost at INSERT/)
  assert.deepEqual(released, [true])
})

// ——— texts and curated entries ———

const policies: [name: string, eviction: Eviction][] = [
  ['a cap', { maxEntriesPerScope: 2 }], ['a cap by least use', { maxEntriesPerScope: 2, mode: 'least-used' }], ['a budget of characters', { maxEntriesPerScope: Infinity, maxCharsPerScope: 10 }],
]
for (const [name, eviction] of policies) test(`with ${name} lowered, the text that is written survives`, async () => {
  const now = () => new Date('2026-07-18T12:00:00Z')
  const key = unused()
  const { words } = await opened({ now, eviction: { maxEntriesPerScope: Infinity } })
  for (const i of [1, 2, 3, 4]) await words.remember(key, 's', `fact-${i}`)
  const lowered = (await opened({ now, eviction })).words
  // the lowest ID, at the same time as every other
  await lowered.remember(key, 's', 'fact-1')
  const kept = (await lowered.recall(key, undefined, undefined, 100)).map((entry) => entry.content)
  assert.ok(kept.includes('fact-1'))
  assert.ok(kept.length <= 2, `${kept.length} are left`)
})

test('a recall and a search over a database that does not answer return nothing, and say so', async () => {
  const notices: Notice[] = []
  const gone = async (): Promise<never> => { throw new Error('the time to connect passed') }
  const { words, curated } = postgresStores({ query: gone, connect: gone }, { log: (notice) => notices.push(notice) })
  assert.deepEqual([await words.recall('t', undefined, 'deploy'), await curated.search('deploy')], [[], []])
  assert.deepEqual(notices.map(({ level, error }) => [level, String(error)]), [['warning', 'Error: the time to connect passed'], ['warning', 'Error: the time to connect passed']])
  await assert.rejects(words.remember('t', 's', 'lost'), /time to connect/)
})

test('a recall keeps what it found when only the note of its use fails', async () => {
  const notices: Notice[] = []
  const { words } = await opened({ eviction: { maxEntriesPerScope: 10, mode: 'least-used' }, log: (notice) => notices.push(notice) }, clientOf(db, { around: (query) => async (text, values) => {
    if (text.includes('SET last_accessed_at')) throw new Error('too late')
    return query(text, values)
  } }))
  const key = unused()
  await words.remember(key, 's', 'the deploy pipeline requires approval')
  assert.equal((await words.recall(key, 's', 'deploy')).length, 1)
  assert.equal(notices.length, 1)
})

test('what LIKE takes for a pattern is searched for as it is', async () => {
  const { graph, words, curated } = await opened()
  const key = unused()
  const texts = ['sold at 50% off', 'sold at 50 percent', 'path C:\\temp', 'path C:/temp', 'the_name', 'the name']
  for (const text of texts) {
    await words.remember(key, 's', text)
    await curated.add({ kind: 'k', content: text, taskKey: key })
    await graph.upsert(write(key, key, text))
  }
  for (const [query, expected] of [['50%', texts[0]], ['C:\\temp', texts[2]], ['the_name', texts[4]]] as const) {
    assert.deepEqual((await words.recall(key, undefined, query)).map((e) => e.content), [expected])
    assert.deepEqual((await curated.search(query, { taskKey: key })).map((e) => e.content), [expected])
    assert.deepEqual((await graph.seed(key, key, undefined, query, 10)).map((n) => n.content), [expected])
  }
})

test('texts are searched by the index of three characters', async () => {
  let statement: Parameters<Query> | undefined
  const { words } = await opened({}, clientOf(db, { around: (query) => (text, values) => { if (text.includes('ILIKE')) statement = [text, values]; return query(text, values) } }))
  const key = unused()
  await db.query(`INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) SELECT $1::text, 's', 'filler number ' || md5(i::text), now() FROM generate_series(1, 5000) i`, [key])
  await words.remember('elsewhere', 's', 'a kestrel over the field')
  // new texts wait in a list until then, which would have to be read to its end
  await db.exec('VACUUM ANALYZE lyntai_memory_entry')
  await words.recall(key, undefined, 'kestrel')
  const plan = (await rowsOf<{ 'QUERY PLAN': string }>(`EXPLAIN ${statement![0]}`, statement![1])).map((row) => row['QUERY PLAN']).join('\n')
  assert.match(plan, /ix_lyntai_memory_content_trgm/)
  await db.query('DELETE FROM lyntai_memory_entry WHERE task_key = $1', [key])
})

// ——— what a read costs ———

const unrelated = 5000
const reads: [call: string, growingScope?: string | undefined][] = [
  ['get', 'elsewhere'], ['reinforce', 'elsewhere'], ['seed a scope', 'elsewhere'], ['neighbours', 'elsewhere'], ['typed links', 'elsewhere'], ['preceding in a scope', 's'], ['preceding in a task', 's'], ['preceding in a thread', 'elsewhere'],
  ['preceding in a reopened thread', 'elsewhere'], ['preceding in a thread new to the task', 'elsewhere'], ['nodes by subject', 'elsewhere'],
  // the subjects of the task are what this one reads
  ['known subjects'],
  ['delete', 'elsewhere'], ['conditional delete', 'elsewhere'],
]

// The work is the pages of the statement that touched the most, from the plans that the server reports for the store's own statements.
// Without statistics, or with old ones, it is the server's guess where to begin, so each is measured before and after ANALYZE.
for (const [call, growingScope] of reads) test(`what starts from named entries does not cost more with the rest of the table: ${call}`, async () => {
  const pages: number[] = []
  const { graph } = await opened({}, clientOf(db, { onNotice: (message) => {
    const at = message.indexOf('plan:')
    if (at < 0) return
    const { Plan: plan } = JSON.parse(message.slice(at + 'plan:'.length)) as { Plan: Record<string, number> }
    pages.push(plan['Shared Hit Blocks']! + plan['Shared Read Blocks']!)
  } }))
  const engine = `cost-${unused()}`
  const ids: number[] = []
  for (let i = 0; i < 12; i++) {
    ids.push(await graph.upsert(write(engine, 't', `linked ${i}`, { initialStability: 1, metadata: { thread: 'ours', ...(i === 0 && { topic: 'old' }) } })))
    await graph.recordSubjects(engine, ids[i]!, ['ours'])
  }
  await graph.linkMany(engine, ids.slice(1).map((id, i) => ({ from: id, to: ids[i]!, kind: 'k' })))
  // from above every entry, where a new write stands
  const before = async (more: { scope?: string; metadataKey?: string; metadataValue?: string } = {}) => (await graph.preceding(engine, 't', { beforeId: Number.MAX_SAFE_INTEGER, ...more }))?.id
  const calls: Record<string, (doomed: number, judged: GraphNode) => Promise<unknown>> = {
    get: async () => (await graph.get(engine, ids[6]!))?.id,
    reinforce: async () => { await graph.touch(engine, [{ id: ids[6]!, stability: 1 }]); return 'done' },
    'seed a scope': async () => idsOf(await graph.seed(engine, 't', 's', undefined, 20)),
    neighbours: async () => (await graph.neighbours(engine, 't', { ids: [ids[6]!, ids[9]!], limitPerKind: 10 })).map((n) => n.node.id),
    'typed links': async () => (await graph.linksAmong(engine, 't', ids, ['k'])).map((l) => l.from),
    'preceding in a scope': () => before({ scope: 's' }),
    'preceding in a task': () => before(),
    'preceding in a thread': () => before({ metadataKey: 'thread', metadataValue: 'ours' }),
    // other tasks have entries with the same value, and this one's own is its oldest, or there is none
    'preceding in a reopened thread': () => before({ metadataKey: 'topic', metadataValue: 'old' }),
    'preceding in a thread new to the task': async () => `none${await before({ metadataKey: 'topic', metadataValue: 'new' }) ?? ''}`,
    'nodes by subject': () => graph.nodesBySubject(engine, 't', undefined, 'ours', 5),
    'known subjects': () => graph.knownSubjects(engine, 't', undefined, 10),
    delete: (doomed) => graph.delete(engine, [doomed]),
    'conditional delete': async (_, judged) => (await graph.deleteIfUnchanged(engine, [judged])).length,
  }
  let spent = 0
  const cost = async (): Promise<{ pages: number; result: unknown }> => {
    // each delete takes an entry of its own
    const doomed = ids[call.endsWith('delete') ? spent++ : 0]!
    const judged = (await graph.get(engine, doomed))!
    pages.length = 0
    await db.exec('SET auto_explain.log_min_duration = 0')
    const result = await calls[call]!(doomed, judged)
    await db.exec('SET auto_explain.log_min_duration = -1')
    assert.ok(result !== undefined && result !== 0 && !(Array.isArray(result) && result.length === 0), 'it found nothing, so this would measure nothing')
    assert.ok(pages.length > 0, 'no plan came back, so this would measure nothing')
    return { pages: Math.max(...pages), result }
  }

  await db.exec(`LOAD 'auto_explain'; SET auto_explain.log_analyze = on; SET auto_explain.log_buffers = on; SET auto_explain.log_timing = off;
    SET auto_explain.log_nested_statements = on; SET auto_explain.log_format = json; SET client_min_messages = log`)
  try {
    const small = await cost()
    // the task's own are older than the twelve, as in a task gone quiet, and another task's are newer
    const topic = call === 'preceding in a thread new to the task' ? 'new' : 'old'
    for (const [task, scope, sign] of [...(growingScope === undefined ? [] : [['t', growingScope, -1] as const]), ['other', 'elsewhere', 1] as const]) {
      await db.query(`WITH written AS (
          INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, stability)
          SELECT $1::int * nextval('lyntai_memory_node_id_seq'), $2::text, $3::text, $4::text, 'h', 'unrelated ' || k, 'h' || k, 1,
            CASE WHEN $3::text = 't' THEN '{"thread":"theirs"}' ELSE '{"thread":"theirs","topic":"' || $5::text || '"}' END, now(), 1, 1
          FROM generate_series(1, $6::int) k RETURNING id)
        INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
        SELECT $2::text, id, $3::text, $4::text, 'theirs' || (g * 50 + abs(id) % 50) FROM written, generate_series(1, 3) g`, [sign, engine, task, scope, topic, unrelated])
    }
    // and the task is still written to, so its own newest entry says nothing about where the thread is
    if (call === 'preceding in a reopened thread' || call === 'preceding in a thread new to the task') await graph.upsert(write(engine, 't', 'since', { initialStability: 1 }))
    const unanalyzed = await cost()
    await db.exec('ANALYZE lyntai_memory_node; ANALYZE lyntai_memory_node_meta; ANALYZE lyntai_memory_subject; ANALYZE lyntai_memory_edge')
    const analyzed = await cost()

    assert.deepEqual([unanalyzed.result, analyzed.result], [small.result, small.result])
    // a taller index costs each search a page or two, and a walk through the unrelated entries costs hundreds
    const allowed = small.pages * 3 + 20
    assert.ok(unanalyzed.pages <= allowed && analyzed.pages <= allowed, `${small.pages} pages among 12 entries; among ${unrelated} more, ${unanalyzed.pages} before ANALYZE and ${analyzed.pages} after`)
  } finally {
    await db.exec('SET auto_explain.log_min_duration = -1; RESET client_min_messages')
    await db.query('DELETE FROM lyntai_memory_node WHERE engine = $1', [engine])
    // or the next one's first measurement reads the pages that this one leaves behind, and nothing after it looks like growth
    await db.exec('VACUUM lyntai_memory_node'); await db.exec('VACUUM lyntai_memory_node_meta'); await db.exec('VACUUM lyntai_memory_subject'); await db.exec('VACUUM lyntai_memory_edge')
  }
})

test('a PostgreSQL toggle reads with FOR UPDATE and preserves a previously committed edit', async () => {
  const statements: string[] = []
  const watched = clientOf(db, { around: query => (text, values) => { statements.push(text); return query(text, values) } })
  const { curated } = await opened({}, watched)
  const id = await curated.add({ content: 'old', kind: 'race' })
  await db.query("UPDATE lyntai_curated_memory SET content = 'X', revision = revision + 1 WHERE id = $1", [id])
  statements.length = 0
  await curated.update(id, { enabled: false })
  assert.equal(statements[0], 'BEGIN')
  assert.match(statements[1]!, /FROM lyntai_curated_memory\b[\s\S]*FOR UPDATE/i)
  assert.match(statements[2]!, /^UPDATE lyntai_curated_memory/i)
  assert.equal(statements.at(-1), 'COMMIT')
  const entry = await curated.get(id)
  assert.deepEqual([entry!.content, entry!.enabled], ['X', false])
})

test('PostgreSQL applies the configured recall limit and rejects an invalid expiry', async () => {
  const { words } = await opened({ recallLimit: 1 })
  await assert.rejects(words.remember('limited', 's', 'lost', Infinity))
  for (const text of ['a', 'b']) await words.remember('limited', 's', text)
  assert.equal((await words.recall('limited')).length, 1)
  assert.equal((await words.recall('limited', 's', undefined, 10)).length, 2)
})

test('semantic recall over pgvector uses document and query vectors', { skip: !hasVectors }, async () => {
  const { vectors } = await opened()
  const store = semanticStore({ vectors, embedder: { model: 'test', async embed(texts) { return texts.map(t => t === 'tea' ? [0, 1] : [1, 0]) } } })
  for (const text of ['tea', 'coffee']) await store.remember('semantic', 'drinks', text)
  assert.equal((await store.recall('semantic', 'drinks', 'tea'))[0]!.content, 'tea')
})
