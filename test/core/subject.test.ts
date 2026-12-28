// The one form of a subject, and when a query names it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canonicalSubjects, isUsableSubject, matchesSubject, normalizeSubject } from '../../src/core/text/subject.ts'

for (const [input, expected] of [['Spouse', 'spouse'], ['  Client  ', 'client'], ['\tNORTHERN Logistics\n', 'northern logistics'], ['配偶', '配偶']] as const) {
  test(`a subject is trimmed and in lower case: ${JSON.stringify(input)}`, () => assert.equal(normalizeSubject(input), expected))
}

test('case is folded the same way whatever the language of the machine', () => {
  assert.equal(normalizeSubject('ISTANBUL Client'), 'istanbul client')
  assert.equal(normalizeSubject('İzmir ΟΔΟΣ'), 'İzmir οδοσ')
})

for (const input of [undefined, '', '   ']) test(`a blank subject is empty and not usable: ${JSON.stringify(input)}`, () => {
  assert.equal(isUsableSubject(input), false)
  assert.equal(normalizeSubject(input), '')
})

test('a subject with something in it is usable', () => assert.equal(isUsableSubject(' x '), true))

test('blank subjects are dropped, and those that are the same after folding come once', () => {
  assert.deepEqual(canonicalSubjects(['Owner', '  owner ', '', '  ', null as unknown as string, 'Client', 'OWNER']), ['owner', 'client'])
})

test('no subjects are none', () => assert.deepEqual(canonicalSubjects(undefined), []))

for (const [query, subject, expected] of [
  ['what does my spouse do', 'spouse', true],
  ['SPOUSE?', 'spouse', true],
  ['spouse', '  Spouse  ', true],
  ['the repairbonded seam', 'pairbond', false],
  ['espouse the idea', 'spouse', false],
  ['ask northern logistics', 'northern logistics', true],
] as const) test(`a subject with spaces around words matches as a whole word: ${query}`, () => assert.equal(matchesSubject(query, subject), expected))

for (const [query, subject, expected] of [['配偶是谁', '配偶', true], ['我的太太', '配偶', false], ['배우자는 어디', '배우자', true]] as const) {
  test(`a subject in a script without spaces matches anywhere: ${query}`, () => assert.equal(matchesSubject(query, subject), expected))
}

for (const [query, subject] of [[undefined, 'spouse'], ['   ', 'spouse'], ['what does my spouse do', undefined], ['what does my spouse do', '  ']] as const) {
  test(`an empty query or a blank subject matches nothing: ${JSON.stringify([query, subject])}`, () => assert.equal(matchesSubject(query, subject), false))
}

test('a subject beside a letter past U+FFFF is no whole word', () => {
  const letter = String.fromCodePoint(0x1d400)
  assert.equal(matchesSubject(`${letter}alice and bob`, 'alice'), false)
  assert.equal(matchesSubject(`bob and alice${letter}`, 'alice'), false)
  assert.equal(matchesSubject('bob and alice and bob', 'alice'), true)
})
