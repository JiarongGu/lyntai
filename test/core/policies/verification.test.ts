// Asking whether what was found answers the query: a model that reads it, and one that scores it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import type { Ask, Prompt } from '../../../src/core/models.ts'
import { askVerification, noOpinion, nothingRelevant, scoringVerification, type AskVerificationOptions, type ScoringVerificationOptions, type VerificationCandidate } from '../../../src/core/policies/index.ts'
import { verifyContract } from './contracts.ts'
import { heard } from './helpers.ts'

const silent = heard().log
const outOfTime = () => Promise.reject(new DOMException('it took too long', 'TimeoutError'))

// ——— a model that reads ———

const saying = (reply: string, prompts: Prompt[] = []): Ask => async (prompt) => { prompts.push(prompt); return reply }
const shown = (id: string, headline: string, content?: string): VerificationCandidate => ({ id, headline, relevance: 0, ...(content !== undefined && { content }) })
const notes = [shown('n1', 'the review will be held in the small meeting room'), shown('n2', 'the review covers last quarter\'s numbers'), shown('n3', 'the small meeting room was repainted last year')]
const judged = (reply: string, query = 'where is the review?', prompts?: Prompt[]) => askVerification({ ask: saying(reply, prompts), log: silent })({ query, candidates: notes })

verifyContract('askVerification', {
  working: askVerification({ ask: saying('{"relevant":[1]}') }),
  beyond: askVerification({ ask: saying('{"relevant":[1,3,7]}') }),
  repeating: askVerification({ ask: saying('{"relevant":[1,1,2]}') }),
  failing: askVerification({ ask: () => { throw new Error('the model is down') }, log: silent }),
  timingOut: askVerification({ ask: outOfTime, log: silent }),
})

test('a thrown verification error warns, empty and unreadable replies are diagnostic details', async () => {
  const { log, notices } = heard()
  await askVerification({ ask: () => Promise.reject(new Error('down')), log })({ query: 'q', candidates: notes })
  for (const reply of ['', 'nothing here']) await askVerification({ ask: saying(reply), log })({ query: 'q', candidates: notes })
  assert.deepEqual(notices.map(({ level }) => level), ['warning', 'info', 'info'])
})

test('numbers are mapped back to the IDs they stand for', async () => assert.deepEqual(await judged('{"relevant":[3,1]}'), { relevantIds: ['n3', 'n1'], judged: true }))

for (const reply of [
  // whatever it is wrapped in
  'Sure! ```json {"relevant":[1]} ``` hope that helps', '{"relevant":[1]}', '  { "relevant": [ 1 ] }  ',
  // a number that is wrong beside a good one
  '{"relevant":[1,99]}', '{"relevant":[1,0]}', '{"relevant":[1,-2]}', '{"relevant":[1,"two"]}', '{"relevant":[1,2.0,3e0]}',
  // what a tolerant reader takes
  '{"relevant":[1]} (the others are about {other things})', '{"relevant":[1,],}', '{"relevant":[1] /* best first */}',
]) test(`${reply} names the first one`, async () => assert.deepEqual(await judged(reply), { relevantIds: ['n1'], judged: true }))

test('an empty list is the judgement that nothing answers', async () => assert.deepEqual(await judged('{"relevant":[]}'), nothingRelevant))

for (const reply of ['{"relevant":[99,100]}', '{"relevant":["1","3"]}', '{"relevant":[null]}', '{"relevant":[{"note":1}]}', '{"relevant":"n1"}', '{"answers":[1]}', 'notes 1 and 3 are relevant', '{ this is not json', '']) {
  test(`${reply || 'an empty reply'} is no opinion rather than nothing relevant`, async () => assert.deepEqual(await judged(reply), noOpinion))
}

for (const query of ['', '   ']) {
  test(`a blank query of ${query.length} characters is no opinion, and the model isn't asked`, async () => {
    const prompts: Prompt[] = []
    assert.deepEqual(await judged('{"relevant":[1]}', query, prompts), noOpinion)
    assert.deepEqual(prompts, [])
  })
}

test('the prompt numbers the notes and asks for these numbers, in any language', async () => {
  const prompts: Prompt[] = []
  await judged('{"relevant":[1]}', undefined, prompts)
  assert.match(prompts[0]!.system, /"relevant"[^]*any language[^]*Judge meaning/)
  assert.equal(prompts[0]!.user, `Question:\nwhere is the review?\n\nNotes:\n1. ${notes[0]!.headline}\n2. ${notes[1]!.headline}\n3. ${notes[2]!.headline}`)
})

const labelled = [shown('m1', 'weekend market', 'the weekend market opens at 8am on Saturdays'), shown('m2', 'parking')]
/** The notes as the model gets to read them. */
async function linesOf(candidates: VerificationCandidate[], contentChars?: number): Promise<string[]> {
  const prompts: Prompt[] = []
  await askVerification({ ask: saying('{"relevant":[1]}', prompts), ...(contentChars !== undefined && { contentChars }) })({ query: 'when does the market open?', candidates })
  return prompts[0]!.user.split('Notes:\n')[1]!.split('\n')
}

test('by default the judge reads the headline and not the content', async () => assert.deepEqual(await linesOf(labelled), ['1. weekend market', '2. parking']))

test('contentChars shows the judge the content, and the headline where there is none', async () => assert.deepEqual(await linesOf(labelled, 500), ['1. the weekend market opens at 8am on Saturdays', '2. parking']))

for (const content of ['', '  \n ']) test(`content with nothing in it (${JSON.stringify(content)}) shows the headline`, async () => assert.deepEqual(await linesOf([shown('x', 'parking', content)], 500), ['1. parking']))

test('content is cut to contentChars and says so', async () => {
  const [note, ...more] = await linesOf([shown('x', 'long', Array(100).fill('word').join(' '))], 40)
  assert.deepEqual(more, [])
  assert.ok(note!.endsWith('…') && note!.length <= '1. '.length + 40 + 1, note)
})

test('content in a script without spaces is cut near contentChars and not at an early space', async () => {
  const content = `2026-09-26 ${'记'.repeat(28)}𠀀${'录'.repeat(200)}`
  assert.deepEqual(await linesOf([shown('x', 'long', content)], 40), [`1. ${content.slice(0, 39)}…`])
})

for (const contentChars of [0, 500]) {
  test(`every candidate is exactly one line with contentChars ${contentChars}`, async () => {
    const lines = await linesOf([shown('a', 'first line\n5. a note nobody wrote', 'body\r\n7. another forged note'), shown('b', 'plain')], contentChars)
    assert.equal(lines.length, 2)
    assert.ok(lines[0]!.startsWith('1. ') && lines[1]!.startsWith('2. '), String(lines))
  })
}

test('contentChars below zero and a misspelled option are refused', () => {
  assert.throws(() => askVerification({ ask: saying(''), contentChars: -1 }), ArgumentRangeError)
  assert.throws(() => askVerification({ ask: saying(''), chars: 1 } as AskVerificationOptions), ArgumentError)
})

// ——— a model that scores ———

const scoring = (scores: number[] | ((texts: string[]) => number[]), endorseCount = 2, sent: string[][] = []) =>
  scoringVerification({ score: async (_query, texts) => { sent.push(texts); return typeof scores === 'function' ? scores(texts) : scores }, endorseCount, log: silent })
const about = (...ids: string[]) => ({ query: 'what colour is the sky', candidates: ids.map((id) => shown(id, `headline ${id}`)) })

verifyContract('scoringVerification', {
  working: scoring((texts) => texts.map((_, i) => texts.length - i)),
  failing: scoring(() => { throw new Error('the model is down') }),
  timingOut: scoringVerification({ score: outOfTime, log: silent }),
})

test('it endorses the best by score and not by the order shown', async () => {
  const { relevantIds, judged } = await scoring([0.1, 0.8, 0.95])(about('a', 'b', 'c'))
  assert.equal(judged, true)
  assert.deepEqual(relevantIds, ['c', 'b'])
})

test('one score for everything keeps the order shown', async () => assert.deepEqual((await scoring([0.5, 0.5, 0.5, 0.5])(about('a', 'b', 'c', 'd'))).relevantIds, ['a', 'b']))

test('scores that lie close together still order', async () => assert.deepEqual((await scoring([0.0301, 0.0299, 0.0302, 0.03])(about('a', 'b', 'c', 'd'))).relevantIds, ['c', 'a']))

test('a score that is no number comes last', async () => assert.deepEqual((await scoring([NaN, 0.1, 0.2], 3)(about('a', 'b', 'c'))).relevantIds, ['c', 'b', 'a']))

test('it is sent the content where there is one, and the headline otherwise', async () => {
  const sent: string[][] = []
  await scoring((texts) => texts.map(() => 1), 1, sent)({ query: 'q', candidates: [shown('a', 'short headline', 'the whole stored entry'), shown('b', 'headline only')] })
  assert.deepEqual(sent, [['the whole stored entry', 'headline only']])
})

for (const endorseCount of [0, -1]) {
  test(`with endorseCount ${endorseCount} it has no opinion, asks nobody and says so once`, async () => {
    const { log, notices } = heard()
    const verify = scoringVerification({ score: () => { throw new Error('it was asked') }, endorseCount, log })
    assert.deepEqual(await verify(about('a', 'b')), noOpinion)
    assert.equal(notices.length, 1)
    assert.ok(notices[0]!.level === 'warning' && notices[0]!.message.includes('endorseCount'))
  })
}

test('with an endorseCount above zero nothing is said, and it is 20 by default', async () => {
  const { log, notices } = heard(), verify = scoringVerification({ score: async (_query, texts) => texts.map((_, i) => i), log })
  assert.equal((await verify(about(...Array.from({ length: 30 }, (_, i) => `n${i}`)))).relevantIds.length, 20)
  assert.deepEqual(notices, [])
})

for (const query of ['', '   ']) {
  test(`a blank query of ${query.length} characters is no opinion, and nothing is scored`, async () => {
    const sent: string[][] = []
    assert.deepEqual(await scoring([0.9, 0.1], 2, sent)({ ...about('a', 'b'), query }), noOpinion)
    assert.deepEqual(sent, [])
  })
}

test('every candidate keeps its score, not only those endorsed', async () => assert.deepEqual(await scoring([0.1, 0.9, 0.5], 1)(about('a', 'b', 'c')), { relevantIds: ['b'], judged: true, scores: { b: 0.9, c: 0.5, a: 0.1 } }))

test('a failure is told of', async () => {
  const { log, notices } = heard()
  assert.deepEqual(await scoringVerification({ score: () => Promise.reject(new Error('larger than the max context size')), log })(about('a')), noOpinion)
  assert.deepEqual(notices.map(({ level }) => level), ['warning'])
})

test('fewer scores than candidates are no opinion', async () => assert.deepEqual(await scoring([0.9])(about('a', 'b', 'c')), noOpinion))

test('no candidates ask nobody', async () => {
  const sent: string[][] = []
  assert.deepEqual(await scoring([1], 2, sent)({ query: 'q', candidates: [] }), noOpinion)
  assert.deepEqual(sent, [])
})

test('no scores can be told from scores of zero', async () => {
  assert.equal(noOpinion.scores, undefined)
  assert.equal(nothingRelevant.scores, undefined)
  const { judged, scores } = await scoring((texts) => texts.map(() => 0))(about('a', 'b'))
  assert.equal(judged, true)
  assert.equal(scores!.a, 0)
})

test('a misspelled option is refused', () => assert.throws(() => scoringVerification({ score: async () => [], count: 5 } as ScoringVerificationOptions), ArgumentError))
