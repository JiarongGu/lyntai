// Carrying an older SQLite file into a new one. `files/net-3.5.3.sql` is a file that version 3.5.3 of the .NET library wrote for an
// application with a hall to let. All of it is made up.

import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { Worker } from 'node:worker_threads'
import { ArgumentError, InvalidDataError } from '../../src/core/errors.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import type { Reading } from '../../src/core/records.ts'
import { importDatabase, sqliteStores } from '../../src/stores/sqlite/index.ts'
import type { SqliteStores } from '../../src/stores/sqlite/index.ts'

const scratch = resolve(import.meta.dirname, '../../.tmp')
mkdirSync(scratch, { recursive: true })
const folders = mkdtempSync(join(scratch, 'import-'))
after(() => rmSync(folders, { recursive: true, force: true }))

const withdrawn = 'zebra-quartz-7719'
/** The sample as a file, with a text in its empty pages that was deleted without being overwritten. */
const sample = join(folders, 'sample.db')
{
  const database = new DatabaseSync(sample)
  database.exec(`PRAGMA secure_delete = OFF; BEGIN;\n${readFileSync(join(import.meta.dirname, '../files/net-3.5.3.sql'), 'utf8')}COMMIT; PRAGMA journal_mode = WAL`)
  database.prepare("INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) VALUES ('hall', 'facts', ?, '2026-12-24 20:25:05+00:00')").run(`${withdrawn} `.repeat(400))
  database.exec(`DELETE FROM lyntai_memory_entry WHERE content LIKE '${withdrawn}%'; UPDATE sqlite_sequence SET seq = 1 WHERE name = 'lyntai_memory_entry'`)
  database.close()
}

let count = 0
interface Place { dir: string; old: string; made: string; open: (path?: string) => SqliteStores }
function place(t: TestContext): Place {
  const dir = join(folders, String(++count))
  mkdirSync(dir)
  const old = join(dir, 'old.db')
  const made = join(dir, 'new.db')
  copyFileSync(sample, old)
  return { dir, old, made, open: (path = made) => { const stores = sqliteStores(path); t.after(() => stores.close()); return stores } }
}
/** Run statements in a file, and let it go. */
function within<T>(path: string, work: (database: DatabaseSync) => T, foreignKeys = true): T {
  const database = new DatabaseSync(path, { enableForeignKeyConstraints: foreignKeys })
  try { return work(database) } finally { database.close() }
}
const rows = (database: DatabaseSync, sql: string): unknown[][] => database.prepare(sql).all().map((row) => Object.values(row))

const engine = 'notes/graph'
const ref = (id: number | string) => ({ engine, id: String(id) })

// ——— what comes over ———

test('what was remembered is found with its source, under the reference it always had', async (t) => {
  const { old, made, open } = place(t)
  importDatabase(old, made)
  const notes = graphMemory(engine, open().graph)
  const keys = (await notes.recall({ taskKey: 'hall', query: 'spare key', detail: 'full', lens: 'lookup' })).items
  assert.deepEqual(keys.filter((i) => i.reference.id === '2').map((i) => [i.content, i.metadata?.source]), [['The spare key of the hall is with Tom now, not with Mei.', 'letter of 9 March']])
  assert.ok(keys.some((i) => i.reference.id === '1'))
  const [chinese] = (await notes.recall({ taskKey: 'hall', scope: 'people', query: '备用钥匙', limit: 1, detail: 'full' })).items
  assert.equal(chinese!.metadata?.source, '微信，3月6日')
  assert.equal((await notes.recall({ taskKey: 'hall', scope: 'rules', query: '80 a night' })).items.find((i) => i.reference.id === '3')?.grade, 'authoritative')
  assert.equal((await notes.remember({ taskKey: 'hall', scope: 'people', content: 'The choir rehearses in the hall on Sundays.' })).reference.id, '4', 'said again it is the entry it was')
  assert.ok(Number((await notes.remember({ taskKey: 'hall', scope: 'people', content: 'The door sticks.' })).reference.id) > 7, 'and a new one gets no number that was given before')
})

test('links come under the names of today, and those of the application as it named them', async (t) => {
  const { old, made, open } = place(t)
  importDatabase(old, made)
  assert.deepEqual(within(made, (file) => rows(file, 'SELECT kind, COUNT(*) FROM lyntai_memory_edge GROUP BY kind ORDER BY kind')), [['', 12], ['corrects', 1], ['resembles', 6], ['shares-subject', 6]])
  const beside = await graphMemory(engine, open().graph).expand({ reference: ref(2), taskKey: 'hall', hops: 1, includedKinds: ['corrects'] })
  assert.ok(beside.items.some((i) => i.reference.id === '1' && i.reach?.kind === 'corrects'))
})

test('an old fact can be corrected the way a new one is', async (t) => {
  const { old, made, open } = place(t)
  importDatabase(old, made)
  const notes = graphMemory(engine, open().graph)
  const next = await notes.remember({ taskKey: 'hall', scope: 'people', content: 'The spare key of the hall is with Lin.', supersedes: [ref(2)] })
  const keys = async (validity: Reading) => (await notes.recall({ taskKey: 'hall', scope: 'people', query: 'spare key hall', validity, lens: 'lookup' })).items.map((i) => i.reference.id)
  assert.ok(!(await keys('current')).includes('2'))
  assert.ok((await keys('current')).includes(next.reference.id))
  assert.ok((await keys('history')).includes('2'))
})

test('how well an entry was remembered comes with it', (t) => {
  const { old, made } = place(t)
  importDatabase(old, made)
  const state = 'SELECT id, recall_count, stability, difficulty, encoding_ordinal, encoding_at, created_at FROM lyntai_memory_node ORDER BY id'
  assert.deepEqual(within(made, (file) => rows(file, state)), within(old, (file) => rows(file, state)))
  assert.deepEqual(within(made, (file) => [...rows(file, 'SELECT COUNT(*) FROM lyntai_memory_review'), ...rows(file, "SELECT COUNT(*) FROM lyntai_memory_position WHERE engine = 'notes/graph'")]), [[9], [1]])
})

test('the texts, the rules and the vectors are there too', (t) => {
  const { old, made, open } = place(t)
  importDatabase(old, made)
  const { words, curated, vectors } = open()
  assert.deepEqual(curated.list({ taskKey: 'hall' }).map((c) => [c.content, c.enabled, c.metadata?.source]).sort(), [['Mei drinks tea.', true, 'chat, 3 March'], ['No shoes on the stage.', false, undefined]])
  assert.equal(curated.add({ kind: 'rule', content: 'New.' }), 4, 'the third was deleted, and its number is given to no other')
  assert.deepEqual(words.recall('hall', 'facts', 'piano').map((e) => e.content), ['The piano was tuned in February.'])
  const collection = 'hall\u001ffacts'
  const [light] = vectors.get(collection, within(made, (file) => rows(file, `SELECT vec_id FROM lyntai_vector WHERE payload = 'The stage lights are on the left wall.'`)).map(([id]) => String(id)))
  assert.equal(light!.vector.length, 64)
  assert.equal(vectors.search(collection, light!.vector, 1)[0]!.payload, 'The stage lights are on the left wall.')
  assert.deepEqual(within(made, (file) => rows(file, 'SELECT consumer, calls FROM lyntai_usage')), [['CHAT', 1]], 'what the .NET library counts among the same tables goes with them')
})

test('what stays behind is named with the reason', (t) => {
  const { old, made } = place(t)
  const { imported, left } = importDatabase(old, made)
  assert.deepEqual(left.map((l) => [l.name, l.rows]), [['bookings', 1], ['lyntai_job', 4], ['lyntai_kv', 1], ['lyntai_message', 2], ['lyntai_prompt_version', 2], ['lyntai_response_cache', 1], ['lyntai_run_trace', 1], ['lyntai_score_result', 1], ['lyntai_thread', 1], ['lyntai_trace_step', 1]])
  assert.match(left[0]!.why, /the application's own/)
  assert.match(left[1]!.why, /no part of the memory/)
  assert.match(left[5]!.why, /a cache/)
  assert.deepEqual([imported.lyntai_memory_node, imported.lyntai_memory_edge, imported.lyntai_curated_memory], [5, 25, 2])
  assert.ok(!Object.hasOwn(imported, 'lyntai_response_cache'))
})

test('a file that this version made can be imported as well, with its corrections and what is ours alone', async (t) => {
  const { dir, old, made, open } = place(t)
  importDatabase(old, made)
  const { graph, close } = open()
  await graphMemory(engine, graph).remember({ taskKey: 'hall', scope: 'people', content: 'The spare key of the hall is with Lin.', supersedes: [ref(2)], occurrence: '10 March' })
  graph.linkMany(engine, [{ from: 8, to: 1, kind: 'about', note: 'the same key' }])
  graph.note(engine, 'hall', 'dreaming/1', '{}')
  close()
  const again = join(dir, 'again.db')
  importDatabase(made, again)
  const next = open(again).graph
  assert.equal(next.get(engine, 2)!.supersededBy, 8)
  assert.equal(next.edges(engine, [8], ['about'])[0]!.note, 'the same key')
  assert.deepEqual(next.notes(engine, 'hall', ''), [{ name: 'dreaming/1', value: '{}' }])
  assert.deepEqual(next.list(engine, 'hall', { metadata: { source: 'letter of 9 March' } }).map((node) => node.id), [2], 'and what is noted of an entry can be asked for')
})

test('rows that refer to an entry already gone stay behind and are counted', (t) => {
  const { old, made } = place(t)
  within(old, (file) => file.exec('DELETE FROM lyntai_memory_node WHERE id = 1'), false)
  const { imported, left } = importDatabase(old, made)
  assert.equal(imported.lyntai_memory_node, 4)
  const gone = new Map(left.filter((l) => l.why.includes('gone')).map((l) => [l.name, l.rows]))
  assert.equal(gone.get('lyntai_memory_subject'), 2)
  assert.equal(gone.get('lyntai_memory_edge')! + imported.lyntai_memory_edge!, 25)
})

// ——— the old file ———

test('the old file is not changed nor joined by another, even when it is read-only', (t) => {
  const { dir, old, made } = place(t)
  chmodSync(old, 0o444)
  const [bytes, at] = [readFileSync(old), statSync(old).mtimeMs]
  assert.equal(importDatabase(old, made).notDeleted, undefined)
  assert.ok(readFileSync(old).equals(bytes))
  assert.equal(statSync(old).mtimeMs, at)
  assert.deepEqual(readdirSync(dir), ['new.db', 'old.db'])
  chmodSync(old, 0o644)
})

test('a text that was withdrawn from the old file does not come in its empty pages', (t) => {
  const { old, made } = place(t)
  assert.ok(readFileSync(old).includes(withdrawn))
  importDatabase(old, made)
  assert.ok(!readFileSync(made).includes(withdrawn))
  assert.ok(readFileSync(made).includes('The hall costs 80 a night.'))
})

test('what a crash left in the log beside the file comes too', (t) => {
  const { dir, old, made, open } = place(t)
  const crashed = join(dir, 'crashed.db')
  within(old, (file) => {
    file.exec("PRAGMA wal_autocheckpoint = 0; INSERT INTO lyntai_memory_entry (task_key, scope, content, created_at) VALUES ('hall', 'late', 'kept', '2026-01-01T00:00:00Z')")
    for (const ending of ['', '-wal']) writeFileSync(crashed + ending, readFileSync(old + ending))
  })
  const before = ['', '-wal'].map((ending) => readFileSync(crashed + ending))
  importDatabase(crashed, made)
  assert.ok(['', '-wal'].every((ending, i) => readFileSync(crashed + ending).equals(before[i]!)))
  assert.deepEqual(open().words.recall('hall', 'late').map((e) => e.content), ['kept'])
})

const onWindows = process.platform === 'win32' ? {} : { skip: 'only Windows says that another program has a file open, and keeps it' }

test('a file that somebody still writes to is refused', onWindows, (t) => {
  const { old, made } = place(t)
  within(old, () => assert.throws(() => importDatabase(old, made), /in use/))
  assert.ok(!existsSync(made))
})

for (const ending of ['.old-copy', '.importing']) {
  test(`an old file is only read, whatever it is called (${ending})`, (t) => {
    const { dir, old, made } = place(t)
    renameSync(old, made + ending)
    const bytes = readFileSync(made + ending)
    assert.equal(importDatabase(made + ending, made).imported.lyntai_memory_node, 5)
    assert.deepEqual(readdirSync(dir), ['new.db', `new.db${ending}`])
    assert.ok(readFileSync(made + ending).equals(bytes))
  })
}

test('a file that is no memory, or that a later version made, is refused by name', (t) => {
  const { dir, old, made } = place(t)
  const other = join(dir, 'other.db')
  within(other, (file) => file.exec('CREATE TABLE t (x)'))
  assert.throws(() => importDatabase(other, made), (error: Error) => error instanceof InvalidDataError && error.message.includes('other.db') && /holds no memory/.test(error.message))
  within(old, (file) => file.exec('INSERT INTO lyntai_version_info (Version) VALUES (299901010000)'))
  assert.throws(() => importDatabase(old, made), /later version/)
  assert.ok(!existsSync(made))
})

// ——— the new file ———

test('an import never writes into a file that is there', (t) => {
  const { dir, old, made } = place(t)
  writeFileSync(made, "somebody's")
  assert.throws(() => importDatabase(old, made), /there already/)
  assert.equal(readFileSync(made, 'utf8'), "somebody's")
  assert.throws(() => importDatabase(old, join(dir, '.', 'old.db')), ArgumentError)
  assert.throws(() => importDatabase(join(dir, 'gone.db'), join(dir, 'x.db')), /no file to import/)
  for (const path of [':memory:', '  :memory: ', 'file::memory:?cache=shared', 'file:lyntai?mode=memory&cache=shared']) {
    assert.throws(() => importDatabase(old, path), ArgumentError)
    assert.throws(() => importDatabase(path, join(dir, 'x.db')), ArgumentError)
  }
  assert.deepEqual(readdirSync(dir), ['new.db', 'old.db'])
})

test('an import that fails leaves no file that could be taken for a whole one', (t) => {
  const { dir, old, made } = place(t)
  const broken = join(dir, 'broken.db')
  writeFileSync(broken, 'no database at all'.repeat(100))
  assert.throws(() => importDatabase(broken, made), InvalidDataError)
  unlinkSync(broken)
  assert.deepEqual(readdirSync(dir), ['old.db'])
  importDatabase(old, made)
  assert.deepEqual(readdirSync(dir), ['new.db', 'old.db'])
})

test('whatever else is beside the new file stays, whether the import succeeds or not', (t) => {
  const { dir, old, made } = place(t)
  const theirs = ['', '-wal', '-shm', '-journal'].flatMap((ending) => [`${made}.old-copy${ending}`, `${made}.importing${ending}`])
  mkdirSync(`${made}.importing-0a1b2c3d.4e5`)
  theirs.push(join(`${made}.importing-0a1b2c3d.4e5`, 'old.db'))
  for (const file of theirs) writeFileSync(file, `somebody's ${file}`)
  const before = readdirSync(dir)
  assert.throws(() => importDatabase(theirs[0]!, made), InvalidDataError)
  assert.deepEqual(readdirSync(dir), before)
  importDatabase(old, made)
  assert.deepEqual(readdirSync(dir), [...before, 'new.db'].sort())
  for (const file of theirs) assert.equal(readFileSync(file, 'utf8'), `somebody's ${file}`)
})

/** Run a piece of code in a thread of its own and return what it posts. */
const inThread = (code: string): Promise<string | undefined> => new Promise((done, failed) => {
  const worker = new Worker(code, { eval: true })
  let said: string | undefined
  worker.on('message', (message: string) => { said = message }).once('error', failed).once('exit', () => done(said))
})
const store = pathToFileURL(resolve(import.meta.dirname, '../../src/stores/sqlite/index.ts')).href

test('of imports into one place at once one is whole, and the others are told', async (t) => {
  const { dir, old, made } = place(t)
  const outcomes = await Promise.all(Array.from({ length: 4 }, () => inThread(`import(${JSON.stringify(store)}).then(({ importDatabase }) => {
    const { parentPort } = require('node:worker_threads')
    try { importDatabase(${JSON.stringify(old)}, ${JSON.stringify(made)}); parentPort.postMessage('whole') } catch (error) { parentPort.postMessage(error.message) }
  })`)))
  assert.equal(outcomes.filter((said) => said === 'whole').length, 1, outcomes.join('\n'))
  assert.ok(outcomes.filter((said) => said !== 'whole').every((said) => /there already/.test(said!)), outcomes.join('\n'))
  assert.deepEqual(readdirSync(dir), ['new.db', 'old.db'])
  assert.deepEqual(within(made, (file) => [...rows(file, 'PRAGMA integrity_check'), ...rows(file, 'SELECT COUNT(*) FROM lyntai_memory_node')]), [['ok'], [5]])
})

test('a folder that cannot be deleted is named, and the import counts all the same', onWindows, async (t) => {
  const { dir, old, made } = place(t)
  // SQLite opens a file so that nobody can delete it meanwhile
  const holder = new Worker(`const { DatabaseSync } = require('node:sqlite'), { readdirSync, existsSync } = require('node:fs'), { join } = require('node:path'), { parentPort } = require('node:worker_threads')
    parentPort.postMessage('ready')
    let held
    for (const until = Date.now() + 10_000; !held && Date.now() < until;) {
      const folder = readdirSync(${JSON.stringify(dir)}).find((name) => name.includes('.importing-')), file = folder && join(${JSON.stringify(dir)}, folder, 'old.db')
      if (file && existsSync(file)) try { held = new DatabaseSync(file, { readOnly: true }) } catch {}
    }
    parentPort.once('message', () => { held?.close(); parentPort.postMessage(held ? 'held' : 'nothing') })`, { eval: true })
  const said = () => new Promise((done) => { holder.once('message', done) })
  await said()
  const { imported, notDeleted } = importDatabase(old, made)
  assert.equal(imported.lyntai_memory_node, 5)
  assert.equal(dirname(notDeleted!), dir)
  assert.ok(existsSync(notDeleted!) && existsSync(made))
  const answer = said()
  holder.postMessage('let go')
  assert.equal(await answer, 'held')
  await holder.terminate()
})

for (const ending of ['-wal', '-journal']) {
  test(`a log left by a file that is gone is refused and kept, since it would be read into the new one (${ending})`, (t) => {
    const { dir, old, made } = place(t)
    writeFileSync(made + ending, 'of another file')
    assert.throws(() => importDatabase(old, made), (error: Error) => error.message.includes(`new.db${ending}`))
    assert.deepEqual(readdirSync(dir), [`new.db${ending}`, 'old.db'])
    assert.equal(readFileSync(made + ending, 'utf8'), 'of another file')
  })
}

test("what a reader of a file that is gone left there is in nobody's way", (t) => {
  const { old, made } = place(t)
  writeFileSync(`${made}-wal`, '')
  writeFileSync(`${made}-shm`, new Uint8Array(32_768))
  importDatabase(old, made)
  assert.deepEqual(within(made, (file) => [...rows(file, 'PRAGMA integrity_check'), ...rows(file, 'SELECT COUNT(*) FROM lyntai_memory_node')]), [['ok'], [5]])
})

for (const ending of ['-wal', '-shm', '-journal']) {
  test(`neither file may take the name of one that SQLite keeps beside the other (${ending})`, (t) => {
    const { dir, old, made } = place(t)
    const bytes = readFileSync(old)
    assert.throws(() => importDatabase(old, old + ending), ArgumentError)
    assert.deepEqual(readdirSync(dir), ['old.db'])
    renameSync(old, made + ending)
    assert.throws(() => importDatabase(made + ending, made), ArgumentError)
    assert.deepEqual(readdirSync(dir), [`new.db${ending}`])
    assert.ok(readFileSync(made + ending).equals(bytes))
  })
}
