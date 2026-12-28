// A graph in files over a restart, which the shared contract can't see: what was written is there again, whatever a crash or a
// person did to the files in between. A crash is made by putting files back as they were at that moment.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { InvalidDataError } from '../../src/core/errors.ts'
import { graphMemory } from '../../src/core/graph/engine.ts'
import type { OperationKind } from '../../src/core/records.ts'
import type { GraphNodeWrite, GraphStore, OperationKey, ReviewWrite } from '../../src/core/store.ts'
import type { EntryStoreAtOnce } from '../../src/stores/graph-state.ts'
import { journalVersion, lineOf } from '../../src/stores/files/lines.ts'
import { nameOf } from '../../src/stores/files/record.ts'
import { idFile } from '../../src/stores/files/root.ts'
import { block, graphIn, linesIn, read, TestFolder, unblock, whileReadOnly } from './folder.ts'

const day = 86_400_000
const hour = 3_600_000
const broken = 'a person\'s half-finished edit'
const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite =>
  ({ engine: 'e', taskKey: 'task', scope: 's', headline: 'h', content, grade: 'associative', initialStability: 3, advance: 1, provenanceRetrievability: 1, provenanceSalience: 2, ...more })
const review = (nodeId: number, postStability = 4): ReviewWrite => ({ nodeId, batchId: randomUUID(), preAge: 1, preStability: 3, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, reviewGrade: 3, postStability, postDifficulty: 5 })

/** A folder with a clock that stands still until it is moved. */
class Graphs extends TestFolder {
  now = Date.parse('2026-09-23T12:00:00Z')

  get at(): Date { return new Date(this.now) }
  open(floor?: number): EntryStoreAtOnce { return graphIn(this.root, () => this.at, floor) }
  /** A new store, as after a restart. */
  again(floor?: number): EntryStoreAtOnce {
    this.reopen()
    return this.open(floor)
  }

  get journal(): string { return this.only('graph', 'journal.jsonl') }
  journalOf(engine: string): string { return join(this.path, 'graph', nameOf(engine), 'state', 'journal.jsonl') }
  fileHolding(text: string): string {
    const files = this.files('graph').filter((file) => read(file).includes(text))
    assert.equal(files.length, 1)
    return files[0]!
  }

  keyed(key: string, kind: OperationKind, days = 30): OperationKey {
    return { key, taskKey: 'task', kind, fingerprint: 'fp', at: this.at, expiresAt: new Date(this.now + days * day) }
  }
  receipt(store: EntryStoreAtOnce, key: string) { return store.receipt('e', 'task', key, this.at) }
}

/** All that a reader can tell of engine `e`. */
const observe = (store: EntryStoreAtOnce) => ({
  nodes: store.seed('e', 'task', undefined, undefined, 1000).sort((a, b) => a.id - b.id).map((node) => ({ node, around: store.neighbours('e', 'task', { ids: [node.id], limitPerKind: 1000 }) })),
  reviews: store.reviews('e'),
  subjects: store.knownSubjects('e', 'task', undefined, 100).map((subject) => [subject, store.nodesBySubject('e', 'task', undefined, subject, 100)]),
})
const contents = (store: EntryStoreAtOnce, query?: string): string[] => store.seed('e', 'task', undefined, query, 10).map((node) => node.content)
const get = (store: EntryStoreAtOnce, id: number, engine = 'e') => {
  const node = store.get(engine, id)
  assert.ok(node)
  return node
}
const link = (store: EntryStoreAtOnce, from: number, to: number, kind: string | undefined, weight: number, symmetric: boolean): void =>
  store.linkMany('e', [{ from, to, weight, symmetric, ...(kind !== undefined && { kind }) }])
const around = (store: EntryStoreAtOnce, id: number) => store.neighbours('e', 'task', { ids: [id], limitPerKind: 10 })

/** Every kind of record: grades, metadata, signals, a refresh, links of every shape, what a recall writes back, subjects, reviews and a deletion. */
function workload(folder: Graphs, store: EntryStoreAtOnce): void {
  const a = store.upsert(write('the deploy key rotates monthly', { grade: 'authoritative', metadata: { source: 'chat' } }))
  folder.now += hour
  const b = store.upsert(write('the spouse is called 爱丽丝', { scope: 'other', advance: 2.5, signals: { salience: 1.75 } }))
  const c = store.upsert(write('the client is northern logistics', { headline: 'client' }))
  const d = store.upsert(write('a passing thought'))
  folder.now += hour
  store.upsert(write('the client is northern logistics', { headline: 'ignored', headlineStated: false }))
  link(store, a, b, undefined, 1, true)
  link(store, b, c, 'shares-subject', 2, false)
  store.linkMany('e', [{ from: c, to: d }, { from: c, to: d, weight: 0.5 }])
  store.writeBack('e', {
    touches: [{ id: a, stability: 7, provenanceRetrievability: 1, difficulty: 4.5 }, { id: c, stability: 5 }, { id: c, stability: 6 }],
    edges: [{ from: a, to: c, symmetric: true }],
    reviews: [
      { nodeId: a, batchId: randomUUID(), preAge: 1, preStability: 3, preDifficulty: 5, preStrength: 1, preStrengthAge: 0, reviewGrade: 2.5, postStability: 7, postDifficulty: 4.5, provenanceRetrievability: 1, verified: true },
      { nodeId: c, batchId: randomUUID(), preAge: 2, preStability: 5, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: 6, postDifficulty: 5 },
    ],
    reviewLogCap: 100,
  })
  store.recordSubjects('e', a, ['Me', 'vault'])
  store.recordSubjects('e', c, ['me'])
  store.delete('e', [d])
}

const graphTest = (name: string, run: (folder: Graphs) => void): void => void test(name, (t: TestContext) => run(new Graphs(t)))

graphTest('all that a reader can observe survives a restart', (folder) => {
  const before = folder.open()
  workload(folder, before)

  assert.deepEqual(observe(folder.again()), observe(before))
})

graphTest('all of it survives rewrites of the journal too, and the journal stays short', (folder) => {
  const before = folder.open(0)
  workload(folder, before)

  assert.deepEqual(observe(folder.again(0)), observe(before))
  // 21 lines would be the header and all 20 records, of a journal that was never rewritten. It is whenever it doubles, and 11 to 13 records count.
  const { length } = linesIn(folder.journal)
  assert.ok(length >= 12 && length <= 20, String(length))
})

graphTest('valid times and replacements survive, and the file of an entry without them has nothing of them', (folder) => {
  const jan = new Date('2026-01-01T00:00:00Z')
  const mar = new Date('2026-03-01T00:00:00Z')
  const end = new Date(mar.getTime() + 30 * day)
  const before = folder.open()
  const old = before.upsert(write('lives in Paris', { validFrom: jan, validTo: end }))
  const next = before.upsert(write('lives in Berlin', { validFrom: mar }))
  before.upsert(write('owns a bicycle'))
  before.supersede('e', [{ superseded: old, by: next, at: mar }])

  const after = folder.again()

  const { validFrom, validTo, supersededAt, supersededBy } = get(after, old)
  assert.deepEqual({ validFrom, validTo, supersededAt, supersededBy }, { validFrom: jan, validTo: end, supersededAt: mar, supersededBy: next })
  assert.deepEqual(get(after, next).validFrom, mar)
  assert.doesNotMatch(read(folder.fileHolding('owns a bicycle')), /valid|superseded/)
  assert.ok(read(folder.fileHolding('lives in Paris')).includes(`supersededBy: ${next}`))
})

graphTest('IDs go on after a restart, and that of the newest entry is not given out again once it was deleted', (folder) => {
  const store = folder.open(0)
  const one = store.upsert(write('one'))
  store.upsert(write('two'))
  const three = store.upsert(write('three'))
  store.delete('e', [three])
  // enough appends to double the journal, so that it is rewritten without the deleted entry
  for (let i = 0; i < 10; i++) store.touch('e', [{ id: one, stability: i + 1 }])
  assert.ok(!read(folder.journal).includes(`"node":${three},`))

  assert.equal(folder.again().upsert(write('four')), three + 1)
})

graphTest('a recall changes no file of an entry', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta'))
  const look = () => folder.files('graph').map((file) => [file, read(file), statSync(file).mtimeMs])
  const before = look()

  store.writeBack('e', { touches: [{ id: a, stability: 9 }, { id: b, stability: 9 }], edges: [{ from: a, to: b, symmetric: true }], reviews: [review(a, 9)], reviewLogCap: 100 })

  assert.deepEqual(look(), before)
})

graphTest('an entry that somebody edited while no process owned the folder is read on the next start', (folder) => {
  const id = folder.open().upsert(write('the deploy key rotates monthly', { headline: 'deploy key' }))
  const file = folder.only('graph')
  folder.root.close()
  writeFileSync(file, read(file).replace('"deploy key"', '"the vault key"').replace('monthly', 'weekly'))

  const node = get(folder.again(), id)

  assert.deepEqual([node.headline, node.content], ['the vault key', 'the deploy key rotates weekly'])
})

graphTest('an entry whose file can\'t be read keeps what it learned, and is whole again once the file is repaired', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta'))
  link(store, a, b, undefined, 3, true)
  store.touch('e', [{ id: a, stability: 11 }])
  store.recordSubjects('e', a, ['me'])
  const file = folder.fileHolding('alpha')
  const original = read(file)
  folder.root.close()
  writeFileSync(file, broken)

  const damaged = folder.again(0)
  assert.equal(damaged.get('e', a), undefined)
  assert.deepEqual(around(damaged, b), [])
  const { length } = linesIn(folder.journal)
  for (let i = 0; i < 12; i++) damaged.touch('e', [{ id: b, stability: 4 }])
  assert.ok(linesIn(folder.journal).length < length + 12, 'the journal was rewritten while the file was broken')
  assert.equal(read(file), broken)
  folder.root.close()
  writeFileSync(file, original)

  const repaired = folder.again()
  const node = get(repaired, a)
  assert.deepEqual([node.recallCount, node.stability], [1, 11])
  assert.deepEqual(around(repaired, a).map((n) => n.node.id), [b])
  assert.deepEqual(repaired.nodesBySubject('e', 'task', undefined, 'me', 10), [a])
})

graphTest('links that were removed stay removed', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta'))
  link(store, a, b, 'gone', 1, false)
  link(store, a, b, 'kept', 1, false)
  assert.equal(store.removeEdges('e', 'task', undefined, ['gone']), 1)

  assert.deepEqual(around(folder.again(), a).map((n) => n.kind), ['kept'])
})

graphTest('a file without a state in the journal is skipped and left alone, and its ID is taken', (folder) => {
  folder.open().upsert(write('alpha'))
  const byHand = join(dirname(folder.only('graph')), '000050.md')
  folder.root.close()
  writeFileSync(byHand, '---\nlyntai: 1\nid: 50\nengine: "e"\ntask: "task"\nscope: "s"\nheadline: "written by hand"\ngrade: "associative"\ncreated: "2026-09-23T12:00:00.0000000+00:00"\n---\na memory nobody journaled')

  const store = folder.again()

  assert.equal(store.get('e', 50), undefined)
  assert.equal(store.upsert(write('beta')), 51)
  assert.ok(read(byHand).includes('a memory nobody journaled'))
})

graphTest('a torn end of the journal is cut, and the store goes on', (folder) => {
  const id = folder.open().upsert(write('alpha'))
  folder.root.close()
  appendFileSync(folder.journal, '{"node":1,"stabi')

  const store = folder.again()
  get(store, id)
  store.touch('e', [{ id, stability: 8 }])

  assert.equal(get(folder.again(), id).stability, 8)
})

graphTest('a line of the journal that can\'t be read is skipped and never rewritten away', (folder) => {
  const id = folder.open().upsert(write('alpha'))
  folder.root.close()
  appendFileSync(folder.journal, 'a person\'s note\n')

  const store = folder.again(0)
  for (let i = 0; i < 10; i++) store.touch('e', [{ id, stability: 8 }])
  store.touch('e', [{ id, stability: 9 }]) // far past double: a rewrite was due, and refused

  assert.ok(read(folder.journal).includes('a person\'s note'))
  assert.equal(get(folder.again(), id).stability, 9)
})

graphTest('a rewrite that the file system refuses fails no write, and comes once the journal has doubled again', (folder) => {
  const store = folder.open(0)
  const id = store.upsert(write('alpha'))
  const obstacle = `${folder.journal}.tmp` // which a rewrite writes first
  mkdirSync(obstacle)
  const lengths: number[] = []
  const recall = (i: number): void => {
    store.writeBack('e', { touches: [{ id, stability: i }], edges: [], reviews: [review(id, i)], reviewLogCap: 100 })
    lengths.push(linesIn(folder.journal).length)
  }
  const hasShrunk = (): boolean => lengths.at(-1)! < lengths.at(-2)!

  for (let i = 1; i <= 10; i++) recall(i)

  const node = get(store, id)
  assert.deepEqual([node.recallCount, node.stability], [10, 10])
  assert.equal(store.reviews('e').length, 10)
  assert.ok(lengths.every((length, i) => i === 0 || length > lengths[i - 1]!), 'every append landed and none was rewritten away')

  rmdirSync(obstacle)
  recall(11)
  assert.ok(!hasShrunk(), 'a rewrite that was refused waits until the journal has doubled again')
  for (let i = 12; i <= 40 && !hasShrunk(); i++) recall(i)
  assert.ok(hasShrunk(), 'a later one ran once nothing was in its way')

  assert.deepEqual(observe(folder.again()), observe(store))
})

graphTest('a trim of the reviews that the file system refuses fails no write, and the next one makes up for it', (folder) => {
  const store = folder.open()
  const id = store.upsert(write('alpha'))
  const batch = (): void => store.recordReviews('e', Array.from({ length: 5 }, () => review(id)), 10)
  const range = (from: number): number[] => Array.from({ length: 10 }, (_, i) => from + i)
  batch()
  const reviews = folder.only('graph', 'reviews.jsonl')
  mkdirSync(`${reviews}.tmp`)

  batch()
  batch() // past the cap: this one trims, and the rewrite is refused

  assert.deepEqual(store.reviews('e').map((r) => r.id), range(6))
  assert.equal(linesIn(reviews).length, 1 + 15) // the header, and every review is still there
  rmdirSync(`${reviews}.tmp`)
  batch()
  assert.equal(linesIn(reviews).length, 1 + 10)
  assert.deepEqual(folder.again().reviews('e').map((r) => r.id), range(11))
})

graphTest('a file that somebody renamed is written where it is, and stays deleted', (folder) => {
  const id = folder.open().upsert(write('alpha', { headline: 'old' }))
  const renamed = join(dirname(folder.only('graph')), 'alpha-note.md')
  folder.root.close()
  renameSync(folder.only('graph'), renamed)

  const store = folder.again()
  store.upsert(write('alpha', { headline: 'new' }))
  assert.deepEqual(folder.files('graph'), [renamed])
  assert.ok(read(renamed).includes('"new"'))

  store.delete('e', [id])
  assert.deepEqual(folder.files('graph'), [])
  assert.equal(folder.again().get('e', id), undefined)
})

graphTest('a copy that somebody made goes with the entry', (folder) => {
  const id = folder.open().upsert(write('alpha'))
  const file = folder.only('graph')
  folder.root.close()
  copyFileSync(file, join(dirname(file), 'copy-of-alpha.md'))

  folder.again().delete('e', [id])

  assert.deepEqual(folder.files('graph'), [])
  assert.equal(folder.again().get('e', id), undefined)
})

graphTest('the reviews are trimmed to their cap in the file, and the newest stay', (folder) => {
  const store = folder.open()
  const id = store.upsert(write('alpha'))
  for (let batch = 0; batch < 3; batch++) store.recordReviews('e', Array.from({ length: 5 }, () => review(id)), 10)

  assert.deepEqual(folder.again().reviews('e').map((r) => r.id), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15])
})

graphTest('a journal of a newer version is refused rather than misread', (folder) => {
  folder.open().upsert(write('alpha'))
  folder.root.close()
  writeFileSync(folder.journal, read(folder.journal).replace(`"lyntai":${journalVersion}`, `"lyntai":${journalVersion + 1}`))

  assert.throws(() => folder.again().get('e', 1), InvalidDataError)
})

/** The same lines under a header of the version before. */
const older = (journal: string): string => journal.replace(`"lyntai":${journalVersion},`, '"lyntai":1,')

function held(folder: Graphs) {
  const store = folder.open()
  const id = store.upsert(write('lives in Paris'))
  const file = folder.fileHolding('lives in Paris')
  return { store, id, revision: get(store, id).revision!, file, before: read(file) }
}

graphTest('a journal of the version before loads, and a line that it would misread raises its header', (folder) => {
  const { store, id, revision } = held(folder)
  store.upsert(write('beta'))
  const expected = observe(store)
  folder.root.close()
  writeFileSync(folder.journal, older(read(folder.journal)))
  const old = linesIn(folder.journal)
  assert.ok(old[0]!.includes('"lyntai":1,'))

  const reopened = folder.again()
  assert.deepEqual(observe(reopened), expected)
  reopened.touch('e', [{ id, stability: 4 }])
  assert.ok(linesIn(folder.journal)[0]!.includes('"lyntai":1,')) // nothing it would misread yet
  reopened.endKeyed('e', { id, reason: 'moved', at: folder.at, expectedRevision: revision }, folder.keyed('k1', 'end'))

  const raised = linesIn(folder.journal)
  assert.ok(raised[0]!.includes(`"lyntai":${journalVersion},`))
  assert.deepEqual(raised.slice(1, old.length), old.slice(1))
  const again = folder.again()
  assert.equal(get(again, id).endedReason, 'moved')
  assert.equal(folder.receipt(again, 'k1')?.revision, revision + 1)
})

graphTest('a link between two engines survives a restart after only one journal was rewritten', (folder) => {
  const store = folder.open(0)
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta', { engine: 'f' }))
  link(store, a, b, 'cross', 2, true)
  const { length } = linesIn(folder.journalOf('f'))
  for (let i = 0; i < 8; i++) store.touch('e', [{ id: a, stability: 3 }])
  const areLinked = (s: EntryStoreAtOnce): void => {
    const [one, other] = [get(s, a), get(s, b, 'f')]
    assert.deepEqual([one.degree, one.strength, other.degree, other.strength], [1, 2, 1, 2])
  }

  assert.ok(linesIn(folder.journalOf('e')).length < 1 + 3 + 8, 'the journal of e was rewritten')
  assert.equal(linesIn(folder.journalOf('f')).length, length)
  assert.equal(linesIn(folder.journalOf('f')).filter((line) => line.startsWith(`{"edge":[${b},${a},`)).length, 1)
  areLinked(folder.again(0))

  const reopened = folder.again(0)
  for (let i = 0; i < 8; i++) reopened.touch('f', [{ id: b, stability: 3 }])
  areLinked(folder.again())
})

// ——— receipts ———

graphTest('a receipt survives a restart, and answers a repeated call after it', (folder) => {
  const store = folder.open()
  const first = store.upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember'))
  const rome = store.upsert(write('lives in Rome'))
  store.endKeyed('e', { id: rome, reason: 'moved', at: folder.at }, folder.keyed('k2', 'end'))

  const reopened = folder.again()
  const again = reopened.upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember'))
  const ended = reopened.endKeyed('e', { id: rome, reason: 'moved', at: folder.at }, folder.keyed('k2', 'end'))

  assert.deepEqual(again, { ...first, replayed: true })
  assert.deepEqual([ended.value.outcome, ended.replayed], ['already-ended', true])
  assert.equal(get(reopened, first.value).revision, first.receipt!.revision)
})

graphTest('a receipt that expired and one whose entry was deleted don\'t come back', (folder) => {
  const store = folder.open()
  const kept = store.upsertKeyed(write('lives in Paris'), folder.keyed('short', 'remember', 1))
  const removed = store.upsertKeyed(write('lives in Rome'), folder.keyed('removed', 'remember'))
  store.delete('e', [removed.value])

  folder.now += 2 * day
  const reopened = folder.again()

  assert.equal(folder.receipt(reopened, 'short'), undefined)
  assert.equal(reopened.receipt('e', 'task', 'removed', new Date(folder.now - 2 * day)), undefined)
  get(reopened, kept.value)
})

graphTest('a receipt that is live by the clock of the caller is kept, whatever that of the store says', (folder) => {
  const first = folder.open().upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember'))
  const caller = new Date(folder.now + day)
  folder.now += 60 * day // past the thirty days of the receipt

  assert.equal(folder.again().receipt('e', 'task', 'k1', caller)?.nodeId, first.value)
})

// ——— a supersession: one line with the successor, every end and the receipt, and then the files of those it ends ———

function supersede(folder: Graphs) {
  const store = folder.open()
  const paris = store.upsert(write('lives in Paris', { validFrom: new Date(folder.now - 30 * day) }))
  const file = folder.fileHolding('lives in Paris')
  const before = read(file)
  const result = store.supersedeWith(write('lives in Rome', { validFrom: folder.at }), [{ id: paris, expectedRevision: get(store, paris).revision! }], 'moved', folder.at, folder.keyed('sup-1', 'supersede'))
  assert.ok(result.applied)
  return { paris, result, file, before }
}

/** Tear the last line, as a crash does. */
function tear(journal: string, chars: number): void {
  const lines = linesIn(journal)
  assert.ok(lines.at(-1)!.startsWith('{"commit"'))
  writeFileSync(journal, `${lines.slice(0, -1).join('\n')}\n${lines.at(-1)!.slice(0, chars)}`)
}

graphTest('a supersession torn from the journal leaves neither the successor nor an end', (folder) => {
  const { paris, file, before } = supersede(folder)
  writeFileSync(file, before) // the crash hadn't reached it
  tear(folder.journal, 60)

  const reopened = folder.again()

  const node = get(reopened, paris)
  assert.deepEqual([node.endedReason, node.supersededBy], [undefined, undefined])
  assert.deepEqual(contents(reopened), ['lives in Paris'])
  assert.equal(folder.receipt(reopened, 'sup-1'), undefined)
  assert.ok(existsSync(`${folder.journal}.torn`))
})

graphTest('a supersession that is in the journal finishes the file of the predecessor on the next start', (folder) => {
  const { paris, result, file, before } = supersede(folder)
  writeFileSync(file, before) // the crash fell between the line and the file

  const reopened = folder.again()

  const node = get(reopened, paris)
  assert.deepEqual([node.endedReason, node.supersededBy, node.revision], ['moved', result.successorId, result.predecessors[0]!.revision])
  assert.ok(read(file).includes('endedReason'))
  assert.ok(folder.receipt(reopened, 'sup-1'))
  assert.deepEqual(contents(reopened, 'Rome'), ['lives in Rome'])
})

graphTest('a file of a predecessor that can\'t be written doesn\'t undo a supersession', (folder) => {
  const store = folder.open()
  const paris = store.upsert(write('lives in Paris', { validFrom: new Date(folder.now - 30 * day) }))
  const file = folder.fileHolding('lives in Paris')
  const text = block(file)

  const result = store.supersedeWith(write('lives in Rome', { validFrom: folder.at }), [{ id: paris, expectedRevision: get(store, paris).revision! }], 'moved', folder.at, undefined)

  assert.ok(result.applied)
  assert.equal(get(store, paris).endedReason, 'moved')
  unblock(file, text)
  assert.equal(get(folder.again(), paris).endedReason, 'moved') // the journal still has it
})

graphTest('a supersession torn from the journal keeps the refresh of its successor, and a repeated call applies', (folder) => {
  const store = folder.open()
  const paris = store.upsert(write('lives in Paris', { validFrom: new Date(folder.now - 30 * day) }))
  const rome = store.upsert(write('lives in Rome', { validFrom: folder.at }))
  const refreshed = write('lives in Rome', { validFrom: folder.at, headline: 'Rome now', headlineStated: true })
  const file = folder.fileHolding('lives in Paris')
  const before = read(file)
  const call = (s: EntryStoreAtOnce) => s.supersedeWith(refreshed, [{ id: paris, expectedRevision: get(s, paris).revision! }], 'moved', folder.at, folder.keyed('sup-1', 'supersede'))
  assert.equal(call(store).successorId, rome)
  tear(folder.journal, 60)
  writeFileSync(file, before)

  const reopened = folder.again()

  assert.equal(get(reopened, paris).endedReason, undefined)
  assert.equal(folder.receipt(reopened, 'sup-1'), undefined)
  assert.equal(get(reopened, rome).headline, 'Rome now')
  const again = call(reopened)
  assert.deepEqual([again.applied, again.replayed], [true, false])
  assert.equal(get(reopened, paris).endedReason, 'moved')
})

// ——— calls with a key that fail halfway ———

graphTest('a refresh with a key whose file can\'t be written leaves no receipt, and a repeated call applies', (folder) => {
  const store = folder.open()
  const id = store.upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember')).value
  const file = folder.fileHolding('lives in Paris')
  const reworded = write('lives in Paris', { headline: 'reworded', headlineStated: true })
  const text = block(file)

  assert.throws(() => store.upsertKeyed(reworded, folder.keyed('k2', 'remember')))

  unblock(file, text)
  const reopened = folder.again()
  assert.equal(folder.receipt(reopened, 'k2'), undefined)
  const again = reopened.upsertKeyed(reworded, folder.keyed('k2', 'remember'))
  assert.equal(again.replayed, false)
  assert.deepEqual([get(reopened, id).headline, again.receipt!.outcome], ['reworded', 'refreshed'])
})

graphTest('a write with a key whose line a crash tore is set aside, and its key is a new call', (folder) => {
  const first = folder.open().upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember'))
  tear(folder.journal, 40)

  const reopened = folder.again()

  assert.equal(folder.receipt(reopened, 'k1'), undefined)
  assert.equal(reopened.get('e', first.value), undefined)
  assert.ok(existsSync(`${folder.journal}.torn`))
  const again = reopened.upsertKeyed(write('lives in Paris'), folder.keyed('k1', 'remember'))
  assert.equal(again.replayed, false)
  assert.equal(get(reopened, again.value).content, 'lives in Paris')
})

type Effect = 'end' | 'confirm'
/** End or confirm an entry with a key. */
const affect = (store: EntryStoreAtOnce, folder: Graphs, kind: Effect, id: number, expectedRevision: number) => {
  const { value, replayed } = kind === 'end' ? store.endKeyed('e', { id, reason: 'moved', at: folder.at, expectedRevision }, folder.keyed('k1', kind)) : store.confirmKeyed('e', { id, at: folder.at, expectedRevision }, folder.keyed('k1', kind))
  return { outcome: value.outcome, revision: value.revision, replayed }
}
const applied = { end: 'ended', confirm: 'stamped' } as const
const effectOn = (store: EntryStoreAtOnce, kind: Effect, id: number): string | Date | undefined => (kind === 'end' ? get(store, id).endedReason : get(store, id).confirmedAt)

for (const kind of ['end', 'confirm'] as const) {
  const fieldOf = kind === 'end' ? 'endedReason' : 'confirmedAt'

  graphTest(`a line that can't be written takes back the file of its ${kind}, and nothing has happened`, (folder) => {
    const { store, id, revision, file } = held(folder)

    whileReadOnly(folder.journal, () => assert.throws(() => affect(store, folder, kind, id, revision)))

    assert.equal(effectOn(store, kind, id), undefined)
    assert.equal(folder.receipt(store, 'k1'), undefined)
    assert.ok(!read(file).includes(fieldOf))
    const reopened = folder.again()
    assert.equal(effectOn(reopened, kind, id), undefined)
    assert.equal(folder.receipt(reopened, 'k1'), undefined)
    assert.deepEqual(affect(reopened, folder, kind, id, revision), { outcome: applied[kind], revision: revision + 1, replayed: false })
  })

  graphTest(`a line that landed and reported a failure, and can't be removed, leaves the ${kind} in place, so its receipt never answers for nothing`, (folder) => {
    const { store, id, revision } = held(folder)
    const obstacle = `${folder.journal}.tmp` // which a rewrite writes first
    mkdirSync(obstacle)
    folder.root.afterAppend = (file) => { if (basename(file) === 'journal.jsonl') throw new Error('the flush reported a failure after the bytes landed') }
    try {
      assert.throws(() => affect(store, folder, kind, id, revision), /the flush reported/)
    } finally {
      folder.root.afterAppend = undefined
    }

    const effect = kind === 'end' ? 'moved' : folder.at
    assert.deepEqual([get(store, id).revision, effectOn(store, kind, id)], [revision + 1, effect])
    assert.equal(folder.receipt(store, 'k1'), undefined)
    store.upsert(write('lives in Paris', { headline: 'reworded' }))
    rmdirSync(obstacle)

    const reopened = folder.again()

    assert.deepEqual(effectOn(reopened, kind, id), effect)
    assert.equal(folder.receipt(reopened, 'k1')?.revision, revision + 1)
  })

  graphTest(`a crash between the file and the line of a call leaves the ${kind} without a receipt, and a repeated call does nothing twice`, (folder) => {
    const { store, id, revision } = held(folder)
    const journal = read(folder.journal)
    assert.equal(affect(store, folder, kind, id, revision).outcome, applied[kind])
    writeFileSync(folder.journal, journal)

    const reopened = folder.again()

    assert.equal(folder.receipt(reopened, 'k1'), undefined)
    assert.deepEqual([effectOn(reopened, kind, id), get(reopened, id).revision], [kind === 'end' ? 'moved' : folder.at, revision + 1])
    // it names the revision that the first call read, which the effect moved
    assert.deepEqual(affect(reopened, folder, kind, id, revision), { outcome: 'changed', revision: revision + 1, replayed: false })
    assert.equal(get(reopened, id).revision, revision + 1)
  })

  graphTest(`a file that is behind the line of its ${kind} is brought up to date from the journal`, (folder) => {
    const { store, id, revision, file, before } = held(folder)
    const first = affect(store, folder, kind, id, revision)
    writeFileSync(file, before)

    const reopened = folder.again()

    const node = get(reopened, id)
    assert.deepEqual([node.endedReason, node.validTo, node.confirmedAt, node.revision], [...(kind === 'end' ? ['moved', folder.at, undefined] : [undefined, undefined, folder.at]), first.revision])
    assert.equal(node.supersededAt, undefined)
    assert.ok(read(file).includes(fieldOf))
    assert.ok(affect(reopened, folder, kind, id, revision).replayed)
    assert.deepEqual([effectOn(folder.again(), kind, id), get(reopened, id).revision], [effectOn(reopened, kind, id), first.revision])
  })

  graphTest(`a rewrite of the journal while the file of an entry is behind keeps the line of its ${kind}`, (folder) => {
    const { store, id, revision, file, before } = held(folder)
    // a caller without types can leave out the reason, and then the time it closed is all there is
    if (kind === 'end') store.endKeyed('e', { id, reason: undefined as unknown as string, at: folder.at, expectedRevision: revision }, folder.keyed('k1', kind))
    else affect(store, folder, kind, id, revision)
    writeFileSync(file, before)
    mkdirSync(`${file}.tmp`) // the next start can't bring it up to date
    const reopened = folder.again(0)
    const other = reopened.upsert(write('beta'))
    const hasCommit = (): boolean => linesIn(folder.journal).some((line) => line.startsWith('{"commit"'))
    for (let i = 0; i < 10 && hasCommit(); i++) reopened.touch('e', [{ id: other, stability: 4 + i }])
    assert.ok(!hasCommit(), 'it was rewritten')
    rmdirSync(`${file}.tmp`)

    const node = get(folder.again(), id)

    assert.deepEqual([node.revision, kind === 'end' ? node.validTo : node.confirmedAt], [revision + 1, folder.at])
  })

  // An older version of the .NET library wrote the receipt on a line of its own, before the file of the entry.
  const olderCall = (folder: Graphs) => {
    const { store, id, revision, file, before } = held(folder)
    const journal = read(folder.journal)
    const { revision: reached } = affect(store, folder, kind, id, revision)
    const { commit } = JSON.parse(linesIn(folder.journal).at(-1)!) as { commit: Record<string, unknown>[] }
    writeFileSync(folder.journal, `${older(journal)}${JSON.stringify(commit.find((line) => 'receipt' in line))}\n`)
    return { id, revision, reached, file, before }
  }

  graphTest(`a receipt that an older version wrote answers where the file has the ${kind}`, (folder) => {
    const { id, reached } = olderCall(folder)
    assert.ok(!read(folder.journal).includes('"ended"'))

    const reopened = folder.again()

    assert.equal(folder.receipt(reopened, 'k1')?.revision, reached)
    assert.deepEqual([get(reopened, id).revision, effectOn(reopened, kind, id)], [reached, kind === 'end' ? 'moved' : folder.at])
  })

  graphTest(`a receipt that an older version wrote is dropped where the file lacks the ${kind}, and a repeated call applies`, (folder) => {
    const { id, revision, file, before } = olderCall(folder)
    writeFileSync(file, before)

    const reopened = folder.again()

    assert.equal(folder.receipt(reopened, 'k1'), undefined)
    assert.equal(effectOn(reopened, kind, id), undefined)
    assert.deepEqual(affect(reopened, folder, kind, id, revision), { outcome: applied[kind], revision: revision + 1, replayed: false })
  })

  if (kind === 'end') graphTest('a receipt without its effect doesn\'t answer after a later write reached its revision', (folder) => {
    const { id, reached, file, before } = olderCall(folder)
    writeFileSync(file, before)

    const reopened = folder.again()
    assert.equal(folder.receipt(reopened, 'k1'), undefined)
    reopened.upsert(write('lives in Paris', { headline: 'reworded' }))
    assert.equal(get(reopened, id).revision, reached)

    assert.equal(folder.receipt(folder.again(), 'k1'), undefined)
  })
}

graphTest('an end with a key whose file can\'t be written does nothing, and no line tells of it', (folder) => {
  const { store, id, revision, file } = held(folder)
  const text = block(file)

  assert.throws(() => affect(store, folder, 'end', id, revision))

  assert.equal(get(store, id).endedReason, undefined)
  assert.equal(folder.receipt(store, 'k1'), undefined)
  assert.ok(!read(folder.journal).includes('{"receipt"'))
  unblock(file, text)
  assert.deepEqual(affect(folder.again(), folder, 'end', id, revision), { outcome: 'ended', revision: revision + 1, replayed: false })
})

test('a memory over files alone remembers, and recalls after a restart', async (t) => {
  const folder = new Graphs(t)
  await graphMemory('notes/graph', folder.open()).remember({ taskKey: 'assistant', scope: 'user', content: 'the deploy key rotates monthly' })

  const { items } = await graphMemory('notes/graph', folder.again()).recall({ taskKey: 'assistant', query: 'deploy' })

  assert.deepEqual(items.map((item) => item.content ?? item.headline), ['the deploy key rotates monthly'])
  assert.equal(folder.files('graph').length, 1)
})

// ——— IDs and journals of several engines ———

graphTest('a write that failed never gives its ID to another entry', (folder) => {
  const store = folder.open()
  const note = (engine: string, content: string): GraphNodeWrite => write(content, { engine })
  const first = store.upsert(note('zeta', 'one'))
  mkdirSync(join(folder.path, 'graph', nameOf('zeta'), nameOf('task'), nameOf('s'), idFile(first + 1)))

  assert.throws(() => store.upsert(note('zeta', 'two')), (error) => 'syscall' in (error as Error))

  // a file that couldn't be taken back would have that ID
  const next = store.upsert(note('alpha', 'three'))
  assert.ok(next > first + 1)
  const reopened = folder.again()
  assert.deepEqual(reopened.seed('zeta', 'task', undefined, undefined, 10).map((node) => node.content), ['one'])
  const alpha = get(reopened, next, 'alpha')
  assert.deepEqual([alpha.content, alpha.recallCount], ['three', 0])
})

graphTest('the ID of the last entry is not given out again after it was deleted and the store restarted', (folder) => {
  const store = folder.open()
  const first = store.upsert(write('one'))
  const last = store.upsert(write('two'))
  store.delete('e', [last])

  assert.ok(![first, last].includes(folder.again().upsert(write('three'))))
})

graphTest('an entry reads its state from the journal of its own engine only', (folder) => {
  const store = folder.open()
  const own = store.upsert(write('own', { engine: 'alpha' }))
  store.touch('alpha', [{ id: own, stability: 7 }])
  store.upsert(write('other', { engine: 'zeta' }))
  folder.root.close()
  // what a write elsewhere that failed can leave behind, in a folder that is read after that of the entry
  appendFileSync(folder.journalOf('zeta'), `${lineOf.node(own, { recallCount: 99, stability: 42, position: 0, signals: {}, ordinal: 0, chars: 0, at: 0, provenanceRetrievability: 0, provenanceSalience: 0, difficulty: 5 })}\n`)

  const node = get(folder.again(), own, 'alpha')

  assert.deepEqual([node.recallCount, node.stability], [1, 7])
})

graphTest('an engine that is asked for only after its folder was read keeps what couldn\'t be read there', (folder) => {
  const journal = folder.journalOf('e')
  mkdirSync(dirname(journal), { recursive: true })
  writeFileSync(journal, 'a person\'s note\n')

  const store: GraphStore = folder.open(0)
  for (const content of ['one', 'two', 'three', 'four']) void store.upsert(write(content))

  assert.ok(readFileSync(journal, 'utf8').startsWith('a person\'s note\n'))
})

test('a journal keeps all 63 policy bits across a restart', t => {
  const folder = new Graphs(t), store = folder.open()
  const bits = (1n << 62n) + 1n
  const id = store.upsert(write('a high bit', { provenanceSalience: bits, provenanceRetrievability: bits + 2n }))
  store.recordReviews('e', [{ ...review(id), provenanceRetrievability: bits + 4n }], 20)
  const reopened = folder.again()
  assert.equal(get(reopened, id).provenanceSalience, bits)
  assert.equal(get(reopened, id).provenanceRetrievability, bits + 2n)
  assert.equal(reopened.reviews('e')[0]!.provenanceRetrievability, bits + 4n)
})
