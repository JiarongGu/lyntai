// Each part of the memory put in the place of the usual one, or added beside it, without a change to the memory itself.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  associations, blend, byCalendar, byKind, everything, wander, bySequence, derivedFirst, fusion, identifiers, inBursts, lookup, openMemory, paced, perLength, perWrite, powerLaw, product, SqliteStore, subjectsBy, together, usualChannels, usualLinking, usualRanking, words,
  type Channel, type Linking, type MemoryOptions, type Ranking,
} from '../src/index.ts'
import { day, embedder, home, ids, memoryOf } from './help.ts'

test('a channel of yours finds beside the usual ones, and can be asked for alone', async (t) => {
  const phones: Channel = { name: 'phones', find: ({ query, among, store }) => (/\d{3}/.test(query ?? '') ? store.list(among).filter((n) => n.metadata?.phone?.endsWith(query!.match(/\d{3}/)![0])).map((n) => ({ id: n.id, relevance: 1 })) : []) }
  const memory = memoryOf(t, { channels: [...usualChannels(), phones] })
  await memory.remember({ ...home, content: 'Room 512 is locked.' })
  const { id } = await memory.remember({ ...home, content: 'Otto fixes boilers.', metadata: { phone: '0170 88512' } })
  const found = async (channels?: string[]) => ids((await memory.recall({ taskKey: 'me', query: '512', channels, lens: 'lookup' })).items)
  assert.deepEqual([(await found()).sort(), await found(['phones'])], [[id - 1, id], [id]])
})

test('a channel can wait for something before the memory is read, and one that fails costs its own finds alone', async (t) => {
  const told: string[] = [], slow: Channel = { name: 'elsewhere', prepare: async (query) => (query === 'stove' ? [1] : Promise.reject(new Error('down'))), find: ({ prepared }) => ((prepared as number[] | undefined) ?? []).map((id) => ({ id, relevance: 1 })) }
  const broken: Channel = { name: 'broken', find: () => { throw new Error('broken') } }
  const memory = memoryOf(t, { channels: [words(), slow, broken], onModelError: (error, during) => told.push(`${during}: ${(error as Error).message}`) })
  const { id } = await memory.remember({ ...home, content: 'The oven is on.' })
  assert.deepEqual([ids((await memory.recall({ taskKey: 'me', query: 'stove' })).items), ids((await memory.recall({ taskKey: 'me', query: 'oven' })).items)], [[id], [id]])
  assert.deepEqual(told, ['find: broken', 'find: down', 'find: broken'])
})

test('an identifier leads to the entry that is about it, where that channel is asked for', async (t) => {
  const fill = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    await memory.remember({ ...home, content: 'D123: the fee is ten.' })
    for (let i = 0; i < 4; i++) await memory.remember({ ...home, content: `D123${i} and D123${i + 5} say of the fee and of storage, and D1230 of the fee again.` })
    await memory.remember({ ...home, content: `The fee, and storage. ${'Much is said here of storage and of the fee. '.repeat(20)} See D123.` })
    return (await memory.recall({ taskKey: 'me', query: 'what does D123 say about the fee and storage', lens: 'lookup' })).items[0]?.id
  }
  assert.notEqual(await fill({}), 1)
  assert.equal(await fill({ channels: [...usualChannels(), identifiers()] }), 1)
})

test('what comes first is for the ranking to say, for all recalls or for one by its name', async (t) => {
  const oldest: Ranking = (found) => [...found].sort((a, b) => a.entry.id - b.entry.id), pinned = (ranking: Ranking): Ranking => (found, asked) => { const order = ranking(found, asked); return [...order.filter((c) => c.entry.metadata?.pinned), ...order.filter((c) => !c.entry.metadata?.pinned)] }
  const fill = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    await memory.remember({ ...home, content: 'The boiler, the boiler.' })
    await memory.remember({ ...home, content: 'A boiler in the cellar of the house by the sea.', metadata: { pinned: 'yes' } })
    await memory.remember({ ...home, content: 'The boiler of the house.' })
    return memory
  }
  const memory = await fill({ rankings: { oldest, pinned: pinned(usualRanking()), product: product(), both: blend(oldest, fusion()) } })
  const order = async (ranking?: string) => ids((await memory.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup', ranking })).items)
  assert.deepEqual([await order('oldest'), (await order('pinned'))[0], (await order('product')).length, (await order('both')).length], [[1, 2, 3], 2, 3, 3])
  await assert.rejects(order('newest'), /there is no ranking 'newest'/)
  assert.deepEqual(ids((await (await fill({ ranking: oldest })).recall({ taskKey: 'me', query: 'boiler' })).items), [1, 2, 3])
  assert.throws(() => fusion({ fresh: -1 }), /a number from 0 up/)
})

test('a ranking may drop what it holds too weak, but never what must not be forgotten', async (t) => {
  const memory = memoryOf(t, { ranking: (found) => found.filter((c) => c.places.words === 1) })
  await memory.remember({ ...home, content: 'The boiler is loud.' }), await memory.remember({ ...home, content: 'The boiler is old, and the house is.' })
  const { id } = await memory.remember({ ...home, content: 'Never open the red valve.', grade: 'authoritative' })
  const { items, candidates } = await memory.recall({ taskKey: 'me', query: 'loud boiler', explain: true })
  assert.deepEqual([ids(items), candidates?.map((c) => c.outcome).sort()], [[1, id], ['dropped', 'returned', 'returned']])
})

test('how much of a page is kept for what must not be forgotten is for you to say', async (t) => {
  const page = async (reserve?: number) => {
    const memory = memoryOf(t, { reserve })
    for (let i = 0; i < 5; i++) await memory.remember({ ...home, content: `Boiler rule ${i}.`, grade: 'authoritative' }), await memory.remember({ ...home, content: `The boiler, day ${i}.` })
    return (await memory.recall({ taskKey: 'me', query: 'boiler', limit: 4 })).items.filter((i) => i.grade === 'authoritative').length
  }
  assert.deepEqual([await page(), await page(1), await page(0), await page(Infinity)], [2, 1, 0, 4])
  assert.throws(() => openMemory(':memory:', { reserve: -1 }), /how many places/)
})

test('time is what the memory is told it is: writes, their length, or days', async (t) => {
  const held = async (aging: MemoryOptions['aging'], pass: number, long = false) => {
    const memory = memoryOf(t, { aging }), { id } = await memory.remember({ ...home, content: 'The plumber is called Otto.' })
    for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: long ? `Line ${i}. ${'x'.repeat(400)}` : `Line ${i}.` })
    memory.pass(pass)
    return Number((await memory.expand(id, { lens: 'lookup' })).items[0]!.retrievability.toFixed(2))
  }
  assert.equal(await held(perWrite(), 0), 0.5, 'half is left after as many writes as the stability says')
  assert.equal(await held(perWrite(), 400 * day), 0.5, 'and days are nothing to it')
  assert.ok(await held(perLength(), 0, true) < 0.5 && await held(perLength(), 0) > 0.9)
  assert.ok(await held(byCalendar(), 0) > 0.99)
  assert.equal(await held(byCalendar(), 20 * day), 0.5, 'a day is a day, though nobody writes')
  assert.ok(await held(together(perWrite(), byCalendar()), 20 * day) < 0.5)

  // used after a long silence, an entry is as fresh as any
  const memory = memoryOf(t, { aging: byCalendar() }), { id } = await memory.remember({ ...home, content: 'The plumber is called Otto.' })
  memory.pass(100 * day)
  await memory.expand(id)
  assert.ok((await memory.expand(id, { lens: 'lookup' })).items[0]!.retrievability > 0.99)
})

test('reading in a document does not bury what was known before it', async (t) => {
  const held = async (aging: MemoryOptions['aging']) => {
    let at = Date.UTC(2026, 0, 1)
    const memory = memoryOf(t, { aging, now: () => new Date(at) }), { id } = await memory.remember({ ...home, content: 'The plumber is called Otto.' })
    at += day
    for (let i = 0; i < 200; i++) await memory.remember({ ...home, content: `Paragraph ${i}.` })
    return (await memory.expand(id, { lens: 'lookup' })).items[0]!.retrievability
  }
  assert.ok(await held(inBursts()) > 0.7 && await held(perWrite()) < 0.2)
})

test('how fast an entry fades can go by what it is, and using one can hold it longer for good', async (t) => {
  const forgetting = paced(powerLaw({ initialStability: 5 }), (entry) => (entry.kind === 'promise' ? 0 : 1)), memory = memoryOf(t, { forgetting })
  const promise = await memory.remember({ ...home, kind: 'promise', content: 'I bring the ladder.' }), plain = await memory.remember({ ...home, content: 'It rained.' })
  for (let i = 0; i < 2100; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i}.` })
  const held = async (id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]?.retrievability
  assert.deepEqual([await held(promise.id), (await held(plain.id))! < 0.05], [1, true])
  assert.equal(await memory.prune('me', { scope: 'home' }), 1)
  assert.deepEqual([await held(promise.id), await held(plain.id)], [1, undefined])

  const used = async (gain: number) => {
    const other = memoryOf(t, { forgetting: powerLaw({ gain }) }), { id } = await other.remember({ ...home, content: 'The plumber is called Otto.' }), pass = async () => { for (let i = 0; i < 20; i++) await other.remember({ taskKey: 'me', scope: 'log', content: `Line ${i} ${Math.random()}.` }) }
    await pass(), await other.expand(id), await pass()
    return (await other.expand(id, { lens: 'lookup' })).items[0]!.retrievability
  }
  assert.ok(await used(2) > await used(0) + 0.05)
})

test('which ties a write makes can be chosen, and one of yours stands beside them', async (t) => {
  const byPlace: Linking = { kinds: ['same-place'], links: ({ entry }, read) => { const place = entry.metadata?.place, to = place && read.before({ key: 'place', value: place }); return to ? [{ to, kind: 'same-place', back: 'same-place' }] : [] } }
  const memory = memoryOf(t, { linking: [byPlace] })
  const said: number[] = []
  for (const [content, place] of [['Rain.', 'Oslo'], ['Sun.', 'Rome'], ['Fog.', 'Oslo']]) said.push((await memory.remember({ ...home, content: content!, metadata: { place: place! } })).id)
  assert.deepEqual((await memory.ties(said)).map((l) => [l.from, l.to, l.kind]), [[1, 3, 'same-place'], [3, 1, 'same-place']])
  await assert.rejects(memory.link(1, 2, { kind: 'same-place' }), /written by the memory itself/)
  assert.throws(() => openMemory(':memory:', { linking: [bySequence(), bySequence()] }), /'precedes' are written by more than one/)
  assert.throws(() => openMemory(':memory:', { channels: [words(), words()] }), /two named 'words'/)
})

test('a way of following ties can pass by what is hardly remembered, or whatever a rule of yours says', async (t) => {
  const reached = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options), old = await memory.remember({ ...home, content: 'The fee was nine.' }), log = { taskKey: 'me', scope: 'log' }
    for (let i = 0; i < 60; i++) await memory.remember({ ...log, content: `Line ${i}.` })
    const now = await memory.remember({ ...home, content: 'Otto pays by card.', links: [{ to: old.id, kind: 'about' }] }), near = await memory.remember({ ...home, content: 'He has two.', links: [{ to: now.id, kind: 'about' }] })
    await memory.link(now.id, near.id, { kind: 'about' })
    return [(await memory.expand(now.id, { lens: 'wander' })).items, (await memory.recall({ taskKey: 'me', query: 'Otto card' })).items].map((items) => [old.id, near.id].map((id) => ids(items).includes(id)))
  }
  assert.deepEqual(await reached({}), [[true, true], [true, true]])
  assert.deepEqual(await reached({ traversal: associations({ remembered: 0.8 }), lenses: { wander: { ...wander(), traversal: everything({ remembered: 0.8 }) } } }), [[false, true], [false, true]])
  assert.deepEqual(await reached({ traversal: { ...associations(), follows: (to) => !to.content.includes('two') } }), [[true, true], [true, false]])
  assert.throws(() => everything({ remembered: 2 }), /between 0 and 1/)
})

test('once the linking is another, what is there already can be tied by it as well, and what somebody stated stays', async (t) => {
  const annotate = subjectsBy(async ({ user }) => `{"subjects": [${/Mei/.test(user.slice(user.lastIndexOf('Fact:'))) ? '"Mei"' : ''}]}`), options: MemoryOptions = { annotate, embedder, linking: [] }
  const memory = memoryOf(t, options), said: number[] = []
  for (const [content, thread] of [['Mei has a car.', 'a'], ['Rain.', 'b'], ['Her automobile is red, says Mei.', 'a']]) said.push((await memory.remember({ ...home, content: content!, metadata: { thread: thread! } })).id)
  await memory.link(1, 2, { kind: 'mine' })
  assert.deepEqual((await memory.ties(said)).map((l) => l.kind), ['mine'])
  options.linking = usualLinking('thread')
  const other = await tied(t, options)
  await other.link(1, 2, { kind: 'mine' })
  await other.relink('me')
  assert.deepEqual([...new Set((await other.ties(said)).map((l) => l.kind))].sort(), ['follows', 'follows-in-thread', 'mine', 'precedes', 'precedes-in-thread', 'resembles', 'shares-subject'])
  await other.relink('me', ['resembles', 'precedes', 'follows'])
  await assert.rejects(other.relink('me', ['mine']), /no policy writes/)
})

/** The same three entries, written while nothing was tied and read by whoever ties. */
async function tied(t: Parameters<typeof memoryOf>[0], options: MemoryOptions) {
  const store = new SqliteStore(':memory:'), before = openMemory(store, { ...options, linking: [] })
  for (const [content, thread] of [['Mei has a car.', 'a'], ['Rain.', 'b'], ['Her automobile is red, says Mei.', 'a']]) await before.remember({ ...home, content: content!, metadata: { thread: thread! } })
  t.after(() => store.close())
  return openMemory(store, options)
}

test('a lens of yours is one more way to read, and one of a name there is takes its place', async (t) => {
  const memory = memoryOf(t, { lenses: { feelings: { ...lookup(), expandHops: 2, traversal: byKind({ 'reminds-of': 1 }, { others: 0 }) }, wander: { recallHops: 0, traversal: associations() } } })
  const play = await memory.remember({ ...home, content: 'I fear I forget my lines.' }), rain = await memory.remember({ ...home, content: 'It rained.' }), trip = await memory.remember({ ...home, content: 'We missed the ferry.', links: [{ to: play.id, kind: 'reminds-of', symmetric: true }] })
  const opened = async (lens: string) => ids((await memory.expand(play.id, { lens, hops: 2 })).items)
  assert.deepEqual([await opened('feelings'), (await opened('wander')).includes(rain.id)], [[play.id, trip.id], false])
  await assert.rejects(memory.recall({ taskKey: 'me', lens: 'dream' }), /there is no lens 'dream'/)
})

test('lookup changes nothing, and a memory can be told to learn from no reading at all', async (t) => {
  for (const [options, lens, ties] of [[{}, 'lookup', 0], [{ learning: { recall: false } }, undefined, 0], [{}, undefined, 2], [{ learning: { together: 0 } }, undefined, 0]] as const) {
    const memory = memoryOf(t, options)
    await memory.remember({ ...home, content: 'The boiler hums.' }), await memory.remember({ ...home, content: 'The boiler is old.' })
    await memory.recall({ taskKey: 'me', query: 'boiler', lens })
    assert.equal((await memory.ties([1, 2], ['recalled-with'])).length, ties)
  }
})

test('how much a recall leaves behind can be less, and a way that was chosen can grow wider', async (t) => {
  const fresh = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    for (let i = 0; i < 3; i++) await memory.remember({ ...home, content: `The boiler hums, day ${i}.` })
    for (let i = 0; i < 10; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i}.` })
    await memory.recall({ taskKey: 'me', query: 'boiler hums', limit: 3 })
    return (await memory.recall({ taskKey: 'me', query: 'boiler hums', lens: 'lookup' })).items.filter((i) => i.retrievability === 1).length
  }
  assert.deepEqual([await fresh({}), await fresh({ learning: { most: 1 } }), await fresh({ learning: { most: 1 }, lenses: { lookup: lookup() } })], [3, 1, 1])

  const weight = async (learning: MemoryOptions['learning'], choose: boolean) => {
    const memory = memoryOf(t, { learning }), play = await memory.remember({ ...home, content: 'I fear I forget my lines.' }), trip = await memory.remember({ ...home, content: 'We missed the ferry.' })
    await memory.link(play.id, trip.id, { kind: 'reminds-of' })
    for await (const _ of memory.walk({ taskKey: 'me', query: 'forget my lines', lens: 'wander' }, { maxItems: 5, choose: choose ? (step) => step.newItems : undefined })) { /* to its end */ }
    if (!choose) await memory.expand(trip.id, { via: { steps: 1, origin: play.id, from: play.id, kind: 'unheard-of', weight: 1 } })
    const ties = await memory.ties([play.id, trip.id])
    return [ties.filter((l) => l.weight > 1).map((l) => [l.from, l.to]).slice(0, 1), ties.some((l) => l.kind === 'unheard-of')]
  }
  assert.deepEqual([await weight({ walked: true }, true), await weight({}, true), await weight({ walked: true }, false)], [[[[1, 2]], false], [[], false], [[], false]])
})

test('somebody may look at what was found before it is told, and nobody does unless they are put there', async (t) => {
  const seen: string[] = [], judge = (answer: number[] | undefined) => async ({ found }: { found: { headline: string }[] }) => { seen.push(found.map((f) => f.headline).join('|')); return answer }
  const fill = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    for (const content of ['The boiler, the boiler.', 'A boiler in the cellar.', 'Otto mends whatever is broken, a boiler as well.']) await memory.remember({ ...home, content })
    return memory.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup', limit: 2 })
  }
  assert.deepEqual([(await fill({})).answered, seen], [undefined, []])
  const first = await fill({ verify: { judge: judge([3, 99]) } })
  assert.deepEqual([first.answered, first.items[0]?.id, first.items.length, seen[0]?.split('|').length], [true, 3, 2, 3], 'one that had no place on the page is brought up')
  assert.deepEqual(ids((await fill({ verify: { judge: judge([3]), verdict: 'only' } })).items), [3])
  assert.equal((await fill({ verify: { judge: judge([3]), verdict: 'vote' } })).items.length, 2)
  assert.deepEqual([(await fill({ verify: { judge: judge([]) } })).answered, (await fill({ verify: { judge: judge(undefined) } })).answered], [false, undefined])
  const told: string[] = []
  assert.equal((await fill({ verify: { judge: async () => { throw new Error('down') } }, onModelError: (_, during) => told.push(during) })).items.length, 2)
  assert.deepEqual(told, ['verify'])
})

test('who says what an entry is about may say that it must not be forgotten, where nobody says anything of that', async (t) => {
  const asked: string[] = [], ask = async ({ system, user }: { system: string; user: string }) => { asked.push(system); return `{"subjects": ["valve"]${user.endsWith('valve.') ? ', "grade": "authoritative"' : ''}}` }
  const grades = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    await memory.remember({ ...home, content: 'Never open the red valve.' }), await memory.remember({ ...home, content: 'The valve is loud.' }), await memory.remember({ ...home, content: 'Otto painted the valve.', grade: 'associative' })
    return (await memory.entries({ taskKey: 'me' })).map((i) => i.grade)
  }
  assert.deepEqual(await grades({ annotate: subjectsBy(ask, { grades: true }) }), ['authoritative', 'associative', 'associative'])
  assert.deepEqual([await grades({ annotate: subjectsBy(ask) }), asked.filter((s) => s.includes('"grade"')).length], [['associative', 'associative', 'associative'], 3], 'it is not asked for unless you want it')
  assert.deepEqual(await grades({ annotate: async ({ content }) => ({ subjects: [], grade: content.includes('red') ? 'authoritative' : undefined }) }), ['authoritative', 'associative', 'associative'])
})

test('derived entries stand where the ranking puts them, if you leave out what puts them first', async (t) => {
  for (const [ranking, first] of [[usualRanking(), true], [fusion(), false], [derivedFirst(fusion()), true]] as const) {
    const memory = memoryOf(t, { ranking }), said = [await memory.remember({ ...home, content: 'Tea at night.' }), await memory.remember({ ...home, content: 'No sleep.' })]
    const made = await memory.remember({ ...home, content: 'So it is that whoever drinks tea late lies awake for long.', from: ids(said), derived: true })
    for (let i = 0; i < 4; i++) await memory.remember({ ...home, content: `Rain, day ${i}.` })
    await memory.expand(said[0]!.id)
    assert.equal((await memory.recall({ taskKey: 'me', query: 'tea night', lens: undefined })).items[0]?.id === made.id, first)
  }
})
