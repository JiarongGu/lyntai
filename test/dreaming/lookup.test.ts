import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classic, fixture, place, topic } from './provider.ts'

const lookup = { ...place, lens: 'lookup', detail: 'full' } as const

test('a replacement uses one slot and keeps a direct hit, with two more originals beside the page', async () => {
  const { read, propose, journal } = await fixture(['first', 'second', 'third', 'fourth', 'discovery details'])
  assert.ok(await journal.apply(await propose(topic('discovery', 1, 2, 3, 4))))
  const graph = await (await read()).build()
  const query = { ...lookup, query: 'discovery', limit: 2 }
  const page = await graph.recall(query)
  assert.deepEqual((await graph.index.recall(query)).items.map(i => i.content).sort(), ['discovery', 'discovery details'])
  assert.deepEqual(page.items.map(i => i.content).sort(), ['discovery details', 'first'])
  assert.deepEqual(page.additions.map(i => i.content), ['second', 'third'])
  await assert.rejects(graph.recall({ ...query, limit: -1 }, { blend: { lens: 'wander', count: 1 } }))
})

test('additions have a separate 1600 character budget and pass over a citation too long for it', async () => {
  const { read, propose, journal } = await fixture(['one', 'x'.repeat(1601), 'y'.repeat(1600), 'last'])
  assert.ok(await journal.apply(await propose(topic('discovery', 1, 2, 3, 4))))
  const graph = await (await read()).build()
  const page = await graph.recall({ ...lookup, query: 'discovery', limit: 1, charBudget: 3 })
  assert.deepEqual(page.items.map(i => i.content), ['one'])
  assert.deepEqual(page.additions.map(i => i.content), ['y'.repeat(1600)])
})

test('a folded parent with no surviving sources remains evidence alongside a new note', async () => {
  const { journal, provider, add, book, read } = await fixture(['Ann allergic to walnuts', 'Ann carries an epipen'])
  const first = 'Ann has a walnut allergy and an epipen', second = 'Keep the party cake away from Ann'
  provider.propose(topic(first))
  provider.check({ id: 1, support: [[1, 2]], contradicts: false, wrongSpeaker: false, misattributed: false, kept: [1, 2] })
  assert.ok(await journal.apply(await journal.dream(book, { ...classic, check: 'hard', deleteOriginals: true })))
  await add('Party cake recipe has nuts')
  provider.propose(topic(second))
  assert.ok(await journal.apply(await journal.dream(book, { ...classic, check: false })))
  const graph = await (await read()).build()
  const page = await graph.recall({ ...lookup, query: 'keep away', limit: 5 })
  assert.deepEqual((await graph.index.recall({ ...lookup, query: 'keep away', limit: 5 })).items.map(i => i.content), [second])
  assert.deepEqual(page.items.map(i => i.content), ['Party cake recipe has nuts'])
  assert.deepEqual(page.additions.map(i => i.content), [first])
})

test('dream clients see the memory consumer and a missing client leaves a failed window', async () => {
  const { journal, book, provider, propose } = await fixture()
  const missing = await journal.dream(book, { ...classic, client: 'missing' })
  assert.deepEqual(missing.after.calls.map(c => [c.status, c.issue]), [['failed', 'KeyNotFoundException']])
  provider.replies.push('bad json')
  const failed = await journal.dream(book, classic)
  assert.equal(failed.after.calls[0]!.issue, 'JsonReaderException')
  const plan = await propose(topic('discovery'))
  assert.ok(provider.calls.length > 0 && provider.calls.every(c => c.consumer === 'memory'))
  assert.equal(plan.after.calls[0]!.issue, 'No provider attempt observed (possibly cached).')
})

test('cancelled apply and undo leave the active generation unchanged', async () => {
  const { journal, book, read, propose } = await fixture()
  const plan = await propose(topic('discovery')), cancel = { signal: AbortSignal.abort() }
  await assert.rejects(journal.apply(plan, cancel), { name: 'AbortError' })
  assert.equal((await read()).active, undefined)
  assert.ok(await journal.apply(plan))
  await assert.rejects(journal.undo(book, plan.after.id, (await read()).revision, cancel), { name: 'AbortError' })
  assert.equal((await read()).active!.id, plan.after.id)
})
