// What a corpus promises of its history: what each number of its shape does, when entries are asked for, and what answers.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError } from '../../src/core/errors.ts'
import { dsr } from '../../src/core/policies/index.ts'
import { stateOf } from '../core/policies/helpers.ts'
import { contentsOf, defaultShape, expansionsOf, generateCorpus, gridShapes, idOf, initialStability, lexicons, queriesOf, writesOf, type CorpusQuery, type CorpusShape, type CorpusStep } from './corpus.ts'

const { routineQuery } = lexicons.english
const idsOf = (steps: readonly CorpusStep[], name: string): string[] => contentsOf(steps).map(idOf).filter((id) => id.startsWith(name))
const mentions = (text: string, id: string): boolean => text.includes(` ${id} `)
const isCue = (query: CorpusQuery): boolean => query.text.endsWith(' recallcue')
const plain = { reuseRatio: 4, noiseDensity: 8, criticalRarity: 6, candidateCount: 10 }

/** Every answer to every question, with the writes that came between the two. */
function agesIn(steps: readonly CorpusStep[]): { query: CorpusQuery; id: string; age: number }[] {
  const at = new Map<string, number>(), ages: { query: CorpusQuery; id: string; age: number }[] = []
  let written = 0
  for (const step of steps) {
    if (step.kind === 'write') at.set(idOf(step.write.content), ++written)
    else if (step.kind === 'query') for (const id of step.relevantIds) ages.push({ query: step, id, age: written - (at.get(id) ?? assert.fail(`${id} answers '${step.text}' and was never written`)) })
  }
  return ages
}
const grid = gridShapes().map((shape) => ({ name: `noise ${shape.noiseDensity}, candidates ${shape.candidateCount}, reuse ${shape.reuseRatio}`, shape, ages: agesIn(generateCorpus(shape, 12345)) }))
/** All over the grid, the answers to these questions are at least this old. */
function assertOlder(isAsked: (text: string) => boolean, least: number): void {
  let seen = 0
  for (const { name, ages } of grid) for (const { query: { text }, id, age } of ages) if (isAsked(text)) { seen++; assert.ok(age >= least, `[${name}] '${text}' asks for ${id} at age ${age}`) }
  assert.ok(seen > 0)
}
const isHotRepeat = (text: string): boolean => text.includes('hot') && text.includes('repeat')

// ——— what the shape turns on ———

test('no headline is stated unless the shape says so', () => assert.ok(!writesOf(generateCorpus({}, 909)).some(({ write }) => write.headline !== undefined)))

test('authoritative entries are written as such, and no others', () => {
  const writes = writesOf(generateCorpus({ authoritativeCount: 2 }, 909)), isGraded = ({ write }: (typeof writes)[number]) => idOf(write.content).startsWith('authoritative')
  assert.deepEqual(writes.filter(isGraded).map(({ write }) => write.grade), ['authoritative', 'authoritative'])
  assert.ok(writes.filter((write) => !isGraded(write)).every(({ write }) => write.grade === undefined))
})

test('without a count there are no authoritative entries', () => {
  const steps = generateCorpus({}, 4242)
  assert.equal(defaultShape.authoritativeCount, 0)
  assert.deepEqual(idsOf(steps, 'authoritative'), [])
  assert.deepEqual(steps, generateCorpus(plain, 4242))
})

test('without a count there are no attributes', () => {
  const steps = generateCorpus({}, 909)
  assert.equal(defaultShape.attributeCount, 0)
  assert.ok(!queriesOf(steps).some(isCue))
  assert.deepEqual(steps, generateCorpus(plain, 909))
})

test('the language is English unless stated', () => {
  assert.equal(defaultShape.language, 'english')
  assert.deepEqual(generateCorpus({}, 909), generateCorpus({ language: 'english' }, 909))
})

test('without a ratio nothing is opened', () => {
  const steps = generateCorpus({}, 4242)
  assert.equal(defaultShape.expandRatio, 0)
  assert.deepEqual(expansionsOf(steps), [])
  assert.deepEqual(steps, generateCorpus(plain, 4242))
})

test('only what answers the question before is opened', () => {
  const steps = generateCorpus({ expandRatio: 2 }, 4242)
  assert.ok(expansionsOf(steps).length > 0)
  for (const [i, step] of steps.entries()) {
    if (step.kind !== 'expand') continue
    const before = steps[i - 1]
    assert.ok(before?.kind === 'query' && before.relevantIds.includes(step.entryId))
  }
})

test('opening entries changes neither what is written nor what is asked', () => {
  const opened = generateCorpus({ expandRatio: 2 }, 4242)
  assert.ok(expansionsOf(opened).length > 0)
  assert.deepEqual(opened.filter(({ kind }) => kind !== 'expand'), generateCorpus({}, 4242))
})

test('more noise makes more noise entries', () => {
  for (const noiseDensity of [2, 20]) assert.equal(idsOf(generateCorpus({ noiseDensity }, 7), 'noise').length, noiseDensity)
})

test('a higher rarity makes fewer critical entries', () => {
  const [common, rare] = [1, 12].map((criticalRarity) => idsOf(generateCorpus({ criticalRarity }, 7), 'critical').length)
  assert.ok(rare! < common!, `${rare}, ${common}`)
})

test('more candidates make more entries on topics of their own', () => {
  for (const candidateCount of [3, 30]) assert.equal(idsOf(generateCorpus({ candidateCount }, 7), 'topic').length, candidateCount)
})

test('a higher reuse makes more questions', () => {
  const [low, high] = [1, 10].map((reuseRatio) => queriesOf(generateCorpus({ reuseRatio }, 7)).length)
  assert.ok(high! > low!, `${high}, ${low}`)
})

test('a higher reuse makes more questions that something answers', () => {
  const [low, high] = [1, 10].map((reuseRatio) => queriesOf(generateCorpus({ reuseRatio }, 7)).filter(({ relevantIds }) => relevantIds.length > 0).length)
  assert.ok(high! > low!, `${high}, ${low}`)
})

test('the same seed makes the same corpus', () => assert.deepEqual(generateCorpus({}, 12345), generateCorpus({}, 12345)))
test('another seed makes other texts', () => assert.notDeepEqual(contentsOf(generateCorpus({}, 1)), contentsOf(generateCorpus({}, 2))))

// ——— when entries are asked for ———

test('nothing is asked for right after it was written, when no curve could miss it', () => assertOlder(() => true, 1))
test('a topic is asked for no sooner than 5 times the first stability', () => assertOlder((text) => text.includes('topic'), 5 * initialStability))
test('what matters for a while is asked for no sooner than 1.5 times the first stability', () => assertOlder(isHotRepeat, 1.5 * initialStability))
test('a critical entry is asked for no sooner than 3 times the first stability', () => assertOlder((text) => text.includes('critical'), 3 * initialStability))

test('there are enough critical entries where they are rarest', () => {
  // so that one more or less moves a share by no more than a few percent
  assert.ok(idsOf(generateCorpus({ criticalRarity: 12 }, 12345), 'critical').length >= 20)
})

test('the default curve still tells the oldest entries apart', () => {
  const { retrievability } = dsr()
  for (const { name, ages } of grid) {
    const oldest = Math.max(0, ...ages.filter(({ query: { text } }) => text.includes('topic') || isHotRepeat(text) || text.includes('critical')).map(({ age }) => age))
    if (oldest > 0) assert.ok(retrievability(stateOf({ age: oldest, stability: 0 })) >= 0.05, `[${name}] age ${oldest}`)
  }
})

test('a question is never asked again without a write in between', () => {
  for (const shape of gridShapes().filter(({ reuseRatio }) => reuseRatio === 10)) {
    const last = new Map<string, number>()
    let written = 0, repeats = 0
    for (const step of generateCorpus(shape, 12345)) {
      if (step.kind === 'write') written++
      if (step.kind !== 'query' || step.relevantIds.length !== 1 || !step.text.includes('repeat')) continue
      const id = step.relevantIds[0]!, before = last.get(id)
      if (before !== undefined) { repeats++; assert.ok(written > before, `'${step.text}' follows the one before it at once`) }
      last.set(id, written)
    }
    assert.ok(repeats > 0)
  }
})

// ——— what answers ———

test('what only lets time pass answers nothing', () => {
  const steps = generateCorpus({ candidateCount: 0, noiseDensity: 0 }, 7)
  assert.ok(contentsOf(steps).some((content) => content.includes('padding filler')))
  assert.ok(!queriesOf(steps).some(({ relevantIds }) => relevantIds.some((id) => id.startsWith('filler'))))
})

test('noise answers nothing', () => {
  const steps = generateCorpus({}, 7)
  assert.ok(contentsOf(steps).some((content) => content.includes('item noise')))
  assert.ok(!queriesOf(steps).some(({ relevantIds }) => relevantIds.some((id) => id.startsWith('noise'))))
})

test('a critical entry is written once and asked for', () => {
  const steps = generateCorpus({}, 7)
  assert.equal(contentsOf(steps).filter((content) => mentions(content, 'critical0')).length, 1)
  assert.ok(queriesOf(steps).some(({ relevantIds }) => relevantIds.includes('critical0')))
})

test('what matters for a while answers its own questions and not those for the next one', () => {
  const queries = queriesOf(generateCorpus({}, 7)), early = queries.filter(({ text }) => mentions(text, 'hot0') && text.includes('repeat')), later = queries.filter(({ text }) => mentions(text, 'hot1'))
  assert.ok(early.length > 0 && later.length > 0)
  assert.ok(early.every(({ relevantIds }) => relevantIds.includes('hot0')))
  assert.ok(!later.some(({ relevantIds }) => relevantIds.includes('hot0')))
})

test('writes and questions take turns', () => {
  const steps = generateCorpus({}, 7), firstQuery = steps.findIndex(({ kind }) => kind === 'query')
  assert.ok(firstQuery >= 0 && firstQuery < steps.findLastIndex(({ kind }) => kind === 'write'))
})

/** How many writes there are between two steps. */
const writtenBetween = (steps: readonly CorpusStep[], from: number, to: number): number => writesOf(steps.slice(from + 1, to)).length

test('what mattered for a while stops answering only after other writes', () => {
  const steps = generateCorpus({}, 7), inside = steps.findIndex((step) => step.kind === 'query' && mentions(step.text, 'hot0') && step.relevantIds.includes('hot0')), stale = steps.findIndex((step) => step.kind === 'query' && step.text.includes('hot0 focus stale')), query = steps[stale]
  assert.ok(inside >= 0 && stale > inside)
  assert.ok(query?.kind === 'query' && !query.relevantIds.includes('hot0'))
  assert.ok(writtenBetween(steps, inside, stale) > 0)
})

test('a critical entry is asked for after much else was written', () => {
  const steps = generateCorpus({}, 7), written = steps.findIndex((step) => step.kind === 'write' && mentions(step.write.content, 'critical0')), asked = steps.findIndex((step) => step.kind === 'query' && step.relevantIds.includes('critical0'))
  assert.ok(written >= 0 && asked > written)
  assert.ok(writtenBetween(steps, written, asked) >= defaultShape.candidateCount)
})

test('a topic answers its own questions only', () => {
  const queries = queriesOf(generateCorpus({}, 7)), own = queries.filter(({ relevantIds }) => relevantIds.includes('topic0')), other = queries.filter(({ text }) => mentions(text, 'topic1'))
  assert.ok(own.length > 0 && other.length > 0)
  assert.ok(own.every(({ text }) => text.includes('topic0')))
  assert.ok(!other.some(({ relevantIds }) => relevantIds.includes('topic0')))
})

// ——— routines ———

test('without a count there are no routines', () => {
  const steps = generateCorpus({}, 4242)
  assert.equal(defaultShape.routineCount, 0)
  assert.deepEqual(idsOf(steps, 'routine'), [])
  assert.deepEqual(steps, generateCorpus(plain, 4242))
})

for (const routineCount of [1, 2]) test(`${routineCount} routines are refused, for the earlier ones couldn't be more`, () => assert.throws(() => generateCorpus({ routineCount }, 4242), ArgumentError))

for (const routineSupport of [-1, 0, 1]) {
  test(`a support of ${routineSupport} is refused, but only where there are routines`, () => {
    assert.throws(() => generateCorpus({ routineCount: 12, routineSupport }, 4242), ArgumentError)
    assert.deepEqual(generateCorpus({ routineSupport }, 4242), generateCorpus({}, 4242))
  })
}

test('the earlier routines are always more than the recent ones', () => {
  for (let routineCount = 3; routineCount <= 30; routineCount++) {
    const steps = generateCorpus({ routineCount }, 4242), earlier = idsOf(steps, 'routineA').length, recent = idsOf(steps, 'routineB').length
    assert.equal(earlier + recent, routineCount)
    assert.ok(earlier > recent, `${earlier}, ${recent}`)
  }
})

const routineQueries = (shape: Partial<CorpusShape>): CorpusQuery[] => queriesOf(generateCorpus(shape, 4242)).filter(({ text }) => text === routineQuery)

test('the last question for a routine is answered by the recent ones alone', () => {
  const [first, last, ...more] = routineQueries({ routineCount: 12 })
  assert.deepEqual(more, [])
  assert.equal(first!.relevantIds.length, 8)
  assert.ok(first!.relevantIds.every((id) => id.startsWith('routineA')))
  assert.equal(last!.relevantIds.length, 4)
  assert.ok(last!.relevantIds.every((id) => id.startsWith('routineB')))
})

test('the earlier routines are asked for at 1.5 times the first stability, and at the end have aged by 3 times but not faded', () => {
  const { retrievability } = dsr()
  for (const shape of gridShapes()) {
    const steps = generateCorpus({ ...shape, routineCount: 12 }, 12345), first = steps.findIndex((step) => step.kind === 'query' && step.text === routineQuery), last = steps.findLastIndex((step) => step.kind === 'query' && step.text === routineQuery)
    assert.ok(first >= 0 && last > first)
    for (const [i, step] of steps.entries()) {
      if (step.kind !== 'write' || !idOf(step.write.content).startsWith('routineA')) continue
      const early = writtenBetween(steps, i, first), late = writtenBetween(steps, i, last)
      assert.ok(early >= 1.5 * initialStability, `${early}`)
      assert.ok(late >= 3 * initialStability, `${late}`)
      assert.ok(retrievability(stateOf({ age: late, stability: 0 })) >= 0.07, `${late}`)
    }
  }
})

test('the earlier routines answer at the end if the shape says so', () => {
  const { relevantIds } = routineQueries({ routineCount: 12, routineAnswer: 'standing' }).at(-1)!
  assert.ok(relevantIds.length > 0 && relevantIds.every((id) => id.startsWith('routineA')))
})

test('which routines answer changes the last answer and nothing else', () => {
  const recent = generateCorpus({ routineCount: 12 }, 4242), standing = generateCorpus({ routineCount: 12, routineAnswer: 'standing' }, 4242), differ = recent.flatMap((step, i) => (JSON.stringify(step) === JSON.stringify(standing[i]) ? [] : [i]))
  assert.equal(standing.length, recent.length)
  assert.deepEqual(differ, [recent.findLastIndex((step) => step.kind === 'query' && step.text === routineQuery)])
})

test('the recent routines answer unless stated', () => {
  assert.equal(defaultShape.routineAnswer, 'recent')
  assert.deepEqual(generateCorpus({ routineCount: 12 }, 12345), generateCorpus({ routineCount: 12, routineAnswer: 'recent' }, 12345))
})
