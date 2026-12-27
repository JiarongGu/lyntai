// Run each complete example in a fresh directory. Only the example that reads a legacy database needs input.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { openMemory, type MemoryItem } from '../src/index.ts'
import { folder } from './help.ts'

const root = join(import.meta.dirname, '..')
const read = (file: string) => readFileSync(join(root, file), 'utf8').replaceAll('\r\n', '\n')
const docs = ['README.md', ...readdirSync(join(root, 'docs'), { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.md')).map(file => join('docs', file).replaceAll('\\', '/'))]
const pages = new Map(docs.map(file => [file, read(file)]))
const pkg = JSON.parse(read('package.json')) as { exports: Record<string, { default: string }>; files: string[] }

// Resolve public package names to source so npm test doesn't need a build.
const sources = new Map(Object.entries(pkg.exports).map(([name, { default: built }]) => [
  'lyntai' + name.slice(1), pathToFileURL(join(root, built.replace('/dist/', '/src/').replace(/\.js$/, '.ts'))).href,
]))

test('relative documentation links resolve in the checkout and the npm file list', () => {
  assert.ok(pkg.files.includes('docs'))
  for (const [file, page] of pages) {
    for (const [, href] of page.matchAll(/\]\((?!https?:)([^)]+)\)/g)) {
      const [path, anchor] = href!.split('#')
      const to = path ? relative(root, resolve(root, dirname(file), path)).replaceAll('\\', '/') : file
      const target = pages.get(to)
      assert.ok(target, file + ' links to missing page ' + href)
      if (anchor) {
        const headings = [...target.matchAll(/^#+ (.+)$/gm)].map(([, h]) => h!.toLowerCase().replace(/[^\w -]/g, '').replaceAll(' ', '-'))
        assert.ok(headings.includes(anchor), file + ' links to missing heading ' + href)
      }
    }
  }
})

test('README and guide examples run independently and give the documented results', async t => {
  const examples = [...pages].flatMap(([file, page]) => {
    const blocks = [...page.matchAll(/^```js\n(.*?)^```$/gms)]
    assert.equal(blocks.length * 2, page.match(/^```/gm)?.length ?? 0, file + ' needs complete js examples')
    return blocks.map(([, code]) => ({ file, code: code! }))
  })
  const unseen = new Set(examples)
  async function run(marker: string, names: string, prepare?: (dir: string) => void): Promise<Record<string, any>> {
    const matches = examples.filter(example => example.code.includes(marker))
    assert.equal(matches.length, 1, 'expected one example containing ' + marker)
    const example = matches[0]!
    unseen.delete(example)
    const dir = folder(t)
    prepare?.(dir)
    const code = example.code.replace(/from '(lyntai[^']*)'/g, (_, name: string) =>
      "from '" + (sources.get(name) ?? assert.fail('Unknown export ' + name)) + "'")
    const module = join(dir, 'example.mjs')
    writeFileSync(module, code + '\nexport { ' + names + ' }\n')
    const previous = process.cwd()
    try {
      process.chdir(dir)
      return await import(pathToFileURL(module).href)
    } catch (cause) {
      throw new Error(example.file + ' example containing ' + marker, { cause })
    } finally {
      process.chdir(previous)
    }
  }

  const demo = await run("openMemory('memory.db')", 'items')
  assert.deepEqual(demo.items.map((i: MemoryItem) => i.content), ['Mei has the spare key.'])
  const correction = await run('const paris', 'before, berlin, history, then')
  assert.deepEqual([correction.berlin.headline, correction.before.headline, correction.before.reason],
    ['Mei lives in Berlin.', 'Mei lives in Paris.', 'She found work there.'])
  assert.equal(correction.history.items.length, 2)
  assert.equal(correction.then.items[0].id, correction.before.id)

  const talk = await run('stage fright', 'talk, match, asked, play, names, prompt')
  assert.deepEqual([talk.talk.length, talk.match.items[0].id, talk.play.name, talk.play.items.length, talk.names[0].name],
    [2, talk.asked.id, 'the play', 2, 'the play'])
  assert.match(talk.prompt, /Otto/)
  const walk = await run('ferry times', 'leads, opened, found, story')
  assert.deepEqual(walk.leads.map((i: MemoryItem) => [i.id, i.reach?.from, i.reach?.note ?? i.reach?.kind]),
    [[1, undefined, undefined], [2, 1, 'precedes'], [4, 2, 'Both open before sunrise.'], [3, 2, 'precedes']])
  const [first, ...next] = walk.opened.items
  assert.equal(first.content, 'Lin dreams of a bakery.')
  assert.ok(next.length > 0 && next.every((i: MemoryItem) => !i.content && i.reach))
  assert.deepEqual(walk.found, [['Lin ordered the oven.', 'Lin dreams of a bakery.'], ['Lin ordered the oven.', 'A good oven costs as much as a car.']])
  assert.deepEqual(walk.story.items.map((i: MemoryItem) => i.id), [4, 5, 7])

  const ranking = await run('function pinnedFirst', 'page, jar, comparison')
  assert.equal(ranking.page.items[0].id, ranking.jar.id)
  assert.notEqual(ranking.comparison.items[0].id, ranking.jar.id)
  assert.equal((await run('identifiers()', 'decision')).decision.items[0].headline, 'D123 sets the fee.')
  assert.deepEqual((await run('const byPlace', 'neighbors')).neighbors.items.map((i: MemoryItem) => i.headline), ['A red cup.', 'A blue jar.'])
  const model = await run('subjectsBy(ask)', 'saved, semantic')
  assert.deepEqual([model.saved.embedded, model.saved.annotated, model.semantic.items[0].id], [true, true, model.saved.id])

  const night = await run('dreams.night', 'saved, remaining')
  assert.deepEqual([night.saved.entries.length, night.saved.left, night.remaining.length], [1, [], 2])
  assert.ok(night.remaining.every((i: MemoryItem) => !i.derived && !night.saved.entries.includes(i.id)))
  const review = await run('dreams.accept', 'draft, accepted')
  assert.deepEqual([review.draft.found.map((f: { what: string }) => f.what), review.accepted.entries.length], [['entry'], 1])

  const tools = await run('function dispatch', 'definitions, hit, opened')
  assert.deepEqual(tools.definitions.map((tool: { name: string }) => tool.name), ['memory_lookup', 'memory_wander', 'memory_open', 'look_back'])
  assert.equal(tools.hit.content, null)
  assert.equal(JSON.parse(tools.opened).items[0].content, 'Mei lives in Berlin.')
  const write = await run('writingTools', 'replacement, updated')
  assert.equal(write.replacement.status, 'ended')
  assert.equal(write.updated.items[0].before[0].reason, 'She moved in with her sister.')
  const prompt = await run('tellItems', 'text, left')
  assert.match(prompt.text, /- \[1\] Mei lives in Berlin\./)
  assert.deepEqual(prompt.left, [])

  const matters = await run('book.settle', 'opening, stillOpen')
  assert.match(matters.opening, /Give Lin the book back/)
  assert.deepEqual(matters.stillOpen, [])
  assert.deepEqual((await run('heart.beside', 'beside')).beside.map((i: MemoryItem) => i.content), ['Her voice shook, and I wanted to stay.'])
  const shared = await run('sharedWords', 'again, current, pending')
  assert.deepEqual([shared.again.text, shared.current[0].text, shared.pending], ['Xiaoman wants to be alone', 'Xiaoman wants company', []])
  const sorted = await run('classifier/last', 'rules')
  assert.deepEqual(sorted.rules.map((i: MemoryItem) => [i.content, i.by, i.derived]), [['Water the plants on Mondays.', 'Mei', true]])

  let target = ''
  const moved = await run('exportTask', 'moved, repeated', dir => { target = join(dir, 'others.db') })
  assert.deepEqual([moved.moved.entries, moved.moved.there, moved.repeated.entries, moved.repeated.there], [3, 0, 0, 3])
  const copy = openMemory(target)
  try {
    assert.deepEqual((await copy.entries({ taskKey: 'mei' })).map(i => i.content),
      ['Mei lives in Paris.', 'She asked us to water the plants.', 'Mei lives in Berlin.'])
  } finally { copy.close() }

  let archive = '', bytes: Buffer | undefined
  const legacy = await run('pathToFileURL', 'page, all', dir => {
    archive = join(dir, 'archive #1.db')
    const db = new DatabaseSync(archive)
    try {
      db.exec(read('test/files/first.sql'))
      // Match the older .NET schema used by the compatibility tests.
      db.exec('DROP TRIGGER IF EXISTS lyntai_memory_node_pairs_ad; DROP TABLE lyntai_memory_node_pairs; DROP TABLE lyntai_memory_vector')
    } finally { db.close() }
    bytes = readFileSync(archive)
  })
  assert.equal(legacy.page.items[0].content, 'Mei lives in Berlin.')
  assert.equal(legacy.all.length, 3)
  assert.deepEqual(readFileSync(archive), bytes)
  assert.deepEqual([...unseen].map(e => e.file), [], 'every documentation example needs a check')
})
