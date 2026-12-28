// What lengthens the stability of an entry beside its use, and how several of these are combined and held to their bounds.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dsr, modulated, multipliedRetention, salienceRetention, structuralSalience, type Forgetting, type Retention, type RetentionComposition } from '../../../src/core/policies/index.ts'
import { isModulated } from '../../../src/core/policies/retention.ts'
import { forgettingContract, retentionContract } from './contracts.ts'
import { apart, close, numbersFrom, stateOf, within, writeOf } from './helpers.ts'

/** A curve that is easy to work out by hand. */
const inner: Forgetting = {
  initialStability: 20,
  provenance: 2 ** 32,
  retrievability: (state) => {
    const stability = state.stability > 0 ? state.stability : 20
    return state.age <= 0 ? 1 : Math.min(Math.max(2 ** (-state.age / (state.strength <= 0 ? stability : stability * Math.min(1 + 0.5 * Math.log(1 + state.strength), 4))), 0), 1)
  },
  reinforce: (state) => state,
  derivedGrade: (state) => (state.age <= 0 ? undefined : 3.14),
  candidateCutoff: (floor) => (floor <= 0 || floor > 1 ? Infinity : Math.log2(1 / floor) * 4),
}
const fixed = (factor: number, maxStabilityFactor = factor): Retention => ({ name: 'fixed', maxStabilityFactor, stabilityFactor: () => factor })
const old = stateOf({ age: 40 })

forgettingContract('modulated', () => modulated(inner, [salienceRetention()]))
retentionContract('salienceRetention', () => salienceRetention())

test('with no retentions it is the inner curve exactly', () => {
  const curve = modulated(inner, []), state = stateOf({ age: 30 })
  assert.equal(curve.retrievability(state), inner.retrievability(state))
  assert.equal(curve.candidateCutoff(0.1), inner.candidateCutoff(0.1))
  assert.equal(curve.initialStability, inner.initialStability)
  assert.equal(curve.provenance, inner.provenance)
})

test('a retention lengthens the half-life, so more is left', () => {
  close(inner.retrievability(old), 0.25, 6)
  close(modulated(inner, [fixed(2)]).retrievability(old), 0.5, 6)
})

test('retentions multiply', () => close(modulated(inner, [fixed(2), fixed(2)]).retrievability(old), 2 ** -0.5, 6))

test('multipliedRetention multiplies, and the product of none is one', () => {
  assert.equal(multipliedRetention([]), 1)
  close(multipliedRetention([2, 3]), 6, 9)
})

test('another composition changes the combined factor', () => {
  const retentions = [fixed(2, 3), fixed(3, 3)], highest: RetentionComposition = (factors) => (factors.length === 0 ? 1 : Math.max(...factors))
  const multiplied = modulated(inner, retentions, multipliedRetention), maxed = modulated(inner, retentions, highest)
  close(multiplied.retrievability(old), 2 ** (-40 / 120), 9)
  close(maxed.retrievability(old), 2 ** (-40 / 60), 9)
  assert.notEqual(multiplied.retrievability(old), maxed.retrievability(old))
  close(maxed.candidateCutoff(0.05) * 3, multiplied.candidateCutoff(0.05), 9)
})

/** Gives one factor for the declared maxima, which are all 3 here, and another for what an entry has. */
const split = (declared: number, applied: number): RetentionComposition => (factors) => (factors.length > 0 && factors.every((factor) => factor === 3) ? declared : applied)

for (const bad of [NaN, Infinity, 0.25, -4]) {
  test(`a combined factor of ${bad} neither widens nor applies anything`, () => {
    const curve = modulated(inner, [fixed(2, 3)], split(bad, bad))
    close(curve.retrievability(old), inner.retrievability(old), 9)
    close(curve.candidateCutoff(0.05), inner.candidateCutoff(0.05), 9)
    assert.notEqual(modulated(inner, [fixed(2, 3)], split(3, 2)).retrievability(old), inner.retrievability(old))
  })
}

test('a combined factor above the declared product is held to it', () => {
  const curve = modulated(inner, [fixed(2, 3)], split(4, 100))
  close(curve.retrievability(old), 2 ** (-40 / 80), 9)
  close(curve.candidateCutoff(0.05), inner.candidateCutoff(0.05) * 4, 9)
})

test('a retention may not shorten a half-life', () => {
  const curve = modulated(inner, [fixed(0.25)])
  close(curve.retrievability(old), inner.retrievability(old), 6)
  close(curve.candidateCutoff(0.1), inner.candidateCutoff(0.1), 6)
})

test('a retention that declares no finite maximum widens nothing', () => {
  const curve = modulated(inner, [fixed(2, NaN)])
  close(curve.candidateCutoff(0.1), inner.candidateCutoff(0.1), 6)
  assert.ok(Number.isFinite(curve.candidateCutoff(0.1)))
  close(curve.retrievability(old), inner.retrievability(old), 6)
})

test('a retention that gives more than it declares is held to what it declared', () => close(modulated(inner, [fixed(8, 2)]).retrievability(old), modulated(inner, [fixed(2, 2)]).retrievability(old), 6))

test('the cutoff widens by the product of the declared maxima', () => close(modulated(inner, [fixed(1, 2), fixed(1, 3)]).candidateCutoff(0.05), inner.candidateCutoff(0.05) * 6, 6))

test('reinforce works on the stored stability and not on the lengthened one', () => assert.deepEqual(modulated(inner, [fixed(4)]).reinforce(stateOf()), inner.reinforce(stateOf())))

test('the derived grade is that of the inner curve for the stored state', () => {
  assert.equal(modulated(inner, [fixed(4)]).derivedGrade(stateOf({ age: 5 })), 3.14)
  assert.equal(modulated(inner, [fixed(4)]).derivedGrade(stateOf()), undefined)
})

test('the cutoff is never narrower than the lengthened curve needs', () => {
  const curve = modulated(inner, [fixed(3), fixed(2)]), next = numbersFrom(20260809)
  for (const floor of [0.5, 0.25, 0.1, 0.05, 0.01]) {
    const cutoff = curve.candidateCutoff(floor)
    for (let i = 0; i < 2000; i++) {
      const stability = 0.5 + next() * 500, age = next() * 5000, state = stateOf({ age, recallCount: Math.floor(next() * 20), stability, strength: next() * 50, strengthAge: next() * 200 })
      if (curve.retrievability(state) >= floor) assert.ok(age / stability <= cutoff, `age ${age} over ${stability} is past ${cutoff}, and would be deleted above the floor ${floor}`)
    }
  }
})

test('a curve tells whether it is modulated already', () => {
  assert.ok(isModulated(modulated(inner, [])))
  assert.ok(!isModulated(dsr()))
})

test('salience lengthens in proportion and stops at its bound', () => {
  const retention = salienceRetention(), at = (salience?: number) => retention.stabilityFactor(stateOf({ signals: salience === undefined ? {} : { salience } }))
  close(at(), 1, 6)
  close(at(3), 3, 6)
  within(at(1e9), 1, retention.maxStabilityFactor)
})

test('an entry with no signals is left alone', () => close(salienceRetention().stabilityFactor(stateOf({ age: 10 })), 1, 6))

test('salience and its retention have one bound from the same options', () => {
  const options = { maxSalience: 7, noveltyWeight: 100 }
  close(salienceRetention(options).maxStabilityFactor, 7, 6)
  close(structuralSalience(options).signals(writeOf('x'), { engine: 'e', novelty: 1, comparableCount: 50, similarCount: 0 }).salience!, 7, 6)
  apart(salienceRetention().maxStabilityFactor, 7, 6)
})
