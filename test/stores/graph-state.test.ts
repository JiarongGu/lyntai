// How the graph of the stores in this process plans a change before it applies it, and takes back a failed attempt.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GraphNodeWrite } from '../../src/core/store.ts'
import { GraphState, isSameRecord, newChange } from '../../src/stores/graph-state.ts'
import type { GraphChange } from '../../src/stores/graph-state.ts'

const now = () => new Date('2026-09-23T12:00:00Z')
const write = (content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite => ({ engine: 'e', taskKey: 't', scope: 's', headline: 'h', content, grade: 'associative', initialStability: 3, advance: 1, ...more })
const contents = (graph: GraphState): string[] => graph.seed('e', 't', undefined, undefined, 10).map((node) => node.content)

function apply(graph: GraphState, change: GraphChange): number {
  graph.apply(change)
  return change.rows[0]!.after.record.id
}

test('a plan changes nothing until it is applied', () => {
  const graph = new GraphState(now)

  const change = graph.planUpsert(write('the deploy key rotates monthly'))

  assert.deepEqual(contents(graph), [])
  assert.equal(graph.totals('e').ordinal, 0)

  graph.apply(change)

  assert.deepEqual(contents(graph), ['the deploy key rotates monthly'])
  assert.equal(graph.totals('e').ordinal, 1)
})

test('a pair written twice in one plan strengthens twice', () => {
  const graph = new GraphState(now)
  const a = apply(graph, graph.planUpsert(write('alpha')))
  const b = apply(graph, graph.planUpsert(write('beta')))

  graph.apply(graph.planLink('e', [{ from: a, to: b, weight: 2 }, { from: a, to: b, weight: 3 }]))

  assert.equal(graph.get('e', a)!.strength, 5)
})

test('an entry touched twice in one plan counts both recalls', () => {
  const graph = new GraphState(now)
  const a = apply(graph, graph.planUpsert(write('alpha')))

  graph.apply(graph.planTouch('e', [{ id: a, stability: 4 }, { id: a, stability: 6 }]))

  const node = graph.get('e', a)!
  assert.deepEqual([node.recallCount, node.stability], [2, 6])
})

test('a refresh that changes only the state leaves the record the same', () => {
  const graph = new GraphState(now)
  graph.apply(graph.planUpsert(write('alpha', { metadata: { k: 'v' } })))

  const { before, after } = graph.planUpsert(write('alpha', { headlineStated: false, gradeStated: false, metadata: { k: 'v' } })).rows[0]!

  assert.ok(isSameRecord(before!.record, after.record))
  assert.notDeepEqual(before!.state, after.state)
})

test('an attempt that fails leaves everything as it was, and one within it only what it did itself', () => {
  const graph = new GraphState(now)
  const a = apply(graph, graph.planUpsert(write('alpha')))
  const b = apply(graph, graph.planUpsert(write('beta')))
  graph.apply(graph.planLink('e', [{ from: a, to: b, note: 'since the start' }]))
  graph.apply(graph.planSubjects('e', a, ['letters']))
  graph.apply(graph.planNote('e', 't', 'seen', 'one'))
  const before = { all: graph.export('e', 't', undefined), notes: graph.notes('e', 't', ''), highest: graph.highest, totals: graph.totals('e') }

  assert.throws(() => graph.attempt(() => {
    apply(graph, graph.planUpsert(write('gamma')))
    graph.apply(graph.planLink('e', [{ from: b, to: a, symmetric: true }]))
    graph.apply(graph.planTouch('e', [{ id: b, stability: 9 }]))
    graph.apply(graph.planNote('e', 't', 'seen', undefined))
    graph.apply(graph.planRemove([a]))
    assert.deepEqual(contents(graph), ['gamma', 'beta'])
    throw new Error('no')
  }), /no/)

  assert.deepEqual({ all: graph.export('e', 't', undefined), notes: graph.notes('e', 't', ''), highest: graph.highest, totals: graph.totals('e') }, before)
  assert.equal(graph.find('e', 't', 's', 'alpha', undefined)!.id, a)
  assert.equal(graph.find('e', 't', 's', 'gamma', undefined), undefined)

  graph.attempt(() => {
    graph.apply(graph.planNote('e', 't', 'seen', 'two'))
    assert.throws(() => graph.attempt(() => { graph.apply(graph.planRemove([a, b])); throw new Error('no') }), /no/)
  })
  assert.deepEqual([contents(graph).length, graph.notes('e', 't', '')], [2, [{ name: 'seen', value: 'two' }]])
})

test('the entry before is found across gaps in the numbers, however wide', () => {
  const graph = new GraphState(now)
  for (let i = 0; i < 40; i++) {
    // numbers set aside, more of them each time, up to far more than there are entries
    if (i % 8 === 7) graph.apply({ ...newChange(), reserved: graph.highest + 3 ** i % 100_003 })
    apply(graph, graph.planUpsert(write(`entry ${i}`, { taskKey: i % 5 === 4 ? 'other' : 't', scope: i % 3 === 0 ? 'a' : 'b', metadata: { thread: String(i % 4) } })))
  }
  graph.apply(graph.planRemove([2, 3, 4, 7]))
  const rows = [...graph.rows()].map((row) => row.record), ids = rows.map((record) => record.id)
  for (const beforeId of [0, 1, ...ids.flatMap((id) => [id, id + 1]), graph.highest + 5, Infinity]) {
    for (const scope of [undefined, 'a', 'b', 'none']) for (const thread of [undefined, '1', 'none']) {
      const before = rows.filter((r) => r.id < beforeId && r.taskKey === 't' && (scope === undefined || r.scope === scope) && (thread === undefined || r.metadata?.thread === thread)).map((r) => r.id)
      const found = graph.preceding('e', 't', { beforeId, ...(scope !== undefined && { scope }), ...(thread !== undefined && { metadataKey: 'thread', metadataValue: thread }) })
      assert.equal(found?.id, before.length === 0 ? undefined : Math.max(...before), `${beforeId} ${scope} ${thread}`)
    }
  }
})
