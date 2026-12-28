// Texts and rules in files over a restart, what happens to a file that a person touched, and the warnings that name each file that
// was skipped.

import assert from 'node:assert/strict'
import { appendFileSync, copyFileSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import type { Eviction, LogEntry, WordStore } from '../../src/core/stores.ts'
import { evictionOf } from '../../src/core/eviction.ts'
import type { AtOnce } from '../../src/stores/graph-state.ts'
import { curatedIn } from '../../src/stores/files/curated.ts'
import { wordsIn } from '../../src/stores/files/words.ts'
import { EntryLog } from '../../src/stores/memory.ts'
import { graphIn, read, TestFolder } from './folder.ts'

const minute = 60_000
const start = new Date('2026-09-23T12:00:00Z')
const contents = (entries: readonly LogEntry[]): string[] => entries.map((entry) => entry.content)

class Folder extends TestFolder {
  now = start.getTime()
  words(eviction?: Eviction): AtOnce<WordStore> { return wordsIn(this.root, evictionOf(eviction), () => new Date(this.now)) }
  wordsAgain(eviction?: Eviction): AtOnce<WordStore> { this.reopen(); return this.words(eviction) }
  curated() { return curatedIn(this.root) }
  curatedAgain() { this.reopen(); return this.curated() }
}
const folderTest = (name: string, run: (folder: Folder) => void): void => void test(name, (t) => run(new Folder(t)))

folderTest('texts survive a restart with the time they expire, and new IDs go on', (folder) => {
  const before = folder.words()
  before.remember('task', 'scope', 'the deploy key rotates monthly')
  before.remember('task', 'scope', 'a passing thought', 5 * minute)

  folder.now += 10 * minute
  const after = folder.wordsAgain()

  assert.deepEqual(contents(after.recall('task')), ['the deploy key rotates monthly'])
  after.remember('task', 'scope', 'a third fact')
  assert.deepEqual(after.recall('task', undefined, 'third').map((entry) => entry.id), [3])
})

folderTest('rules survive a restart with every field, and new IDs go on', (folder) => {
  const before = folder.curated()
  const id = before.add({ kind: 'style', content: 'use British spelling', taskKey: 'writer', scope: 'lang:en', metadata: { source: 'editor' } })
  before.update(id, { enabled: false })

  const after = folder.curatedAgain()

  const { createdAt: _c, updatedAt: _u, ...entry } = after.get(id)!
  // with the revision, so that a restart can't let an outdated change through
  assert.deepEqual(entry, { id, kind: 'style', content: 'use British spelling', enabled: false, taskKey: 'writer', scope: 'lang:en', metadata: { source: 'editor' }, revision: 2 })
  assert.deepEqual(after.search('British').map((e) => e.id), [id])
  assert.equal(after.add({ kind: 'style', content: 'another' }), id + 1)
})

folderTest('the ID of a rule that was removed is not given out again', (folder) => {
  const before = folder.curated()
  const ids = ['one', 'two', 'three'].map((content) => before.add({ kind: 'style', content }))
  before.remove(ids[2]!)

  assert.equal(folder.curatedAgain().add({ kind: 'style', content: 'four' }), ids[2]! + 1)
  assert.equal(folder.curatedAgain().add({ kind: 'style', content: 'five' }), ids[2]! + 2)
})

folderTest('the ID of a text that was forgotten is not given out again', (folder) => {
  const before = folder.words()
  for (const content of ['one', 'two', 'three']) before.remember('task', 'scope', content)
  before.forget('task', 'scope')

  const after = folder.wordsAgain()
  after.remember('task', 'scope', 'four')

  assert.deepEqual(after.recall('task').map((entry) => entry.id), [4])
})

folderTest('a file of a rule that somebody renamed is written where it is, and stays removed', (folder) => {
  const id = folder.curated().add({ kind: 'style', content: 'use short sentences' })
  const file = folder.only('curated')
  const renamed = join(dirname(file), 'style-note.md')
  folder.root.close()
  renameSync(file, renamed)

  const after = folder.curatedAgain()
  assert.equal(after.update(id, { content: 'use shorter sentences' }), 'updated')
  assert.equal(folder.only('curated'), renamed)

  assert.equal(after.remove(id), true)
  assert.equal(folder.curatedAgain().get(id), undefined)
})

folderTest('a recall that can\'t write when it read a text still returns it', (folder) => {
  const store = folder.words({ mode: 'least-used' })
  store.remember('task', 'scope', 'the deploy key rotates monthly')

  // a file where the folder of the scope was, so that every write in it fails
  const scope = dirname(folder.only('memory'))
  rmSync(scope, { recursive: true })
  writeFileSync(scope, '')

  assert.deepEqual(contents(store.recall('task', undefined, 'deploy')), ['the deploy key rotates monthly'])
})

folderTest('a copy that somebody made of a rule is one rule, and goes with it', (folder) => {
  const id = folder.curated().add({ kind: 'style', content: 'use British spelling' })
  const file = folder.only('curated')
  folder.root.close()
  copyFileSync(file, join(dirname(file), 'zz-copy.md'))

  const after = folder.curatedAgain()
  assert.deepEqual(after.list().map((entry) => entry.id), [id])

  assert.equal(after.remove(id), true)
  assert.equal(folder.curatedAgain().get(id), undefined)
})

folderTest('a copy that somebody made of a text is one text, and is forgotten with it', (folder) => {
  folder.words().remember('task', 'scope', 'the deploy key rotates monthly')
  const file = folder.only('memory')
  folder.root.close()
  copyFileSync(file, join(dirname(file), 'zz-copy.md'))

  const after = folder.wordsAgain()
  assert.equal(after.recall('task').length, 1)

  after.forget('task')
  assert.deepEqual(folder.wordsAgain().recall('task'), [])
})

folderTest('a recall over a file of a newer version finds nothing and warns, and a write fails', (folder) => {
  folder.words().remember('task', 'scope', 'the deploy key rotates monthly')
  const file = folder.only('memory')
  folder.root.close()
  writeFileSync(file, read(file).replace('lyntai: 1', 'lyntai: 2'))

  const after = folder.wordsAgain()
  assert.deepEqual(after.recall('task'), [])
  assert.ok(folder.hasWarned('returns none', ''))
  assert.throws(() => after.remember('task', 'scope', 'another'), /version 2/)
})

// ——— the text that was just written, in a scope that was over its bound already ———

const lowered: Eviction[] = [{ maxEntriesPerScope: 2 }, { maxEntriesPerScope: 2, mode: 'least-used' }, { maxEntriesPerScope: Infinity, maxCharsPerScope: 10 }]
const facts = [1, 2, 3, 4].map((i) => `fact-${i}`)
const check = (kept: string[]): void => {
  assert.ok(kept.includes('fact-1'))
  assert.ok(kept.length <= 2, `the scope was left at ${kept.length}`)
}

for (const eviction of lowered) {
  // the lowest ID, and all have the same time
  folderTest(`a write never pushes out what it stored, in files: ${JSON.stringify(eviction)}`, (folder) => {
    const before = folder.words({ maxEntriesPerScope: Infinity })
    for (const fact of facts) before.remember('k', 's', fact)

    const after = folder.wordsAgain(eviction)
    after.remember('k', 's', 'fact-1')

    check(contents(after.recall('k')))
    assert.equal(folder.files('memory').length, after.recall('k').length)
  })

  test(`a write never pushes out what it stored, in memory: ${JSON.stringify(eviction)}`, () => {
    const log = new EntryLog(evictionOf(eviction))
    facts.forEach((content, i) => log.apply({ id: i + 1, taskKey: 'k', scope: 's', content, createdAt: start, lastAccessedAt: start, length: content.length }))

    const { write, evicted } = log.planRemember('k', 's', 'fact-1', undefined, start)

    assert.equal(write.id, 1)
    check(facts.filter((_, i) => !evicted.includes(i + 1)))
  })
}

// ——— warnings ———

/** Break the only file with this ending while nobody owns the folder. */
function breakFile(folder: Folder, part: string): string {
  const file = folder.only(part)
  folder.root.close()
  writeFileSync(file, 'a person\'s half-finished edit')
  folder.reopen()
  return basename(file)
}
const entry = (content: string) => ({ engine: 'e', taskKey: 'task', scope: 's', headline: 'h', content, grade: 'associative' as const, initialStability: 3, advance: 1 })

folderTest('a text that can\'t be read is named in a warning', (folder) => {
  folder.words().remember('task', 'scope', 'a fact')
  const name = breakFile(folder, 'memory')

  folder.words().recall('task')

  assert.ok(folder.hasWarned('not a readable record', name))
})

folderTest('a rule that can\'t be read is named in a warning', (folder) => {
  folder.curated().add({ kind: 'style', content: 'use short sentences' })
  const name = breakFile(folder, 'curated')

  folder.curated().list()

  assert.ok(folder.hasWarned('not a readable record', name))
})

folderTest('an entry of a graph that can\'t be read is named in a warning', (folder) => {
  graphIn(folder.root).upsert(entry('alpha'))
  const name = breakFile(folder, 'graph')

  graphIn(folder.root).get('e', 1)

  assert.ok(folder.hasWarned('not a readable record', name))
})

folderTest('an entry of a graph without a state is named in a warning', (folder) => {
  graphIn(folder.root).upsert(entry('alpha'))
  const file = folder.only('graph')
  folder.root.close()
  writeFileSync(join(dirname(file), '000050.md'), read(file).replace('id: 1\n', 'id: 50\n'))

  graphIn(folder.reopen()).get('e', 50)

  assert.ok(folder.hasWarned('holds no state', '000050.md'))
})

folderTest('a line that can\'t be read and an end that was put aside are named in warnings', (folder) => {
  graphIn(folder.root).upsert(entry('alpha'))
  folder.root.close()
  appendFileSync(folder.only('graph', 'journal.jsonl'), 'a person\'s note\nand an unterminated one')

  graphIn(folder.reopen()).get('e', 1)

  assert.ok(folder.hasWarned('unreadable line', 'journal.jsonl'))
  assert.ok(folder.hasWarned('aside', 'journal.jsonl.torn'))
})

folderTest('a journal that can\'t be rewritten is named in a warning', (folder) => {
  const store = graphIn(folder.root, undefined, 0)
  const id = store.upsert(entry('alpha'))
  mkdirSync(`${folder.only('graph', 'journal.jsonl')}.tmp`)

  for (let i = 0; i < 6; i++) store.touch('e', [{ id, stability: 3 }])

  assert.ok(folder.hasWarned('could not rewrite', 'journal.jsonl'))
})
