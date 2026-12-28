import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { inPieces, paced, powerLaw, product, subjects, type Changes, type MemoryEntry } from '../src/index.ts'
import { day, embedder, folder, home, ids, memoryOf } from './help.ts'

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

test('a word too common to count in the entries does not count in their other wordings either', async (t) => {
  const memory = memoryOf(t), boilers: number[] = []
  for (let i = 0; i < 40; i++) await memory.remember({ ...home, content: `第${i}次散步，回来晚了。`, foundBy: Array.from({ length: 10 }, (_, k) => `walk ${i} ${k}`) })
  for (let i = 0; i < 12; i++) boilers.push((await memory.remember({ ...home, content: `The boiler broke again, day ${i}, and somebody mended it.` })).id)
  const { id } = await memory.remember({ ...home, content: 'Nobody came.', foundBy: ['算了'] }), found = async (query: string) => ids((await memory.recall({ taskKey: 'me', query, lens: 'lookup', limit: 13 })).items)
  assert.deepEqual([(await found('boiler 了')).slice(0, 12).sort(), (await found('算了'))[0]], [[...boilers].sort(), id])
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

test('whoever finds what holds now is told what it was before, and why it changed, where somebody said so', async (t) => {
  for (const [almond, oat, soy, why, query] of [
    ['Mei takes almond milk.', 'Mei takes oat milk.', 'Mei takes soy milk.', 'Almonds gave her a rash.', 'Mei milk'],
    ['小梅喝杏仁奶。', '小梅喝燕麦奶。', '小梅喝豆奶。', '她对杏仁过敏。', '小梅 喝奶'],
  ] as const) {
    const memory = memoryOf(t), first = await memory.remember({ ...home, content: almond }), then = await memory.remember({ ...home, content: oat, supersedes: [first.id], reason: ` ${why} ` })
    const told = async (lens?: string, more: object = {}) => (await memory.recall({ taskKey: 'me', query, lens, ...more })).items
    for (const lens of [undefined, 'lookup', 'wander']) assert.deepEqual((await told(lens)).map((i) => [i.id, i.earlier?.map((e) => [e.id, e.headline, e.reason])]), [[then.id, [[first.id, almond, why]]]])
    assert.deepEqual((await told('lookup', { detail: 'full' }))[0]!.earlier![0], { id: first.id, headline: almond, content: almond, at: (await memory.expand(first.id)).items[0]!.written, end: (await memory.expand(first.id)).items[0]!.validity!.end, reason: why })
    assert.deepEqual([(await memory.expand(first.id)).items[0]?.validity?.endedReason, (await memory.expand(first.id)).items[0]?.validity?.supersededBy], [why, then.id])

    // each change has its own, and one for which nobody gave a reason has none
    const last = await memory.remember({ ...home, content: soy, supersedes: [then.id] }), changes = async () => (await told('lookup'))[0]!.earlier!.map((e) => [e.id, 'reason' in e, e.reason])
    assert.deepEqual(await changes(), [[then.id, false, undefined], [first.id, true, why]])
    // said again without one it keeps it, and with another it has that
    await memory.remember({ ...home, content: soy, supersedes: [then.id], reason: 'It was cheaper.' }), await memory.remember({ ...home, content: soy, supersedes: [then.id] })
    assert.deepEqual((await changes())[0], [then.id, true, 'It was cheaper.'])
    // it is told, and never looked for; what where hides takes its reason along; and it counts among the characters
    assert.deepEqual([await memory.recall({ taskKey: 'me', query: 'rash 过敏', lens: 'lookup' }).then((r) => r.items), (await told('lookup', { where: (e: MemoryEntry) => e.id !== first.id }))[0]!.earlier?.length], [[], 1])
    const other = await memory.remember({ ...home, content: `${soy} (2)` })
    assert.deepEqual([ids(await told('lookup', { charBudget: 2 * soy.length + 4 + almond.length + oat.length + 15 })).length, ids(await told('lookup', { charBudget: 500 })).sort()], [1, [last.id, other.id]])
  }
})

test('a reason says why and changes nothing else', async (t) => {
  const seen = async (reason?: string) => {
    const memory = memoryOf(t), old = await memory.remember({ ...home, content: 'The office is in Rome.', validTo: new Date('2030-01-01') }), now = await memory.remember({ ...home, content: 'The office is in Oslo.', supersedes: [old.id], ...(reason === undefined ? {} : { reason }) })
    const of = async (id: number) => { const { validity } = (await memory.expand(id)).items[0]!; return { ...validity, endedReason: undefined } }, states = [await of(old.id)]
    // what it held is said once more; it replaced something before; its end is taken back, and the time its writer had given it stands
    await memory.remember({ ...home, content: 'The office is in Rome.', validFrom: new Date('2020-01-01'), validTo: new Date('2030-01-01') }), states.push(await of(old.id))
    await memory.remember({ ...home, content: 'The office was in Bonn.', validFrom: new Date('2010-01-01') }), await memory.remember({ ...home, content: 'The office is in Rome.', validFrom: new Date('2020-01-01'), supersedes: [3] }), states.push(await of(3))
    await memory.reopen(old.id, { taskKey: 'me' }), states.push(await of(old.id))
    return [states, (await memory.expand(old.id)).items[0]!.validity?.endedReason, now.id]
  }
  assert.deepEqual(await seen('The rent went up.'), await seen())

  const memory = memoryOf(t), old = await memory.remember({ ...home, content: 'The office is in Rome.' })
  await assert.rejects(memory.remember({ ...home, content: 'The office is in Oslo.', supersedes: [old.id], reason: ' ' }), /reason is blank/)
  await assert.rejects(memory.remember({ ...home, content: 'The office is in Oslo.', reason: 'The rent went up.' }), /goes with `supersedes`/)
  // one that somebody had ended has a reason already, and neither of the two is to be lost
  await memory.end(old.id, { taskKey: 'me', reason: 'It burnt down.' })
  await assert.rejects(memory.remember({ ...home, content: 'The office is in Oslo.', supersedes: [old.id], reason: 'The rent went up.' }), /had been ended already, with a reason of its own/)
  assert.equal((await memory.count('me')).entries, 1)
  await memory.remember({ ...home, content: 'The office is in Oslo.', supersedes: [old.id] })
  assert.equal((await memory.recall({ taskKey: 'me', query: 'office', lens: 'lookup' })).items[0]?.earlier?.[0]?.reason, 'It burnt down.')
  await memory.reopen(old.id, { taskKey: 'me' })
  assert.equal((await memory.expand(old.id)).items[0]?.validity, undefined)
})

test('a reason was said with what took the place, and is forgotten with that', async (t) => {
  const path = join(folder(t), 'memory.db'), memory = memoryOf(t, {}, path), old = await memory.remember({ ...home, content: 'Mei lives in Paris.' }), now = await memory.remember({ ...home, content: 'Mei lives in Berlin.', supersedes: [old.id], reason: 'Quixotically, for a job. 因为换了工作。' })
  await memory.forget('me', [now.id])
  const { validity } = (await memory.expand(old.id)).items[0]!
  assert.deepEqual([validity?.end !== undefined, validity?.endedReason], [true, undefined])
  // it can give way to another then, and what somebody had ended for a reason of its own keeps that
  const rome = await memory.remember({ ...home, content: 'Mei lives in Rome.', supersedes: [old.id], reason: 'For love.' }), ended = await memory.remember({ ...home, content: 'Otto sings.' })
  await memory.end(ended.id, { taskKey: 'me', reason: 'He lost his voice.' })
  const flute = await memory.remember({ ...home, content: 'Otto plays the flute.', supersedes: [ended.id] })
  await memory.forget('me', [flute.id])
  assert.deepEqual([(await memory.expand(rome.id)).items[0]?.earlier?.[0]?.reason, (await memory.expand(ended.id)).items[0]?.validity?.endedReason], ['For love.', 'He lost his voice.'])
  await memory.scrub(), memory.close()
  const left = readdirSync(join(path, '..')).map((f) => readFileSync(join(path, '..', f)))
  for (const word of ['uixotic', '换了工']) assert.ok(left.every((bytes) => !bytes.includes(word)), word)
})

test('two that are there already can be told apart later: the one took the place of the other, and why', async (t) => {
  for (const [paris, berlin, why, query] of [['Mei lives in Paris.', 'Mei lives in Berlin.', 'She found work there.', 'Mei lives'], ['小梅住在巴黎。', '小梅住在柏林。', '她在那边找到了工作。', '小梅住在']] as const) {
    const memory = memoryOf(t), old = await memory.remember({ ...home, content: paris }), now = await memory.remember({ ...home, content: berlin })
    assert.equal(await memory.end(old.id, { taskKey: 'me', by: now.id, reason: ` ${why} ` }), true)
    const { items } = await memory.recall({ taskKey: 'me', query, lens: 'lookup' })
    assert.deepEqual(items.map((i) => [i.id, i.earlier?.map((e) => [e.id, e.reason])]), [[now.id, [[old.id, why]]]])
    assert.equal(await memory.end(old.id, { taskKey: 'me', by: now.id, reason: 'Again.' }), false, 'the first reason stands')
    await memory.reopen(old.id, { taskKey: 'me' })
    assert.equal((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.length, 2)
  }

  const memory = memoryOf(t), at = new Date('2025-12-10'), early = await memory.remember({ ...home, content: 'The office is in Rome.', validFrom: new Date('2025-01-01') }), late = await memory.remember({ ...home, content: 'The office is in Oslo.', validFrom: new Date('2025-06-01') })
  await memory.end(early.id, { taskKey: 'me', by: late.id, reason: 'The rent went up.' })
  assert.deepEqual((await memory.expand(early.id)).items[0]?.validity?.end, new Date('2025-06-01'), 'when the other began')
  await memory.reopen(early.id, { taskKey: 'me' }), await memory.end(early.id, { taskKey: 'me', by: late.id, reason: 'The rent went up.', at })
  assert.deepEqual((await memory.expand(early.id)).items[0]?.validity?.end, at, 'or when you say')
  // what a write that supersedes may not do, this may not either
  const bonn = await memory.remember({ ...home, content: 'The office is in Bonn.' }), sum = await memory.remember({ ...home, content: 'It moves a lot.', from: [late.id, bonn.id], derived: true })
  await assert.rejects(memory.end(late.id, { taskKey: 'me', by: early.id, reason: 'no' }), /entry 2 had not begun by then/)
  await assert.rejects(memory.end(late.id, { taskKey: 'me', by: early.id, reason: 'no', at }), /entry 2 replaces entry 1/)
  await assert.rejects(memory.end(bonn.id, { taskKey: 'me', by: bonn.id, reason: 'no' }), /cannot replace itself/)
  await assert.rejects(memory.end(bonn.id, { taskKey: 'me', by: sum.id, reason: 'no' }), /is made of entry 3, and cannot replace it/)
  await assert.rejects(memory.end(bonn.id, { taskKey: 'me', by: 99, reason: 'no' }), /there is no entry 99/)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'office', lens: 'lookup' })).items.map((i) => i.id).sort(), [late.id, bonn.id])
})

test('one can be said to have given way to another that is over by now, and to one other alone', async (t) => {
  const memory = memoryOf(t), say = async (content: string) => (await memory.remember({ ...home, content })).id, end = (id: number, by?: number) => memory.end(id, { taskKey: 'me', by, reason: 'It was moved.' })
  const [monday, tuesday, friday] = [await say('The play is on Monday.'), await say('The play is on Tuesday.'), await say('The play is on Friday.')]
  assert.equal(await end(tuesday), true)
  assert.equal(await end(monday, tuesday), true, 'that it was so for a while can be told afterwards')
  assert.deepEqual((await memory.expand(monday)).items[0]?.validity?.supersededBy, tuesday)
  // a second one is told of, whether or not there was a reason, and not passed over as if nothing had been asked
  await assert.rejects(end(monday, friday), /entry 1 was already replaced by entry 2/)
  await assert.rejects(memory.remember({ ...home, content: 'The play is off.', supersedes: [monday] }), /already replaced by entry 2/)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'play', lens: 'lookup' })).items.map((i) => i.id), [friday])
})

test('what is said for new words alone leaves what was said of those that are there', async (t) => {
  const memory = memoryOf(t), rule = { ...home, content: 'Never open the red valve.' }, stamp = { ifNew: { grade: 'associative', metadata: { from: 'a model' }, note: 'as it said', headline: 'Valve' } } as const
  const held = await memory.remember({ ...rule, grade: 'authoritative', metadata: { page: '12' } }), again = await memory.remember({ ...rule, ...stamp }), other = await memory.remember({ ...home, content: 'The valve is loud.', headline: 'Loud', ...stamp })
  const told = await memory.entries({ taskKey: 'me' })
  assert.equal(again.id, held.id)
  assert.deepEqual(told.map((i) => [i.grade, i.metadata, i.note, i.headline]), [['authoritative', { page: '12' }, undefined, rule.content], ['associative', { from: 'a model' }, 'as it said', 'Loud']], 'and what is said in any case comes before it')
  assert.deepEqual([told[0]?.revision, other.id], [0, 2])
})

test('whether one has told it already can be asked by the words themselves', async (t) => {
  const memory = memoryOf(t), say = (content: string, more: object = {}) => memory.remember({ ...home, content, ...more }), held = async (content: string, more: object = {}) => ids(await memory.entries({ taskKey: 'me', content, ...more }))
  const plain = await say('Call me back.'), mine = await say('Call me back.', { by: 'Mei' }), kind = await say('Call me back.', { kind: 'promise' }), away = await memory.remember({ taskKey: 'me', scope: 'work', content: 'Call me back.' })
  await say('Call me back, please.'), await say('回我电话。')
  await memory.end(plain.id, { taskKey: 'me', reason: 'She did.' })
  const anew = await say('Call me back.')
  assert.deepEqual([await held('Call me back.'), await held('Call me back.', { scope: 'work' }), await held('Call me back.', { kind: 'promise' }), await held('Call me'), await held('回我电话。')], [[plain.id, mine.id, kind.id, away.id, anew.id], [away.id], [kind.id], [], [6]])
})

test('an entry tells what others say it has to do with them, as well as what its own writer said', async (t) => {
  const memory = memoryOf(t), fee = await memory.remember({ ...home, content: 'The fee is ten.' }), doubt = await memory.remember({ ...home, content: 'The fee was twelve last time.', links: [{ to: fee.id, kind: 'disputes', note: 'by the bill' }] })
  await memory.link(fee.id, doubt.id, { kind: 'reminds-of', symmetric: true })
  const { items } = await memory.recall({ taskKey: 'me', query: 'fee', lens: 'lookup' }), of = (id: number) => items.find((i) => i.id === id)
  assert.deepEqual([of(fee.id)?.links, of(fee.id)?.linkedBy], [[{ to: doubt.id, kind: 'reminds-of' }], [{ from: doubt.id, kind: 'disputes', note: 'by the bill' }]])
  assert.deepEqual([of(doubt.id)?.links?.map((l) => l.kind), of(doubt.id)?.linkedBy], [['disputes', 'reminds-of'], undefined])
  assert.equal((await memory.recall({ taskKey: 'me', query: 'fee', lens: 'lookup', limit: 1 })).items[0]?.linkedBy, undefined, 'only where that one is told as well')
  assert.deepEqual((await memory.ties([fee.id], ['disputes'])), [{ from: doubt.id, to: fee.id, kind: 'disputes', weight: 1, note: 'by the bill' }])
})

test('a long text is put in pieces where a reader would stop, and nothing of it is lost', () => {
  const pieces = (text: string, most: number) => { const all = inPieces(text, most); assert.equal(all.join(''), text); assert.ok(all.every((p) => p.length <= most)); return all }
  assert.deepEqual(pieces('One line.\nAnother.\n\nA new part. It goes on.', 30), ['One line.\nAnother.\n\n', 'A new part. It goes on.'])
  assert.deepEqual(pieces('One line here.\nAnother one here.', 20), ['One line here.\n', 'Another one here.'])
  assert.deepEqual(pieces('It rains. It pours. It ends.', 22), ['It rains. It pours. ', 'It ends.'])
  assert.deepEqual(pieces('今天下雨了。我们没有出门。明天再说吧。', 14), ['今天下雨了。我们没有出门。', '明天再说吧。'])
  assert.deepEqual([pieces('abcdefghij', 4), pieces('ab😀cd', 3), pieces('', 5), pieces('short', 5)], [['abcd', 'efgh', 'ij'], ['ab', '😀c', 'd'], [], ['short']])
  assert.throws(() => inPieces('a', 0), /one character at least/)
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
  // what has yet to begin counts from its day on, as it does for every other reading
  await memory.remember({ ...home, content: 'Four.', source: 'a', validFrom: new Date(2026, 0, 20) }), await memory.remember({ ...home, content: 'Five.', source: 'b', validFrom: new Date(2026, 0, 20) })
  assert.deepEqual(await memory.sources('me'), [{ scope: 'home', source: 'a', entries: 2, latest }])
  memory.pass(30 * day)
  assert.deepEqual((await memory.sources('me')).map((s) => [s.source, s.entries]), [['a', 3], ['b', 1]])
})

test('what has a recheck comes due until somebody looked, and that is no use of it', async (t) => {
  const memory = memoryOf(t), fee = await memory.remember({ ...home, content: 'The fee is ten.', recheck: 'price list' }), gate = await memory.remember({ ...home, content: 'The gate is green.', recheck: 'look' })
  await memory.remember({ ...home, content: 'Nothing to check.' })
  const before = (await memory.expand(fee.id, { lens: 'lookup' })).items[0]!, start = memory.now()
  assert.deepEqual(ids(await memory.due({ taskKey: 'me' })), [fee.id, gate.id])
  await memory.confirm(fee.id, { taskKey: 'me' })
  assert.deepEqual([ids(await memory.due({ taskKey: 'me' })), ids(await memory.due({ taskKey: 'me', since: start })), ids(await memory.due({ taskKey: 'me', limit: 1 }))], [[gate.id, fee.id], [gate.id], [gate.id]])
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

test('what somebody said gives way to nothing that was derived, whether or not that was made of it', async (t) => {
  for (const [tea, awake, seat, made, query] of [['Mei drank tea at ten.', 'Mei lay awake.', 'Otto wants the window seat.', 'Tea keeps Mei awake.', 'window seat'], ['小梅十点喝了茶。', '小梅睡不着。', '小鹿想坐窗边。', '喝茶让小梅睡不着。', '窗边']] as const) {
    const memory = memoryOf(t), from: number[] = []
    for (const content of [tea, awake]) from.push((await memory.remember({ ...home, content })).id)
    const otto = await memory.remember({ ...home, content: seat }), found = async () => ids((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items)
    await assert.rejects(memory.remember({ ...home, content: made, from, derived: true, supersedes: [otto.id] }), /entry 3 is somebody's own word, and what is derived cannot replace it/)
    assert.equal((await memory.count('me')).entries, 3, 'and nothing is written')
    const { id } = await memory.remember({ ...home, content: made, from, derived: true })
    await assert.rejects(memory.end(otto.id, { taskKey: 'me', by: id, reason: 'So it seems.' }), /somebody's own word/)
    assert.deepEqual(await found(), [otto.id])
    // that it is over is for somebody to say, and why
    assert.equal(await memory.end(otto.id, { taskKey: 'me', reason: 'He flew.' }), true)
    assert.deepEqual(await found(), [])
  }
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

test('what somebody says in the very words of something derived is an entry of its own, and outlives it', async (t) => {
  for (const content of ['Tea keeps Mei awake.', '喝茶让小梅睡不着。']) {
    const memory = memoryOf(t), tea = await memory.remember({ ...home, content: 'Mei drank tea.' }), derive = () => memory.remember({ ...home, content, from: [tea.id], derived: true })
    const made = await derive(), own = await memory.remember({ ...home, content, note: 'so she says' })
    assert.deepEqual([own.id === made.id, (await derive()).id, (await memory.remember({ ...home, content })).id], [false, made.id, own.id], 'and each, once more, is the one it was')
    assert.equal(await memory.forget('me', [tea.id]), 2)
    assert.deepEqual((await memory.entries({ taskKey: 'me' })).map((i) => [i.id, i.derived, i.note]), [[own.id, undefined, 'so she says']])
  }
})

test('whose a reason is was noted with it, whatever the times say', async (t) => {
  const memory = memoryOf(t), reasonOf = async (id: number) => (await memory.expand(id)).items[0]?.validity?.endedReason
  // it had an end before anything took its place, for which nobody gave a reason
  const nine = await memory.remember({ ...home, content: 'The fee is nine.', validTo: new Date('2025-12-01') }), ten = await memory.remember({ ...home, content: 'The fee is ten.', supersedes: [nine.id], reason: 'The rent went up.' })
  assert.equal(await reasonOf(nine.id), 'The rent went up.')
  await memory.forget('me', [ten.id])
  assert.equal(await reasonOf(nine.id), undefined)
  // and one for a day to come, with a reason of its own, before which another took its place without any
  const hall = await memory.remember({ ...home, content: 'We rent the hall.' })
  await memory.end(hall.id, { taskKey: 'me', reason: 'It is to be sold.', at: new Date('2027-01-01') })
  const barn = await memory.remember({ ...home, content: 'We rent the barn.', supersedes: [hall.id] })
  await assert.rejects(memory.remember({ ...home, content: 'We rent the barn.', supersedes: [hall.id], reason: 'It is cheaper.' }), /with a reason of its own/)
  await memory.forget('me', [barn.id])
  assert.equal(await reasonOf(hall.id), 'It is to be sold.')
})

test('a change is over once it is made or refused, for whoever holds on to it', async (t) => {
  const memory = memoryOf(t), kept = await memory.remember({ ...home, content: 'The passport is in the drawer.' })
  let held!: Changes, after: Promise<void> | undefined
  const late = async (change: Changes) => { change.remember({ ...home, content: 'Refused.' }); await Promise.resolve(); change.forget('me', [kept.id]) }
  await assert.rejects(memory.change((change) => (after = late(change)) as never), /cannot wait for a promise/)
  await assert.rejects(after!, /this change is over/)
  await memory.change((change) => { held = change })
  for (const write of [() => held.forget('me'), () => held.remember({ ...home, content: 'Late.' }), () => held.note('me', 'mine', 1), () => held.entry(kept.id)]) assert.throws(write, /this change is over/)
  assert.deepEqual([ids(await memory.entries({ taskKey: 'me' })), await memory.notes('me')], [[kept.id], []])
})

test('what where hides is in nothing that is told of another', async (t) => {
  for (const [old, now, why, tea, made, query] of [['Mei lives in Paris.', 'Mei lives in Berlin.', 'She found work.', 'Mei drank tea.', 'Mei moves, and drinks.', 'Mei Paris'], ['小梅住在巴黎。', '小梅住在柏林。', '她换了工作。', '小梅喝了茶。', '小梅搬家又喝茶。', '小梅 巴黎']] as const) {
    const memory = memoryOf(t), paris = await memory.remember({ ...home, content: old }), berlin = await memory.remember({ ...home, content: now, supersedes: [paris.id], reason: why }), drank = await memory.remember({ ...home, content: tea })
    await memory.remember({ ...home, content: made, from: [berlin.id, drank.id], derived: true })
    const told = async (lens: string | undefined, hidden: number) => JSON.stringify([await memory.recall({ taskKey: 'me', query, lens, detail: 'full', explain: true, where: (e) => e.id !== hidden }), await memory.expand(berlin.id, { lens, where: (e) => e.id !== hidden }), await memory.around(drank.id, { where: (e) => e.id !== hidden })])
    for (const lens of [undefined, 'lookup', 'wander']) {
      const without = await told(lens, paris.id)
      assert.deepEqual([without.includes(old), without.includes(why), without.includes(now)], [false, false, true], lens)
    }
    // nor is what was derived from it so much as named, where its sources are told in its place
    const { candidates } = await memory.recall({ taskKey: 'me', query: made, lens: 'lookup', explain: true, where: (e) => e.id !== drank.id })
    assert.deepEqual(candidates?.map((c) => c.headline).filter((text) => text === made || text === tea), [])
  }
})

test('what where hides is not so much as named beside another, and of a way that leads through it is told only that there is one', async (t) => {
  const memory = memoryOf(t), where = (e: MemoryEntry) => !e.metadata?.secret, secret = { metadata: { secret: 'yes' } }
  const gift = await memory.remember({ ...home, content: 'A present for Mei.', ...secret }), shed = await memory.remember({ ...home, content: 'The shed is locked.', from: [gift.id] }), key = await memory.remember({ ...home, content: 'The key is in the hall.' })
  const sum = await memory.remember({ ...home, kind: 'summary', content: 'Shed and key, in short.', from: [gift.id, shed.id], derived: true }), moved = await memory.remember({ ...home, content: 'The key is with the present.', supersedes: [key.id], ...secret })
  const ring = await memory.remember({ ...home, content: 'Silver polish.', links: [{ to: gift.id, kind: 'is-for', symmetric: true, note: 'it is a ring' }] })
  const told = async (id: number, how: object = { where }) => (await memory.expand(id, { hops: 0, ...how })).items[0]!
  assert.deepEqual([(await told(shed.id)).from, (await told(sum.id)).from, (await told(key.id)).validity?.supersededBy, (await told(key.id)).validity?.end !== undefined], [undefined, [shed.id], undefined, true])
  assert.deepEqual([(await told(shed.id, {})).from, (await told(sum.id, {})).from, (await told(key.id, {})).validity?.supersededBy], [[gift.id], [gift.id, shed.id], moved.id])
  assert.deepEqual((await memory.entries({ taskKey: 'me', where })).map((i) => i.from), [undefined, undefined, [shed.id], undefined])

  // found through it, or come to from it, an entry says how far that was and by what kind of tie, and neither from where nor what was said of it
  const way = (items: { id: number; reach?: object }[], id: number) => items.find((i) => i.id === id)?.reach
  assert.deepEqual(way((await memory.recall({ taskKey: 'me', query: 'present', where })).items, ring.id), { steps: 1, kind: 'is-for', weight: 1 })
  assert.deepEqual(way((await memory.recall({ taskKey: 'me', query: 'present' })).items, ring.id), { steps: 1, origin: gift.id, from: gift.id, kind: 'is-for', weight: 1, note: 'it is a ring' })
  assert.deepEqual(way((await memory.expand(shed.id, { hops: 2, where, kinds: ['comes-from', 'is-for'] })).items, ring.id), { steps: 2, origin: shed.id, kind: 'is-for', weight: 1 })
  for (const lens of [undefined, 'lookup', 'wander']) {
    const all = []
    for await (const { items } of memory.walk({ taskKey: 'me', query: 'shed key polish', lens, where })) all.push(...items)
    assert.ok(all.length > 0 && all.every((i) => ![i.reach?.from, i.reach?.origin, i.validity?.supersededBy, ...i.from ?? [], ...i.changed ?? []].some((id) => id === gift.id || id === moved.id)), lens)
  }
  // that what it was made of is otherwise by now is told all the same
  await memory.amend(gift.id, { taskKey: 'me', note: 'It is given.' })
  assert.deepEqual([(await told(sum.id)).changed, (await told(sum.id, {})).changed], [[], [gift.id]])
  // and what is only of another kind than was asked for is no secret
  const summaries = await memory.remember({ ...home, kind: 'summary', content: 'Polish and shed.', from: [shed.id, ring.id], derived: true }), kinds = []
  for await (const { items } of memory.walk({ taskKey: 'me', query: 'polish', kind: 'summary', derived: 'itself' })) kinds.push(...items.map((i) => [i.id, i.from]))
  assert.deepEqual(kinds, [[summaries.id, [shed.id, ring.id]], [summaries.id, [shed.id, ring.id]]])
})

test('a filter that fails is told of, in whatever script one asks, and never looks like a memory that holds nothing', async (t) => {
  for (const [content, query] of [['Mei drinks tea.', 'tea'], ['小梅喝茶。', '喝茶']] as const) {
    const errors: unknown[] = [], memory = memoryOf(t, { onModelError: (error) => errors.push(error) }), tea = await memory.remember({ ...home, content })
    await memory.remember({ ...home, content: `${content} (2)`, from: [tea.id], derived: true })
    for (const lens of [undefined, 'lookup', 'wander']) for (const derived of [undefined, 'itself', 'sources', 'nothing'] as const) {
      const recall = (where: (e: MemoryEntry) => boolean) => memory.recall({ taskKey: 'me', query, lens, derived, where })
      await assert.rejects(recall(() => { throw new Error('the filter broke') }), /the filter broke/, `${query} ${lens} ${derived}`)
      await assert.rejects(recall((async () => true) as never), /where gave a promise/)
      assert.ok((await recall(() => true)).items.length > 0)
    }
    await assert.rejects(memory.expand(tea.id, { where: () => { throw new Error('the filter broke') } }), /the filter broke/)
    assert.deepEqual(errors, [], 'and it is no failure of a model, which the search could do without')
  }
})

test('what a part keeps with an entry for itself comes back to it, and never to who reads through a filter', async (t) => {
  for (const [content, query] of [['She wants to be alone.', 'alone'], ['她想一个人待着。', '一个人']] as const) {
    const memory = memoryOf(t), internal = JSON.stringify({ because: [7] }), { id } = await memory.remember({ ...home, content, internal, metadata: { 'said.internal': 'ours' } }), where = () => true
    const told = async (more: object = {}) => [(await memory.entries({ taskKey: 'me', ...more }))[0], (await memory.recall({ taskKey: 'me', query, lens: 'lookup', ...more })).items[0], (await memory.expand(id, more)).items[0], (await memory.around(id, more))[0]]
    assert.deepEqual((await told()).map((i) => [i?.internal, i?.metadata]), Array(4).fill([internal, { 'said.internal': 'ours' }]))
    assert.deepEqual((await told({ where })).map((i) => [i!.id, 'internal' in i!, i?.metadata]), Array(4).fill([id, false, { 'said.internal': 'ours' }]))
    // written again without it, it stays, and with another it is that
    await memory.remember({ ...home, content })
    assert.equal((await told())[0]?.internal, internal)
    await memory.remember({ ...home, content, internal: '{}' })
    assert.equal((await told())[0]?.internal, '{}')
    assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'because', lens: 'lookup' })).items, [], 'and it is never looked for')
  }
})

test('how well an entry answers is measured by the best that may be told, and not by one that is hidden or over', async (t) => {
  for (const [long, near, far, fill] of [
    ['昨晚故意拿一袋面粉放回地下室，今早做出来又塌了；同一个酵种、楼上那袋面粉，好好的。就是潮的事，不怪酵种。', '我看是地下室太潮了，面粉摸着都发黏。', '小林今天送面粉晚了两个小时。', (i: number) => `今天第${i}位客人买了豆浆。`],
    ['Last night I put one bag of flour back into the cellar, and the loaves collapsed; the bag from upstairs was fine.', 'The cellar is damp, and the flour is sticky.', 'The flour came two hours late.', (i: number) => `Guest number ${i} bought soup.`],
  ] as const) {
    const memory = memoryOf(t), write = async (content: string) => (await memory.remember({ ...home, content })).id, [nearest, farther] = [await write(near), await write(far)]
    for (let i = 0; i < 8; i++) await write(fill(i))
    const own = await write(long), found = async (more: object = {}) => (await memory.recall({ taskKey: 'me', query: long, lens: 'lookup', explain: true, ...more })).candidates!.filter((c) => c.outcome === 'returned')
    assert.equal((await found())[0]?.id, own)
    const hidden = await found({ where: (e: MemoryEntry) => e.id !== own })
    assert.deepEqual([hidden[0]?.id, hidden[0]!.places.words !== undefined], [nearest, true])
    await memory.end(own, { taskKey: 'me', reason: 'So much for that.' })
    const over = await found()
    assert.deepEqual([over[0]?.id, over[0]!.places.words !== undefined, over.findIndex((c) => c.id === farther) > 0], [nearest, true, true])
  }
})

test('an ended or hidden match does not change how the others rank, by words, by meaning or by both', async (t) => {
  // the number in a text sets its distance in meaning, and the amount of filler how well its words match
  const angles = { model: 'angles', embed: async (texts: string[]) => texts.map((text) => { const at = Number(/~(\d+)/.exec(text)?.[1] ?? 0) / 200; return [Math.cos(at), Math.sin(at)] }) }
  for (const [word, none, filler, query] of [['boiler', 'Nothing of that', ' and so on', 'boiler'], ['锅炉', '别的事情', '，还有很多别的话', '锅炉']] as const) {
    const fill = async (extra: 'none' | 'over' | 'hidden') => {
      // no fading, since one more write makes all other entries a little older
      const memory = memoryOf(t, { embedder: angles, linking: [], salience: false, learning: { recall: false }, forgetting: paced(powerLaw(), () => 0), rankings: { product: product() } }), write = async (content: string, more: object = {}) => (await memory.remember({ ...home, content, ...more })).id
      // one with the exact words and a distant meaning, 20 near in meaning without the word, and 90 that match a little in both ways
      const exact = await write(`${word} ~250`)
      for (let i = 0; i < 20; i++) await write(`${none} ~${i + 5}`)
      for (let i = 0; i < 90; i++) await write(`${word}${filler.repeat(1 + i)} ~${30 + i}`)
      if (extra !== 'none') {
        const id = await write(`${word} ${word} ~1`, extra === 'hidden' ? { metadata: { secret: 'yes' } } : {})
        if (extra === 'over') await memory.end(id, { taskKey: 'me', reason: 'No more.' })
      }
      return { exact, read: async (more: object) => {
        const { items, candidates } = await memory.recall({ taskKey: 'me', query, explain: true, where: (e) => !e.metadata?.secret, ...more })
        return { items: items.map((i) => [i.id, i.relevance]), pool: candidates!.filter((c) => c.outcome !== 'outside').map((c) => [c.id, c.places, c.measures]) }
      } }
    }
    const [plain, over, hidden] = [await fill('none'), await fill('over'), await fill('hidden')]
    for (const lens of ['lookup', 'wander', undefined]) for (const channels of [undefined, ['words'], ['meaning']]) for (const ranking of [undefined, 'product']) for (const limit of [3, 10]) {
      const how = { lens, channels, ranking, limit }, is = await plain.read(how)
      for (const [name, other] of [['over', over], ['hidden', hidden]] as const) assert.deepEqual(await other.read(how), is, `${name} ${JSON.stringify(how)}`)
    }
    assert.ok((await over.read({ lens: 'lookup' })).items.slice(0, 2).some(([id]) => id === over.exact), 'the exact words stay near the top')
    assert.equal((await over.read({ lens: 'lookup' })).pool.length, 40 + 20, 'the pool keeps its size')
  }
})

test('ended rules and ended entries about a subject do not crowd out current ones', async (t) => {
  const annotate = async ({ content }: { content: string }) => (content.includes('Mei') ? ['Mei'] : []), memory = memoryOf(t, { annotate }), rule = await memory.remember({ ...home, content: 'Never open the red valve.', grade: 'authoritative' }), old = await memory.remember({ ...home, content: 'Mei keeps bees.' })
  for (let i = 0; i < 60; i++) {
    const { id } = await memory.remember({ ...home, content: `The gate shuts at ${i}.`, grade: 'authoritative' }), said = await memory.remember({ ...home, content: `Mei was away, day ${i}.` })
    for (const one of [id, said.id]) await memory.end(one, { taskKey: 'me', reason: 'That is over.' })
  }
  assert.ok(ids((await memory.recall({ taskKey: 'me', query: 'something else' })).items).includes(rule.id))
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'Mei', channels: ['subjects'] })).items).filter((id) => id !== rule.id), [old.id])
  // zero entries per subject turns the channel off
  const none = memoryOf(t, { annotate, channels: [subjects({ each: 0 })] })
  await none.remember({ ...home, content: 'Mei keeps bees.' })
  assert.deepEqual((await none.recall({ taskKey: 'me', query: 'Mei' })).items, [])
})

test('what was derived from something derived is told by no way of reading once the words at the bottom hold no longer', async (t) => {
  const memory = memoryOf(t), tea = await memory.remember({ ...home, content: 'Mei drank tea.' }), awake = await memory.remember({ ...home, content: 'She lies awake.', from: [tea.id], derived: true }), top = await memory.remember({ ...home, content: 'Caffeine is bad for her.', from: [awake.id], derived: true })
  const found = async (lens?: string, validity?: 'history') => ids((await memory.recall({ taskKey: 'me', query: 'caffeine', lens, validity })).items)
  assert.deepEqual([(await found('wander'))[0], await found('lookup')], [top.id, [tea.id]])
  await memory.end(tea.id, { taskKey: 'me', reason: 'It was water.' })
  for (const lens of [undefined, 'lookup', 'wander']) assert.deepEqual(await found(lens), [], lens)
  assert.deepEqual([(await found('wander', 'history'))[0], ids((await memory.expand(tea.id, { lens: 'wander' })).items)], [top.id, [tea.id]])
})

test('with nothing derived, neither an entry nor a tie that was leads anywhere', async (t) => {
  for (const [lines, made, query] of [[['We missed the ferry.', 'The cafe opens at five.', 'It rained.', 'Otto sings.', 'Lin dreams of a bakery.'], 'Early hours, all of it.', 'early hours ferry'], [['我们误了渡轮。', '咖啡馆五点开门。', '下雨了。', '小鹿唱歌。', '小林想开面包店。'], '都是清晨的事。', '清晨 渡轮']] as const) {
    const [plain, other] = [memoryOf(t), memoryOf(t)]
    for (const memory of [plain, other]) for (const content of lines) await memory.remember({ ...home, content })
    await other.remember({ ...home, content: made, from: [2, 5], derived: true }), await other.link(1, 5, { kind: 'reminds-of', symmetric: true, derived: true, note: 'early' })
    const read = async (memory: typeof plain, more: object) => {
      const walked = []
      for await (const { items } of memory.walk({ taskKey: 'me', query, lens: 'wander', limit: 1, ...more }, { maxItems: 4 })) walked.push(items.map((i) => [i.id, i.reach?.from, i.reach?.kind]))
      return [walked, ...await Promise.all([undefined, 'lookup', 'wander'].map(async (lens) => (await memory.recall({ taskKey: 'me', query, lens, ...more })).items.map((i) => [i.id, i.reach?.from, i.reach?.kind])))]
    }
    assert.deepEqual(await read(other, { derived: 'nothing' }), await read(plain, {}))
    assert.notDeepEqual(await read(other, {}), await read(plain, {}))
  }
})

test('a tie that a program saw is theirs who state it after that, and stays theirs', async (t) => {
  const memory = memoryOf(t), [a, b, c] = [await memory.remember({ ...home, content: 'One.' }), await memory.remember({ ...home, content: 'Two.' }), await memory.remember({ ...home, content: 'Three.' })]
  const see = (from: number, to: number) => memory.link(from, to, { kind: 'reminds-of', note: 'seen', derived: true }), tie = async (from: number) => (await memory.ties([from], ['reminds-of'])).find((l) => l.from === from)
  await see(a.id, b.id), await see(b.id, c.id)
  assert.deepEqual(await tie(a.id), { from: a.id, to: b.id, kind: 'reminds-of', weight: 1, note: 'seen', derived: true })
  await memory.link(a.id, b.id, { kind: 'reminds-of', note: 'mine' }), await see(a.id, b.id)
  await memory.link(b.id, c.id, { kind: 'reminds-of' })
  assert.deepEqual([await tie(a.id), await tie(b.id)], [{ from: a.id, to: b.id, kind: 'reminds-of', weight: 3, note: 'mine' }, { from: b.id, to: c.id, kind: 'reminds-of', weight: 2 }], 'with what they say of it, and nothing that the program had said')
})

test('where two are tied in several ways the one is told that has a reason, and no other entries come for that', async (t) => {
  for (const [lines, note, query] of [[['We missed the ferry.', 'The cafe opens at five.', 'It rained.'], 'both by the harbour', 'ferry'], [['我们误了渡轮。', '咖啡馆五点开门。', '下雨了。'], '都在码头', '渡轮']] as const) {
    const told = async (said?: string) => {
      const memory = memoryOf(t), all = []
      for (const [i, content] of lines.entries()) await memory.remember({ ...home, content, links: i === 1 ? [{ to: 1, kind: 'reminds-of', symmetric: true, note: said }] : [] })
      for await (const { items } of memory.walk({ taskKey: 'me', query, lens: 'wander', limit: 1 }, { maxItems: 3 })) all.push(items)
      return [...all, (await memory.expand(1, { lens: 'wander' })).items, (await memory.recall({ taskKey: 'me', query })).items]
    }
    const [plain, reasoned] = [await told(), await told(note)], ways = (all: typeof plain) => all.map((items) => items.find((i) => i.id === 2)?.reach).filter(Boolean).map((r) => [r!.kind, r!.note])
    assert.deepEqual(reasoned.map(ids), plain.map(ids))
    assert.deepEqual([ways(plain)[0], new Set(ways(reasoned).map(String))], [['precedes', undefined], new Set([`reminds-of,${note}`])])
  }
})
