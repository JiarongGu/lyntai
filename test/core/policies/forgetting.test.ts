// The forgetting curve: its shape, what a use does to an entry, and which options it refuses.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ArgumentError, ArgumentRangeError } from '../../../src/core/errors.ts'
import { minimumStability } from '../../../src/core/finite.ts'
import { dsr, type DsrOptions } from '../../../src/core/policies/index.ts'
import { forgettingContract } from './contracts.ts'
import { apart, close, stateOf, within } from './helpers.ts'

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
/** The curve with growth, which is off by default. */
const growing = (options?: DsrOptions) => dsr({ ...options, reinforceGain: 2 })

forgettingContract('dsr', () => dsr(), () => growing())

test('difficulty changes nothing while reinforceGain is zero, and something once it is not', () => {
  const easy = stateOf({ age: 10, difficulty: 1 }), hard = stateOf({ age: 10, difficulty: 10 })
  close(dsr().reinforce(hard).stability, dsr().reinforce(easy).stability, 12)
  assert.notEqual(growing().reinforce(easy).stability, growing().reinforce(hard).stability)
})

test('reinforcement is off by default', () => {
  const faded = stateOf({ age: 900, recallCount: 3, stability: 100 })
  close(dsr().reinforce(faded).stability, faded.stability, 9)
  assert.ok(growing().reinforce(faded).stability > faded.stability, 'it still has to work once it is turned on')
})

test('the half-life holds for any exponent', () => {
  for (const decay of [-0.3, -0.5, -0.9, -1.5]) close(dsr({ decay }).retrievability(stateOf({ age: 30, stability: 30 })), 0.5, 9)
})

test('it has a heavier tail than an exponential curve', () => {
  const left = dsr().retrievability(stateOf({ age: 200, stability: 20 })), exponential = 2 ** (-200 / 20)
  assert.ok(left > exponential * 10, `${left} and ${exponential}`)
})

test('its cutoff is wider to match, and that direction is safe', () => assert.ok(dsr().candidateCutoff(0.05) > Math.log2(1 / 0.05)))

test('a floor out of range has no bound', () => {
  assert.equal(dsr().candidateCutoff(0), Infinity)
  assert.equal(dsr().candidateCutoff(1.5), Infinity)
})

test('an entry exactly at the floor is not left out by rounding', () => {
  const state = stateOf({ age: 266, stability: 0.5, strength: 10_000 })
  assert.ok(dsr().retrievability(state) >= 0.05, `the setup has drifted: ${dsr().retrievability(state)}`)
  assert.ok(state.age / state.stability <= dsr().candidateCutoff(0.05))
})

const refused: Record<keyof DsrOptions, number[]> = {
  decay: [0, 0.5, NaN, -Infinity, Infinity],
  initialStability: [0, -5, NaN, Infinity, -Infinity],
  stabilizationDecay: [-0.4, -1e-9, NaN, Infinity, -Infinity],
  spacingWeight: [-1.5, -1e-9, 701, 1e9, NaN, Infinity, -Infinity],
  difficultyWeight: [-0.08, -1e-9, NaN, Infinity, -Infinity],
  maxStability: [0, -2000, NaN, Infinity, -Infinity],
  connectionBoost: [-0.5, -1e-9, NaN, Infinity, -Infinity],
  maxConnectionBoost: [0.999, 0, -4, NaN, Infinity, -Infinity],
  edgeHalfLife: [0, -100, NaN, Infinity, -Infinity],
  reinforceGain: [-2, -1e-9, NaN, Infinity, -Infinity],
  difficultyReversionWeight: [-1, -1e-9, 1.0000001, 2, NaN, Infinity, -Infinity],
  difficultyReversionTarget: [NaN, Infinity, -Infinity],
  difficultyChangeWeight: [-1, -1e-9, NaN, Infinity, -Infinity],
  neutralDifficulty: [NaN, 0.999, 10.001],
}
for (const [name, values] of Object.entries(refused)) {
  for (const value of values) test(`${name} ${value} is refused`, () => assert.throws(() => dsr({ [name]: value }), (error) => error instanceof ArgumentRangeError && error.message.includes(`dsr.${name}`)))
}

const taken: [keyof DsrOptions, number][] = [
  ['decay', -1.2], ['initialStability', 5], ['stabilizationDecay', 0], ['spacingWeight', 0], ['spacingWeight', 700], ['difficultyWeight', 0], ['maxStability', 500], ['connectionBoost', 0], ['maxConnectionBoost', 1],
  ['edgeHalfLife', 50], ['reinforceGain', 0], ['difficultyReversionWeight', 0], ['difficultyReversionWeight', 1], ['difficultyReversionTarget', -4.77], ['difficultyReversionTarget', 3.22],
  ['difficultyReversionTarget', 0], ['difficultyReversionTarget', 100],
]
for (const [name, value] of taken) test(`${name} ${value} is taken`, () => assert.doesNotThrow(() => dsr({ [name]: value })))

test('the initial stability is the one that was set', () => {
  assert.equal(dsr({ initialStability: 5 }).initialStability, 5)
  assert.equal(dsr().initialStability, 20)
})

test('a misspelled option is refused', () => assert.throws(() => dsr({ halfLife: 5 } as DsrOptions), ArgumentError))

for (const decay of [-0.0005, -1e16]) test(`an exponent of ${decay} is refused, since it leaves no curve`, () => assert.throws(() => dsr({ decay }), ArgumentRangeError))

test('an exponent of ordinary size is still taken', () => close(dsr({ decay: -1.2 }).retrievability(stateOf({ age: 30, stability: 30 })), 0.5, 9))

test('the cutoff is about thirty times wider than that of an exponential curve', () => close(dsr().candidateCutoff(0.05) / (Math.log2(1 / 0.05) * 4), 30.77, 2))

test('an age that is no number does not poison a stored stability', () => close(dsr().reinforce(stateOf({ age: NaN, stability: 50 })).stability, 50, 9))

test('recalling again at once gains nothing', () => close(growing().reinforce(stateOf({ stability: 100 })).stability, 100, 9))

test('a more stable memory gains less for its size', () => {
  const gain = (size: number) => growing().reinforce(stateOf({ age: size, stability: size })).stability / size
  assert.ok(gain(10) > gain(400), `young ${gain(10)}, old ${gain(400)}`)
})

test('a nearly forgotten memory gains more than a fresh one', () => {
  const after = (age: number) => growing().reinforce(stateOf({ age, stability: 100 })).stability
  assert.ok(after(900) > after(1), `faded ${after(900)}, fresh ${after(1)}`)
})

test('harder material gains less', () => {
  const after = (difficulty: number) => growing().reinforce(stateOf({ age: 50, stability: 50, difficulty })).stability
  assert.ok(after(9) < after(5), `hard ${after(9)}, usual ${after(5)}`)
})

test('a difficulty that is no number or out of range is put right and not passed on', () => {
  const at = (difficulty: number) => growing().reinforce(stateOf({ age: 50, stability: 50, difficulty })), neutral = at(5), easiest = at(1), hardest = at(10)
  assert.ok(neutral.stability > 50, `it did not grow: ${neutral.stability}`)
  apart(easiest.stability, neutral.stability, 9)
  apart(hardest.stability, neutral.stability, 9)
  for (const [difficulty, expected] of [[NaN, neutral], [Infinity, neutral], [-Infinity, neutral], [-5, easiest], [1e9, hardest]] as const) {
    close(at(difficulty).stability, expected.stability, 9)
    close(at(difficulty).difficulty, expected.difficulty, 9)
  }
})

test('the derived grade comes from the state before the use', () => {
  const curve = growing({ difficultyChangeWeight: 0.5, difficultyReversionWeight: 0 }), state = stateOf({ age: 200 })
  assert.ok(curve.reinforce(state).stability > state.stability * 1.1, 'it has to grow a lot, or before and after are the same')
  const delta = -0.5 * (2 + 2 * curve.retrievability(state) - 3)
  close(curve.reinforce(state).difficulty, clamp(state.difficulty + (10 - state.difficulty) * delta / 9, 1, 10), 6)
})

test('a recall with little left raises the difficulty', () => {
  const curve = dsr({ difficultyReversionWeight: 0 }), faded = stateOf({ age: 400, difficulty: 1 })
  assert.ok(curve.retrievability(faded) < 0.5, `the setup has drifted: ${curve.retrievability(faded)}`)
  assert.ok(curve.reinforce(faded).difficulty > faded.difficulty)
})

test('a recall with much left lowers the difficulty', () => {
  const curve = dsr({ difficultyReversionWeight: 0 }), fresh = stateOf({ age: 1, stability: 100 })
  assert.ok(curve.retrievability(fresh) > 0.5, `the setup has drifted: ${curve.retrievability(fresh)}`)
  assert.ok(curve.reinforce(fresh).difficulty < fresh.difficulty)
})

test('a difficulty of 1 stays pinned, and the default moves', () => {
  const lowest = stateOf({ age: 1, difficulty: 1 })
  assert.ok(dsr().retrievability(lowest) > 0.499)
  close(dsr().reinforce(lowest).difficulty, 1, 9)
  assert.ok(dsr().reinforce({ ...lowest, difficulty: 5 }).difficulty < 5 - 1e-6)
})

test('the derived grade never becomes that of a lapse, however little is left', () => {
  const curve = dsr({ difficultyChangeWeight: 0.5, difficultyReversionWeight: 0 }), state = stateOf({ age: 1_000_000_000, stability: 1, difficulty: 1 }), left = curve.retrievability(state)
  assert.ok(left < 1e-4, `the setup has drifted: ${left}`)
  const grade = 2 + 2 * left
  assert.ok(grade >= 2)
  close(curve.reinforce(state).difficulty, clamp(1 + (10 - 1) * (-0.5 * (grade - 3)) / 9, 1, 10), 6)
})

test('a burst of recalls with no write between them does not move the difficulty', () => {
  let state = stateOf()
  for (let i = 0; i < 10; i++) state = dsr().reinforce(state)
  close(state.difficulty, 5, 9)
})

test('the difficulty never leaves the range from one to ten', () => {
  const curve = dsr({ difficultyChangeWeight: 50, difficultyReversionWeight: 1 })
  within(curve.reinforce(stateOf({ age: 1, stability: 1000, difficulty: 1 })).difficulty, 1, 10)
  within(curve.reinforce(stateOf({ age: 100_000, stability: 1, difficulty: 10 })).difficulty, 1, 10)
})

test('a difficulty of ten can come down again', () => {
  const { difficulty } = dsr().reinforce(stateOf({ age: 1, stability: 1000, difficulty: 10 }))
  assert.ok(difficulty < 10 && difficulty >= 1, `it came to ${difficulty}`)
})

test('both difficulty weights at zero turn the update off', () => {
  const curve = dsr({ difficultyChangeWeight: 0, difficultyReversionWeight: 0 })
  let state = stateOf({ age: 400, difficulty: 3.7 })
  for (let i = 0; i < 5; i++) state = curve.reinforce(state)
  close(state.difficulty, 3.7, 9)
})

test('difficultyChangeWeight alone at zero does not turn it off', () => apart(dsr({ difficultyChangeWeight: 0 }).reinforce(stateOf({ age: 400, difficulty: 3.7 })).difficulty, 3.7, 9))

test('an entry above the ceiling is frozen and not cut', () => close(growing().reinforce(stateOf({ age: 5000, stability: 100_000 })).stability, 100_000, 6))

test('the ceiling still caps growth from below it', () => close(growing({ maxStability: 100 }).reinforce(stateOf({ age: 1_000_000, stability: 99 })).stability, 100, 6))

test('a stability of zero is read and reinforced as the initial one', () => {
  const unset = dsr().reinforce(stateOf({ age: 5, stability: 0 })).stability
  assert.ok(unset > 0)
  close(unset, dsr().reinforce(stateOf({ age: 5, stability: dsr().initialStability })).stability, 9)
  const left = dsr().retrievability(stateOf({ age: 15, stability: 0 }))
  within(left, 0.01, 0.99)
  close(left, dsr().retrievability(stateOf({ age: 15, stability: dsr().initialStability })), 9)
})

test('the least stability that a store keeps reads as forgotten, and is past the cutoff', () => {
  assert.ok(dsr().retrievability(stateOf({ age: 1, stability: minimumStability })) < 0.5)
  assert.ok(1 / minimumStability > dsr().candidateCutoff(0.5))
})

/** What a use at age 200 adds. */
const gainOf = (links: { strength?: number; strengthAge?: number }) => growing().reinforce(stateOf({ age: 200, ...links })).stability - 20

test('a connected entry gains less per recall than an isolated one, since more of it is left', () => {
  assert.ok(growing().retrievability(stateOf({ age: 200, strength: 20 })) > growing().retrievability(stateOf({ age: 200 })), 'the setup has drifted')
  assert.ok(gainOf({ strength: 20 }) < gainOf({}))
})

test('one whose links went quiet gains more like an isolated one', () => {
  const quiet = gainOf({ strength: 20, strengthAge: 600 })
  assert.ok(quiet > gainOf({ strength: 20 }), 'the strength of its links did not fade')
  assert.ok(quiet < gainOf({}), 'a strength that has faded is weaker, and never none')
})

test('links of age zero count in full', () => {
  close(gainOf({ strength: 20, strengthAge: 0 }), gainOf({ strength: 20 }), 9)
  apart(gainOf({}), gainOf({ strength: 20 }), 9)
})

test('connectedness reaches the derived grade, and so the difficulty', () => {
  const curve = dsr({ difficultyReversionWeight: 0 }), isolated = stateOf({ age: 200 }), connected = { ...isolated, strength: 20 }
  assert.ok(curve.derivedGrade(connected)! > curve.derivedGrade(isolated)!)
  assert.ok(curve.reinforce(connected).difficulty < curve.reinforce(isolated).difficulty)
})

test('the boost by links has a limit for growth too', () => {
  close(gainOf({ strength: 1e9 }), gainOf({ strength: 1_000 }), 9)
  apart(gainOf({ strength: 100 }), gainOf({ strength: 1_000 }), 9)
})

test('derivedGrade is as documented, for the state before the use', () => {
  const state = stateOf({ age: 45, difficulty: 3 })
  close(dsr().derivedGrade(state)!, 2 + 2 * dsr().retrievability(state), 9)
})

test('there is no grade where nothing was written since the last use', () => assert.equal(dsr().derivedGrade(stateOf()), undefined))

test('derivedGrade is exactly what reinforce moves the difficulty by', () => {
  const curve = dsr({ difficultyChangeWeight: 0.5, difficultyReversionWeight: 0 }), state = stateOf({ age: 200, difficulty: 1 })
  close(curve.reinforce(state).difficulty, clamp(1 + (10 - 1) * (-0.5 * (curve.derivedGrade(state)! - 3)) / 9, 1, 10), 9)
})

test('an age that is not finite never gives a grade or a difficulty that is not', () => {
  for (const age of [NaN, Infinity, -Infinity]) {
    const state = stateOf({ age, recallCount: 1 }), grade = dsr().derivedGrade(state), { difficulty, stability } = dsr().reinforce(state)
    assert.ok(grade === undefined || Number.isFinite(grade), `age ${age} gave grade ${grade}`)
    assert.ok(Number.isFinite(difficulty), `age ${age} gave difficulty ${difficulty}`)
    within(difficulty, 1, 10)
    assert.ok(Number.isFinite(stability), `age ${age} gave stability ${stability}`)
  }
  assert.equal(dsr().derivedGrade(stateOf({ age: NaN, recallCount: 1 })), undefined)
})
