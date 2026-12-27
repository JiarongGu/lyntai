// Runs what the README shows, one example after another, as somebody would who has installed the package: by the names in `exports`, on files in a folder of the test's own.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SqliteStore } from '../src/index.ts'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { openMemory, type Ask, type Memory } from '../src/index.ts'
import { folder } from './help.ts'

const root = join(import.meta.dirname, '..'), read = (file: string) => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n')
const examples = [...read('README.md').matchAll(/^```js\n(.*?)^```/gms)].map(([, code]) => code!)
/** Where the source is of what is imported by one of the names in `exports`. */
const sources = Object.entries((JSON.parse(read('package.json')) as { exports: Record<string, { default: string }> }).exports).map(([name, { default: built }]) => ({
  name: `lyntai${name.slice(1)}`, url: pathToFileURL(join(root, built.replace('/dist/', '/src/').replace(/\.js$/, '.ts'))).href,
}))

/** Stands in for a language model, whatever the README asks one. */
const ask: Ask = async ({ system, user }) => {
  if (system.startsWith('Which of these is said here?')) return JSON.stringify([{ kind: 'rule', text: 'Water the plants on Mondays.' }])
  if (system.startsWith('Compare earlier')) return JSON.stringify({ reviews: [] })
  if (system.startsWith('Independently audit')) return JSON.stringify({ checks: (JSON.parse(user) as { statements: string[] }[]).map(({ statements }, i) => ({ id: i + 1, support: statements.map(() => [1]), contradicts: false, misattributed: false })) })
  if (system.includes('subjects')) return JSON.stringify({ subjects: ['Mei'] })
  return JSON.stringify({ changes: user.includes('"source":2') ? [{ kind: 'topic', text: 'Mei, in short.', evidence: [{ source: 1 }, { source: 2 }] }, { kind: 'link', text: 'Both are of one evening.', evidence: [{ source: 1 }, { source: 2 }] }] : [] })
}
const embed = async (texts: string[]) => texts.map((text) => [text.length % 5, 1])

test('what the README shows runs, and does what is said beside it', async (t) => {
  const path = folder(t), opened: Memory[] = [], given = { memory: openMemory(join(path, 'given.db')), here: { taskKey: 'home', scope: 'people' }, ask, embed }
  opened.push(given.memory)
  Object.assign(globalThis, { readme: { ...given, open: (file: string, options?: object) => { const memory = openMemory(join(path, file), options); opened.push(memory); return memory } } })
  writeFileSync(join(path, 'lyntai.mjs'), `export * from '${sources[0]!.url}'\nexport const openMemory = globalThis.readme.open\nimport { SqliteStore as Kept } from '${sources[0]!.url}'\nexport class SqliteStore extends Kept { constructor(file, engine) { super(${JSON.stringify(`${path.replaceAll('\\', '/')}/`)} + file, engine) } }\n`)

  /** Runs the example in which this stands, and gives what these names are in it by the end. */
  const seen = new Set<string>()
  async function run(which: string, names = ''): Promise<Record<string, any>> {
    const [code, ...more] = examples.filter((example) => example.includes(which))
    assert.ok(code !== undefined && more.length === 0, `one example has: ${which}`)
    seen.add(code)
    const imported = code.replace(/from '(lyntai[^']*)'/g, (_, name: string) => `from '${name === 'lyntai' ? './lyntai.mjs' : sources.find((s) => s.name === name)?.url ?? assert.fail(`package.json exports no ${name}`)}'`)
    const lacking = Object.keys(given).filter((name) => !new RegExp(`(const |, )${name} = |import \\{[^}]*\\b${name}\\b`).test(code)), file = join(path, `example-${seen.size}.mjs`)
    writeFileSync(file, `const { ${lacking.join(', ')} } = globalThis.readme\n${imported}\nexport const told = { ${names} }\n`)
    return ((await import(pathToFileURL(file).href)) as { told: Record<string, any> }).told
  }

  const first = await run("openMemory('memory.db')", 'items, around, before')
  assert.deepEqual([first.before.headline, first.before.reason], ['Mei lives in Paris.', 'She found work there.'])
  assert.deepEqual([first.items[0].headline, first.around.items.map((i: { headline: string }) => i.headline)], ['Mei lives in Paris.', ['Mei lives in Paris.', 'She asked us to water the plants.']])
  const { asked, talk } = await run('stage fright', 'asked, talk')
  assert.deepEqual([talk.length, (await given.memory.recall({ taskKey: 'home', query: 'stage fright' })).items[0]?.id], [2, asked.id])
  // what it says comes of a walk is what comes of it, line for line
  const { threads, found, whole, memory: diary, bakery } = await run("openMemory('diary.db'", 'threads, found, whole, memory, bakery')
  assert.deepEqual([...threads, ...found, ...whole], examples.find((example) => example.includes('diary.db'))!.match(/^\/\/ (?:[\w ]+: )?\d.*$/gm)?.map((line) => line.slice(3)))
  const [opened4, ...next] = (await diary.expand(bakery.id, { lens: 'wander' })).items
  assert.deepEqual([opened4.content, next.length > 0 && next.every((i: { content?: string; reach?: object }) => i.content === undefined && i.reach)], ['Lin dreams of a bakery.', true], 'opened whole, and what leads on from it as lines')
  await run("openMemory('models.db'")
  const { archive, notes } = await run("openMemory('archive.db'", 'archive, notes')
  const shelf = { taskKey: 'home', scope: 'shelf' }
  await archive.remember({ ...shelf, content: 'D123 says so.' })
  assert.equal((await archive.recall({ taskKey: 'home', query: 'D123' })).items.length, 1)
  await notes.remember({ ...shelf, content: 'A blue jar.', metadata: { place: 'left' } }), await notes.remember({ ...shelf, content: 'A blue cup.', metadata: { place: 'right' } })
  const { id } = await notes.remember({ ...shelf, content: 'An old jar.', metadata: { place: 'left', pinned: 'yes' } })
  assert.deepEqual([(await notes.expand(id)).items.map((i: { headline: string }) => i.headline), (await notes.recall({ taskKey: 'home', query: 'blue cup jar', lens: 'shelf' })).items[0].id], [['An old jar.', 'A blue jar.'], id])
  await run('async function sorted')
  assert.deepEqual((await given.memory.entries({ taskKey: 'home', kind: 'rule' })).map((i) => [i.content, i.by]), [['Water the plants on Mondays.', 'Mei']])

  const berlin = await given.memory.remember({ ...given.here, content: 'Mei lives in Berlin.' }), { text, left, known, status, asked: approved } = await run('tellItems', 'text, left, known, status, asked')
  assert.deepEqual([text.split('\n').includes(`- [${berlin.id}] Mei lives in Berlin.`), left, known.id, status, approved], [true, [], berlin.id, 'ended', ['She moved in with her sister.']])
  assert.equal((await given.memory.recall({ taskKey: 'home', query: 'Mei lives', lens: 'lookup' })).items[0]?.earlier?.[0]?.reason, 'She moved in with her sister.')
  const carried = await run('exportTask', 'entries, there, numbers, from, to'), stores = [carried.from, carried.to] as SqliteStore[]
  assert.deepEqual([carried.entries, carried.there, stores.map((store, i) => store.list({ taskKey: ['home', 'mei'][i]! }).map((n) => n.content))], [3, 0, Array(2).fill(['Mei lives in Paris.', 'She asked us to water the plants.', 'Mei lives in Berlin.'])])
  for (const store of stores) store.close()

  const { dream, entries } = await run('dreams.night', 'dream, entries')
  assert.deepEqual([dream.found.map((f: { what: string }) => f.what), entries.length, (await given.memory.entries({ taskKey: 'home', ids: entries })).length], [['entry'], 1, 0], 'written, and taken back')
  const { play } = await run('tellStories', 'play')
  assert.deepEqual([play.name, play.items.length], ['the play', 2])
  const { due, book } = await run('book.settle', 'due, book')
  assert.deepEqual([due.map((m: { content: string }) => m.content), await book.all({ taskKey: 'home' })], [['Give Lin the book back.'], []])
  assert.deepEqual((await run("openMemory('companion.db'", 'beside')).beside.map((i: { content: string }) => i.content), ['Her voice shook, and I wanted to stay.'])
  const { again, ahe } = await run('sharedWords', 'again, ahe')
  assert.deepEqual([again.text, (await ahe.recall('company')).map((u: { text: string }) => u.text), await ahe.toReconsider()], ['Xiaoman wants to be alone', ['Xiaoman wants company'], []])

  assert.deepEqual(examples.filter((example) => !seen.has(example)), [], 'every example was run')
  for (const memory of opened) try { memory.close() } catch { /* the first example closes its own */ }
})
