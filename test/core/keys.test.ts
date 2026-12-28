// Keys of entries, calls and collections, and the text that a store keeps. The values written out here are what the .NET library
// makes, since a database can be used by both.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { InvalidDataError } from '../../src/core/errors.ts'
import {
  bagText, compareOrdinal, compareUtf8, contentId, contentKey, fingerprint, metadataFromJson, metadataToJson, occurrenceProblem, scrub, scrubMetadata, scrubQuery, semanticCollection, semanticPrefix, semanticScopeOf, vectorCollection, vectorPrefix,
} from '../../src/core/keys.ts'

// ——— entries ———

test('half of a surrogate pair and U+FFFD share a key', () => {
  assert.equal(contentKey('a\ud800'), contentKey('a\ufffd'))
  assert.equal(contentKey('a\udc00'), contentKey('a\ud800'))
})

test('content that differs only in space or case has its own key', () => {
  assert.notEqual(contentKey('a'), contentKey('a '))
  assert.notEqual(contentKey('a'), contentKey('A'))
})

test('a stated occurrence never shares a key with words that state none', () => {
  assert.equal(contentKey('a', undefined), contentKey('a'))
  const keys = [contentKey('a'), contentKey('a', '1'), contentKey('a', '2'), contentKey('a1'), contentKey('a:1'), contentKey('a', '1:2'), contentKey('a:1', '2'), contentKey('1', 'a'), contentKey(contentKey('a', '1'))]
  assert.equal(new Set(keys).size, keys.length)
})

test('a surrogate pair is one character and has its own key', () => assert.notEqual(contentKey('a\u{1F600}'), contentKey('a\ud83d')))

test('the key of an entry is the .NET library\'s', () => {
  assert.equal(contentKey('lives in Rome'), '18d48c87015d872a8129ccf865940c52c4de2ae3d9dd303884c661f44b10638b')
  assert.equal(contentKey('lives in Rome', '1'), '18d48c87015d872a8129ccf865940c52c4de2ae3d9dd303884c661f44b10638b:6b86b273ff34fce19d6b804eff5a3f5747ada4eaa22f1d49c01e52ddb7875b4b')
  assert.equal(contentId('t', 's', 'lives in Rome'), '99a12fc893ae778f17286e67f64580a5b6e5e62257385f8e484277b1993475e1')
})

test('an occurrence is between 1 and 200 characters and not blank', () => {
  for (const good of [undefined, '1', 'x'.repeat(200)]) assert.equal(occurrenceProblem(good), undefined)
  for (const bad of ['', '  ', 'x'.repeat(201)]) assert.match(occurrenceProblem(bad)!, new RegExp(`between 1 and 200 characters and not blank; got ${bad.length} characters`))
})

// ——— calls ———

test('the fingerprint of a call is the .NET library\'s', () => {
  assert.equal(fingerprint('remember', 'e', '配偶', undefined, '', 42, true, false, new Date('2026-11-08T12:00:00.005Z')), '834a6d277d2ae2d82f5a2bd99d8f6f8ccc404e9e915f1a178ed57bbe040a7d1f')
  assert.equal(fingerprint('supersede'), 'b3ef0ced3953f28012e04b99546cf2e4d410b6a5dc3631eaf71a01e867ad1bda')
})

test('calls that say something else have another fingerprint', () => {
  const prints = [fingerprint('end', 'ab', 'c'), fingerprint('end', 'a', 'bc'), fingerprint('end', 'abc'), fingerprint('end', 'abc', undefined), fingerprint('end', 'abc', ''), fingerprint('confirm', 'abc')]
  assert.equal(new Set(prints).size, prints.length)
})

test('metadata is one text in the order of its keys', () => {
  assert.equal(bagText({ b: '2', a: 'one\ntwo' }), '1:a=7:one\ntwo\n1:b=1:2')
  assert.equal(bagText({}), undefined)
  assert.equal(bagText(), undefined)
})

// ——— collections of vectors ———

for (const [taskA, scopeA, taskB, scopeB] of [['a', 'b|c', 'a|b', 'c'], ['t', '', 't|', ''], ['x|y', 'z', 'x', 'y|z']] as const) {
  test(`two pairs of task and scope never name one collection: ${taskA}, ${scopeA} and ${taskB}, ${scopeB}`, () => assert.notEqual(vectorCollection('E', taskA, scopeA), vectorCollection('E', taskB, scopeB)))
}

test('the prefix of a task matches its own scopes and nothing of a neighbor', () => {
  const prefix = vectorPrefix('E', 'task')
  for (const scope of ['scope', '']) assert.ok(vectorCollection('E', 'task', scope).startsWith(prefix))
  for (const task of ['task-two', 'taskX']) assert.ok(!vectorCollection('E', task, 'scope').includes(prefix))
})

test('a collection is its prefix and the scope', () => assert.equal(vectorCollection('engine', 'task', 'scope'), `${vectorPrefix('engine', 'task')}scope`))

test('a semantic collection gives its scope back, and one of a graph engine none', () => {
  assert.equal(semanticScopeOf(semanticCollection('task', 'scope'), semanticPrefix('task')), 'scope')
  assert.equal(semanticScopeOf(semanticCollection('task', ''), semanticPrefix('task')), '')
  assert.equal(semanticScopeOf(vectorCollection('task', 'other', 'scope'), semanticPrefix('task')), undefined)
})

// ——— text ———

test('text is kept with U+FFFD for what no backend can hold, and a NUL stays in a query', () => {
  assert.equal(scrub('cut \ud83d nul \0 😀'), 'cut \ufffd nul \ufffd 😀')
  assert.equal(scrub(undefined), undefined)
  assert.equal(scrubQuery('a\0b\udc00'), 'a\0b\ufffd')
  assert.deepEqual(scrubMetadata({ 'a\0': '1', 'a\ufffd': '\ud800' }), { 'a\ufffd': '\ufffd' })
  assert.equal(scrubMetadata(undefined), undefined)
})

test('the order by code points puts a character past U+FFFF after all others', () => {
  const [emoji, last] = ['\u{1F600}', '\uffee']
  assert.ok(compareUtf8(emoji, last) > 0 && compareOrdinal(emoji, last) < 0)
  assert.ok(compareUtf8('a', 'ab') < 0)
  assert.equal(compareUtf8('a', 'a'), 0)
  assert.ok(compareUtf8('\ud800', '\ufffd') < 0) // the same in UTF-8, and still two texts
})

// ——— metadata in a column ———

test('metadata comes back, in the text that the .NET library writes', () => {
  const metadata = { 名: '<it\'s "1+1" & \\ \n😀>', a: '' }
  assert.equal(metadataToJson(metadata), String.raw`{"a":"","\u540D":"\u003Cit\u0027s \u00221\u002B1\u0022 \u0026 \\ \n\uD83D\uDE00\u003E"}`)
  assert.deepEqual(metadataFromJson(metadataToJson(metadata)), metadata)
  assert.equal(metadataToJson({}), undefined)
  assert.equal(metadataToJson(), undefined)
})

test('a malformed text throws, and a blank one or no object is read as none', () => {
  assert.throws(() => metadataFromJson('{"role": '), InvalidDataError)
  for (const text of [null, undefined, '  ', '[1, 2]', '{}']) assert.equal(metadataFromJson(text), undefined)
})

test('a value that is no string is read as it is written', () => {
  assert.deepEqual(metadataFromJson('{"a": "b", "c": [1, {"x" : "}"} ,2 ], "d": 1.50e3, "e":null, "\\u0066": {"g": "\\"" } , "c": true}'), { a: 'b', c: 'true', d: '1.50e3', e: 'null', f: '{"g": "\\"" }' })
})

test('a key named like a property of every object is kept', () => {
  const metadata = metadataFromJson('{"__proto__": "x", "constructor": 1}')!
  assert.deepEqual(Object.entries(metadata), [['__proto__', 'x'], ['constructor', '1']])
  assert.equal(metadataToJson(metadata), '{"__proto__":"x","constructor":"1"}')
})
