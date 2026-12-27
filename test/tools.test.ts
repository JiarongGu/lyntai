// A language model that goes through a memory by itself: what it is told, and what it may do.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matterTool, openMatters } from '../src/matters.ts'
import { retraceTool } from '../src/retrace.ts'
import { readingTools, writingTools, type Proposal, type ReadingSettings, type WritingSettings } from '../src/tools.ts'
import type { Memory, Tool } from '../src/index.ts'
import { embedder, home, memoryOf } from './help.ts'

/** Calls tools by the end of their names, as whoever runs a model would. */
const caller = (tools: Tool[]) => async (name: string, given?: unknown) => JSON.parse(await tools.find((tool) => tool.name.endsWith(name))!.run(given)) as Record<string, any>
const reader = (memory: Memory, more: Partial<ReadingSettings> = {}) => caller(readingTools(memory, { taskKey: 'me', ...more }))
const writer = (memory: Memory, more: Partial<WritingSettings> = {}) => caller([...readingTools(memory, { ...home, ...more }), ...writingTools(memory, { ...home, ...more })])

test('a model looks something up, opens what it found, and is told that there is more to read, and when nothing close is known', async (t) => {
  const memory = memoryOf(t, { embedder }), call = reader(memory, { show: ['page', 'none'] })
  const long = `The car stands in the street. ${'It is red and loud. '.repeat(20)}`, car = await memory.remember({ ...home, content: long, by: 'Mei', at: new Date(2025, 4, 6), metadata: { page: '12', secret: 'yes' } }), rule = await memory.remember({ ...home, content: 'Never sell the car.', grade: 'authoritative' })
  await memory.remember({ ...home, content: 'A cat sleeps.' }), await memory.remember({ taskKey: 'other', scope: 'home', content: 'Their car is blue.' })
  const { lookedBy, items } = await call('lookup', { query: 'automobile' }), of = (id: number) => items.find((i: { id: number }) => i.id === id)
  assert.deepEqual([lookedBy, of(car.id).content, of(car.id).by, of(car.id).day, of(car.id).metadata, of(rule.id).content, of(rule.id).grade], [['words', 'meaning'], null, 'Mei', '2025-05-06', { page: '12' }, 'Never sell the car.', 'authoritative'])
  assert.ok(of(car.id).meaning > 0.9 && items.every((i: { headline: string }) => !i.headline.includes('blue')))
  assert.ok((await call('lookup', '{"query": "lease"}')).items.every((i: { meaning: number }) => i.meaning < 0.2), 'something is always nearest, and it says how near')
  const before = (await memory.entries({ taskKey: 'me' })).map((i) => i.retrievability)
  assert.deepEqual((await memory.entries({ taskKey: 'me' })).map((i) => i.retrievability), before, 'and to look changes nothing')

  const opened = await call('open', { id: String(car.id) })
  assert.deepEqual([opened.items[0].content, opened.items[1].way.from, opened.items[1].content === null || opened.items[1].grade === 'authoritative'], [long, car.id, true])
  for (const id of [4, 99, undefined]) assert.match((await call('open', { id })).error, /no such entry here/, 'of another task it learns nothing')
  assert.match((await reader(memory, { where: (e) => e.id !== car.id })('open', { id: car.id })).error, /no such entry here/)
  for (const [given, error] of [['{', /one JSON object/], [{}, /say in 'query' what to look up/], [{ query: 5 }, /'query' is a text/], [{ query: 'car', limit: 'many' }, /'limit' is a whole number/]] as const) assert.match((await call('lookup', given)).error, error)
  assert.equal((await call('lookup', { query: 'car', limit: 1 })).items.length, 1)
})

test('a model wanders from what is talked about, and gets lines with the way to each', async (t) => {
  const memory = memoryOf(t), call = reader(memory)
  for (const content of [`We missed the ferry. ${'It was late. '.repeat(20)}`, 'The cafe opens at five.', 'It rained.']) await memory.remember({ ...home, content })
  const bakery = await memory.remember({ ...home, content: 'Lin dreams of a bakery.', links: [{ to: 2, kind: 'reminds-of', symmetric: true, note: 'both are up early' }] }), { items } = await call('wander', { about: 'ferry', limit: 4 })
  assert.deepEqual([items.length, items.every((i: { content: unknown }) => i.content === null), items[0].way], [4, true, undefined])
  assert.deepEqual(items.find((i: { id: number }) => i.id === bakery.id).way, { from: 2, steps: 2, by: 'both are up early' })
  assert.equal((await call('wander', {})).items[0].id, bakery.id, 'with nothing to go by it begins at what came up last')
  // and from one entry it goes as far as it wants to
  const reached = async (hops?: number) => (await call('open', { id: 1, hops })).items.map((i: { id: number }) => i.id).sort()
  assert.deepEqual([await reached(0), await reached(), await reached(2)], [[1], [1, 2], [1, 2, 3, bakery.id]])
})

test('where a model looks is for you to say, unless you let it name the place', async (t) => {
  const memory = memoryOf(t), at = async (scope: string) => (await memory.remember({ taskKey: 'me', scope, content: `The boiler at ${scope}.` })).id, [here, away] = [await at('home'), await at('work')]
  const found = async (more: Partial<ReadingSettings>, name: string) => (await reader(memory, more)(name, { query: 'boiler', about: 'boiler', scope: 'work' })).items.map((i: { id: number }) => i.id)
  for (const name of ['lookup', 'wander']) assert.deepEqual([(await found({ scope: 'home' }, name))[0], (await found({ scope: 'home', scopes: true }, name))[0]], [here, away], name)
  const names = (more: Partial<ReadingSettings>) => readingTools(memory, { taskKey: 'me', ...more }).filter((tool) => 'scope' in tool.parameters.properties).map((tool) => tool.name)
  assert.deepEqual([names({}), names({ scopes: true })], [[], ['memory_lookup', 'memory_wander']], 'and it is told so only then')
})

test('what a model writes holds from then on, with what you want noted of it; and what was noted of an entry before stays', async (t) => {
  const memory = memoryOf(t), call = writer(memory, { stamp: { by: 'the assistant', metadata: { chat: '7' } } })
  const rule = await memory.remember({ ...home, content: 'Never open the red valve.', by: 'the assistant', grade: 'authoritative', metadata: { page: '12' } })
  const first = await call('remember', { content: 'The fee is ten.', headline: 'Fee' }), again = await call('remember', { content: 'Never open the red valve.', headline: 'Valve' })
  assert.deepEqual([again.id, first.mayReplace.map((c: { id: number }) => c.id)], [rule.id, [rule.id]], 'whatever shares a word may be, and it is for the model to see that this one is not')
  const [held, fee] = await memory.entries({ taskKey: 'me', ids: [rule.id, first.id] })
  assert.deepEqual([held?.grade, held?.metadata, held?.headline, fee?.grade, fee?.metadata, fee?.by, fee?.headline], ['authoritative', { page: '12' }, 'Never open the red valve.', 'associative', { chat: '7' }, 'the assistant', 'Fee'])

  // what it may say is for you to say
  for (const [given, error] of [
    [{}, /say in 'content' what to remember/], [{ content: 'x'.repeat(2001) }, /2001 characters, and 2000 are the most/], [{ content: 'The fee is six.', reason: 'x'.repeat(2001) }, /'reason' has 2001/], [{ content: 'The fee is six.', validTo: '2026-01-01' }, /'validTo' is not taken here.*memory_end/],
    [{ content: 'The fee is six.', disputes: Array(21).fill(1) }, /'disputes' names 21/], [{ content: 'The fee is six.', disputes: [99] }, /there is no entry 99 here/], [{ content: 'The fee is six.', supersedes: [{ id: fee!.id, revision: 0 }] }, /say in 'reason'/],
    [{ content: 'The fee is six.', supersedes: [{ id: fee!.id }], reason: 'so' }, /'id' and the 'revision'/],
  ] as const) assert.match((await call('remember', given)).error, error)
  assert.equal((await memory.count('me')).entries, 2, 'and nothing was written by any of these')
  await call('remember', { content: 'It was paid.', scope: 'elsewhere' })
  assert.equal((await memory.entries({ taskKey: 'me', scope: 'elsewhere' })).length, 0)
  const free = writer(memory, { scopes: true, times: true })
  await free('remember', { content: 'It was paid.', scope: 'elsewhere', validFrom: '2025-01-02', validTo: '2025-03-04' })
  const [{ validity } = {}] = await memory.entries({ taskKey: 'me', scope: 'elsewhere' })
  assert.deepEqual([validity?.from, validity?.end], [new Date(2025, 0, 2), new Date(2025, 2, 4)], 'a day is one here, as it is told')
  assert.match((await free('remember', { content: 'The fee is six.', validFrom: '2025-02-30' })).error, /'validFrom' is '2025-02-30', and no date such as/)
  assert.match((await free('remember', { content: 'The fee is six.', validFrom: 'last week' })).error, /'validFrom' is 'last week', and no date such as/)
  // it says that one speaks against another, and both stay
  const doubt = await call('remember', { content: 'The fee was twelve last time.', disputes: [fee!.id] }), { items } = await call('lookup', { query: 'fee' })
  assert.deepEqual(items.find((i: { id: number }) => i.id === fee!.id).saidOfIt, [{ from: doubt.id, kind: 'disputes' }])
  assert.deepEqual(doubt.mayReplace.map((c: { id: number; revision: number }) => [c.id, c.revision])[0], [fee!.id, 0])
})

test('that one takes the place of another is a proposal, and is done when somebody approves, to the entry as it was read', async (t) => {
  for (const [paris, berlin, why] of [['Mei lives in Paris.', 'Mei lives in Berlin.', 'She found work there.'], ['小梅住在巴黎。', '小梅住在柏林。', '她在那边找到了工作。']] as const) {
    const memory = memoryOf(t), asked: Proposal[] = [], told = async (approve?: WritingSettings['approve']) => writer(memory, { approve })('remember', { content: berlin, supersedes: [{ id: old.id, revision: 0 }], reason: why, evidence: 'her letter' }), old = await memory.remember({ ...home, content: paris })
    // nobody there, nobody who answers, one who says no: what it heard is written all the same, and replaces nothing
    for (const [approve, message] of [[undefined, /^Nobody is there to approve it/], [() => { throw new Error('gone') }, /^Nobody answered/], [() => false, /^It was not approved/], [async () => 'She only visits', /^She only visits\. Nothing was ended/]] as const) {
      const said = await told(approve)
      assert.deepEqual([said.status, said.id, said.mayReplace.map((c: { id: number }) => c.id)], ['not-approved', 2, [old.id]])
      assert.match(said.message, message)
    }
    assert.equal((await memory.recall({ taskKey: 'me', query: paris, lens: 'lookup' })).items.length, 2)
    const done = await told((proposal) => { asked.push(proposal); return true })
    assert.deepEqual([done.status, done.mayReplace, asked[0]?.entries.map((e) => e.content), asked[0]?.by?.content, asked[0]?.reason, asked[0]?.evidence], ['ended', [], [paris], berlin, why, 'her letter'])
    const { items } = await writer(memory)('lookup', { query: berlin })
    assert.deepEqual(items.map((i: { id: number; before: object[] }) => [i.id, i.before]), [[2, [{ id: 1, headline: paris, until: '2026-01-01', reason: why }]]])
    assert.equal((await told(() => true)).status, 'changed', 'it is not as it was read')
  }
})

test('an entry is ended for a model only as it had read it, and nobody is asked about what cannot be done', async (t) => {
  const memory = memoryOf(t), asked: Proposal[] = [], call = writer(memory, { approve: (proposal) => { asked.push(proposal); return true }, now: memory.now })
  const fee = await memory.remember({ ...home, content: 'The fee is ten.' }), later = await memory.remember({ ...home, content: 'The gate is green.', validFrom: new Date('2025-12-20') })
  await memory.remember({ ...home, content: 'The gate is blue.' })
  await memory.amend(fee.id, { taskKey: 'me', note: 'by the bill' })
  const stale = await call('end', { id: fee.id, revision: 0, reason: 'It is six.' })
  assert.deepEqual([stale.status, stale.revisions], ['changed', [{ id: fee.id, revision: 1 }]])
  assert.equal((await call('end', { id: later.id, revision: 0, reason: 'It never was.', at: '2025-12-01' })).status, 'refused', 'before it began')
  assert.match((await call('end', { id: fee.id, revision: 1, reason: 'It is six.', at: '2027-01-01' })).error, /'at' is after today/)
  assert.match((await call('end', { id: 99, revision: 1, reason: 'It is six.' })).error, /there is no entry 99 here/)
  assert.match((await call('end', { id: fee.id, reason: 'It is six.' })).error, /'id' and the 'revision'/)
  assert.match((await call('end', { id: fee.id, revision: 1 })).error, /say in 'reason' why it holds no longer/)
  assert.deepEqual([asked.length, (await memory.entries({ taskKey: 'me', validity: 'current' })).length], [0, 3])

  assert.equal((await call('end', { id: later.id, revision: 0, reason: 'It was painted.', by: 3, at: '2025-12-31' })).status, 'ended')
  assert.deepEqual([asked.length, asked[0]?.by?.content, (await call('lookup', { query: 'gate' })).items.map((i: { id: number; before?: { reason: string }[] }) => [i.id, i.before?.[0]?.reason])], [1, 'The gate is blue.', [[3, 'It was painted.']]])
  assert.equal((await call('end', { id: later.id, revision: 1, reason: 'It was painted.' })).status, 'ended-before')
})

test('a model that says today, or another day, means the day where it is', async (t) => {
  // wherever the clock stands, early in the morning it is another day somewhere else
  for (const hour of [0, 8, 23]) {
    const at = new Date(2026, 2, 2, hour, 30), now = () => at, memory = memoryOf(t, { now }), call = writer(memory, { approve: () => true, now })
    const old = await memory.remember({ ...home, content: 'The key is under the mat.' }), key = await memory.remember({ ...home, content: 'The key is in the hall.', supersedes: [old.id] }), call_ = await memory.remember({ ...home, content: 'Ring the inspector.' })
    assert.equal((await call('end', { id: key.id, revision: 0, reason: 'It is lost.', at: '2026-03-02' })).status, 'ended', 'it had begun today')
    assert.equal((await call('end', { id: call_.id, revision: 0, reason: 'She rang.', at: '2026-03-01' })).status, 'ended')
    assert.deepEqual((await memory.entries({ taskKey: 'me', ids: [key.id, call_.id] })).map((e) => e.validity?.end), [at, new Date(2026, 2, 1)])
    assert.deepEqual((await call('open', { id: call_.id, hops: 0 })).items[0].until, '2026-03-01')
    const rain = await memory.remember({ ...home, content: 'It rains.' })
    assert.match((await call('end', { id: rain.id, revision: 0, reason: 'So it says.', at: '2026-03-03' })).error, /'at' is after today \(2026-03-02\)/)
  }
})

test('that something ends today ends it now, whenever that which took its place began', async (t) => {
  for (const [east, west, why] of [['We meet at the east gate.', 'We meet at the west gate.', 'She said so just now.'], ['今天在东门见。', '改在西门见。', '她刚说的。']] as const) {
    const at = new Date(2026, 11, 28, 9), now = () => at, day = (date: number) => new Date(2026, 11, date)
    for (const began of [day(26), day(29), undefined]) {
      const memory = memoryOf(t, { now }), asked: Proposal[] = [], call = writer(memory, { approve: (proposal) => { asked.push(proposal); return true }, now }), end = async (more: object) => call('end', { id: old.id, revision: (await memory.entries({ taskKey: 'me', ids: [old.id] }))[0]!.revision, reason: why, ...more })
      const old = await memory.remember({ ...home, content: east, validFrom: day(20) }), next = await memory.remember({ ...home, content: west, ...(began ? { validFrom: began } : {}) }), ended = async () => (await memory.entries({ taskKey: 'me', ids: [old.id] }))[0]?.validity?.end
      assert.deepEqual([(await end({ by: next.id, at: '2026-12-28' })).status, await ended(), asked[0]?.at], ['ended', at, at])
      assert.ok(!(await memory.entries({ taskKey: 'me', validity: 'current' })).some((e) => e.id === old.id))
      // with no day it gives way when the other begins, and where that is a day to come nobody is told that it is over
      await memory.reopen(old.id, { taskKey: 'me' })
      const said = await end({ by: next.id })
      assert.deepEqual([said.status, await ended()], ['ended', began ?? at])
      assert.match(said.message, began && began > at ? /holds until 2026-12-29/ : /is history now/)
    }
  }
})

test('a day that is in no calendar is refused, and not taken for another', async (t) => {
  for (const [content, reason] of [['The fee is ten.', 'It is six.'], ['费用是十块。', '现在六块。']] as const) {
    const memory = memoryOf(t, { now: () => new Date(2026, 11, 28, 9) }), call = writer(memory, { approve: () => true, times: true, now: () => new Date(2026, 11, 28, 9) }), { id } = await memory.remember({ ...home, content, validFrom: new Date(2020, 0, 1) })
    for (const at of ['2025-13-04', '2025-00-04', '2025-02-30', '2025-02-30T10:00:00', '2025-13-04T10:00:00Z', '2025-04-31 08:00', '2025-06-00', '2025-13']) {
      assert.match((await call('end', { id, revision: 0, reason, at })).error, /'at' is '2025-.*and no date such as/, at)
      assert.match((await call('remember', { content: `${content} (2)`, validFrom: at })).error, /'validFrom' is '2025-.*and no date such as/, at)
    }
    const note = matterTool(openMatters(memory), home)
    for (const from of ['2026-13-01', '2026-02-30', '2026-13', '2026-02-30T08:00:00']) assert.ok(JSON.parse(await note.run({ matter: content, from })).error, from)
    assert.deepEqual([(await memory.count('me')).entries, (await memory.entries({ taskKey: 'me' }))[0]?.validity?.end], [1, undefined])
    assert.equal((await call('end', { id, revision: 0, reason, at: '2024-02-29T10:00:00Z' })).status, 'ended')
    assert.deepEqual((await memory.entries({ taskKey: 'me' }))[0]?.validity?.end, new Date('2024-02-29T10:00:00Z'))
  }
})

test('no answer of a tool names an entry that where hides, be it a refusal, a write or what is asked of whoever approves', async (t) => {
  for (const [friday, mine, sunday, box, why] of [['The goods come on Friday.', 'I take the goods in.', 'The goods come on Sunday.', 'There is a letter box.', 'The time changed.'], ['送货改到周五。', '由我收货。', '周日送货。', '门口有一个信箱。', '时间变了。']] as const) {
    const memory = memoryOf(t), secret = { metadata: { secret: 'yes' } }, asked: Proposal[] = [], where = (e: { metadata?: Record<string, string> }) => !e.metadata?.secret, call = writer(memory, { where, approve: (proposal) => { asked.push(proposal); return true } }), revision = async (id: number) => (await memory.entries({ taskKey: 'me', ids: [id] }))[0]!.revision
    for (let i = 0; i < 20; i++) await memory.remember({ taskKey: 'other', scope: 'home', content: `${i}` })
    const old = await memory.remember({ ...home, content: friday }), own = await memory.remember({ ...home, content: mine }), hidden = await memory.remember({ ...home, content: sunday, supersedes: [old.id], ...secret }), names = (said: unknown) => new RegExp(`\\b${hidden.id}\\b`).test(JSON.stringify(said))
    // that it has given way already is no secret, for it says until when it held
    for (const said of [await call('end', { id: old.id, revision: await revision(old.id), by: own.id, reason: why }), await call('remember', { content: `${friday} (2)`, supersedes: [{ id: old.id, revision: await revision(old.id) }], reason: why })]) {
      assert.deepEqual([said.status, names(said)], ['refused', false])
      assert.match(said.message, new RegExp(`entry ${old.id} gave way to another before`))
    }
    // who may see all is told which
    assert.match((await writer(memory, { approve: () => true })('end', { id: old.id, revision: await revision(old.id), by: own.id, reason: why })).message, new RegExp(`by entry ${hidden.id};`))

    // told in the very words of one that is hidden, it is an entry of its own, which can be read again, and is the same one the next time
    const known = await memory.remember({ ...home, content: box, ...secret }), before = await revision(known.id), first = await call('remember', { content: box }), again = await call('remember', { content: box })
    assert.deepEqual([first.id !== known.id, again.id, (await call('open', { id: first.id })).items[0].content, await revision(known.id)], [true, first.id, box, before])
    // and where what a model writes is hidden as such, it is kept and gets no number
    const quiet = writer(memory, { where: (e) => !e.content.includes('4711'), approve: () => true }), kept = await quiet('remember', { content: `${box} 4711` })
    assert.deepEqual([kept.id, (await memory.entries({ taskKey: 'me', content: `${box} 4711` })).length], [undefined, 1])
    assert.match(kept.message, /kept/)

    // whoever approves sees what takes the place, and of that no more than the model could
    const made = await memory.remember({ ...home, content: `${mine} (2)`, from: [hidden.id, own.id], links: [{ to: hidden.id, kind: 'is-about' }] })
    assert.equal((await call('end', { id: own.id, revision: await revision(own.id), by: made.id, reason: why })).status, 'ended')
    assert.deepEqual([asked[0]?.by?.id, asked[0]?.by?.from, names(asked)], [made.id, [own.id], false])

    // what is unsettled as well: the same words that are hidden are another matter
    const book = openMatters(memory), promise = await book.open({ ...home, content: sunday, ...secret }), note = matterTool(book, { ...home, where }), noted = JSON.parse(await note.run({ matter: sunday })), told = JSON.parse(await note.run({ matter: sunday }))
    assert.deepEqual([noted.id !== promise.id, told.id], [true, noted.id])
    assert.equal(JSON.parse(await matterTool(book, { ...home, where: () => false }).run({ matter: mine })).id, undefined)
  }
})

test('what is hidden from a model it cannot name either, and what goes wrong with the file is not told to it as its own mistake', async (t) => {
  const memory = memoryOf(t), secret = await memory.remember({ ...home, content: 'A present for Mei.', metadata: { secret: 'yes' } }), call = writer(memory, { where: (e) => !e.metadata?.secret, approve: () => true })
  for (const given of [{ disputes: [secret.id] }, { supersedes: [{ id: secret.id, revision: 0 }], reason: 'so' }]) assert.match((await call('remember', { content: 'No present for Mei.', ...given })).error, /there is no entry 1 here/)
  assert.match((await call('end', { id: secret.id, revision: 0, reason: 'so' })).error, /there is no entry 1 here/)
  assert.deepEqual([(await memory.count('me')).entries, (await call('remember', { content: 'Mei likes a present.' })).mayReplace], [1, []])
  memory.close()
  await assert.rejects(call('lookup', { query: 'present' }), { code: 'ERR_INVALID_STATE' })
})

test('what somebody else changes while one decides is not overruled', async (t) => {
  const memory = memoryOf(t), fee = await memory.remember({ ...home, content: 'The fee is ten.' }), call = writer(memory, { approve: async () => { await memory.amend(fee.id, { taskKey: 'me', note: 'and stays so' }); return true } })
  const said = await call('end', { id: fee.id, revision: 0, reason: 'It is six.' })
  assert.deepEqual([said.status, said.revisions[0].revision, (await memory.expand(fee.id)).items[0]?.validity], ['changed', 1, undefined])

  // nor what is said meanwhile of the one that is to take its place
  const six = await memory.remember({ ...home, content: 'The fee is six.' }), other = writer(memory, { approve: async ({ by }) => { await memory.amend(by!.id, { taskKey: 'me', by: 'somebody else' }); return true } }), then = await other('end', { id: fee.id, revision: 1, by: six.id, reason: 'It was lowered.' })
  assert.deepEqual([then.status, then.revisions.map((r: { id: number; revision: number }) => [r.id, r.revision]), (await memory.expand(fee.id)).items[0]?.validity], ['changed', [[fee.id, 1], [six.id, 1]], undefined])
})

test('a model can note what is unsettled, and look back on one thing', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), note = matterTool(book, { ...home, stamp: { by: 'Mei' } }), back = retraceTool(memory, { taskKey: 'me', limit: 2 })
  const { id, from } = JSON.parse(await note.run({ matter: ' Give Lin the book back. ', from: '2026-03-06' }))
  assert.deepEqual([from, (await book.all({ taskKey: 'me' })).map((m) => [m.id, m.content, m.by, m.opens])], ['2026-03-06', [[id, 'Give Lin the book back.', 'Mei', new Date(2026, 2, 6)]]])
  for (const [given, error] of [[{}, /say in 'matter' what is unsettled/], [{ matter: 'Ring Otto.', from: 'soon' }, /'from' is 'soon'/], [{ matter: 'Ring Otto.', from: '2026-02-30' }, /is no day such as/]] as const) assert.match(JSON.parse(await note.run(given)).error, error)
  assert.equal((await book.all({ taskKey: 'me' })).length, 1)
  // it is over when somebody approves that, as with any entry
  assert.equal((await writer(memory, { approve: () => true })('end', { id, revision: 0, reason: 'He has it.' })).status, 'ended')
  assert.deepEqual(await book.all({ taskKey: 'me' }), [])

  const told: number[] = []
  for (const [i, content] of ['I fear I forget my lines.', 'The rehearsal went well.', 'I look forward to it.'].entries()) told.push((await memory.remember({ ...home, content, story: 'the play', at: new Date(Date.UTC(2025, 10, 2 + i, 12)) })).id)
  assert.deepEqual((await back.run({ topic: 'the play' })).split('\n').slice(1).map((l) => l.slice(0, 12)), ['- 2025-11-03', '- 2025-11-04', '… and 1 more'])
  assert.ok((await back.run({ id: told[0] })).includes('I fear I forget my lines.'))
  assert.deepEqual([JSON.parse(await back.run({ topic: 'moon' })), JSON.parse(await back.run({}))], [{ found: 'nothing that is kept belongs to this' }, { error: "say in 'topic' what to look back on, or give the 'id' of an entry" }])
})
