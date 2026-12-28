// What the tests of the policies are made with.

import assert from 'node:assert/strict'
import type { Log, Notice } from '../../../src/core/models.ts'
import type { MemoryWrite, SeedRank } from '../../../src/core/records.ts'
import type { Candidate, DecayState } from '../../../src/core/policies/index.ts'
import type { GraphNode } from '../../../src/core/store.ts'

/** Equal to this many decimals. */
export function close(actual: number, expected: number, digits: number, message = ''): void {
  assert.ok(Math.abs(actual - expected) <= 0.5 * 10 ** -digits, `${message} ${actual} is not ${expected} to ${digits} decimals`)
}
export function apart(actual: number, other: number, digits: number): void {
  assert.ok(Math.abs(actual - other) > 0.5 * 10 ** -digits, `${actual} is ${other} to ${digits} decimals`)
}
export function within(value: number, min: number, max: number, message = ''): void {
  assert.ok(value >= min && value <= max, `${message} ${value} is not from ${min} to ${max}`)
}

export const stateOf = (state: Partial<DecayState> = {}): DecayState => ({ age: 0, recallCount: 0, stability: 20, difficulty: 5, strength: 0, strengthAge: 0, signals: {}, ...state })

export const writeOf = (content = 'a note', write: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 't', scope: 's', content, ...write })

const none = { ordinal: 0, volume: 0, elapsedDays: 0 }
export const nodeOf = (id: number, node: Partial<GraphNode> = {}): GraphNode => ({
  id, engine: 'e', taskKey: 't', scope: 's', headline: `headline ${id}`, content: `content ${id}`, grade: 'associative', createdAt: new Date(0), recallCount: 0, stability: 20, difficulty: 5, age: 0, ages: none,
  relevance: 1, matched: true, degree: 0, strength: 0, strengthAge: 0, strengthAges: none, signals: {}, provenanceRetrievability: 0, provenanceSalience: 0, ...node,
})

export const candidateOf = (id: number, { retrievability = 1, hop = 0, ranks = [], ...node }: { retrievability?: number; hop?: number; ranks?: SeedRank[] } & Partial<GraphNode> = {}): Candidate =>
  ({ node: nodeOf(id, node), retrievability, hop, ranks })

/** A clock that is set by hand. */
export function clockAt(at: string) {
  let now = Date.parse(at)
  return { now: () => new Date(now), advance: ({ days = 0, hours = 0, minutes = 0, seconds = 0 }) => { now += (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000 } }
}

/** A log that keeps what it is told. */
export function heard() {
  const notices: Notice[] = [], log: Log = (notice) => { notices.push(notice) }
  return { log, notices }
}

/** The same numbers in every run, from 0 up to 1. */
export function numbersFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 2 ** 32
  }
}
