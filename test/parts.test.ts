// Each part of the memory put in the place of the usual one, or added beside it, without a change to the memory itself.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  associations, blend, byCalendar, byKind, everything, wander, bySequence, derivedFirst, fusion, identifiers, inBursts, lookup, openMemory, paced, perLength, perWrite, powerLaw, product, SqliteStore, subjectsBy, together, usualChannels, usualLinking, usualRanking, words,
  type Channel, type Laws, type Linking, type MemoryOptions, type Ranking, type Used,
} from '../src/index.ts'
import { dreaming } from '../src/dreaming/index.ts'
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
  const [stove, oven] = [await memory.recall({ taskKey: 'me', query: 'stove' }), await memory.recall({ taskKey: 'me', query: 'oven' })]
  assert.deepEqual([ids(stove.items), stove.channels, ids(oven.items), oven.channels], [[id], ['words', 'elsewhere'], [id], ['words']], 'and it is said which of them could look')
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

test('fusion weighs channels separately, in a lens or in a named ranking', async (t) => {
  const fill = async (options: MemoryOptions) => {
    const memory = memoryOf(t, { embedder, linking: [], ...options })
    // the first matches by words alone, the second a little by both, the third by meaning alone
    for (const content of ['Blue, blue.', 'The automobile is blue, and much else is said of it here.', 'A car.']) await memory.remember({ ...home, content })
    return async (more: object = {}) => ids((await memory.recall({ taskKey: 'me', query: 'blue vehicle', lens: 'lookup', ...more })).items)
  }
  const usual = await fill({ lenses: { words: lookup({ relevance: { words: 2 } }) }, rankings: { words: fusion({ fresh: 0, near: 0, relevance: { words: 2, meaning: 1 } }), meaning: fusion({ fresh: 0, near: 0, relevance: { words: 0 } }), all: fusion({ fresh: 0, near: 0, relevance: 2 }) } })
  assert.deepEqual([(await usual())[0], (await usual({ lens: 'words' }))[0], (await usual({ ranking: 'words' }))[0], (await usual({ ranking: 'meaning' })), (await usual({ ranking: 'all' }))[0]], [2, 1, 1, [3, 2, 1], 2])
  assert.equal((await (await fill({ lenses: { lookup: lookup({ relevance: { words: 2 } }) } }))())[0], 1, 'replacing the lens changes every lookup')
  await assert.rejects((await fill({ lenses: { lookup: lookup({ relevance: { word: 2 } }) } }))(), /relevance: there is no channel 'word'/)
  assert.deepEqual(await (await fill({ lenses: { lookup: lookup({ relevance: { meaning: 2 } }) } }))({ channels: ['words'] }), [1, 2], 'a weight for a configured channel is fine when this recall skips it')
  for (const relevance of [-1, { words: -1 }, { words: NaN }]) assert.throws(() => fusion({ relevance }), /a number from 0 up/)
})

test('unknown option and field names are rejected in every call', async (t) => {
  const [isOpen, isDone] = [true, false] as boolean[], memory = memoryOf(t), write = { ...home, content: 'I bring the ladder back.' }, { id } = await memory.remember({ ...write, ...(isDone && { followUp: true }), ...{ followUp: undefined } }), other = await memory.remember({ ...home, content: 'Otto has the ladder.' })
  // TypeScript lets each of these through
  await assert.rejects(memory.remember({ ...write, ...(isOpen && { followUp: true }) }), /remember: unknown name 'followUp'\. Version 0\.1 had it\. Use `openMatters\(memory\)\.open/)
  for (const [options, what] of [[{ beside: { log: 0 } }, /'beside'.*apart/], [{ fades: 0 }, /'fades'.*paced/], [{ weight: () => 1 }, /'weight'.*ranking/], [{ ask: async () => '' }, /'ask'.*subjectsBy/], [{ trheadKey: 'chat' }, /'trheadKey'\. Known names: engine, .*threadKey/], [{ learning: { recal: false } }, /learning: .*'recal'/]] as const) assert.throws(() => openMemory(':memory:', { ...options as object }), what)
  const extra = { limt: 3 } as object, all = { taskKey: 'me' }
  for (const call of [
    () => memory.recall({ ...all, ...extra }), () => memory.entries({ ...all, ...extra }), () => memory.expand(id, extra), () => memory.around(id, extra), () => memory.due({ ...all, ...extra }), () => memory.amend(id, { ...all, ...extra }), () => memory.findUpdates({ ...write, ...extra }),
    () => memory.prune('me', { below: 1, ...extra }), () => memory.relink('me', extra), () => memory.confirm(id, { ...all, ...extra }), () => memory.reopen(id, { ...all, ...extra }), () => memory.change((change) => change.unlink(id, other.id, { kind: 'about', ...extra })),
    () => memory.end(id, { ...all, reason: 'so', ...extra }), () => memory.link(id, other.id, { kind: 'about', ...extra }), () => memory.remember({ ...write, ifNew: extra }), () => memory.remember({ ...write, links: [{ to: other.id, kind: 'about', ...extra }] }),
    async () => { for await (const _ of memory.walk(all, extra)); }, () => dreaming(memory, { ask: async () => '', ...extra }).dream(all),
  ]) await assert.rejects(async () => call(), /: unknown name 'limt'/, String(call))
  await assert.rejects(dreaming(memory, { ask: async () => '' }).dream({ ...all, ...{ originals: 'keep' } }), /'originals'\. Version 0\.1 had it/)
  await assert.rejects(dreaming(memory, { ask: async () => '', wording: 'brief' }).dream(all), /an option in version 0\.1/)
  await assert.rejects(memory.recall({ ...all, query: 'ladder', channels: ['word'] }), /there is no channel 'word'/)
  assert.deepEqual([(await memory.count('me')).entries, (await memory.entries({ ...all, validity: 'current' })).length, (await memory.ties([id], ['about'])).length], [2, 2, 0], 'none of the rejected calls changed anything')
})

test('a ranking can be told from where on what it holds weak is not worth a place', async (t) => {
  const told = async (ranking: Ranking) => {
    const memory = memoryOf(t, { ranking })
    for (const content of ['The boiler is loud, that loud boiler.', 'The boiler is old.', 'It rained on the boiler and on the roof, and on all that was left out there.']) await memory.remember({ ...home, content })
    await memory.recall({ taskKey: 'me', query: 'loud boiler', channels: ['words'], limit: 1 })
    const { items, candidates } = await memory.recall({ taskKey: 'me', query: 'loud boiler', explain: true, channels: ['words'] })
    return [items.length, candidates?.filter((c) => c.outcome === 'dropped').length]
  }
  assert.deepEqual([await told(fusion()), await told(fusion({ fresh: 0, near: 0, floor: 0.99 })), await told(blend(fusion(), product(), { floor: 0.99 }))], [[3, 0], [1, 2], [1, 2]])
  for (const floor of [-0.1, 1, NaN]) for (const make of [() => fusion({ floor }), () => product({ floor })]) assert.throws(make, /a share of the best/)
})

test('a recall says by which channels it was looked for, and what each made of what it found', async (t) => {
  const down: { is: boolean } = { is: false }, memory = memoryOf(t, { embedder: { model: 'm', embed: async (texts, role) => { if (down.is) throw new Error('down'); return embedder.embed(texts, role) } }, onModelError: () => {} })
  const car = await memory.remember({ ...home, content: 'The car is red.' }), cat = await memory.remember({ ...home, content: 'A cat sleeps.' })
  const ask = (more: object = {}) => memory.recall({ taskKey: 'me', query: 'automobile', lens: 'lookup', explain: true, ...more }), of = (r: Awaited<ReturnType<typeof ask>>, id: number) => r.candidates?.find((c) => c.id === id)
  const both = await ask()
  assert.deepEqual([both.channels, Object.keys(of(both, car.id)!.measures)], [['words', 'meaning'], ['meaning']])
  assert.ok(of(both, car.id)!.measures.meaning! > 0.9 && of(both, cat.id)!.measures.meaning! < 0.1, 'so that one can say that nothing close is known')
  assert.deepEqual([(await ask({ channels: ['words'] })).channels, (await memory.recall({ taskKey: 'me', query: 'car' })).channels], [['words'], ['words', 'meaning', 'subjects']])
  down.is = true
  assert.deepEqual([(await ask()).channels, (await ask()).items], [['words'], []], 'nothing was found, for nobody looked for the meaning')
  // what a channel made of it is there for a ranking of yours as well
  const nearest: Ranking = (found) => [...found].sort((a, b) => (b.measures.meaning ?? 0) - (a.measures.meaning ?? 0)), other = memoryOf(t, { embedder, ranking: nearest })
  for (const content of ['The car, a car.', 'It rained on the lease of the automobile.']) await other.remember({ ...home, content })
  assert.equal((await other.recall({ taskKey: 'me', query: 'the lease of the car' })).items[0]?.id, 2)
})

test('to see why an entry was not told, one is told which bound it was that kept it out', async (t) => {
  const fill = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    for (const content of ['The boiler, the boiler.', 'A boiler in the cellar.', 'Otto mends whatever is broken, a boiler as well.']) await memory.remember({ ...home, content })
    return async (more: object) => (await memory.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup', explain: true, ...more })).candidates!.map((c) => [c.id, c.outcome, c.verified])
  }
  const plain = await fill({}), only = await fill({ verify: { judge: async () => [3], depth: 2, verdict: 'only' } })
  assert.deepEqual([await plain({ limit: 1 }), await plain({ charBudget: 30 })].map((all) => all.map(([, outcome]) => outcome)), [['returned', 'cut', 'cut'], ['returned', 'budget', 'budget']])
  assert.deepEqual((await only({ limit: 1 })).sort(), [[1, 'unanswering', false], [2, 'unanswering', false], [3, 'unanswering', undefined]], 'the third was not shown to it')
  assert.deepEqual((await only({ limit: 2 })).sort(), [[1, 'unanswering', false], [2, 'unanswering', false], [3, 'returned', true]])
})

test('how much of each is for you to say, and what cannot be is refused', async (t) => {
  const fill = async (sizes: MemoryOptions['sizes'], options: MemoryOptions = {}) => {
    const memory = memoryOf(t, { sizes, ...options })
    for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: `The boiler hums, day ${i}. ${'It is loud and old. '.repeat(20)}` })
    return memory
  }
  const usual = await fill({}), small = await fill({ page: 3, headline: 20, passage: 40, expand: 60, longest: 500, hops: 1, faded: 0.95 }), recall = { taskKey: 'me', query: 'boiler', detail: 'matching' } as const
  const [many, few] = [await usual.recall(recall), await small.recall(recall)]
  assert.deepEqual([many.items.length, few.items.length, few.items[0]!.headline, few.items[0]!.passage!.text.length <= 40, many.items[0]!.passage!.text.length > 300], [10, 3, 'The boiler hums, day…', true, true])
  assert.ok((await usual.expand(5, { lens: 'wander', hops: 2 })).items.length > 2 && (await small.expand(5, { lens: 'wander' })).items.length === 1, 'an entry that is opened is there, however long it is')
  assert.ok((await small.expand(5, { lens: 'wander', charBudget: 5000, hops: 2 })).items.every((i) => !i.reach || i.reach.steps === 1))
  await assert.rejects(small.remember({ ...home, content: 'x'.repeat(501) }), /501 characters, and 500 are the most/)
  assert.ok((await small.count('me')).entries === 20 && (await small.count('me')).faded > (await usual.count('me')).faded)
  assert.deepEqual([(await small.count('me', undefined, 0.95)).faded, (await small.count('me', 'home', 0.05)).faded], [(await small.count('me')).faded, 0], 'or below whatever you ask for')
  assert.ok(await small.prune('me') > 0)
  assert.throws(() => openMemory(':memory:', { sizes: { page: 0 } }), /page is 1 or more/)
  assert.throws(() => openMemory(':memory:', { sizes: { faded: 2 } }), /faded is between 0 and 1/)
  assert.throws(() => openMemory(':memory:', { sizes: { pages: 5 } as never }), /none called 'pages'/)

  // what a model is shown, and how many texts at once
  const shown: number[][] = [], batches: number[] = [], annotate: MemoryOptions['annotate'] = async ({ known, recent }) => { shown.push([known.length, recent.length]); return [`name ${shown.length}`] }
  const told = await fill({ recent: 2, known: 1, batch: 5 }, { annotate, embedder: { model: 'other', embed: async (texts, role) => { batches.push(texts.length); return embedder.embed(texts, role) } } })
  batches.length = 0
  await told.amend(1, { taskKey: 'me', foundBy: Array.from({ length: 12 }, (_, i) => `other words ${i}`) })
  assert.deepEqual([shown.at(-1), batches], [[1, 2], [5, 5, 2]])
  assert.ok((await told.findUpdates({ ...home, content: 'boiler' }, 3)).length === 3)
})

test('who would see how it does is told what was used, and how well it had been remembered', async (t) => {
  const told: [string, Used[]][] = [], memory = memoryOf(t, { onUsed: (used, by) => told.push([by, used]), learning: { most: 1 }, verify: { judge: async ({ found }) => found.slice(0, 2).map((f) => f.id) }, forgetting: powerLaw({ gain: 2 }) })
  for (const content of ['The boiler hums.', 'The boiler, the old boiler.', 'A boiler in the cellar of the house.']) await memory.remember({ ...home, content })
  const rule = await memory.remember({ ...home, content: 'Never open the boiler.', grade: 'authoritative' })
  for (let i = 0; i < 20; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i}.` })
  await memory.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup' })
  assert.equal(told.length, 0, 'what was only looked at was not used')
  const { items } = await memory.recall({ taskKey: 'me', query: 'boiler' }), [by, used] = told.at(-1)!
  assert.deepEqual([by, used.length, used.some((u) => u.id === rule.id), used.map((u) => [u.verified, u.after !== undefined])], ['recall', items.length - 1, false, used.map((_, i) => [i < 2, i < 1])])
  assert.ok(used[0]!.before.age > 19 && used[0]!.retrievability < 0.6 && used[0]!.after!.stability > used[0]!.before.stability)
  await memory.expand(2), await memory.expand(2, { chosen: false })
  assert.deepEqual([told.length, told[1]![0], told[1]![1].map((u) => [u.id, 'verified' in u])], [2, 'expand', [[2, false]]], 'and one that nobody chose was not used either')
  const during: string[] = [], other = memoryOf(t, { onUsed: () => { throw new Error('no') }, onModelError: (_, d) => during.push(d) })
  await other.remember({ ...home, content: 'The boiler hums.' })
  assert.deepEqual([(await other.recall({ taskKey: 'me', query: 'boiler' })).items.length, during], [1, ['learn']])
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
  const forgetting = paced(powerLaw({ initialStability: 0.9 }), (entry) => (entry.kind === 'promise' ? 0 : 1)), memory = memoryOf(t, { forgetting })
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

test('what the laws of the curve count for is for whoever has fitted them to say', () => {
  const state = { age: 20, stability: 20, difficulty: 5, salience: 1, strength: 0, strengthAge: 0 }, after = (laws?: Partial<Laws>) => powerLaw({ gain: 1, laws }).reinforce!(state, {} as never)
  const usual = after()
  assert.deepEqual([Number(usual.stability.toFixed(3)), Number(usual.difficulty.toFixed(3))], [24.894, 4.99], 'as the .NET library has it')
  assert.ok(after({ spacing: 3 }).stability > usual.stability && after({ hard: 1 }).stability < usual.stability && after({ held: 1 }).stability < usual.stability)
  assert.ok(after({ back: 1, backTo: 9 }).difficulty === 9 && after({ back: 0 }).difficulty === 5)
  assert.throws(() => powerLaw({ laws: { hard: -1 } }), /a number from 0 up/)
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

test('told once more, an entry is tied anew by what is said this time, and what that leaves out stays as old as it is', async (t) => {
  for (const [metadata, order] of [[{ thread: 'trip' }, [2, 1]], [undefined, [1, 2]]] as const) {
    const memory = memoryOf(t, { threadKey: 'thread' }), said = { taskKey: 'me', scope: 'b', content: 'It leaves at nine.' }
    await memory.remember({ taskKey: 'me', scope: 'b', content: 'Rain.' }), await memory.remember({ taskKey: 'me', scope: 'a', content: 'Shall we go?', metadata: { thread: 'trip' } })
    const { id } = await memory.remember({ ...said, metadata: { thread: 'trip' } }), near = async () => (await memory.expand(id, { lens: 'wander', chosen: false })).items.slice(1).map((i) => i.id)
    for (let i = 0; i < 5; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i}.` })
    assert.deepEqual(await near(), [2, 1])
    await memory.remember({ ...said, metadata })
    assert.deepEqual([await near(), (await memory.entries({ taskKey: 'me', ids: [id] }))[0]?.metadata], [order, { thread: 'trip' }])
  }
})

test('how hard an entry is to keep is noted with every use, though none lasts longer for it unless you say so', async (t) => {
  const told: Used[] = [], memory = memoryOf(t, { onUsed: (used) => told.push(...used) }), { id } = await memory.remember({ ...home, content: 'The plumber is called Otto.' })
  const use = async (writes: number) => { for (let i = 0; i < writes; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i} ${Math.random()}.` }); await memory.expand(id) }
  await use(4), await use(200)
  const [soon, late] = told
  assert.ok(soon!.after!.difficulty < 5 && late!.before.difficulty === soon!.after!.difficulty && late!.after!.difficulty > late!.before.difficulty, 'easier when it was hardly forgotten, harder when it nearly was')
  assert.deepEqual([soon!.after!.stability, late!.after!.stability], [20, 20])
})

test('a rule for ties can look at what it ties to, and say which way the tie leads and whether it holds the two', async (t) => {
  const near: unknown[] = [], answers: Linking = {
    kinds: ['answered-by'], waits: true,
    links: ({ entry }, read) => {
      const before = read.before({ scope: entry.scope }), asked = before === undefined ? undefined : read.entry(before)
      near.push([read.near(1, 2).map((n) => n.id), read.entry(99), read.ties([1]).length])
      return asked?.content.endsWith('?') && asked.by !== entry.by ? [{ to: asked.id, back: 'answered-by' }] : []
    },
  }
  const memory = memoryOf(t, { embedder, linking: [answers] })
  for (const [by, content] of [['Mei', 'Where is the car?'], ['Mei', 'And who has the cat?'], ['Otto', 'The automobile is in the yard.'], ['Lin', 'It rains.']] as const) await memory.remember({ ...home, by, content })
  assert.deepEqual((await memory.ties([1, 2, 3, 4])).map((l) => [l.from, l.to, l.kind]), [[2, 3, 'answered-by']], 'from the question to the answer, and not back')
  assert.deepEqual(near.at(-1), [[3, 4], undefined, 0])

  const held = async (connects: boolean) => {
    const other = memoryOf(t, { linking: [bySequence({ connects })] })
    for (let i = 0; i < 3; i++) await other.remember({ ...home, content: `Line ${i}.` })
    return (await other.entries({ taskKey: 'me' })).map((i) => i.degree)
  }
  assert.deepEqual([await held(false), await held(true)], [[0, 0, 0], [1, 2, 1]])
})

test('ties can be made anew in one scope alone, and what leads out of it stays', async (t) => {
  const memory = memoryOf(t, { linking: usualLinking('thread') }), all: number[] = []
  for (const [scope, content] of [['a', 'One.'], ['b', 'Two.'], ['a', 'Three.'], ['b', 'Four.']] as const) all.push((await memory.remember({ taskKey: 'me', scope, content, metadata: { thread: 't' } })).id)
  const before = await memory.ties(all)
  await memory.relink('me', { scope: 'a' })
  assert.deepEqual(await memory.ties(all), before)
})

test('an embedder that no channel makes use of is told of', async (t) => {
  const told: string[] = [], hear = (warning: Error) => { if (warning.message.startsWith('lyntai: there is an embedder')) told.push(warning.message) }
  process.on('warning', hear)
  memoryOf(t, { embedder, channels: [words()] }), memoryOf(t, { embedder }), memoryOf(t, { channels: [words()] })
  await new Promise((resolve) => setImmediate(resolve))
  process.off('warning', hear)
  assert.equal(told.length, 1)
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
  await other.relink('me', { kinds: ['resembles', 'precedes', 'follows'] })
  await assert.rejects(other.relink('me', { kinds: ['mine'] }), /no policy writes/)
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
  // what is found together is tied, as firmly as is said; a lens may have it weigh less, and never more
  const tied = async (weight?: number, own?: number) => {
    const memory = memoryOf(t, { ...(weight === undefined ? {} : { learning: { weight } }), lenses: { mine: { learns: { weight: own } } } })
    for (const content of ['The boiler hums.', 'The boiler is old.']) await memory.remember({ ...home, content })
    for (let i = 0; i < 2; i++) await memory.recall({ taskKey: 'me', query: 'boiler', lens: 'mine' })
    return (await memory.ties([1], ['recalled-with'])).map((l) => l.weight)
  }
  assert.deepEqual([await tied(), await tied(0.5), await tied(1, 0.25), await tied(0.5, 3)], [[2, 2], [1, 1], [0.5, 0.5], [1, 1]])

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
