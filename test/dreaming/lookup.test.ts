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

test('lookup keeps the dream when no original fits beside a direct hit and prices headlines separately', async () => {
  const long = (text: string) => text + ' and so it went on through the whole of the long evening'.repeat(40)
  const first = long('Mira spoke of the lighthouse'), second = long('Mira drew the harbour')
  const dream = 'The keeper wants to repaint his boat', note = 'The keeper is called Tom'
  const { read, propose, journal } = await fixture([first, second, note])
  assert.ok(await journal.apply(await propose(topic(dream))))
  const graph = await (await read()).build()
  const query = { ...lookup, query: 'keeper repaint boat', limit: 5, charBudget: 500 }
  const full = await graph.recall(query)
  assert.deepEqual(full.items.map(i => i.content), [dream, note])
  assert.deepEqual(full.additions, [])
  assert.deepEqual(full.original.items, full.items)
  const alone = await graph.recall({ ...query, query: 'repaint boat' })
  assert.deepEqual(alone.items.map(i => i.content), [dream])
  const brief = await graph.recall({ ...query, detail: 'headline' })
  assert.deepEqual(brief.items.map(i => i.headline.slice(0, 10)), ['Mira spoke', 'The keeper'])
  assert.deepEqual(brief.additions.map(i => i.headline.slice(0, 9)), ['Mira drew'])
  assert.ok([...brief.items, ...brief.additions].every(i => i.content === undefined))
  const wide = await graph.recall({ ...query, charBudget: 5000 })
  assert.deepEqual(wide.items.map(i => i.content), [first, note])
})

test('a replacement cannot spend the space reserved for a later dream', async () => {
  const { read, propose, journal } = await fixture(['a'.repeat(50), 'b'.repeat(60), 'c'.repeat(50), 'd'.repeat(60)])
  assert.ok(await journal.apply(await propose(topic('harbour boat', 1, 2), topic('harbour', 3, 4))))
  const graph = await (await read()).build()
  const query = { ...lookup, query: 'harbour boat', limit: 2, charBudget: 52 }
  const ranked = await graph.index.recall(query), page = await graph.recall(query)
  assert.equal(ranked.items.length, 2)
  assert.deepEqual(page.items.map(i => i.content), ranked.items.map(i => i.content))
  assert.deepEqual(page.additions.map(i => i.content?.length), [50, 60])
})

test('matching replacements and additions carry passages at the requested length', async () => {
  const { read, propose, journal } = await fixture(['the lighthouse at the harbour', 'the harbour at night'])
  assert.ok(await journal.apply(await propose(topic('keeper boat harbour'))))
  const graph = await (await read()).build()
  const page = await graph.recall({ ...place, query: 'keeper boat harbour', lens: 'lookup', limit: 1, detail: 'matching', spanChars: 7 })
  assert.deepEqual([...page.items, ...page.additions].map(i => [i.content, i.span?.text]), [[undefined, 'harbour'], [undefined, 'harbour']])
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
  const snapshot = await read(), graph = await snapshot.build()
  for (const reading of ['refinements', 'both'] as const) {
    const index = await snapshot.build(reading)
    const query = { ...lookup, query: 'keep away', limit: 1, lens: 'wander' }
    const [seed] = (await index.recall(query)).items
    const page = await index.expand({ reference: seed!.reference, lens: 'wander', detail: 'full' })
    assert.deepEqual(page.items.map(i => i.content), [second, 'Party cake recipe has nuts'])
    assert.deepEqual(page.additions.map(i => i.content), reading === 'both' ? [first] : [])
    let last
    for await (const step of index.walk(query)) last = step
    assert.deepEqual(last!.additions.map(i => i.content), reading === 'both' ? [first] : [])
  }
  const page = await graph.recall({ ...lookup, query: 'keep away', limit: 5 })
  assert.deepEqual((await graph.index.recall({ ...lookup, query: 'keep away', limit: 5 })).items.map(i => i.content), [second])
  assert.deepEqual(page.items.map(i => i.content), ['Party cake recipe has nuts'])
  assert.deepEqual(page.additions.map(i => i.content), [first])
})

test('dream clients see the memory consumer and a missing client leaves a failed window', async () => {
  const { journal, book, provider, propose } = await fixture()
  const missing = await journal.dream(book, { ...classic, client: 'missing' })
  assert.deepEqual(missing.after.calls.map(c => [c.status, c.issue]), [['failed', 'Unknown dream client.']])
  provider.replies.push('bad json')
  const failed = await journal.dream(book, classic)
  assert.equal(failed.after.calls[0]!.issue, 'SyntaxError')
  const plan = await propose(topic('discovery'))
  assert.ok(provider.calls.length > 0 && provider.calls.every(c => c.consumer === 'memory'))
  assert.equal(plan.after.calls[0]!.issue, 'No provider attempt observed (possibly cached).')
})

test('dream failures retain the error name without the message or a thrown string', async () => {
  for (const failure of [new Error('private text'), new TypeError('private text'), { name: 'ClientError', message: 'private text' }, 'private text']) {
    const { journal, book } = await fixture(undefined, { ask: async () => { throw failure } })
    const plan = await journal.dream(book, classic)
    assert.deepEqual(plan.after.calls.map(c => [c.status, c.issue]), [['failed', typeof failure === 'string' ? 'Error' : failure.name]])
  }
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
