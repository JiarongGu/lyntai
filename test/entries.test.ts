import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryEntry } from '../src/index.ts'
import { day, embedder, home, ids, memoryOf } from './help.ts'

test('letters and digits typed full-width find the same ones typed as usual, and the other way round', async (t) => {
  const memory = memoryOf(t)
  const reader = await memory.remember({ ...home, content: 'Mei reads on her Nova in bed.' })
  const parcel = await memory.remember({ ...home, content: '包裹里是Ｋｉｎｄｌｅ，在第３层' })
  const bus = await memory.remember({ ...home, content: 'Ｕ７ goes there.' })
  for (const lens of [undefined, 'lookup']) {
    const found = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens, limit: 1, detail: 'matching' })).items.map((i) => [i.id, i.score, i.passage?.text])
    assert.deepEqual(await found('ＮＯＶＡ'), [[reader.id, 1, 'Mei reads on her Nova in bed.']])
    assert.deepEqual(await found('kindle'), [[parcel.id, 1, '包裹里是Ｋｉｎｄｌｅ，在第３层']])
    assert.equal((await found('第3层'))[0]?.[0], parcel.id)
    assert.equal((await found('u7'))[0]?.[0], bus.id, 'below what the index holds')
  }
})

test('a short name is found beside longer words, and a character that is a name', async (t) => {
  const memory = memoryOf(t)
  const go = await memory.remember({ ...home, content: 'He plays Go with Lin.' }), cloud = await memory.remember({ ...home, content: '云是我们的邻居。' })
  for (let i = 0; i < 12; i++) await memory.remember({ ...home, content: `They stay in and play something else, evening ${i}.` }), await memory.remember({ ...home, content: `今天的天气很好，第${i}次散步。` })
  const first = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items[0]?.id
  assert.deepEqual([await first('something about Go'), await first('云 今天'), await first('云')], [go.id, cloud.id, cloud.id])
})

test('more can be said of an entry by its id, without its words, and nothing else becomes of it', async (t) => {
  const memory = memoryOf(t), told = async (id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]!
  const { id } = await memory.remember({ ...home, kind: 'promise', content: 'I bring the ladder back.', occurrence: 'm17', by: 'Otto', metadata: { pinned: 'yes' } })
  for (let i = 0; i < 5; i++) await memory.remember({ ...home, content: `It rained on day ${i}.` })
  const before = await told(id)
  memory.pass(3 * day)
  await memory.amend(id, { taskKey: 'me', foundBy: ['who borrowed our steps', '梯子'], note: 'He meant Sunday.' })
  for (const query of ['borrowed steps', '梯子']) assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query, kind: 'promise' })).items), [id])
  assert.deepEqual(await told(id), { ...before, note: 'He meant Sunday.', foundBy: ['who borrowed our steps', '梯子'], revision: before.revision + 1 }, 'no fresher, and come up on no other day')
  assert.equal((await memory.count('me')).entries, 6, 'a wording is no entry')
  assert.notEqual((await memory.remember({ ...home, content: 'I bring the ladder back.', occurrence: 'm17' })).id, id, 'the same words without their kind are another')

  // who said it and when tell one happening from another: it is that one from then on, whatever stands beside the words
  for (const metadata of [undefined, { source: 'letter' }, { at: '2026-06-01' }, { story: 'play' }] as (Record<string, string> | undefined)[]) {
    const snow = { taskKey: 'me', scope: `snow ${JSON.stringify(metadata)}`, content: 'It snowed.', metadata }, at = new Date(2025, 11, 24, 12)
    const rain = await memory.remember({ ...snow, by: 'Lin' })
    await memory.amend(rain.id, { taskKey: 'me', by: 'Mei', at, headline: 'Snow' })
    const is = await told(rain.id)
    assert.deepEqual([is.by, is.at, is.days, is.headline], ['Mei', at, ['2025-12-24'], 'Snow'])
    assert.equal((await memory.remember({ ...snow, by: 'Mei', at })).id, rain.id)
    const lin = await memory.remember({ ...snow, by: 'Lin' })
    assert.notEqual(lin.id, rain.id)
    await assert.rejects(memory.amend(lin.id, { taskKey: 'me', by: 'Mei', at }), new RegExp(`entry ${rain.id} says this already`))
    assert.equal((await told(lin.id)).by, 'Lin')
  }
  await assert.rejects(memory.amend(id, { taskKey: 'other', note: 'no' }), /there is no entry/)
  await assert.rejects(memory.amend(id, { taskKey: 'me', by: ' ' }), /by is blank/)
})

test('who said it, when, where and in what story comes back with it, and a key of yours is never taken for one of these', async (t) => {
  const memory = memoryOf(t), at = new Date(2026, 2, 2, 9)
  const said = { ...home, content: 'The play is on Friday.', by: 'Mei', at, source: 'chat/41', story: 'the play', note: 'She sounded glad.', metadata: { 'said.by': 'a key of ours', line: '12' } }
  const { id } = await memory.remember(said), told = (await memory.expand(id)).items[0]!
  assert.deepEqual([told.by, told.at, told.source, told.story, told.note, told.metadata, told.days], ['Mei', at, 'chat/41', 'the play', 'She sounded glad.', said.metadata, ['2026-03-02']])
  await memory.remember({ ...said, metadata: {} })
  assert.deepEqual([(await memory.expand(id)).items[0]?.metadata, (await memory.expand(id)).items[0]?.by], [undefined, 'Mei'])
})

test('entries are found by the day, and by anything else known of them, however far down they lie', async (t) => {
  const memory = memoryOf(t)
  const eve = await memory.remember({ ...home, content: 'We ate soup.', at: new Date(2025, 11, 24, 18) })
  for (let i = 0; i < 300; i++) await memory.remember({ ...home, content: `We ate soup again, ${i}.` })
  for (const lens of [undefined, 'lookup', 'wander']) {
    const { items } = await memory.recall({ taskKey: 'me', query: 'soup', lens, where: (e) => e.days.includes('2025-12-24') })
    assert.deepEqual([ids(items), items[0]?.days], [[eve.id], ['2025-12-24']])
  }
  assert.equal((await memory.recall({ taskKey: 'me', query: 'soup', limit: Infinity, lens: 'lookup' })).items.length, 301)
  await assert.rejects(memory.recall({ taskKey: 'me', query: 'soup', where: (async () => true) as never }), /where gave a promise/)
})

test('what is not to be told bars no way to what lies behind it', async (t) => {
  const memory = memoryOf(t)
  const ferry = await memory.remember({ ...home, content: 'We booked the ferry.' }), secret = await memory.remember({ ...home, content: 'A present for Mei.', metadata: { secret: 'yes' }, links: [{ to: ferry.id, kind: 'bought-on', symmetric: true }] })
  const ring = await memory.remember({ ...home, content: 'The ring is silver.', links: [{ to: secret.id, kind: 'is', symmetric: true }] })
  const where = (e: { metadata?: Record<string, string> }) => !e.metadata?.secret
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'ferry', where })).items), [ferry.id, ring.id])
  assert.deepEqual(ids((await memory.expand(ferry.id, { hops: 2, where, kinds: ['bought-on', 'is'] })).items), [ferry.id, ring.id])
})

test('what was said before and after an entry is told in its order: in the conversation, else in the source, else in the scope', async (t) => {
  const memory = memoryOf(t, { threadKey: 'thread' }), said: number[] = []
  for (let i = 0; i < 9; i++) said.push((await memory.remember({ ...home, content: `Line ${i}.`, metadata: { thread: i % 2 ? 'odd' : 'even' }, source: 'log' })).id)
  assert.deepEqual(ids(await memory.around(said[4]!, { before: 1, after: 2 })), [said[2], said[4], said[6], said[8]])
  const letters = [3, 1, 2].map((d) => memory.remember({ ...home, content: `Letter of the ${d}.`, source: 'letters', at: new Date(2026, 1, d) })), [third, first, second] = ids(await Promise.all(letters))
  assert.deepEqual(ids(await memory.around(second!)), [first, second, third])
  const alone = await memory.remember({ taskKey: 'me', scope: 'desk', content: 'A note.', source: 'note/1' }), next = await memory.remember({ taskKey: 'me', scope: 'desk', content: 'Another.' })
  assert.deepEqual(ids(await memory.around(alone.id)), [alone.id, next.id])
  assert.deepEqual(ids(await memory.around(alone.id, { where: (e) => e.content !== 'A note.' })), [next.id])
  assert.deepEqual(await memory.around(alone.id, { taskKey: 'other' }), [])
})

test('what holds now tells what it took the place of, with the day that was said and the day it ended', async (t) => {
  const memory = memoryOf(t), first = new Date(2025, 0, 5), then = new Date(2025, 1, 5), last = new Date(2025, 2, 5)
  const paris = await memory.remember({ ...home, content: 'Mei lives in Paris.', at: first }), rome = await memory.remember({ ...home, content: 'Mei lives in Rome.', at: then, supersedes: [paris.id] })
  await memory.remember({ ...home, content: 'Mei lives in Oslo.', at: last, supersedes: [rome.id] })
  const [oslo] = (await memory.recall({ taskKey: 'me', query: 'Mei lives', detail: 'full' })).items
  assert.deepEqual(oslo?.earlier?.map((e) => [e.content, e.at, e.end]), [['Mei lives in Rome.', then, last], ['Mei lives in Paris.', first, then]])
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'Mei lives', where: (e) => !e.content.includes('Rome') })).items[0]?.earlier?.map((e) => e.id), [paris.id])
})

test('an end that was a mistake can be taken back', async (t) => {
  const memory = memoryOf(t), paris = await memory.remember({ ...home, content: 'Mei lives in Paris.' }), rome = await memory.remember({ ...home, content: 'Mei lives in Rome.', supersedes: [paris.id] })
  await memory.end(rome.id, { taskKey: 'me', reason: 'she never did' })
  await memory.change((change) => { change.reopen(paris.id, { taskKey: 'me' }); change.reopen(rome.id, { taskKey: 'me' }) })
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'Mei lives', lens: 'lookup' })).items).sort(), [paris.id, rome.id])
})

test('where entries come from is told with how recent each source is', async (t) => {
  const memory = memoryOf(t), latest = new Date(2026, 3, 2)
  await memory.remember({ ...home, content: 'One.', source: 'a', at: new Date(2026, 3, 1) })
  const two = await memory.remember({ ...home, content: 'Two.', source: 'a', at: latest })
  await memory.remember({ ...home, content: 'Three.', source: 'a', at: new Date(2026, 3, 9), validTo: new Date(2026, 0, 1) })
  await memory.remember({ ...home, content: 'So there are two.', from: [two.id], derived: true })
  assert.deepEqual(await memory.sources('me'), [{ scope: 'home', source: 'a', entries: 2, latest }])
})

test('what has a recheck comes due until somebody looked, and that is no use of it', async (t) => {
  const memory = memoryOf(t), fee = await memory.remember({ ...home, content: 'The fee is ten.', recheck: 'price list' }), gate = await memory.remember({ ...home, content: 'The gate is green.', recheck: 'look' })
  await memory.remember({ ...home, content: 'Nothing to check.' })
  const before = (await memory.expand(fee.id, { lens: 'lookup' })).items[0]!, start = memory.now()
  assert.deepEqual(ids(await memory.due({ taskKey: 'me' })), [fee.id, gate.id])
  await memory.confirm(fee.id, { taskKey: 'me' })
  assert.deepEqual([ids(await memory.due({ taskKey: 'me' })), ids(await memory.due({ taskKey: 'me', since: start }))], [[gate.id, fee.id], [gate.id]])
  assert.deepEqual({ ...(await memory.expand(fee.id, { lens: 'lookup' })).items[0]!, confirmed: undefined }, { ...before, confirmed: undefined })
  await memory.end(gate.id, { taskKey: 'me', reason: 'it is blue now' })
  assert.deepEqual(ids(await memory.due({ taskKey: 'me' })), [fee.id])
})

test('several changes are made whole or not at all, and what was written in them is understood afterwards', async (t) => {
  const memory = memoryOf(t, { embedder })
  await assert.rejects(memory.change((change) => { change.remember({ ...home, content: 'The car is red.' }); throw new Error('no') }), /no/)
  await assert.rejects(memory.change((async (change: { remember: (w: object) => number }) => change.remember({ ...home, content: 'The car is red.' })) as never), /cannot wait for a promise/)
  assert.equal((await memory.count('me')).entries, 0)
  const [car, note] = await memory.change((change) => {
    const car = change.remember({ ...home, content: 'The automobile is red.' }), note = change.remember({ ...home, content: 'Sold.', from: [car] })
    change.link(note, car, { kind: 'is-about', note: 'the same one' })
    return [car, note]
  })
  assert.equal((await memory.recall({ taskKey: 'me', query: 'car', lens: 'lookup' })).items[0]?.id, car)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'automobile sold' })).items.find((i) => i.id === note)?.links, [{ to: car, kind: 'is-about', note: 'the same one' }])
  assert.equal((await memory.expand(note!, { kinds: ['is-about'] })).items[1]?.reach?.note, 'the same one')
})

test('what is derived stands on what it was made of: before it, as long as that is so, and gone with it', async (t) => {
  for (const [one, other, both, query] of [['Mei sleeps badly before a flight.', 'Mei drank tea at night.', 'Tea at night keeps Mei awake before a flight.', 'Mei flight'], ['小梅坐飞机前睡不好。', '小梅晚上喝了茶。', '晚上喝茶让小梅坐飞机前睡不着。', '小梅 飞机']] as const) {
    const memory = memoryOf(t), a = await memory.remember({ ...home, content: one, by: 'Mei' }), b = await memory.remember({ ...home, content: other, by: 'Mei' })
    const make = () => memory.remember({ ...home, kind: 'summary', content: both, from: [a.id, b.id], derived: true }), { id } = await make()
    const told = async (lens?: string, validity?: 'history') => ids((await memory.recall({ taskKey: 'me', query, lens, validity })).items)
    for (const lens of [undefined, 'wander']) assert.equal((await told(lens))[0], id)
    assert.deepEqual(ids((await memory.expand(id, { lens: 'lookup' })).items), [id, a.id, b.id], 'it opens with what it was made of')

    // said otherwise, it is another matter; a wording, a pin or having been found is not
    await memory.amend(a.id, { taskKey: 'me', foundBy: ['nights'], metadata: { pinned: 'yes' } })
    assert.ok((await told('wander')).includes(id))
    await memory.amend(a.id, { taskKey: 'me', by: 'Lin' })
    assert.deepEqual([(await told('wander')).includes(id), (await told('wander', 'history')).includes(id), (await memory.expand(id)).items[0]?.changed], [false, true, [a.id]])
    await memory.amend(a.id, { taskKey: 'me', by: 'Mei' })
    assert.ok((await told('wander')).includes(id))
    const lin = await memory.remember({ ...home, content: `${one}!`, supersedes: [a.id] })
    assert.equal((await told()).includes(id), false)
    await memory.forget('me', [lin.id])
    await memory.reopen(a.id, { taskKey: 'me' })
    assert.ok((await told()).includes(id))

    // it is nobody's word: what it took the place of holds again when it goes, and what was made of it goes along
    const better = await memory.remember({ ...home, kind: 'summary', content: `${both} (2)`, from: [a.id, b.id], derived: true, supersedes: [id] }), on = await memory.remember({ ...home, content: 'So no tea.', from: [better.id], derived: true })
    assert.deepEqual([(await told('wander')).includes(id), await memory.forget('me', [better.id]), (await told('wander')).includes(id), (await memory.expand(on.id)).items], [false, 2, true, []])
    assert.equal(await memory.forget('me', [b.id]), 2)
    assert.deepEqual(await told(undefined, 'history'), [a.id])
  }
  await assert.rejects(memoryOf(t).remember({ ...home, content: 'So.', derived: true }), /from which entries/)
})

test('lookup hands out the words themselves: what was derived leads to the entries it was made of, and wander tells it as it is', async (t) => {
  for (const [said, made, query, own, other] of [
    [['Mei cannot sleep before a flight.', 'Mei drank tea at ten.', 'The ferry is cheap.'], 'Caffeine keeps her awake.', 'caffeine awake', 'drank tea', 'Otto says caffeine is a word of six consonants.'],
    [['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船便宜。'], '咖啡因让人失眠。', '咖啡因 失眠', '喝了茶', '小鹿说咖啡因这个词很长，写起来麻烦。'],
  ] as const) {
    const memory = memoryOf(t), [flight, tea] = [await memory.remember({ ...home, content: said[0] }), await memory.remember({ ...home, content: said[1] })]
    await memory.remember({ ...home, content: said[2] })
    const { id } = await memory.remember({ ...home, kind: 'summary', content: made, from: [flight.id, tea.id], derived: true }), { id: word } = await memory.remember({ ...home, content: other })
    const recall = (more: object = {}) => memory.recall({ taskKey: 'me', query, lens: 'lookup', ...more })
    // none of the two holds a word of the question: the summary says where they are, and stands behind them
    const { items } = await recall({ detail: 'full' })
    assert.deepEqual(items.map((i) => [i.id, i.content, i.reach?.from, i.reach?.kind, i.score]), [[tea.id, said[1], id, 'comes-from', 0], [flight.id, said[0], id, 'comes-from', 0], [word, other, undefined, undefined, items[2]!.score]])
    assert.deepEqual([ids((await recall({ limit: 1 })).items), ids((await recall({ derived: 'nothing' })).items), ids((await recall({ derived: 'itself' })).items)], [[tea.id], [word], [id, word]])
    assert.deepEqual([ids((await recall({ lens: 'wander' })).items).sort(), ids((await recall({ lens: undefined })).items).includes(id)], [[id, word], true])
    for (const lens of ['wander', undefined]) assert.ok(!ids((await recall({ lens, derived: 'sources' })).items).includes(id), 'by any other way of reading, if you ask for it')
    assert.equal((await recall({ explain: true })).candidates?.find((c) => c.id === id)?.outcome, 'sources')
    // of these what matches by itself comes first, whichever was said first
    await memory.amend(id, { taskKey: 'me', headline: 'x' })
    const both = (await recall({ query: `${made} ${own}` })).items.filter((i) => i.id !== word)
    assert.deepEqual([both.map((i) => [i.id, i.reach?.from]), both[0]!.score! > both[1]!.score!], [[[tea.id, id], [flight.id, id]], true])
  }
})

test('the sources of one that was found stand in the order in which each answers by itself, however far down that is', async (t) => {
  for (const [filler, few, more, none, made, query] of [
    [(i: number) => `Boiler pressure valve number ${i} was checked.`, 'A note: boiler, among many other matters that were spoken of on that long and rainy afternoon.', 'A note: boiler and valve, among many other matters that were spoken of on that long afternoon.', 'Otto sings.', 'Boiler pressure valve: what became of it.', 'boiler pressure valve'],
    [(i: number) => `锅炉压力阀门第${i}号查过了。`, '记一笔：锅炉，还有那个下雨的长长的下午说起的许多别的事情。', '记一笔：锅炉和阀门，还有那个长长的下午说起的许多别的事情。', '小鹿唱歌。', '锅炉压力阀门：后来怎样了。', '锅炉压力阀门'],
  ] as const) {
    const memory = memoryOf(t), write = async (content: string) => (await memory.remember({ ...home, content })).id
    const [best, worst] = [await write(more), await write(none)]
    for (let i = 0; i < 90; i++) await write(filler(i))
    const middle = await write(few), last = await write(`${none} (2)`)
    await memory.remember({ ...home, kind: 'summary', content: made, from: [worst, middle, last, best], derived: true, foundBy: [`${query} ${query}`] })
    const { items } = await memory.recall({ taskKey: 'me', query, lens: 'lookup', limit: 100 }), of = [best, middle, worst, last]
    // ninety others answer better than any of the four by itself, and only ten are asked for
    const page = ids((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items)
    assert.deepEqual(page.filter((id) => of.includes(id)), [best, middle, last, worst])
    assert.deepEqual(ids(items).filter((id) => of.includes(id)), [best, middle, last, worst])
  }
  // what one way of finding knows nothing of is told apart by another
  const memory = memoryOf(t, { embedder }), car = await memory.remember({ ...home, content: 'It would not start.' }), other = await memory.remember({ ...home, content: 'Nobody came.' }), near = await memory.remember({ ...home, content: 'The vehicle is in the yard.' }), far = await memory.remember({ ...home, content: 'It snowed.' })
  await memory.remember({ ...home, kind: 'summary', content: 'Trouble with the automobile.', from: [car.id, near.id, other.id, far.id], derived: true })
  assert.equal((await memory.recall({ taskKey: 'me', query: 'trouble, car', lens: 'lookup' })).items[0]?.id, near.id)
})

test('found by its meaning, what was derived leads to its sources as well, and what was found sooner by itself says so', async (t) => {
  const memory = memoryOf(t, { embedder }), sold = await memory.remember({ ...home, content: 'Otto sold it.' }), key = await memory.remember({ ...home, content: 'The key of the car hangs by the door.' }), old = await memory.remember({ ...home, content: 'It was rusty.' })
  const { id } = await memory.remember({ ...home, kind: 'summary', content: 'The automobile had gone to a dealer.', from: [sold.id, key.id], derived: true })
  const found = async (query: string, channels?: string[]) => new Map((await memory.recall({ taskKey: 'me', query, lens: 'lookup', channels })).items.map((i) => [i.id, i.reach?.from]))
  assert.deepEqual([(await found('vehicle', ['meaning'])).get(sold.id), (await found('vehicle')).has(id)], [id, false])
  const both = await found('door vehicle')
  assert.deepEqual([both.get(sold.id), both.get(key.id), [...both.keys()].indexOf(old.id) > 1], [id, undefined, true])
})

test('what was derived stands for its sources only where there are none to hand out', async (t) => {
  const memory = memoryOf(t, { apart: { log: true } }), log = await memory.remember({ ...home, kind: 'log', content: '12:01 opened' }), far = await memory.remember({ taskKey: 'me', scope: 'work', content: 'Otto resigned.', by: 'Otto' }), near = await memory.remember({ ...home, content: 'Mei moved out.', by: 'Mei' })
  const derive = async (content: string, from: number[], more: object = {}) => (await memory.remember({ ...home, kind: 'summary', content, from, derived: true, ...more })).id
  const found = async (query: string, more: object = {}) => ids((await memory.recall({ taskKey: 'me', query, lens: 'lookup', ...more })).items)
  const quiet = await derive('Quiet morning.', [log.id]), changes = await derive('Upheaval everywhere.', [far.id, near.id]), distant = await derive('Vacancy looming.', [far.id])
  assert.deepEqual([await found('quiet morning'), await found('upheaval'), await found('vacancy')], [[quiet], [near.id, far.id], [far.id]], 'kept apart, a source is not told for that')
  assert.deepEqual([await found('upheaval', { scope: 'home' }), await found('vacancy', { scope: 'home' })], [[near.id], [distant]], 'nothing of another scope comes')
  assert.deepEqual(await found('upheaval', { kind: 'summary' }), [changes], 'asked for by its kind it is what was asked for')
  // where bars no way, and what it hides is not told in other words
  assert.deepEqual([await found('upheaval', { where: (e: MemoryEntry) => e.by === 'Mei' }), await found('upheaval', { where: (e: MemoryEntry) => e.by !== 'Otto' }), await found('vacancy', { where: (e: MemoryEntry) => e.by !== 'Otto' })], [[near.id], [near.id], []])
  // nor where it could not have been told here anyway, or is one of several
  const hides = (id: number) => ({ where: (e: MemoryEntry) => e.id !== id }), both = await derive('Commotion since dawn.', [log.id, far.id])
  assert.deepEqual([await found('vacancy', { scope: 'home', ...hides(far.id) }), await found('quiet morning', hides(log.id)), await found('commotion', { scope: 'home' }), await found('commotion', { scope: 'home', ...hides(log.id) })], [[], [], [both], []])

  // built on another, it leads to the words at the bottom of both, each once
  const top = await derive('Turmoil summarised.', [changes, near.id])
  assert.deepEqual([await found('turmoil'), await found('turmoil', { derived: 'itself' })], [[near.id, far.id], [top]])
  // what must not be forgotten is told, whoever made it, and its sources beside it
  await memory.amend(top, { taskKey: 'me', grade: 'authoritative' })
  assert.deepEqual([await found('turmoil'), (await found('resigned')).includes(top)], [[near.id, far.id, top], true])
  assert.deepEqual(await found('turmoil', hides(far.id)), [near.id], 'but not what where hides, in its words')
  // over, or said otherwise, one of them is no longer what it was made of: it leads nowhere, and each is found by itself
  await memory.end(near.id, { taskKey: 'me', reason: 'She is back.' })
  assert.deepEqual([await found('upheaval', { where: (e: MemoryEntry) => e.id !== top }), await found('upheaval', { where: (e: MemoryEntry) => e.id !== top, validity: 'history' }), (await found('resigned'))[0]], [[], [near.id, far.id], far.id])
  await assert.rejects(memory.recall({ taskKey: 'me', derived: 'all' as never }), /neither 'itself' nor 'sources' nor 'nothing'/)
})

test('however much was derived from the same, it takes no place from what else is found, and without any of it nothing is different', async (t) => {
  for (const [line, made, query] of [[(i: number) => `Boiler note ${i}.`, (i: number) => `Boiler boiler boiler, once more ${'ab'[i % 2]}${i}.`, 'boiler'], [(i: number) => `锅炉记录第${i}条。`, (i: number) => `锅炉锅炉锅炉，再说一遍${i}。`, '锅炉']] as const) {
    const [plain, other] = [memoryOf(t), memoryOf(t)]
    for (const memory of [plain, other]) for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: line(i) })
    const page = async (memory: typeof plain, more: object = {}) => (await memory.recall({ taskKey: 'me', query, ...more })).items.map((i) => [i.id, i.relevance, i.score])
    for (const lens of ['lookup', 'wander', undefined]) for (const derived of ['itself', 'sources', 'nothing']) assert.deepEqual(await page(plain, { lens, derived }), await page(other, { lens }))
    for (let i = 0; i < 60; i++) await other.remember({ ...home, kind: 'summary', content: made(i), from: [3, 5], derived: true })
    const found = (await page(other, { lens: 'lookup' })).map(([id]) => id)
    assert.deepEqual([found.length, new Set(found).size, found.slice(0, 2).sort()], [10, 10, [3, 5]])
  }
})

test('what was derived cannot take the place of what it was made of, or neither would be told', async (t) => {
  const memory = memoryOf(t), tea = await memory.remember({ ...home, content: 'Mei drank tea at ten.' }), awake = await memory.remember({ ...home, content: 'Mei lay awake.' }), derive = (content: string, from: number[], supersedes: number[]) => memory.remember({ ...home, content, from, supersedes, derived: true })
  const { id } = await derive('Tea keeps Mei awake.', [tea.id, awake.id], [])
  for (const [from, supersedes] of [[[tea.id, awake.id], [tea.id]], [[id], [awake.id]], [[id], [id]]] as const) await assert.rejects(derive('Tea at night keeps Mei awake.', [...from], [...supersedes]), /is made of entry \d+, and cannot replace it/)
  assert.equal((await memory.count('me')).entries, 3)
  // another that was made of the same it can, and what somebody says themselves may replace what it came from
  const better = await derive('Tea at night keeps Mei awake.', [tea.id, awake.id], [id])
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'Mei tea awake', lens: 'wander' })).items).sort(), [tea.id, awake.id, better.id])
  await memory.remember({ ...home, content: 'It was coffee.', from: [tea.id], supersedes: [tea.id] })
})

test('what somebody wrote from an entry outlives it, and says what has changed', async (t) => {
  const memory = memoryOf(t), dread = await memory.remember({ ...home, content: 'I fear I forget my lines.' }), felt = await memory.remember({ ...home, content: 'Her voice shook.', from: [dread.id] })
  await memory.end(dread.id, { taskKey: 'me', reason: 'the play is over' })
  assert.deepEqual([(await memory.expand(felt.id)).items[0]?.from, (await memory.expand(felt.id)).items[0]?.changed], [[dread.id], [dread.id]])
  assert.equal(await memory.forget('me', [dread.id]), 1)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'voice shook' })).items.map((i) => [i.id, i.from]), [[felt.id, undefined]])
})

test('a kind that is kept apart is told only when it is asked for, and changes nothing for the others', async (t) => {
  const [plain, other] = [memoryOf(t), memoryOf(t, { apart: { log: true } })]
  for (const memory of [plain, other]) for (let i = 0; i < 6; i++) await memory.remember({ ...home, content: `The pump lost pressure, time ${i}.` })
  const logged = await other.remember({ ...home, kind: 'log', content: 'pump pressure 0', foundBy: ['dry run'] })
  const page = async (memory: typeof plain, lens?: string) => (await memory.recall({ taskKey: 'me', query: 'pump pressure', lens })).items.map((i) => [i.headline, i.score, i.retrievability])
  for (const lens of ['lookup', 'wander', undefined]) assert.deepEqual(await page(other, lens), await page(plain, lens))
  for (const query of ['pump', 'dry run']) assert.deepEqual(ids((await other.recall({ taskKey: 'me', kind: 'log', query })).items), [logged.id])
  assert.deepEqual((await other.entries({ taskKey: 'me', kind: 'log' })).map((i) => [i.id, i.apart]), [[logged.id, true]])
})

test('entries can be gone through without a question, in the order they were said', async (t) => {
  const memory = memoryOf(t), b = await memory.remember({ ...home, content: 'B', at: new Date(2026, 1, 2), story: 'play', metadata: { n: '1' } }), a = await memory.remember({ ...home, content: 'A', at: new Date(2026, 1, 1), story: 'play', kind: 'line', occurrence: 'x' })
  const over = await memory.remember({ ...home, content: 'C', at: new Date(2026, 1, 3), source: 'chat', validTo: new Date(2025, 1, 1) })
  const go = async (which: object) => ids(await memory.entries({ taskKey: 'me', ...which }))
  assert.deepEqual(await Promise.all([go({}), go({ validity: 'current' }), go({ story: 'play' }), go({ kind: 'line' }), go({ source: 'chat' }), go({ metadata: { n: '1' } }), go({ occurrence: 'x' }), go({ ids: [over.id, b.id] }), go({ where: (e: { content: string }) => e.content < 'C' })]),
    [[a.id, b.id, over.id], [a.id, b.id], [a.id, b.id], [a.id], [over.id], [b.id], [a.id], [b.id, over.id], [a.id, b.id]])
})

test('something built on the memory can keep notes beside it, which are gone with the task', async (t) => {
  const memory = memoryOf(t)
  await memory.note('me', 'sorter/last', { id: 7 })
  await memory.note('me', 'other', 1)
  assert.deepEqual([await memory.notes('me', 'sorter/'), await memory.notes('you')], [[{ name: 'sorter/last', value: { id: 7 } }], []])
  await memory.note('me', 'other')
  assert.equal((await memory.notes('me')).length, 1)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'sorter last' })).items, [])
  await memory.forget('me')
  assert.deepEqual(await memory.notes('me'), [])
})

test('a recall can say what else it found, and why that is not among the items', async (t) => {
  const memory = memoryOf(t), ended = await memory.remember({ ...home, content: 'The boiler was old.', validTo: new Date(2025, 0, 1) }), found: number[] = []
  for (let i = 0; i < 3; i++) found.push((await memory.remember({ ...home, content: `The boiler hums, ${'loudly '.repeat(i)}.` })).id)
  const { items, candidates } = await memory.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup', limit: 2, explain: true }), of = (id: number) => candidates?.find((c) => c.id === id)
  assert.deepEqual([items.length, of(ended.id)?.outcome, candidates?.filter((c) => c.outcome === 'cut').length, of(items[0]!.id)?.places, of(items[0]!.id)?.outcome], [2, 'outside', 1, { words: 1 }, 'returned'])
})
