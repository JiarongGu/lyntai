// What a store of this package does beyond what a graph engine asks: reading entries by what is noted of them, putting right what
// was written, and several changes as one. In memory, and in files before and after a restart.

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { ArgumentRangeError } from '../../src/core/errors.ts'
import { contentKey } from '../../src/core/keys.ts'
import type { GraphNodeWrite } from '../../src/core/store.ts'
import type { EntryStoreAtOnce } from '../../src/stores/graph-state.ts'
import { identityOf } from '../../src/stores/identity.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { graphIn, linesIn, read, TestFolder } from './folder.ts'

const now = new Date('2026-09-23T12:00:00Z')
const later = new Date('2026-09-24T12:00:00Z')
const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite => ({ engine: 'e', taskKey: 't', scope: 's', headline: content, content, grade: 'associative', initialStability: 3, advance: 1, ...more })
const contents = (nodes: readonly { content: string }[]): string[] => nodes.map((node) => node.content)
const get = (store: EntryStoreAtOnce, id: number) => store.get('e', id)!

interface Given {
  store: EntryStoreAtOnce
  /** The same store after a restart, or as it is if it has none. */
  again: () => EntryStoreAtOnce
}
function entryTest(name: string, run: (given: Given) => void): void {
  test(`memory: ${name}`, () => {
    const store = memoryGraph({ now: () => now })
    run({ store, again: () => store })
  })
  for (const floor of [4096, 0]) {
    test(`files${floor === 0 ? ' with a journal that is always rewritten' : ''}: ${name}`, (t: TestContext) => {
      const folder = new TestFolder(t)
      run({ store: graphIn(folder.root, () => now, floor), again: () => graphIn(folder.reopen(), () => now, floor) })
      assert.deepEqual(folder.notices, [])
    })
  }
}

// ——— identity ———

test('an entry is known by its words and its occurrence, and one that notes a kind by that too', () => {
  const sha = (text: string): string => contentKey(text)
  assert.equal(identityOf({ content: 'a' }), sha('a'))
  assert.equal(identityOf({ content: 'a', occurrence: 'o', metadata: { kind: 'dream' } }), `${sha('a')}:${sha('o')}`)
  assert.equal(identityOf({ content: 'a', metadata: { 'said.kind': 'dream' } }), `${sha('a')}::${sha('dream')}`)
  assert.equal(identityOf({ content: 'a', occurrence: 'o', metadata: { 'said.kind': 'dream', 'said.derived': '1' } }), `${sha('a')}:${sha('o')}:${sha('dream')}:derived`)
  assert.equal(identityOf({ content: 'a', metadata: { 'said.derived': '1' } }), `${sha('a')}::${sha('')}:derived`)
})

entryTest('the same words of another kind are another entry, and a search for the words finds the one without a kind', ({ store, again }) => {
  const plain = store.upsert(write('rain'))
  const dream = store.upsert(write('rain', { metadata: { 'said.kind': 'dream' } }))
  const derived = store.upsert(write('rain', { metadata: { 'said.kind': 'dream', 'said.derived': '1' } }))
  assert.equal(new Set([plain, dream, derived]).size, 3)

  for (const open of [() => store, again]) {
    const s = open()
    assert.equal(s.find('e', 't', 's', 'rain', undefined)!.id, plain)
    assert.equal(s.upsert(write('rain', { metadata: { 'said.kind': 'dream' } })), dream)
    assert.deepEqual(contents(s.list('e', 't', { content: 'rain' })), ['rain', 'rain', 'rain'])
  }
})

// ——— reading ———

entryTest('entries are listed in the order they were written, by all that is asked', ({ store, again }) => {
  store.upsert(write('one', { metadata: { by: 'ann', at: 'noon' }, recheck: 'look again' }))
  store.upsert(write('two', { scope: 'other', metadata: { by: 'ann' } }))
  store.upsert(write('three', { occurrence: 'm3', metadata: { by: 'bob' } }))
  store.upsert(write('elsewhere', { taskKey: 'u', metadata: { by: 'ann' } }))
  store.upsert(write('one', { headline: 'said again' }))

  const s = again()
  const list = (which: Parameters<EntryStoreAtOnce['list']>[2]): string[] => contents(s.list('e', 't', which))
  assert.deepEqual(list({}), ['one', 'two', 'three'])
  assert.deepEqual(list({ scope: 's' }), ['one', 'three'])
  assert.deepEqual(list({ ids: [3, 1, 4, 99] }), ['one', 'three'])
  assert.deepEqual(list({ content: 'two' }), ['two'])
  assert.deepEqual(list({ occurrence: 'm3' }), ['three'])
  assert.deepEqual(list({ metadata: { by: 'ann' } }), ['one', 'two'])
  assert.deepEqual(list({ metadata: { by: 'ann', at: true } }), ['one'])
  assert.deepEqual(list({ metadata: { toString: true as const } }), [])
  assert.deepEqual(list({ rechecked: true }), ['one'])
  assert.deepEqual(s.list('other engine', 't', {}), [])
})

entryTest('links are read from both ends with what they say', ({ store, again }) => {
  const [a, b, c] = ['a', 'b', 'c'].map((content) => store.upsert(write(content))) as [number, number, number]
  store.linkMany('e', [{ from: b, to: a, kind: 'answers', note: 'why', seen: 'r1', derived: true }, { from: c, to: b, kind: 'follows', connects: false }, { from: a, to: c }])

  const s = again()
  const brief = (ids: number[], kinds?: string[]) => s.edges('e', ids, kinds).map(({ from, to, kind }) => [from, to, kind])
  assert.deepEqual(brief([a]), [[a, c, ''], [b, a, 'answers']])
  assert.deepEqual(brief([a, b, c]), [[a, c, ''], [b, a, 'answers'], [c, b, 'follows']])
  assert.deepEqual(brief([b], ['follows']), [[c, b, 'follows']])
  assert.deepEqual(brief([]), [])
  const [link] = s.edges('e', [b], ['answers'])
  assert.deepEqual(link, { from: b, to: a, kind: 'answers', weight: 1, connects: true, note: 'why', seen: 'r1', derived: true, age: 0, ages: { ordinal: 0, volume: 0, elapsedDays: 0 } })
  assert.equal(s.neighbours('e', 't', { ids: [b], limitPerKind: 5 })[0]!.note, 'why')
  assert.deepEqual(s.exportTask('e', 't', undefined).links.map((l) => l.note), [undefined, 'why', undefined])
})

entryTest('writing a link again keeps what it says unless something else is said, and removing it forgets all', ({ store, again }) => {
  const [a, b] = ['a', 'b'].map((content) => store.upsert(write(content))) as [number, number]
  const said = (s: EntryStoreAtOnce) => s.edges('e', [a]).map(({ note, seen, derived, weight }) => ({ note, seen, derived, weight }))
  store.linkMany('e', [{ from: a, to: b, note: 'first', seen: 'r1', derived: true }])
  store.linkMany('e', [{ from: a, to: b, weight: 2 }])
  assert.deepEqual(said(store), [{ note: 'first', seen: 'r1', derived: true, weight: 3 }])

  const second = again()
  second.linkMany('e', [{ from: a, to: b, note: 'second', derived: false, accumulate: false }])
  const third = again()
  assert.deepEqual(said(third), [{ note: 'second', seen: 'r1', derived: undefined, weight: 3 }])

  third.unlink('e', [{ from: a, to: b, kind: '' }, { from: b, to: a, kind: 'none' }])
  third.linkMany('e', [{ from: a, to: b }])
  assert.deepEqual(said(again()), [{ note: undefined, seen: undefined, derived: undefined, weight: 1 }])
})

entryTest('an imported link keeps what it says', ({ store, again }) => {
  const [a, b] = ['a', 'b'].map((content) => store.upsert(write(content))) as [number, number]
  const link = { from: a, to: b, kind: 'k', weight: 2, age: 0, ages: { ordinal: 0, volume: 0, elapsedDays: 0 }, connects: true, note: 'n', seen: 's', derived: true }

  assert.equal(store.importLinks('e', [link]), 1)

  assert.deepEqual(again().edges('e', [b]), [link])
})

entryTest('entries are found by what took their place, and subjects by their entry', ({ store, again }) => {
  const [a, b, c] = ['a', 'b', 'c'].map((content) => store.upsert(write(content))) as [number, number, number]
  store.supersede('e', [{ superseded: b, by: c, at: now }, { superseded: a, by: c, at: now }])
  store.recordSubjects('e', c, ['Rain', 'spring'])

  const s = again()
  assert.deepEqual(contents(s.replacedBy('e', [c])), ['a', 'b'])
  assert.deepEqual(s.replacedBy('e', [a]), [])
  assert.deepEqual([s.subjectsOf('e', c), s.subjectsOf('e', a)], [['rain', 'spring'], []])
})

// ——— putting right ———

entryTest('restating an entry changes what is given, and moves the revision only if that is something else', ({ store, again }) => {
  const id = store.upsert(write('a', { metadata: { k: 'v' }, signals: { salience: 2 }, provenanceSalience: 1 }))

  store.restate('e', id, { headline: 'a' })
  assert.equal(get(store, id).revision, 0)
  store.restate('e', id, { headline: 'better', grade: 'authoritative', metadata: { k: 'w' } })
  store.restate('e', id, { signals: { salience: 3, difficulty: 8 }, provenanceSalience: 4 })
  store.restate('e', 99, { headline: 'nobody' })

  const s = again()
  const node = get(s, id)
  assert.deepEqual([node.headline, node.grade, node.metadata, node.signals, node.difficulty, node.provenanceSalience, node.revision, node.age], ['better', 'authoritative', { k: 'w' }, { salience: 3, difficulty: 8 }, 8, 4, 1, 0])
  s.restate('e', id, { metadata: null })
  assert.deepEqual([get(again(), id).metadata, get(s, id).revision], [undefined, 2])
})

entryTest('restating the occurrence makes it another entry, and never one that is there already', ({ store, again }) => {
  const plain = store.upsert(write('hello'))
  const first = store.upsert(write('hello', { occurrence: 'm1' }))

  assert.throws(() => store.restate('e', plain, { occurrence: 'm1' }), ArgumentRangeError)
  assert.deepEqual([get(store, plain).occurrence, get(store, plain).revision], [undefined, 0])
  store.restate('e', plain, { occurrence: 'm2' })
  store.restate('e', first, { occurrence: 'm1' })

  const s = again()
  assert.equal(s.find('e', 't', 's', 'hello', undefined), undefined)
  assert.equal(s.find('e', 't', 's', 'hello', 'm2')!.id, plain)
  assert.deepEqual([get(s, plain).revision, get(s, first).revision], [1, 0])
  assert.equal(s.upsert(write('hello', { occurrence: 'm2' })), plain)
})

entryTest('an entry that was ended or replaced can be reopened, and keeps the end its writer had stated', ({ store, again }) => {
  const [ended, stated, replaced, open, next] = ['ended', 'stated', 'replaced', 'open', 'next'].map((content) => store.upsert(write(content, content === 'stated' || content === 'open' ? { validTo: later } : {}))) as [number, number, number, number, number]
  store.end('e', { id: ended, reason: 'wrong', at: now })
  store.supersede('e', [{ superseded: stated, by: next, at: now }])
  store.supersedeWith(write('next'), [{ id: replaced }], 'better', now, undefined)

  const s = again()
  for (const id of [ended, stated, replaced, open, 99]) s.reopen('e', id)

  const t = again()
  const look = (id: number) => { const { endedReason, supersededBy, supersededAt, validTo, revision } = get(t, id); return { endedReason, supersededBy, supersededAt, validTo, revision } }
  const none = { endedReason: undefined, supersededBy: undefined, supersededAt: undefined }
  assert.deepEqual(look(ended), { ...none, validTo: undefined, revision: 2 })
  assert.deepEqual(look(stated), { ...none, validTo: later, revision: 2 })
  assert.deepEqual(look(replaced), { ...none, validTo: undefined, revision: 2 })
  assert.deepEqual(look(open), { ...none, validTo: later, revision: 0 })
  t.touch('e', [{ id: ended, stability: 5 }])
  assert.equal(get(t, ended).recallCount, 1)
})

// ——— numbers and notes ———

entryTest('IDs can be set aside, and none of them is given out', ({ store, again }) => {
  assert.equal(store.numbered(), 0)
  assert.equal(store.numbered(40), 40)
  const second = again()
  assert.equal(second.numbered(), 40)
  assert.equal(second.upsert(write('a')), 41)
  assert.equal(second.numbered(7), 41)
  assert.equal(second.numbered(50), 50)
  assert.equal(again().upsert(write('b')), 51)
})

entryTest('notes are kept for a task by name, and go with the whole of it', ({ store, again }) => {
  store.note('e', 't', 'dream/2', 'two')
  store.note('e', 't', 'dream/1', 'one')
  store.note('e', 't', 'other', '')
  store.note('e', 'u', 'dream/3', 'of another task')
  store.note('e', 't', 'dream/2', 'two again')

  const s = again()
  assert.deepEqual(s.notes('e', 't', 'dream/'), [{ name: 'dream/1', value: 'one' }, { name: 'dream/2', value: 'two again' }])
  assert.deepEqual(s.notes('e', 't', '').map((note) => note.name), ['dream/1', 'dream/2', 'other'])
  s.note('e', 't', 'dream/1', undefined)
  s.note('e', 't', 'nothing', undefined)
  s.forget('e', 't', 's')
  assert.deepEqual(again().notes('e', 't', '').map((note) => note.name), ['dream/2', 'other'])

  const last = again()
  last.forget('e', 't', undefined)
  assert.deepEqual([again().notes('e', 't', ''), last.notes('e', 'u', '')], [[], [{ name: 'dream/3', value: 'of another task' }]])
})

entryTest('several changes are one, or none if one of them throws', ({ store, again }) => {
  const a = store.upsert(write('a'))
  const look = (s: EntryStoreAtOnce) => ({ all: s.exportTask('e', 't', undefined), notes: s.notes('e', 't', ''), highest: s.numbered() })
  const before = look(store)
  const work = (s: EntryStoreAtOnce): number => {
    const b = s.upsert(write('b'))
    s.linkMany('e', [{ from: b, to: a, note: 'after' }])
    s.end('e', { id: a, reason: 'over', at: now })
    s.note('e', 't', 'n', 'v')
    s.numbered(20)
    assert.equal(s.edges('e', [a]).length, 1)
    return b
  }

  assert.throws(() => store.transaction(() => { work(store); throw new Error('no') }), /no/)
  assert.deepEqual(look(store), before)
  const s = again()
  assert.deepEqual(look(s), before)

  assert.equal(s.transaction(() => work(s)), 2)
  const after = look(again())
  assert.deepEqual(after, look(s))
  assert.deepEqual([after.highest, after.notes.length, after.all.nodes[0]!.endedReason, after.all.links[0]!.note], [20, 1, 'over', 'after'])
})

// ——— the files ———

test('a folder in which none of this was used has no line that the .NET library wouldn\'t know', (t) => {
  const folder = new TestFolder(t)
  const store = graphIn(folder.root, () => now)
  const kinds = (): Set<string> => {
    const lines = linesIn(folder.only('graph', 'journal.jsonl')).map((line) => JSON.parse(line) as Record<string, unknown>)
    return new Set(lines.flatMap((line) => (line.commit as Record<string, unknown>[] | undefined) ?? [line]).map((line) => Object.keys(line)[0]!))
  }
  const [a, b] = ['a', 'b'].map((content) => store.upsert(write(content))) as [number, number]
  store.linkMany('e', [{ from: a, to: b, symmetric: true }])
  store.transaction(() => { store.restate('e', a, { headline: 'better' }); store.unlink('e', [{ from: a, to: b, kind: '' }]); store.end('e', { id: b, reason: 'over', at: now }) })
  store.reopen('e', b)
  store.numbered(9)
  assert.deepEqual(kinds(), new Set(['lyntai', 'totals', 'node', 'edge', 'unedge', 'ended']))

  store.linkMany('e', [{ from: a, to: b, note: 'why' }])
  store.note('e', 't', 'n', 'v')
  assert.deepEqual(kinds(), new Set(['lyntai', 'totals', 'node', 'edge', 'unedge', 'ended', 'said', 'note']))
})

test('what a link says is kept while the file of one of its entries can\'t be read', (t) => {
  const folder = new TestFolder(t)
  const store = graphIn(folder.root, () => now)
  const [a, b] = ['alpha', 'beta'].map((content) => store.upsert(write(content))) as [number, number]
  store.linkMany('e', [{ from: a, to: b, note: 'why' }])
  const file = folder.files('graph').find((name) => read(name).endsWith('alpha'))!
  const text = read(file)
  folder.root.close()
  writeFileSync(file, 'half an edit')

  const damaged = graphIn(folder.reopen(), () => now, 0)
  for (let i = 0; i < 20; i++) damaged.touch('e', [{ id: b, stability: 4 }])
  folder.root.close()
  writeFileSync(file, text)

  assert.equal(graphIn(folder.reopen(), () => now).edges('e', [a])[0]!.note, 'why')
})
