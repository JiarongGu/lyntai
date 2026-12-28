// Asking a model what an entry is about: what it is asked, what is taken from its reply, and what a failure means.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../../src/core/errors.ts'
import type { Ask, Prompt } from '../../../src/core/models.ts'
import { jsonIn } from '../../../src/core/policies/annotation.ts'
import { askAnnotation, type AskAnnotationOptions } from '../../../src/core/policies/index.ts'
import { annotateContract } from './contracts.ts'
import { heard, writeOf } from './helpers.ts'

const saying = (reply: string, prompts: Prompt[] = []): Ask => async (prompt) => { prompts.push(prompt); return reply }
const silent = heard().log
const request = { write: writeOf('my spouse is Alice'), recent: [], known: [] }
const annotated = (reply: string, options: Partial<AskAnnotationOptions> = {}) => askAnnotation({ ask: saying(reply), log: silent, ...options })(request)
const unanswered = { subjects: [], answered: false }

annotateContract('askAnnotation', {
  working: askAnnotation({ ask: saying('{"subjects":["spouse"]}') }),
  failing: askAnnotation({ ask: () => { throw new Error('the model is down') }, log: silent }),
  timingOut: askAnnotation({ ask: () => Promise.reject(new DOMException('it took too long', 'TimeoutError')), log: silent }),
})

test('subjects are read from the reply', async () => assert.deepEqual(await annotated('{"subjects":["spouse","Alice"]}'), { subjects: ['spouse', 'Alice'] }))

for (const reply of ['Sure! ```json {"subjects":["spouse"]} ``` hope that helps', '{"subjects":["spouse"]}', '  {"subjects": [ "spouse" ] }  ']) {
  test(`JSON is found in ${reply}`, async () => assert.deepEqual((await annotated(reply)).subjects, ['spouse']))
}

for (const reply of ['spouse, Alice', '{"subjects":"spouse"}', '{"topics":["spouse"]}', '{"subjects":[{"name":"Alice"}]}', '{"subjects":[1,2]}', '{ this is not json', '']) {
  test(`${reply || 'an empty reply'} is no opinion`, async () => assert.deepEqual(await annotated(reply), unanswered))
}

test('an empty list of subjects is an answer', async () => {
  const { subjects, answered } = await annotated('{"subjects":[]}')
  assert.deepEqual(subjects, [])
  assert.notEqual(answered, false)
})

test('no more subjects are taken than maxSubjects says, and four by default', async () => {
  const reply = '{"subjects":["a","b","c","d","e","f"]}'
  assert.deepEqual((await annotated(reply, { maxSubjects: 2 })).subjects, ['a', 'b'])
  assert.deepEqual((await annotated(reply)).subjects, ['a', 'b', 'c', 'd'])
  assert.deepEqual((await annotated(reply, { maxSubjects: -1 })).subjects, [])
})

test('subjects are trimmed, and one that is said twice in another case counts once', async () => {
  assert.deepEqual((await annotated('{"subjects":[" Alice ","ALICE","", "  ","stra\u00dfe","STRASSE", 5,"bob"]}')).subjects, ['Alice', 'stra\u00dfe', 'STRASSE', 'bob'])
})

test('a grade is read only when it is asked for', async () => {
  const reply = '{"subjects":["spouse"],"grade":"authoritative"}'
  assert.equal((await annotated(reply)).grade, undefined)
  assert.equal((await annotated(reply, { suggestGrade: true })).grade, 'authoritative')
  assert.deepEqual(await annotated('{"subjects":[],"grade":"AUTHORITATIVE"}', { suggestGrade: true }), { subjects: [], grade: 'authoritative' })
  assert.deepEqual(await annotated('{"subjects":[],"grade":"associative"}', { suggestGrade: true }), { subjects: [] })
})

test('the prompt asks for a grade exactly when the option is on', async () => {
  const prompts: Prompt[] = []
  await askAnnotation({ ask: saying('{"subjects":["spouse"]}', prompts), suggestGrade: true })(request)
  await askAnnotation({ ask: saying('{"subjects":["spouse"]}', prompts) })(request)
  assert.match(prompts[0]!.system, /grade[^]*authoritative/)
  assert.doesNotMatch(prompts[1]!.system, /grade/i)
  assert.ok(prompts[0]!.system.startsWith(`${prompts[1]!.system}\nAlso judge whether`))
})

test('known subjects come first, then recent facts, then the one to label', async () => {
  const prompts: Prompt[] = []
  await askAnnotation({ ask: saying('{"subjects":["spouse"]}', prompts) })({ ...request, recent: ['she works at a hospital', 'they met in spring'], known: ['spouse', 'job'] })
  assert.equal(prompts[0]!.user, 'Existing subjects — reuse one of these when it fits, copied exactly:\n- spouse\n- job\n\nEarlier facts, oldest last:\n- she works at a hospital\n- they met in spring\n\nFact:\nmy spouse is Alice')
  await askAnnotation({ ask: saying('{"subjects":["spouse"]}', prompts) })(request)
  assert.equal(prompts[1]!.user, 'Fact:\nmy spouse is Alice')
})

test('it asks for subjects in the language of the fact', async () => {
  const prompts: Prompt[] = []
  assert.deepEqual((await askAnnotation({ ask: saying('{"subjects":["配偶"]}', prompts) })(request)).subjects, ['配偶'])
  assert.match(prompts[0]!.system, /SAME LANGUAGE[^]*Never translate/)
})

test('a thrown annotation error warns, empty and unreadable replies are diagnostic details', async () => {
  const { log, notices } = heard()
  await askAnnotation({ ask: () => Promise.reject(new Error('down')), log })(request)
  for (const reply of ['', 'nothing here']) await askAnnotation({ ask: saying(reply), log })(request)
  assert.deepEqual(notices.map(({ level }) => level), ['warning', 'info', 'info'])
})

test('a misspelled option is refused', () => assert.throws(() => askAnnotation({ ask: saying(''), max: 3 } as AskAnnotationOptions), ArgumentError))

// ——— a tolerant reader ———

for (const reply of ['{"subjects":["alice"]} and later {"subjects":["bob"]}', '{"subjects":["alice",],}']) {
  test(`${reply} is read as alice`, async () => assert.deepEqual((await annotated(reply)).subjects, ['alice']))
}

test('braces in prose are passed over, eight at most', () => {
  assert.deepEqual(jsonIn('see {score} and {other}: {"a":1}'), { a: 1 })
  assert.deepEqual(jsonIn(`${'{x} '.repeat(7)}{"a":1}`), { a: 1 })
  assert.equal(jsonIn(`${'{x} '.repeat(8)}{"a":1}`), undefined)
})

test('an object that is cut off ends the search, though a whole one is in it', () => {
  assert.equal(jsonIn('{"a": {"b":1}, "c": ['), undefined)
  assert.equal(jsonIn('{"a": "}'), undefined)
})

test('comments and commas after the last member are let pass, and nothing else', () => {
  const read = (json: string) => jsonIn(json)
  assert.deepEqual(read('{"a":[1,2, /* two */ ], // the end\n "b": "x // y /* z */ ,}" , }'), { a: [1, 2], b: 'x // y /* z */ ,}' })
  assert.deepEqual(read('{ /* first */ "a": /* one */ 1 /* and */ , "b": {}, }'), { a: 1, b: {} })
  for (const wrong of ['{,}', '{"a":[,]}', '{"a":[1,,]}', '{"a":,}', '{"a" /* c */ : 1}', '{"a":1 "b":2}', '{\'a\':1}', '{"a":01}', '{"a":1/*2}', '{"a":1/**/2}', '{"a":1 // \u2028\n}', '{a:1}', '{"a":NaN}', '{"a":"\ud800"}']) assert.equal(read(wrong), undefined, wrong)
})

test('a reply that nests deeper than 64 is no JSON', () => {
  const nested = (deep: number) => `{"a":${'['.repeat(deep - 1)}${']'.repeat(deep - 1)}}`
  assert.ok(jsonIn(nested(64)))
  assert.equal(jsonIn(nested(65)), undefined)
})

test('half of a surrogate pair in a subject is no answer, and one past the last that is taken does no harm', async () => {
  assert.deepEqual(await annotated('{"subjects":["\\ud800"]}'), unanswered)
  assert.deepEqual((await annotated('{"subjects":["a","\\ud800"]}', { maxSubjects: 1 })).subjects, ['a'])
})

test('a long reply that never closes a string is read in no time', () => assert.equal(jsonIn(`{ // "\n "a } ${'b'.repeat(200_000)}"}`), undefined))
