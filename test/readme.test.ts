// Run each complete example in a fresh directory. Supply existing files for the read-only examples.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { TestFolder } from './stores/folder.ts'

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
  assert.ok(examples.length > 0)
  for (const {file, code} of examples) {
    const {path} = new TestFolder(t)
    const module = join(path, 'example.mjs')
    assert.match(code, /assert\./, file + ' needs a check of the result')
    writeFileSync(module, code.replace(/from '(lyntai[^']*)'/g, (_, name: string) =>
      "from '" + (sources.get(name) ?? assert.fail('Unknown export ' + name)) + "'"))
    const previous = process.cwd()
    try {
      process.chdir(path)
      await import(pathToFileURL(module).href)
    } catch (cause) {
      throw new Error(file + ' example failed', { cause })
    } finally {
      process.chdir(previous)
    }
  }
})
