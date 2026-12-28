// What the files of a store look like, how they are named, who owns their folder, and what happens to one that somebody broke.

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ArgumentError, InvalidDataError } from '../../src/core/errors.ts'
import { fileCurated, fileGraph, fileWords } from '../../src/stores/files/index.ts'
import { nameOf, parseRecord, recordText, timeText, Unreadable } from '../../src/stores/files/record.ts'
import type { RecordFields } from '../../src/stores/files/record.ts'
import { FileRoot, numberedIds } from '../../src/stores/files/root.ts'
import { TestFolder } from './folder.ts'

// ——— the text of a record ———

for (const body of ['plain', '', '---\nnot a header\n---\n', 'line one\r\nline two\r\n', '灵台 — 部署密钥\n']) {
  test(`a body round trips byte for byte: ${JSON.stringify(body)}`, () => {
    assert.equal(parseRecord(recordText({ key: 'k' }, body)).body, body)
  })
}

test('a header value stays on one line whatever it contains', () => {
  const text = recordText({ key: 'a\nb: "c"\r\n---' }, 'body')

  const { fields, body } = parseRecord(text)

  assert.equal(fields.string('key'), 'a\nb: "c"\r\n---')
  assert.equal(body, 'body')
  assert.equal(text.split('\n').length - 1, 4) // ---, lyntai, key, ---, and then the body
})

test('every type of field round trips', () => {
  const when = Date.parse('2026-09-23T10:30:00+08:00')
  const text = recordText({ s: '灵台', n: 42, b: true, t: timeText(when), none: undefined, m: { z: '1', a: '2' } }, '')

  const { fields } = parseRecord(text)

  assert.equal(fields.string('s'), '灵台')
  assert.equal(fields.number('n'), 42)
  assert.equal(fields.boolean('b'), true)
  assert.equal(fields.time('t'), when)
  assert.equal(fields.string('none'), undefined)
  assert.equal(fields.number('absent'), undefined)
  assert.deepEqual(fields.metadata('m'), { a: '2', z: '1' })
  assert.ok(text.includes('灵台'), 'readable, and not as an escape')
})

test('a field of the wrong type is unreadable', () => {
  const { fields } = parseRecord('---\nlyntai: 1\nn: "1"\ns: 1\nb: 1\nt: "no time"\nm: {"a":1}\nj: {\n---\n')
  for (const read of [() => fields.number('n'), () => fields.string('s'), () => fields.boolean('b'), () => fields.time('t'), () => fields.metadata('m'), () => fields.string('j'), () => fields.required('absent', 'string')]) assert.throws(read, Unreadable)
})

test('a record of a newer version is refused rather than misread', () => {
  assert.throws(() => parseRecord('---\nlyntai: 2\n---\nbody'), InvalidDataError)
})

for (const text of ['no fence at all', '---\nlyntai: 1\nnever closed', '---\nkey: "no schema"\n---\n', '---\nlyntai: 1\nnot a field\n---\n']) {
  test(`what is no record is unreadable: ${JSON.stringify(text)}`, () => {
    assert.throws(() => parseRecord(text), Unreadable)
  })
}

test('a header that an editor saved with CRLF still parses', () => {
  const { fields, body } = parseRecord('---\r\nlyntai: 1\r\nkey: "k"\r\n---\r\nbody')

  assert.equal(fields.string('key'), 'k')
  assert.equal(body, 'body')
})

// ——— names ———

test('a name is something to read and then a hash', () => {
  const name = nameOf('lyntai.prompt.System')

  assert.ok(name.startsWith('lyntai-prompt-system-'))
  assert.match(name, /^[a-z-]+-[0-9a-f]{16}$/)
})

test('keys that differ only in case have different names, so a volume that ignores case keeps both', () => {
  assert.notEqual(nameOf('Key').toLowerCase(), nameOf('key').toLowerCase())
})

for (const value of ['../../etc/passwd', '..\\..\\windows', 'CON', 'nul', 'trailing dot.', 'a:b*c?d"e<f>g|h', '', '!!!']) {
  test(`no text becomes a path that a file system would misread: ${JSON.stringify(value)}`, () => {
    const name = nameOf(value)

    assert.doesNotMatch(name, /[/\\:*?"<>|.]/)
    assert.match(name, /[0-9a-f]{16}$/)
    assert.ok(name.length >= 16 && name.length <= 49)
  })
}

test('a long text is cut to a name of bounded length', () => {
  const { length } = nameOf('x'.repeat(5000))
  assert.ok(length >= 16 && length <= 49)
})

// ——— the folder ———

test('a record is written as UTF-8 without a mark and with LF after each header line', (t) => {
  const { root } = new TestFolder(t)
  const file = root.join('kv', 'x.md')

  root.write(file, recordText({ key: '灵' }, 'v'))

  const bytes = readFileSync(file)
  assert.notEqual(bytes[0], 0xef)
  assert.ok(!bytes.includes('\r'))
  assert.equal(bytes.toString(), '---\nlyntai: 1\nkey: "灵"\n---\nv')
})

test('a file with a mark that an editor put there is read', (t) => {
  const { root } = new TestFolder(t)
  root.write(root.join('kv', 'x.md'), `\ufeff${recordText({ key: 'k' }, 'v')}`)

  assert.deepEqual(root.load(root.join('kv'), (_, fields, body) => [fields.string('key'), body]), [['k', 'v']])
})

test('a text that has no UTF-8 is refused and leaves nothing behind', (t) => {
  const { root } = new TestFolder(t)
  const file = root.join('kv', 'x.md')

  assert.throws(() => root.write(file, 'cut \ud83d'), ArgumentError)

  assert.ok(!existsSync(root.join('kv')))
})

test('a second owner of the same folder is refused, in this process and in another', (t) => {
  const { path } = new TestFolder(t)
  assert.throws(() => new FileRoot(path), /already owned/)

  const program = `import { FileRoot } from ${JSON.stringify(new URL('../../src/stores/files/root.ts', import.meta.url).href)}; try { new FileRoot(process.argv[1]); console.log('owned') } catch (error) { console.log(error.message) }`
  assert.match(spawnSync(process.execPath, ['--input-type=module', '--eval', program, path], { encoding: 'utf8' }).stdout, /already owned/)
})

test('a folder is needed rather than guessed', () => {
  assert.throws(() => fileGraph(''), ArgumentError)
})

test('stores of three kinds share a folder until each lets go of its part', (t) => {
  const { root, path } = new TestFolder(t)
  root.close()
  const [graph, words, curated] = [fileGraph(path), fileWords(path), fileCurated(path)]
  assert.throws(() => fileWords(path), /already owned/)
  curated.add({ kind: 'style', content: 'short sentences' })

  graph.close()
  words.close()
  assert.throws(() => fileCurated(path), /already owned/)
  words.close()
  curated.close()
  assert.throws(() => curated.add({ kind: 'style', content: 'after it was closed' }), /closed/)

  const again = fileCurated(path)
  assert.deepEqual(again.list().map((entry) => entry.content), ['short sentences'])
  again.close()
})

const keyOf = (_: string, fields: RecordFields): string => fields.required('key', 'string')

test('a broken file is skipped and left alone while those beside it load', (t) => {
  const { root } = new TestFolder(t)
  const folder = root.join('kv')
  root.write(join(folder, 'good.md'), recordText({ key: 'k' }, 'v'))
  writeFileSync(join(folder, 'broken.md'), 'a person\'s half-finished edit')
  writeFileSync(join(folder, 'nokey.md'), '---\nlyntai: 1\n---\nno key field')
  writeFileSync(join(folder, 'bytes.md'), Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff]))

  assert.deepEqual(root.load(folder, keyOf), ['k'])

  for (const name of ['broken.md', 'nokey.md', 'bytes.md']) assert.ok(existsSync(join(folder, name)))
})

test('what a crash left of a write is cleared on loading, and nothing else', (t) => {
  const { root } = new TestFolder(t)
  const folder = root.join('kv')
  root.write(join(folder, 'a.md'), recordText({ key: 'a' }, 'new'))
  for (const name of ['a.md.tmp', 'notes.tmp', 'a.md.tmpx']) writeFileSync(join(folder, name), 'half a write')

  assert.deepEqual(root.load(folder, keyOf), ['a'])

  assert.deepEqual(['a.md.tmp', 'notes.tmp', 'a.md.tmpx'].map((name) => existsSync(join(folder, name))), [false, true, true])
})

test('a numbered file that can\'t be read still has its ID', (t) => {
  const { root } = new TestFolder(t)
  const folder = root.join('curated')
  mkdirSync(folder)
  writeFileSync(join(folder, '000007.md'), 'broken')

  assert.deepEqual(numberedIds(folder), [7])
})
