// A write of the graph in files that fails at one of its steps: this process and the next start agree that all of it landed or
// nothing. A file can't be written where a folder is, and the journal can't while it is read only.

import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import type { GraphNodeImport, GraphNodeWrite } from '../../src/core/store.ts'
import type { EntryStoreAtOnce } from '../../src/stores/graph-state.ts'
import { idFile } from '../../src/stores/files/root.ts'
import { block, graphIn, read, TestFolder, unblock, whileReadOnly } from './folder.ts'

const now = new Date('2026-09-23T12:00:00Z')
const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite => ({ engine: 'e', taskKey: 'task', scope: 's', headline: 'h', content, grade: 'associative', initialStability: 3, advance: 1, ...more })
const imported = (content: string): GraphNodeImport => ({
  scope: 's', headline: 'h', content, grade: 'associative', createdAt: new Date(0), recallCount: 0, stability: 3, difficulty: 5, signals: {}, provenanceRetrievability: 0, provenanceSalience: 0, subjects: [], age: 0,
  ages: { ordinal: 0, volume: 0, elapsedDays: 0 },
})
const contents = (store: EntryStoreAtOnce): string[] => store.seed('e', 'task', undefined, undefined, 10).map((node) => node.content)

class Graphs extends TestFolder {
  open(): EntryStoreAtOnce { return graphIn(this.root, () => now) }
  again(): EntryStoreAtOnce {
    this.reopen()
    return this.open()
  }

  get journal(): string { return this.only('graph', 'journal.jsonl') }
  fileHolding(text: string): string { return this.files('graph').find((file) => read(file).includes(text))! }
  /** Where the entry with this ID will be written, in the scope of the first. */
  next(id: number): string { return join(dirname(this.files('graph')[0]!), idFile(id)) }
}
const commitTest = (name: string, run: (folder: Graphs) => void): void => void test(name, (t) => run(new Graphs(t)))

commitTest('a new entry whose file can\'t be written ages nothing after a restart', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  block(folder.next(a + 1))

  assert.throws(() => store.upsert(write('beta')))

  assert.equal(store.get('e', a)!.age, 0)
  assert.equal(folder.again().get('e', a)!.age, 0)
})

commitTest('a refresh whose file can\'t be written changes nothing after a restart', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta'))
  const file = folder.fileHolding('alpha')
  const text = block(file)

  assert.throws(() => store.upsert(write('alpha', { headline: 'reworded', headlineStated: true })))

  unblock(file, text)
  const reopened = folder.again()
  assert.equal(reopened.get('e', b)!.age, 0)
  assert.equal(reopened.get('e', a)!.headline, 'h')
})

commitTest('a new entry whose line can\'t be written leaves no file', (folder) => {
  const store = folder.open()
  store.upsert(write('alpha'))

  whileReadOnly(folder.journal, () => assert.throws(() => store.upsert(write('beta'))))

  assert.equal(folder.files('graph').length, 1)
  assert.deepEqual(contents(folder.again()), ['alpha'])
})

commitTest('a refresh whose line can\'t be written puts its file back', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const b = store.upsert(write('beta'))

  whileReadOnly(folder.journal, () => assert.throws(() => store.upsert(write('alpha', { headline: 'reworded', headlineStated: true }))))

  assert.ok(!read(folder.fileHolding('alpha')).includes('reworded'))
  const reopened = folder.again()
  assert.equal(reopened.get('e', a)!.headline, 'h')
  assert.equal(reopened.get('e', b)!.age, 0)
})

commitTest('an import that a file cuts short lands nothing, and trying again lands each entry once', (folder) => {
  const store = folder.open()
  const a = store.upsert(write('alpha'))
  const blocked = folder.next(a + 2)
  block(blocked)
  const nodes = [imported('one'), imported('two'), imported('three')]

  assert.throws(() => store.importNodes('e', 'task', nodes))
  assert.deepEqual(contents(store), ['alpha'])
  assert.equal(folder.files('graph').filter((file) => file !== blocked).length, 1) // the one written before it is taken back
  unblock(blocked)
  store.importNodes('e', 'task', nodes)

  assert.deepEqual(contents(folder.again()).sort(), ['alpha', 'one', 'three', 'two'])
})

commitTest('a supersession whose second file can\'t be written holds alike in this process and after a restart', (folder) => {
  const store = folder.open()
  const p1 = store.upsert(write('lives in Paris'))
  const p2 = store.upsert(write('lives in Lyon'))
  const next = store.upsert(write('lives in Rome'))
  const file = folder.fileHolding('lives in Lyon')
  const text = block(file)

  // either answer is allowed, and both views have to agree
  try { store.supersede('e', [{ superseded: p1, by: next, at: now }, { superseded: p2, by: next, at: now }]) } catch (error) { assert.ok('syscall' in (error as Error)) }

  const taken = (s: EntryStoreAtOnce) => [p1, p2].map((id) => s.get('e', id)!.supersededBy)
  const here = taken(store)
  unblock(file, text)
  assert.deepEqual(taken(folder.again()), here)
})

commitTest('a write that supersedes and whose line can\'t be written leaves no file of a successor', (folder) => {
  const store = folder.open()
  const paris = store.upsert(write('lives in Paris'))
  const { revision } = store.get('e', paris)!

  whileReadOnly(folder.journal, () => assert.throws(() => store.supersedeWith(write('lives in Rome'), [{ id: paris, expectedRevision: revision! }], 'moved', now, undefined)))

  assert.equal(folder.files('graph').length, 1)
  assert.equal(store.get('e', paris)!.endedReason, undefined)
})

// ——— several changes as one ———

/** Changes of every kind in one transaction. */
function changes(store: EntryStoreAtOnce, [a, b, c]: number[]): number {
  const next = store.upsert(write('delta'))
  store.restate('e', a!, { headline: 'reworded' })
  store.supersede('e', [{ superseded: b!, by: next, at: now }])
  store.linkMany('e', [{ from: next, to: a!, note: 'because' }])
  store.delete('e', [c!])
  store.note('e', 'task', 'seen', 'all of it')
  return next
}
const look = (store: EntryStoreAtOnce) => ({ all: store.exportTask('e', 'task', undefined), notes: store.notes('e', 'task', '') })
const three = (store: EntryStoreAtOnce): number[] => ['alpha', 'beta', 'gamma'].map((content) => store.upsert(write(content)))

commitTest('changes made as one are one line, and are all there after a restart', (folder) => {
  const store = folder.open()
  const ids = three(store)
  const before = read(folder.journal)

  const next = store.transaction(() => changes(store, ids))

  assert.equal(read(folder.journal).slice(before.length).split('\n').length, 2)
  assert.deepEqual(store.list('e', 'task', {}).map((node) => node.content), ['alpha', 'beta', 'delta'])
  assert.equal(store.get('e', ids[1]!)!.supersededBy, next)
  assert.deepEqual(look(folder.again()), look(store))
})

commitTest('changes made as one that throw write nothing', (folder) => {
  const store = folder.open()
  const ids = three(store)
  const before = [look(store), folder.files('graph').map(read), read(folder.journal)]

  assert.throws(() => store.transaction(() => { changes(store, ids); throw new Error('no') }), /^Error: no$/)

  assert.deepEqual([look(store), folder.files('graph').map(read), read(folder.journal)], before)
  assert.equal(store.numbered(), 3)
  assert.deepEqual(look(folder.again()), look(store))
})

for (const obstacle of ['a file', 'the journal'] as const) {
  commitTest(`changes made as one that ${obstacle} refuses leave everything as it was`, (folder) => {
    const store = folder.open()
    const ids = three(store)
    const before = [look(store), folder.files('graph').map(read), read(folder.journal)]
    const fail = (): void => assert.throws(() => store.transaction(() => changes(store, ids)), (error) => 'syscall' in (error as Error))

    if (obstacle === 'the journal') whileReadOnly(folder.journal, fail)
    else {
      const blocked = folder.next(4)
      block(blocked)
      fail()
      unblock(blocked)
    }

    assert.deepEqual([look(store), folder.files('graph').map(read), read(folder.journal)], before)
    assert.deepEqual(look(folder.again()), before[0])
  })
}

commitTest('a line that landed and reported a failure is removed again', (folder) => {
  const store = folder.open()
  const ids = three(store)
  const before = look(store)
  folder.root.afterAppend = () => { throw new Error('the flush reported a failure after the bytes landed') }

  assert.throws(() => store.transaction(() => changes(store, ids)), /the flush reported/)

  folder.root.afterAppend = undefined
  assert.deepEqual(look(store), before)
  assert.deepEqual(look(folder.again()), before)
})

commitTest('an end that is made with others stands in the journal while its file can\'t be written', (folder) => {
  const store = folder.open()
  const [a, b] = three(store)
  const file = folder.fileHolding('beta')
  const text = block(file)

  store.transaction(() => {
    store.end('e', { id: b!, reason: 'no longer', at: now })
    store.confirm('e', { id: a!, at: now })
  })

  assert.ok(folder.hasWarned('could not rewrite the file', `entry ${b}`))
  unblock(file, text)
  const { endedReason, validTo, revision } = folder.again().get('e', b!)!
  assert.deepEqual([endedReason, validTo, revision], ['no longer', now, 1])
})

commitTest('a transaction within another is undone alone if it throws, and with the other one if that throws', (folder) => {
  const store = folder.open()
  const [a] = three(store)

  store.transaction(() => {
    store.restate('e', a!, { headline: 'outer' })
    assert.throws(() => store.transaction(() => { store.restate('e', a!, { headline: 'inner' }); store.upsert(write('lost')); throw new Error('no') }), /no/)
    store.transaction(() => { store.upsert(write('kept')) })
  })

  for (const s of [store, folder.again()]) {
    assert.equal(s.get('e', a!)!.headline, 'outer')
    assert.deepEqual(s.list('e', 'task', {}).map((node) => node.content), ['alpha', 'beta', 'gamma', 'kept'])
  }
})

commitTest('an entry that comes and goes within a transaction leaves no file, and reviews made in one are kept', (folder) => {
  const store = folder.open()
  const [a] = three(store)

  store.transaction(() => {
    store.delete('e', [store.upsert(write('briefly'))])
    store.recordReviews('e', [{ nodeId: a!, batchId: '6f9619ff-8b86-4011-b42d-00c04fc964ff', preAge: 1, preStability: 3, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: 4, postDifficulty: 5 }], 10)
  })

  assert.equal(folder.files('graph').length, 3)
  const reopened = folder.again()
  assert.deepEqual(reopened.reviews('e'), store.reviews('e'))
  assert.equal(reopened.reviews('e').length, 1)
  assert.equal(reopened.upsert(write('next')), 5) // the ID it had isn't given out again
})
