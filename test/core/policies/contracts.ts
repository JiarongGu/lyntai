// What every policy has to keep to, whoever wrote it. Call one of these in a test file with a policy of your own.

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Aging, Annotate, Forgetting, Ranking, Retention, Salience, SalienceContext, Verify } from '../../../src/core/policies/index.ts'
import { isSameSignals } from '../../../src/core/signals.ts'
import { candidateOf, close, stateOf, within, writeOf } from './helpers.ts'

/** `growing` is the curve with its growth turned on, where that is off by default. */
export function forgettingContract(name: string, make: () => Forgetting, growing: () => Forgetting = make): void {
  describe(`${name} keeps the contract of a forgetting curve`, () => {
    const curve = make(), stability = curve.initialStability

    test('retrievability is a probability', () => {
      for (const age of [0, 1, 7, 30, 365, 3650]) within(curve.retrievability(stateOf({ age, stability })), 0, 1)
    })
    test('it is one at zero age', () => close(curve.retrievability(stateOf({ stability })), 1, 9))
    test('it never increases with age', () => {
      let previous = 1
      for (let age = 0; age <= 400; age += 5) {
        const left = curve.retrievability(stateOf({ age, stability }))
        assert.ok(left <= previous + 1e-12, `it rose at age ${age}: ${left} > ${previous}`)
        previous = left
      }
    })
    test('reinforcement never shortens a memory', () => {
      const grown = growing(), state = stateOf({ age: 1, stability: grown.initialStability })
      assert.ok(grown.reinforce(state).stability >= state.stability)
      for (const age of [0, 1, 30, 5000]) {
        const after = grown.reinforce(stateOf({ age, stability: 1e6 })).stability
        assert.ok(after >= 1e6, `a stability above the ceiling came back as ${after} at age ${age}: a ceiling caps growth and never cuts`)
      }
    })
    test('stability is the age at which one half is left', () => {
      for (const stability of [0.5, 1, 7, 20, 30, 365, 3650]) close(curve.retrievability(stateOf({ age: stability, stability })), 0.5, 9)
    })
    test('reinforcement leaves every field that it does not own unchanged', () => {
      const state = stateOf({ age: 30, recallCount: 3, stability, strength: 12, strengthAge: 5, signals: { difficulty: 3 } })
      const { stability: _, difficulty: __, ...after } = curve.reinforce(state), { stability: ___, difficulty: ____, ...before } = state
      assert.deepEqual(after, before)
      assert.ok(isSameSignals(after.signals, state.signals))
    })
    test('candidateCutoff covers every entry that is still above the floor', () => {
      const cutoff = curve.candidateCutoff(0.05)
      for (const stability of [0.5, 1, 7, 30, 365, 3650]) {
        for (const age of [0, 1, 3, 7, 14, 30, 90, 365, 1000, 5000]) {
          for (const strength of [0, 1, 5, 25, 100, 10_000]) {
            const left = curve.retrievability(stateOf({ age, stability, strength }))
            if (left >= 0.05) assert.ok(age / stability <= cutoff, `an entry with ${left} left (age ${age}, stability ${stability}, strength ${strength}) is outside ${cutoff}`)
          }
        }
      }
    })
    test('an unbounded cutoff is still correct', () => assert.ok(curve.candidateCutoff(0) > 0))
    test('connectedness never lowers retrievability', () => {
      for (const age of [1, 7, 30, 365]) assert.ok(curve.retrievability(stateOf({ age, stability, strength: 20 })) >= curve.retrievability(stateOf({ age, stability })), `it did at age ${age}`)
    })
  })
}

export function retentionContract(name: string, make: () => Retention): void {
  describe(`${name} keeps the contract of a retention`, () => {
    const retention = make(), most = retention.maxStabilityFactor
    const states = [
      stateOf({ stability: 10 }), stateOf({ age: 1000, recallCount: 50, stability: 10 }), ...[1, 3, 1e9, NaN, -4].map((salience) => stateOf({ stability: 10, signals: { salience } })),
    ]

    test('its declared maximum is finite and at least one', () => assert.ok(Number.isFinite(most) && most >= 1, `it declares ${most}`))
    test('the factor is finite and never shortens a stability', () => {
      for (const state of states) assert.ok(Number.isFinite(retention.stabilityFactor(state)) && retention.stabilityFactor(state) >= 1, `it gave ${retention.stabilityFactor(state)}`)
    })
    test('the factor never exceeds the declared maximum', () => {
      for (const state of states) assert.ok(retention.stabilityFactor(state) <= most, `it gave ${retention.stabilityFactor(state)}, and prune allows for ${most}`)
    })
    test('the factor does not depend on age', () => {
      const young = stateOf({ recallCount: 3, stability: 10, signals: { salience: 2.5 } })
      close(retention.stabilityFactor({ ...young, age: 10_000 }), retention.stabilityFactor(young), 12)
    })
    test('it is a pure function of the state', () => {
      for (const state of states) close(retention.stabilityFactor(state), retention.stabilityFactor(state), 12)
    })
    test('it has a name', () => assert.notEqual(retention.name.trim(), ''))
  })
}

export function agingContract(name: string, make: () => Aging): void {
  describe(`${name} keeps the contract of an aging`, () => {
    test('an age is finite and not negative', () => {
      const aging = make()
      for (const [ordinal, volume, elapsedDays] of [[0, 0, 0], [1, 10, 0.5], [1_000, 5_000_000, 3_650], [0.5, 0.25, 0.125]] as const) {
        const age = aging.age({ ordinal, volume, elapsedDays })
        assert.ok(Number.isFinite(age) && age >= 0, `it gave ${age} for ${ordinal}, ${volume}, ${elapsedDays}`)
      }
    })
    test('a sample of zeros is no age', () => close(make().age({ ordinal: 0, volume: 0, elapsedDays: 0 }), 0, 9))
    test('the age never goes back as the sample grows', () => {
      const aging = make()
      let previous = -Infinity
      for (let step = 0; step <= 5; step++) {
        const age = aging.age({ ordinal: step, volume: step * 100, elapsedDays: step * 1.5 })
        assert.ok(age >= previous, `it went back at step ${step}: ${age} < ${previous}`)
        previous = age
      }
    })
    test('a derivable one is a pure function of the sample', () => {
      const aging = make(), sample = { ordinal: 7, volume: 700, elapsedDays: 3.5 }
      if (aging.kind !== 'derivable') return
      const first = aging.age(sample)
      for (let i = 0; i < 5; i++) aging.advance(writeOf(`unrelated write ${i}`, { taskKey: 'other-task' }), 'other-engine')
      close(aging.age(sample), first, 9)
    })
    test('it advances for each engine by itself', () => {
      const write = writeOf('some content of a stable length'), interleaved = make(), isolated = make()
      interleaved.advance(write, 'engine-a')
      for (let i = 0; i < 5; i++) interleaved.advance(write, 'engine-b')
      const beside = interleaved.advance(write, 'engine-a')
      isolated.advance(write, 'engine-a')
      const alone = isolated.advance(write, 'engine-a')
      assert.ok(Number.isFinite(beside.position) && Number.isFinite(beside.encoding))
      close(beside.position, alone.position, 9)
      close(beside.encoding, alone.encoding, 9)
    })
  })
}

/** `ceiling` is the most salience it may give. */
export function salienceContract(name: string, make: () => Salience, ceiling = 4): void {
  describe(`${name} keeps the contract of a salience`, () => {
    const salience = make(), write = writeOf('some material of a stable length')
    const contexts: SalienceContext[] = ([[0, 0], [0, 100], [1, 100], [0.5, 5], [NaN, 100], [-5, 100], [5, 100]] as const).map(([novelty, comparableCount]) => ({ engine: 'engine', novelty, comparableCount, similarCount: 0 }))
    const all = contexts.map((context) => ({ context, signals: salience.signals(write, context) }))

    test('every signal it writes is finite', () => {
      for (const { signals } of all) for (const [signal, value] of Object.entries(signals)) assert.ok(Number.isFinite(value), `it wrote ${signal} ${value}`)
    })
    test('a reported salience is at least neutral', () => {
      for (const { signals } of all) assert.ok((signals.salience ?? 1) >= 1, `it gave ${signals.salience}`)
    })
    test('a reported salience never exceeds its configured ceiling', () => {
      for (const { signals } of all) assert.ok((signals.salience ?? 1) <= ceiling, `it gave ${signals.salience}, above ${ceiling}`)
    })
    test('its provenance is exactly one bit', () => {
      const { provenance } = salience
      assert.ok(Number.isSafeInteger(provenance) && provenance > 0 && 2 ** Math.round(Math.log2(provenance)) === provenance, `it declares ${provenance}`)
    })
    test('it is a pure function of the write and the context', () => {
      for (const { context, signals } of all) assert.ok(isSameSignals(salience.signals(write, context), signals))
    })
    test('a neutral judgement is written as nothing rather than as one', () => {
      for (const { signals } of all) if (Object.keys(signals).length > 0) assert.notEqual(signals.salience ?? 1, 1)
    })
  })
}

export function rankingContract(name: string, ranking: Ranking): void {
  describe(`${name} keeps the contract of a ranking`, () => {
    const context = { limit: 10, engine: 'contract' }, idsOf = (ranked: ReturnType<Ranking>) => ranked.map(({ candidate }) => candidate.node.id)
    const isFinite = (ranked: ReturnType<Ranking>) => { for (const { score, candidate } of ranked) assert.ok(Number.isFinite(score), `candidate ${candidate.node.id} scored ${score}`) }

    test('the order does not depend on the order it was given', () => {
      const found = [1, 2, 3, 4].map((id) => candidateOf(id))
      assert.deepEqual(idsOf(ranking(found.toReversed(), context)), idsOf(ranking(found, context)))
    })
    test('scores come best first', () => {
      const ranked = ranking([candidateOf(1, { relevance: 0.2 }), candidateOf(2, { relevance: 0.9 }), candidateOf(3, { relevance: 0.5 })], context)
      assert.notEqual(ranked.length, 0)
      for (let i = 1; i < ranked.length; i++) assert.ok(ranked[i - 1]!.score >= ranked[i]!.score, `position ${i - 1} is below position ${i}`)
    })
    test('it returns a part of what it was given, each once', () => {
      const ids = idsOf(ranking([1, 2, 3, 4, 5].map((id) => candidateOf(id)), context))
      assert.ok(ids.every((id) => [1, 2, 3, 4, 5].includes(id)))
      assert.equal(new Set(ids).size, ids.length)
    })
    test('no candidates rank to none', () => assert.deepEqual(ranking([], context), []))
    test('no returned score is anything but a finite number', () => {
      const signals = { salience: NaN }
      const ranked = ranking([candidateOf(1, { retrievability: NaN, signals }), candidateOf(2, { signals }), candidateOf(3, { retrievability: 0.8, signals }), candidateOf(4, { retrievability: 0.6, signals })], context)
      isFinite(ranked)
      assert.ok(!idsOf(ranked).includes(1))
      assert.notEqual(ranked.length, 0)
    })
    test('an infinite relevance does not empty a healthy recall', () => {
      const ranked = ranking([candidateOf(1, { relevance: Infinity }), ...[0.9, 0.5, 0.1].map((value, i) => candidateOf(i + 2, { relevance: value, retrievability: value }))], context)
      isFinite(ranked)
      assert.ok(!idsOf(ranked).includes(1))
      assert.notEqual(ranked.length, 0)
    })
    test('finite values whose score overflows do not empty a healthy recall', () => {
      const ranked = ranking([candidateOf(1, { relevance: 1e308, retrievability: 1e308 }), ...[0.9, 0.8, 0.7].map((value, i) => candidateOf(i + 2, { relevance: value, retrievability: value }))], context)
      isFinite(ranked)
      for (const id of [2, 3, 4]) assert.ok(idsOf(ranked).includes(id), `${id} is gone`)
    })
  })
}

/** The same policy with a model that answers, one that fails, one that gives up by itself, and one that a caller can stop. */
export interface Behaviours<T> {
  working: T
  failing: T
  timingOut: T
  /** Defaults to `working`. */
  stoppable?: T
}

const stopped = { signal: AbortSignal.abort() }
const isAbort = (error: unknown): boolean => error instanceof Error && error.name === 'AbortError'

export function annotateContract(name: string, { working, failing, timingOut, stoppable = working }: Behaviours<Annotate>): void {
  describe(`${name} keeps the contract of an annotator`, () => {
    const request = { write: writeOf('my spouse is Alice'), recent: [], known: [] }
    const hasNoOpinion = async (annotate: Annotate, recent: string[] = []) => assert.deepEqual(await annotate({ ...request, recent }), { subjects: [], answered: false })

    test('it always gives a list of subjects', async () => assert.ok(Array.isArray((await working(request)).subjects)))
    test('it takes a first write with no context at all', async () => assert.ok(Array.isArray((await working({ ...request, recent: [], known: [] })).subjects)))
    test('one that fails has no opinion and does not throw', () => hasNoOpinion(failing, ['she works at a hospital']))
    test('one that gives up by itself has no opinion', () => hasNoOpinion(timingOut))
    test('stopping the call is passed on and is no lack of opinion', () => assert.rejects(stoppable(request, stopped), isAbort))
  })
}

/** `beyond` answers with more than it was shown, `repeating` names one candidate twice. Both default to `working`. */
export function verifyContract(name: string, { working, failing, timingOut, stoppable = working, beyond = working, repeating = working }: Behaviours<Verify> & { beyond?: Verify; repeating?: Verify }): void {
  describe(`${name} keeps the contract of a judge`, () => {
    const query = 'where is the review?', candidates = [
      { id: '1', headline: 'the review will be held in the small meeting room', relevance: 0 }, { id: '2', headline: 'the review covers last quarter\'s numbers', relevance: 0 },
      { id: '3', headline: 'the small meeting room was repainted last year', relevance: 0 },
    ]
    const hasNoOpinion = async (verify: Verify) => {
      const { judged, relevantIds } = await verify({ query, candidates })
      assert.equal(judged, false, 'a failure would be noted as nothing being relevant')
      assert.deepEqual(relevantIds, [])
    }

    test('it always gives a list of IDs', async () => assert.ok(Array.isArray((await working({ query, candidates })).relevantIds)))
    test('every ID it returns was one it was shown', async () => {
      for (const id of (await beyond({ query, candidates })).relevantIds) assert.ok(candidates.some((shown) => shown.id === id), `it returned ${id}`)
    })
    test('it names no candidate twice', async () => {
      const { relevantIds } = await repeating({ query, candidates })
      assert.equal(new Set(relevantIds).size, relevantIds.length)
    })
    test('it has no opinion of no candidates', async () => {
      const { judged, relevantIds } = await working({ query: 'anything', candidates: [] })
      assert.equal(judged, false)
      assert.deepEqual(relevantIds, [])
    })
    test('one that fails has no opinion, which is not that nothing is relevant', () => hasNoOpinion(failing))
    test('one that gives up by itself has no opinion', () => hasNoOpinion(timingOut))
    test('stopping the call is passed on and is no lack of opinion', () => assert.rejects(stoppable({ query, candidates }, stopped), isAbort))
  })
}
