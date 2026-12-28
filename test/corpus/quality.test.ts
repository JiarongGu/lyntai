// How a recall is scored, and what the routines of a corpus are scored for.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../src/core/errors.ts'
import { close } from '../core/policies/helpers.ts'
import { contentsOf, generateCorpus, idOf, languages, lexicons, queriesOf, type CorpusQuery, type CorpusShape, type CorpusStep } from './corpus.ts'
import { qualityOf } from './replay.ts'

function assertQuality(recalled: string, relevant: string, limit: number, missRate: number, pollutionRate: number, supportNeeded?: number): void {
  const quality = qualityOf(recalled.split(' ').filter(Boolean), relevant.split(' ').filter(Boolean), limit, supportNeeded)
  close(quality.missRate, missRate, 9, 'missRate')
  close(quality.pollutionRate, pollutionRate, 9, 'pollutionRate')
}

test('a perfect recall misses nothing and brings nothing along', () => assertQuality('a b c', 'a b c', 3, 0, 0))
test('what was missed isn\'t pollution, however much it is', () => assertQuality('a b', 'a b c d e f g h i j', 2, 0.8, 0))
test('to ask for more than there is misses nothing and fills most of the page with something else', () => assertQuality('a b x1 x2 x3 x4 x5 x6', 'a b', 8, 0, 0.75))
test('more answers than places can\'t all come', () => assertQuality('a b c', 'a b c d e', 3, 0.4, 0))
test('fewer answers than places leave some to others once the page is full', () => assertQuality('a b x y z', 'a b', 5, 0, 0.6))
test('an empty recall misses everything', () => assertQuality('', 'a b c', 5, 1, 0))
test('where nothing answers, nothing is missed and all that came is pollution', () => assertQuality('x y', '', 2, 0, 1))

// ——— when some of them are enough ———

const routine = 'routine0 routine1 routine2 routine3 routine4 routine5'

test('a support of 0 needs all of them', () => {
  assertQuality('routine0 routine1', routine, 10, 4 / 6, 0)
  assert.deepEqual(qualityOf(['routine0', 'routine1'], routine.split(' '), 10), qualityOf(['routine0', 'routine1'], routine.split(' '), 10, 0))
})

test('one of them counts for something and isn\'t enough', () => {
  const { missRate } = qualityOf(['routine0'], routine.split(' '), 10, 3)
  assert.ok(missRate > 0 && missRate < 1)
})

test('enough of them miss nothing, and more don\'t either', () => {
  assertQuality('routine0 routine1 routine2', routine, 10, 0, 0, 3)
  assertQuality('routine0 routine1 routine2 routine3', routine, 10, 0, 0, 3)
})

test('too few miss as large a share as is lacking', () => {
  assertQuality('routine0', routine, 10, 2 / 3, 0, 3)
  assertQuality('routine0 routine1', routine, 10, 1 / 3, 0, 3)
})

test('the support changes nothing about pollution', () => assertQuality('routine0 noise7', routine, 4, 2 / 3, 1 / 4, 3))
test('no more are needed than there are', () => assertQuality(routine, routine, 10, 0, 0, 99))
test('where nothing answers none is needed', () => assertQuality('', '', 5, 0, 0, 3))

// ——— the routines of a corpus ———

const shape: Partial<CorpusShape> = { routineCount: 12, routineSupport: 3 }
const asksForRoutine = (step: CorpusStep): step is CorpusQuery => step.kind === 'query' && step.relevantIds.some((id) => id.startsWith('routine'))
const lastRoutineQuery = (more: Partial<CorpusShape>): CorpusQuery => generateCorpus({ ...shape, ...more }, 12345).findLast(asksForRoutine)!

test('who answers by what was most often is wrong once the routine has changed', () => {
  const steps = generateCorpus(shape, 12345), { relevantIds, supportNeeded } = steps.findLast(asksForRoutine)!, earlier = contentsOf(steps).map(idOf).filter((id) => id.startsWith('routineA')).slice(0, 3)
  const mostOften = qualityOf(earlier, relevantIds, 10, supportNeeded)
  close(mostOften.missRate, 1, 9)
  assert.ok(mostOften.pollutionRate > 0)
  close(qualityOf(relevantIds, relevantIds, 10, supportNeeded).missRate, 0, 9)
})

test('the question for a routine never contains its answer', () => {
  for (const language of languages) {
    const queries = queriesOf(generateCorpus({ ...shape, language }, 12345)).filter(asksForRoutine)
    assert.ok(queries.length > 0)
    for (const { text } of queries) assert.ok(!lexicons[language].routineTokens.some((token) => text.includes(token)), text)
  }
})

/** Writes between the last of the recent routines and the last question for them. */
function settledIn(steps: readonly CorpusStep[]): number {
  const last = steps.findLastIndex((step) => step.kind === 'write' && idOf(step.write.content).startsWith('routineB')), asked = steps.findLastIndex(asksForRoutine)
  assert.ok(last >= 0 && asked > last)
  return steps.slice(last + 1, asked).filter(({ kind }) => kind === 'write').length
}

for (const routineSettleWrites of [1, 30, 120]) {
  test(`a gap of ${routineSettleWrites} puts exactly as many writes in between`, () => assert.equal(settledIn(generateCorpus({ ...shape, routineSettleWrites }, 12345)), settledIn(generateCorpus(shape, 12345)) + routineSettleWrites))
}

for (const routineAnswer of ['recent', 'standing'] as const) {
  test(`a gap leaves the answer as it was: ${routineAnswer}`, () => assert.deepEqual(lastRoutineQuery({ routineAnswer, routineSettleWrites: 60 }), lastRoutineQuery({ routineAnswer })))
}

test('a gap without routines is refused, since it would do nothing', () => {
  assert.throws(() => generateCorpus({ routineSettleWrites: 30 }, 12345), (error: Error) => error instanceof ArgumentError && error.message.includes('routineSettleWrites'))
  assert.throws(() => generateCorpus({ ...shape, routineSettleWrites: -1 }, 12345), ArgumentError)
})
