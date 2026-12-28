// What becomes of a SQLite file when it is opened: a new one, one of the .NET library at any of its steps, and one without a record of
// them. `files/net-schema.sql` is what the .NET library makes, `files/net-3.5.3.sql` a file that its version 3.5.3 wrote, and
// `files/first.sql` one by the first version of this package. All that they say is made up.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { GraphNodeWrite } from '../../src/core/store.ts'
import { inTransaction, openDatabase, upgrade } from '../../src/stores/sqlite/database.ts'
import { importDatabase, sqliteStores } from '../../src/stores/sqlite/index.ts'
import type { SqliteStores } from '../../src/stores/sqlite/index.ts'
import { featureOf, migrations } from '../../src/stores/sqlite/migrations.ts'

const scratch = resolve(import.meta.dirname, '../../.tmp')

interface Folder {
  path: string
  open: (path: string, options?: Parameters<typeof sqliteStores>[1]) => SqliteStores
  database: (path: string) => DatabaseSync
}
/** A folder that is deleted after the test, once what was opened in it is closed. */
function folderOf(t: TestContext): Folder {
  mkdirSync(scratch, { recursive: true })
  const path = mkdtempSync(join(scratch, 'opening-'))
  const opened: (() => void)[] = []
  t.after(() => {
    for (const close of opened) close()
    rmSync(path, { recursive: true, force: true })
  })
  return {
    path,
    open: (at, options) => { const stores = sqliteStores(at, options); opened.push(stores.close); return stores },
    database: (at) => { const database = new DatabaseSync(at); opened.push(() => { if (database.isOpen) database.close() }); return database },
  }
}
const text = (name: string): string => readFileSync(join(import.meta.dirname, '../files', `${name}.sql`), 'utf8')
/** A file from one of `files/`. */
function fileOf(folder: string, name: string): string {
  const path = join(folder, `${name}.db`)
  const database = new DatabaseSync(path)
  database.exec(`BEGIN;\n${text(name)}COMMIT; PRAGMA journal_mode = WAL`)
  database.close()
  return path
}
const readOnly = (path: string): string => `${pathToFileURL(path).href}?mode=ro`

const rows = (database: DatabaseSync, sql: string): Record<string, unknown>[] => database.prepare(sql).all().map((row) => ({ ...row }))
const stepsIn = (database: DatabaseSync): unknown[] => rows(database, 'SELECT Version AS version FROM lyntai_version_info ORDER BY version').map((row) => row.version)
const all = migrations.map((step) => step.version)

/** A file as the .NET library left it after the step `last`, with every step of its other features too. */
function fileAt(folder: Folder, last: number): { path: string; database: DatabaseSync } {
  const path = join(folder.path, `at-${last}.db`)
  const database = folder.database(path)
  database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; CREATE TABLE lyntai_version_info (Version INTEGER NOT NULL, AppliedOn DATETIME, Description TEXT)')
  for (const step of migrations.filter(({ version }) => version <= last)) {
    step.up(database)
    database.prepare('INSERT INTO lyntai_version_info (Version, Description) VALUES (?, ?)').run(step.version, step.name)
  }
  return { path, database }
}
/** What `sqliteStores` does with a file that it may change, but for a file with data that is older. */
const bringUpToDate = (database: DatabaseSync): void => inTransaction(database, 'BEGIN IMMEDIATE', () => upgrade(database))

const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite =>
  ({ engine: 'e', taskKey: 't', scope: 's', headline: content, content, grade: 'associative', initialStability: 7, advance: 1, ...more })

// ——— a new file ———

test('a new file has all steps noted, each once, and opening it again changes nothing', (t) => {
  const { path, open, database } = folderOf(t)
  const at = join(path, 'new.db')
  open(at).close()
  const file = database(at)
  assert.deepEqual(stepsIn(file), all)
  const before = rows(file, 'SELECT * FROM lyntai_version_info')
  open(at).close()
  assert.deepEqual(rows(file, 'SELECT * FROM lyntai_version_info'), before)
  assert.match(String(before[0]!.AppliedOn), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/)
})

test('everything in it carries the prefix', (t) => {
  const { path, open, database } = folderOf(t)
  const at = join(path, 'new.db')
  open(at)
  assert.deepEqual(rows(database(at), "SELECT name FROM sqlite_master WHERE name NOT LIKE 'lyntai\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ix\\_lyntai\\_%' ESCAPE '\\' AND name NOT LIKE 'ux\\_lyntai\\_%' ESCAPE '\\'"), [])
})

/** The parts of a file, one to a line, without the comments and the line ends within them. */
const partsIn = (database: DatabaseSync): string[] => rows(database, `SELECT m.sql FROM sqlite_master m LEFT JOIN pragma_table_list l ON l.schema = 'main' AND l.name = m.name
  WHERE m.sql IS NOT NULL AND COALESCE(l.type, '') <> 'shadow' AND m.name <> 'sqlite_sequence' ORDER BY m.name`).map((row) => `${String(row.sql).replace(/--.*$/gm, '').replace(/\s+/g, ' ').trim()};`)
const own = /, note TEXT NULL, seen TEXT NULL, derived INTEGER NULL/

test('a new file is what the .NET library makes, with the few parts of our own beside it', (t) => {
  const { path, open, database } = folderOf(t)
  const at = join(path, 'new.db')
  open(at)
  const parts = partsIn(database(at))
  assert.equal(parts.filter((part) => own.test(part)).length, 1)
  const expected = text('net-schema').split('\n')
  assert.deepEqual(parts.filter((part) => !/lyntai_memory_note |ix_lyntai_memory_node_(?:occurrence|successor|recheck) /.test(part)).map((part) => part.replace(own, '')), expected.filter((line) => line.startsWith('CREATE')))
  assert.deepEqual(migrations.map((step) => `-- ${step.version} ${step.name}`), expected.filter((line) => /^-- \d/.test(line)))
})

test('of several that open a new file at once each succeeds, and each step is taken once', async (t) => {
  const { path, database } = folderOf(t)
  const store = pathToFileURL(resolve(import.meta.dirname, '../../src/stores/sqlite/index.ts')).href
  for (let round = 0; round < 5; round++) {
    const at = join(path, `${round}.db`)
    await Promise.all(Array.from({ length: 4 }, () => new Promise<void>((done, failed) => {
      const worker = new Worker(`import(${JSON.stringify(store)}).then(({ sqliteStores }) => sqliteStores(${JSON.stringify(at)}).close())`, { eval: true })
      worker.once('error', failed).once('exit', (code) => { if (code === 0) done(); else failed(new Error(`it ended with ${code}`)) })
    })))
    assert.deepEqual(stepsIn(database(at)), all)
  }
})

test('the folder of a file is made', (t) => {
  const { path, open } = folderOf(t)
  open(join(path, 'deeper/still/lyntai.db'))
  assert.ok(existsSync(join(path, 'deeper/still/lyntai.db')))
})

test('a file that is no database is refused, and is let go', (t) => {
  const { path } = folderOf(t)
  const at = join(path, 'notes.txt')
  writeFileSync(at, 'x'.repeat(4096))
  assert.throws(() => sqliteStores(at), /not a database/)
  assert.equal(readFileSync(at, 'utf8'), 'x'.repeat(4096))
  // Windows deletes no file that is open
  unlinkSync(at)
})

test('closing lets the file go, whichever store was used and closed', (t) => {
  const { path } = folderOf(t)
  for (const name of ['graph', 'words', 'curated', 'vectors'] as const) {
    const at = join(path, `${name}.db`)
    const stores = sqliteStores(at)
    stores.vectors.upsert('c', '1', Float32Array.of(1, 0), 'text')
    stores[name].close()
    assert.ok(!existsSync(`${at}-wal`), 'the log is written into the file by the last who closes it')
    unlinkSync(at)
  }
})

// ——— the steps ———

test('the counts of older entries are worked out by the time they were written, not by their numbers', (t) => {
  const { database } = fileAt(folderOf(t), 202608081215)
  const insert = database.prepare(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability)
    VALUES (@engine, 't', 's', @content, @content, @content, 1, @at, 0, 0, 7)`)
  const place = database.prepare('INSERT INTO lyntai_memory_position (engine, position) VALUES (?, ?)')
  place.run('e1', 3), place.run('e2', 2), place.run('empty', 2)
  for (const [engine, at, content] of [
    ['e1', '2026-01-03T00:00:00Z', 'aaaaa'], ['e1', '2026-01-01T00:00:00Z', 'bbb'], ['e1', '2026-01-02T00:00:00Z', 'ccccccc'], ['e2', '2026-02-01T00:00:00Z', 'dd'], ['e2', '2026-02-02T00:00:00Z', 'eee'],
    ['empty', '2026-03-01T00:00:00Z', 'x'], ['empty', '2026-03-02T00:00:00Z', 'y'],
  ] as const) insert.run({ engine, at, content })
  database.exec("DELETE FROM lyntai_memory_node WHERE engine = 'empty'")
  bringUpToDate(database)
  assert.deepEqual(rows(database, 'SELECT id, encoding_ordinal AS ordinal, encoding_chars AS chars FROM lyntai_memory_node ORDER BY id').map((row) => Object.values(row)), [[1, 3, 15], [2, 1, 3], [3, 2, 10], [4, 1, 2], [5, 2, 5]])
  assert.deepEqual(rows(database, 'SELECT engine, ordinal, chars FROM lyntai_memory_position ORDER BY engine').map((row) => Object.values(row)), [['e1', 3, 15], ['e2', 2, 5], ['empty', 0, 0]])
})

test('infinite weights, difficulties and stabilities are put right, and finite ones are kept', (t) => {
  const { database } = fileAt(folderOf(t), 202611281851)
  const node = database.prepare(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability, difficulty)
    VALUES ('e', 't', 's', @content, @content, @content, 1, '2026-01-01T00:00:00Z', 3, 0, @stability, @difficulty) RETURNING id`)
  const healed = Number(node.get({ content: 'healed', stability: Infinity, difficulty: -Infinity })!.id)
  const kept = Number(node.get({ content: 'kept', stability: 0.000123, difficulty: 7.25 })!.id)
  const link = database.prepare('INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position) VALUES (?, ?, ?, ?, 2)')
  link.run(healed, kept, '', Infinity), link.run(kept, healed, '', -Infinity), link.run(healed, kept, 'cites', 2.5)
  const review = database.prepare(`INSERT INTO lyntai_memory_review (engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty)
    VALUES ('e', ?, '00000000-0000-0000-0000-000000000001', '2026-01-01T00:00:00Z', 1, ?, ?, 0, 0, 3, ?, ?)`)
  review.run(healed, -Infinity, Infinity, Infinity, -Infinity), review.run(kept, 4.5, 6.5, 9.75, 3.5)
  bringUpToDate(database)

  const { graph } = sqliteStores(database)
  assert.deepEqual([healed, kept].map((id) => [graph.get('e', id)!.stability, graph.get('e', id)!.difficulty]), [[0, 5], [0.000123, 7.25]])
  assert.deepEqual(graph.edges('e', [healed]).map((l) => [l.from, l.kind, l.weight]), [[healed, '', 1], [healed, 'cites', 2.5], [kept, '', 1]])
  assert.deepEqual(graph.reviews('e').map((r) => [r.nodeId, r.preStability, r.preDifficulty, r.postStability, r.postDifficulty]), [[healed, 0, 5, 0, 5], [kept, 4.5, 6.5, 9.75, 3.5]])
})

test('old names of links become those of today', (t) => {
  const { database } = fileAt(folderOf(t), 202612240257)
  database.exec(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, recall_count, stability)
      VALUES ('e', 't', 's', 'a', 'a', 'a', 1, '2026-01-01T00:00:00Z', 1, 0, 1), ('e', 't', 's', 'b', 'b', 'b', 1, '2026-01-01T00:00:00Z', 2, 0, 1);
    INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position)
      VALUES (1, 2, 'similar', 5, 1), (1, 2, 'resembles', 1, 2), (2, 1, 'similar', 3, 1), (1, 2, 'subject', 2, 1), (1, 2, '', 7, 1), (1, 2, 'corrects', 4, 1)`)
  bringUpToDate(database)
  assert.deepEqual(rows(database, 'SELECT from_id, kind, weight FROM lyntai_memory_edge ORDER BY 1, 3').map((row) => Object.values(row)), [[1, 'resembles', 1], [1, 'shares-subject', 2], [1, 'corrects', 4], [1, '', 7], [2, 'resembles', 3]])
})

test('a curated entry from before there were revisions is at the first one, and is updated on it', (t) => {
  const { database } = fileAt(folderOf(t), 202609262244)
  const id = Number(database.prepare("INSERT INTO lyntai_curated_memory (kind, content, enabled, created_at, updated_at) VALUES ('style', 'written before revisions', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z') RETURNING id").get()!.id)
  bringUpToDate(database)
  const { curated } = sqliteStores(database)
  assert.equal(curated.get(id)!.revision, 1)
  assert.equal(curated.update(id, { content: 'edited' }, 1), 'updated')
  assert.equal(curated.get(id)!.revision, 2)
})

test('vectors that had only a text get their bytes, on every page, and a text that is none keeps none', (t) => {
  const folder = folderOf(t)
  const { path: old, database } = fileAt(folder, 202610251239)
  const insert = database.prepare("INSERT INTO lyntai_vector (collection, vec_id, vector, payload) VALUES (?, ?, ?, 'p')")
  const expected = new Map<string, Float32Array>()
  let state = 5
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32
  inTransaction(database, 'BEGIN', () => {
    for (let i = 0; i < 1300; i++) {
      const vector = Float32Array.from({ length: 8 }, () => (random() - 0.5) * 10 ** Math.floor(random() * 12 - 7))
      expected.set(`col${i % 3}/id${i}`, vector)
      insert.run(`col${i % 3}`, `id${i}`, JSON.stringify([...vector]))
    }
    insert.run('col0', 'broken', 'not json')
  })
  database.close()
  const made = join(folder.path, 'made.db')
  importDatabase(old, made)
  const found = rows(folder.database(made), 'SELECT collection, vec_id AS id, vector_blob AS blob FROM lyntai_vector') as { collection: string; id: string; blob: Uint8Array | null }[]
  assert.equal(found.length, 1301)
  for (const { collection, id, blob } of found) {
    if (id === 'broken') assert.equal(blob, null)
    else assert.deepEqual(new Uint8Array(blob!), new Uint8Array(expected.get(`${collection}/${id}`)!.buffer), id)
  }
})

test('metadata from before it was listed can be asked for, but for what is no text of a pair', (t) => {
  const { database } = fileAt(folderOf(t), 202611281825)
  const insert = database.prepare(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, stability, metadata)
    VALUES ('e', 't', 's', @content, @content, @content, 1, '2026-01-01T00:00:00Z', 1, 1, @metadata)`)
  insert.run({ content: 'a', metadata: '{"thread":"x","n":3,"none":null}' }), insert.run({ content: 'b', metadata: '{"thread": ' }), insert.run({ content: 'c', metadata: null })
  bringUpToDate(database)
  assert.deepEqual(rows(database, 'SELECT node_id, key, value FROM lyntai_memory_node_meta ORDER BY key').map((row) => Object.values(row)), [[1, 'n', '3'], [1, 'thread', 'x']])
})

// ——— older files of the .NET library ———

test('an older file with data is refused with a way out, and stays as it was', (t) => {
  const { path } = folderOf(t)
  const at = fileOf(path, 'net-3.5.3')
  const bytes = readFileSync(at)
  assert.throws(() => sqliteStores(at), (error: Error) => /earlier version/.test(error.message) && error.message.includes(`importDatabase('${at}'`))
  assert.ok(readFileSync(at).equals(bytes))
  assert.deepEqual(readdirSync(path), ['net-3.5.3.db'])

  // a crash leaves a log beside the file, and that isn't written into it either
  const holder = new DatabaseSync(at)
  holder.exec("PRAGMA wal_autocheckpoint = 0; UPDATE lyntai_memory_entry SET content = content || ' Twice.'")
  const crashed = join(path, 'crashed.db')
  for (const ending of ['', '-wal']) writeFileSync(crashed + ending, readFileSync(at + ending))
  holder.close()
  const [file, log] = [readFileSync(crashed), readFileSync(`${crashed}-wal`)]
  assert.throws(() => sqliteStores(crashed), /earlier version/)
  assert.ok(readFileSync(crashed).equals(file) && readFileSync(`${crashed}-wal`).equals(log))
})

test('an older file can be read as it is, through a copy that is brought up to date', (t) => {
  const { path, open } = folderOf(t)
  const at = fileOf(path, 'net-3.5.3')
  const bytes = readFileSync(at)
  const { graph, words, curated, vectors } = open(readOnly(at))
  const engine = 'notes/graph'
  assert.deepEqual(graph.seed(engine, 'hall', 'people', 'spare key', 10).map((node) => [node.id, node.metadata?.source]).sort(), [[1, 'chat, 3 March'], [2, 'letter of 9 March']])
  assert.deepEqual(graph.seed(engine, 'hall', 'people', '备用钥匙', 10).map((node) => node.metadata?.source), ['微信，3月6日'])
  const exported = graph.exportTask(engine, 'hall', undefined)
  assert.deepEqual([exported.nodes.length, exported.links.length, [...new Set(exported.links.map((link) => link.kind))].sort(), exported.subjects.get(2)], [5, 25, ['', 'corrects', 'resembles', 'shares-subject'], ['hall', 'spare key']])
  assert.equal(graph.list(engine, 'hall', { metadata: { source: 'contract, page 2' } }).length, 1)
  assert.equal(graph.numbered(), 7, 'the highest number that was given, though its entry is gone')
  assert.equal(words.recall('hall', 'facts', 'piano')[0]!.content, 'The piano was tuned in February.')
  assert.deepEqual(curated.search('tea').map((entry) => [entry.content, entry.revision, entry.metadata?.source]), [['Mei drinks tea.', 1, 'chat, 3 March']])
  assert.equal(vectors.search(vectors.listCollections('notes/graph\u001fhall\u001frules')[0]!, new Float32Array(64).fill(1), 1)[0]!.payload, 'The hall costs 80 a night.')
  assert.throws(() => graph.upsert(write('no')), /readonly database/)
  assert.ok(readFileSync(at).equals(bytes))
})

test('an older file that holds nothing is brought up to date where it is', (t) => {
  const { path, open, database } = folderOf(t)
  const at = fileOf(path, 'net-3.5.3')
  const file = database(at)
  file.exec('PRAGMA foreign_keys = ON')
  for (const { name } of rows(file, "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name LIKE 'lyntai%' AND name <> 'lyntai_version_info'")) file.exec(`DELETE FROM "${name}"`)
  for (let time = 0; time < 2; time++) {
    const { graph, close } = open(at)
    graph.upsert(write('a deploy key', { metadata: { a: '1' } }))
    assert.equal(graph.seed('e', 't', 's', 'deploy', 5).length, 1)
    close()
  }
  // of what it has beside the memory, too: the .NET library would refuse the file otherwise, now that it holds something
  assert.deepEqual(stepsIn(file), [...featureOf.keys()].sort((a, b) => a - b))
  assert.deepEqual(rows(file, "SELECT name FROM pragma_table_info('lyntai_job') WHERE name = 'queued_at'"), [{ name: 'queued_at' }])
  assert.deepEqual(rows(file, 'SELECT who FROM bookings'), [{ who: 'choir' }])
})

test('a file with other features alone gets the memory beside them, though it holds data', (t) => {
  const { path, open, database } = folderOf(t)
  const at = join(path, 'app.db')
  const file = database(at)
  file.exec(`CREATE TABLE lyntai_version_info (Version INTEGER NOT NULL, AppliedOn DATETIME, Description TEXT);
    INSERT INTO lyntai_version_info (Version) VALUES (202607280001);
    CREATE TABLE lyntai_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL); INSERT INTO lyntai_kv VALUES ('a', 'b', '')`)
  open(at).graph.upsert(write('alpha'))
  assert.deepEqual(stepsIn(file), [202607280001, ...all])
})

test('a file of a later .NET version is opened as it is, and what it has more stays', (t) => {
  const { path, open, database } = folderOf(t)
  const at = join(path, 'later.db')
  open(at).close()
  const file = database(at)
  file.exec(`INSERT INTO lyntai_version_info (Version) VALUES (299901010000); ALTER TABLE lyntai_memory_node ADD COLUMN mood TEXT NULL; DROP TRIGGER lyntai_memory_entry_au;
    CREATE TRIGGER lyntai_memory_entry_au AFTER UPDATE OF content ON lyntai_memory_entry BEGIN SELECT 1; END`)
  const before = partsIn(file)
  open(at).graph.upsert(write('alpha'))
  assert.deepEqual(partsIn(file), before)
})

// ——— files without a record of the steps ———

test('a file without a record of its steps gets what it lacks, and tells what it told', (t) => {
  const { path, open, database } = folderOf(t)
  const at = fileOf(path, 'first')
  const answers = ({ graph }: SqliteStores) => [
    graph.exportTask('memory', 'me', undefined), graph.seed('memory', 'me', undefined, 'Mei lives', 5), graph.seed('memory', 'me', undefined, '巴黎', 5), graph.seed('memory', 'me', undefined, '住在巴黎', 5), graph.list('memory', 'me', { metadata: { source: true } }), graph.numbered(),
  ]
  const bytes = readFileSync(at)
  const before = answers(open(readOnly(at)))
  assert.ok(readFileSync(at).equals(bytes))
  const stores = open(at)
  assert.deepEqual(answers(stores), before)

  const { graph } = stores
  const nodes = graph.exportTask('memory', 'me', undefined).nodes
  assert.deepEqual(nodes.map((node) => [node.id, node.grade, node.supersededBy, node.metadata?.source, node.ages.ordinal, node.ages.volume]), [[1, 'associative', 3, 'letter, 5 January', 2, 27], [2, 'authoritative', undefined, undefined, 1, 20], [3, 'associative', undefined, undefined, 0, 0]])
  assert.deepEqual(graph.seed('memory', 'me', undefined, '住在巴黎', 5).map((node) => [node.id, node.matched]), [[2, true]])
  assert.equal(graph.upsert({ ...write('Mei lives in Berlin.'), engine: 'memory', taskKey: 'me', scope: 'home' }), 3, 'the same words are the entry they were')
  const file = database(at)
  assert.deepEqual(stepsIn(file), all)
  assert.equal(rows(file, 'PRAGMA integrity_check')[0]!.integrity_check, 'ok')
  // the .NET library goes by these, so all that it makes has to be there now
  const parts = new Set(partsIn(file))
  const missing = text('net-schema').split('\n').filter((line) => /^CREATE (?:UNIQUE |VIRTUAL )?(?:INDEX|TRIGGER)/.test(line) && !parts.has(line))
  assert.deepEqual(missing, [])
})

// ——— files of the earlier Node package ———

test('a file of the earlier Node package is left alone until somebody brings its data over', (t) => {
  const { path, database } = folderOf(t)
  const at = fileOf(path, 'main')
  const bytes = readFileSync(at)
  for (const way of [at, readOnly(at)]) assert.throws(() => openDatabase(way), /earlier version of this package.*Nothing was changed/)
  assert.ok(readFileSync(at).equals(bytes))

  // what is made of it is one change with the rest
  assert.throws(() => openDatabase(at, { upgradeLegacy: () => { throw new Error('half done') } }), /half done/)
  const file = database(at)
  assert.ok(!rows(file, "SELECT name FROM sqlite_master WHERE name = 'lyntai_version_info'").length)
  const upgradeLegacy = (given: DatabaseSync): void => {
    assert.ok(given.isTransaction)
    assert.ok(rows(given, 'SELECT encoding_ordinal, recall_count, signals FROM lyntai_memory_node').length > 0, 'the columns of today are there')
    given.exec(`DROP TRIGGER IF EXISTS lyntai_memory_node_pairs_ad; DROP TRIGGER IF EXISTS lyntai_memory_beside_ai; DROP TRIGGER IF EXISTS lyntai_memory_beside_ad; DROP TRIGGER IF EXISTS lyntai_memory_beside_au; DROP TRIGGER IF EXISTS lyntai_memory_beside_pairs_ad;
      DROP TABLE IF EXISTS lyntai_memory_node_pairs; DELETE FROM lyntai_memory_node WHERE standing IN ('gone', 'dreaming', 'cue', 'beside-cue'); DROP INDEX IF EXISTS ix_lyntai_memory_node_kind; DROP INDEX IF EXISTS ix_lyntai_memory_node_standing; ALTER TABLE lyntai_memory_node DROP COLUMN entry_kind`)
  }
  const copy = openDatabase(readOnly(at), { upgradeLegacy }).database
  const counted = 'SELECT count(*) AS n FROM lyntai_memory_node'
  const { database: brought } = openDatabase(at, { upgradeLegacy })
  assert.deepEqual(rows(brought, counted), rows(copy, counted))
  assert.equal(rows(brought, 'PRAGMA integrity_check')[0]!.integrity_check, 'ok')
  copy.close(), brought.close()
  sqliteStores(at).close()
})
