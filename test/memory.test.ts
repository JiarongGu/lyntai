import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { openMemory, type Memory, type MemoryItem, type MemoryOptions, type MemoryRecall } from '../src/index.ts'

const day = 24 * 60 * 60 * 1000
const headlines = (recall: MemoryRecall) => recall.items.map((i) => i.headline)

/** A memory whose clock moves a minute with every reading, so that no two writes are a burst. */
function memoryOf(t: TestContext, path = ':memory:') {
  let at = Date.UTC(2026, 0, 1)
  const memory = openMemory(path, { now: () => new Date((at += 60_000)) })
  t.after(() => memory.close())
  return Object.assign(memory, { pass: (ms: number) => { at += ms } })
}

function folder(t: TestContext): string {
  const parent = join(import.meta.dirname, '../.tmp')
  mkdirSync(parent, { recursive: true })
  const path = mkdtempSync(join(parent, 'test-'))
  t.after(() => rmSync(path, { recursive: true }))
  return path
}

const people = { taskKey: 'me', scope: 'people' }

test('an entry is found by its own words, in scripts with and without spaces', async (t) => {
  const memory = memoryOf(t)
  for (const content of ['The deploy gate is the verify script.', '部署前要先跑测试', '配偶是爱丽丝', 'Reste à l’ÉCOLE jusqu’à midi']) {
    await memory.remember({ ...people, content })
  }
  const find = async (query: string) => headlines(await memory.recall({ taskKey: 'me', query, lens: 'lookup' }))
  assert.deepEqual(await find('what is the deploy gate?'), ['The deploy gate is the verify script.'])
  assert.deepEqual(await find('跑测试'), ['部署前要先跑测试'])
  assert.deepEqual(await find('配偶'), ['配偶是爱丽丝'], 'two characters are below what the index holds')
  assert.deepEqual(await find('École'), ['Reste à l’ÉCOLE jusqu’à midi'])
  assert.deepEqual(await find('zebra 斑马'), [])
})

test('letters and digits typed full-width find the same ones typed as usual, and the other way round', async (t) => {
  const memory = memoryOf(t)
  const reader = await memory.remember({ ...people, content: 'Mei reads on her Nova in bed.' })
  const parcel = await memory.remember({ ...people, content: '包裹里是Ｋｉｎｄｌｅ，在第３层' })
  const bus = await memory.remember({ ...people, content: 'Ｕ７ goes there.' })
  for (const lens of [undefined, 'lookup'] as const) {
    const found = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens, limit: 1, detail: 'matching' })).items.map((i) => [i.id, i.score, i.passage?.text])
    assert.deepEqual(await found('ＮＯＶＡ'), [[reader.id, 1, 'Mei reads on her Nova in bed.']])
    assert.deepEqual(await found('kindle'), [[parcel.id, 1, '包裹里是Ｋｉｎｄｌｅ，在第３层']])
    assert.deepEqual((await found('第3层'))[0]?.[0], parcel.id)
    assert.deepEqual((await found('u7'))[0]?.[0], bus.id, 'below what the index holds')
  }
})

test('wandering from an entry reaches what was written around it, though they share no word', async (t) => {
  const memory = memoryOf(t)
  const trip = await memory.remember({ ...people, content: 'We booked the ferry to Oslo.' })
  const tent = await memory.remember({ ...people, content: 'Mei lends us her tent.' })
  const rain = await memory.remember({ ...people, content: 'Rain is forecast all week.', links: [{ to: trip.id, kind: 'threatens' }] })

  const found = await memory.recall({ taskKey: 'me', query: 'ferry', lens: 'wander' })
  assert.deepEqual(found.items.map((i) => i.id), [trip.id])
  const near = await memory.expand(trip.id, { lens: 'wander' })
  assert.deepEqual(near.items.map((i) => [i.id, i.reach?.kind]), [[trip.id, undefined], [tent.id, 'precedes']])
  const far = await memory.expand(trip.id, { lens: 'wander', hops: 2 })
  assert.deepEqual(far.items[2]?.reach, { steps: 2, origin: trip.id, from: tent.id, kind: 'precedes', weight: 1 })
  assert.deepEqual((await memory.expand(rain.id, { kinds: ['threatens'] })).items.map((i) => i.id), [rain.id, trip.id])
})

test('wandering by a question starts at what answers it best, however old, and goes on from what is fresh', async (t) => {
  const memory = memoryOf(t)
  const best = await memory.remember({ ...people, content: 'The harbour ferry.' })
  for (let i = 0; i < 9; i++) await memory.remember({ ...people, content: `The ferry was late again on day ${i}, and nobody at the harbour could say why it was.` })
  const first = async (lens?: 'lookup' | 'wander') => (await memory.recall({ taskKey: 'me', query: 'harbour ferry', lens })).items.map((i) => i.id)
  const [lookup, wander] = [await first('lookup'), await first('wander')]
  assert.deepEqual([lookup[0], wander[0], wander[1], wander.length], [best.id, best.id, best.id + 9, 10])

  // where it is mostly asked for what is fresh, it may start there; and how fresh an entry is may have no say at all
  const asked = async (ranking: MemoryOptions['ranking'], lens?: 'wander') => {
    const other = openMemory(':memory:', { ranking }), ids: number[] = []
    for (const content of ['The harbour ferry.', ...Array.from({ length: 9 }, (_, i) => `The ferry was late again on day ${i}, and nobody at the harbour could say why it was.`)]) ids.push((await other.remember({ ...people, content })).id)
    const found = (await other.recall({ taskKey: 'me', query: 'harbour ferry', lens })).items.map((i) => ids.indexOf(i.id))
    other.close()
    return found[0]
  }
  assert.deepEqual([await asked({}, 'wander'), await asked({ wanderFrom: 'fresh' }, 'wander'), await asked({}), await asked({ fresh: 0 }), await asked({ k: 5 })], [0, 9, 9, 0, 0])
  // so may how near it is by its ties
  const tied = async (near: number) => {
    const other = openMemory(':memory:', { ranking: { words: 0, fresh: 0, near } }), ferry = await other.remember({ ...people, content: 'The harbour ferry.' })
    await other.remember({ ...people, content: 'Rain all week.', links: [{ to: ferry.id, kind: 'threatens', symmetric: true }] })
    const found = (await other.recall({ taskKey: 'me', query: 'ferry' })).items.map((i) => i.headline)
    other.close()
    return found
  }
  assert.deepEqual([await tied(1), await tied(0)], [['The harbour ferry.', 'Rain all week.'], ['Rain all week.', 'The harbour ferry.']])

  // what is authoritative stands after the others in both, however well it matches, and takes nothing from where they start
  await memory.remember({ ...people, content: 'The harbour ferry leaves at noon.', grade: 'authoritative' })
  for (const lens of ['lookup', 'wander'] as const) assert.equal((await first(lens))[0], best.id)
})

test('entries found together are tied, and a later recall of one brings the other', async (t) => {
  const memory = memoryOf(t)
  await memory.remember({ ...people, content: 'The boiler was serviced by Anna.' })
  await memory.remember({ ...people, content: 'The boiler key hangs in the hall.' })
  const byName = () => memory.recall({ taskKey: 'me', query: 'Anna' })
  assert.equal((await memory.recall({ taskKey: 'me', query: 'Anna', lens: 'lookup' })).items.length, 1)
  await memory.recall({ taskKey: 'me', query: 'boiler' })
  const brought = (await byName()).items[1]
  assert.equal(brought?.headline, 'The boiler key hangs in the hall.')
  assert.equal(brought?.reach?.kind, 'recalled-with')
})

test('a corrected fact gives way to the new one and stays as history', async (t) => {
  const memory = memoryOf(t)
  const paris = await memory.remember({ ...people, content: 'The client lives in Paris.', validFrom: new Date('2025-01-01') })
  const berlin = await memory.remember({
    ...people, content: 'The client lives in Berlin.', validFrom: new Date('2025-06-01'), supersedes: [paris.id],
  })
  const read = async (validity?: 'history' | Date) => (await memory.recall({ taskKey: 'me', query: 'client lives', validity })).items
  assert.deepEqual((await read()).map((i) => i.id), [berlin.id])
  assert.deepEqual((await read(new Date('2025-03-01'))).map((i) => i.id), [paris.id])
  const old = (await read('history')).find((i) => i.id === paris.id)
  assert.deepEqual(old?.validity, {
    from: new Date('2025-01-01'), end: new Date('2025-06-01'), supersededBy: berlin.id, endedReason: undefined,
  })
  assert.equal((await memory.expand(paris.id)).items[0]?.content, 'The client lives in Paris.')
})

test('a refused correction leaves nothing behind', async (t) => {
  const memory = memoryOf(t)
  const one = await memory.remember({ ...people, content: 'The office closes at five.' })
  const two = await memory.remember({ ...people, content: 'The office closes at six.', supersedes: [one.id] })
  const count = async () => (await memory.recall({ taskKey: 'me', query: 'office', validity: 'history' })).items.length
  await assert.rejects(memory.remember({ ...people, content: 'The office closes at seven.', supersedes: [one.id] }), /already replaced by entry 2/)
  await assert.rejects(memory.remember({ ...people, content: 'The office closed at six.', validTo: new Date('2020-01-01'), supersedes: [two.id] }), /has an end/)
  await assert.rejects(memory.remember({ taskKey: 'other', scope: 'people', content: 'The office is gone.', supersedes: [two.id] }), /no entry 2/)
  assert.equal(await count(), 2)
  assert.deepEqual((await memory.recall({ taskKey: 'other' })).items, [])
})

test('the same words refresh one entry, and what the write leaves out stays', async (t) => {
  const memory = memoryOf(t)
  const first = await memory.remember({ ...people, content: 'The spare key is with Mei.', headline: 'spare key', metadata: { source: 'chat' }, grade: 'authoritative' })
  const again = await memory.remember({ ...people, content: 'The spare key is with Mei.' })
  assert.equal(again.id, first.id)
  const read = async () => (await memory.recall({ taskKey: 'me', query: 'spare' })).items[0]!
  const kept = await read()
  assert.deepEqual([kept.headline, kept.grade, kept.metadata, kept.revision], ['spare key', 'authoritative', { source: 'chat' }, 0])
  await memory.remember({ ...people, content: 'The spare key is with Mei.', metadata: { source: 'letter' } })
  const changed = await read()
  assert.deepEqual([changed.metadata, changed.revision], [{ source: 'letter' }, 1])
})

test('more can be said of an entry by its id, without its words, and nothing else becomes of it', async (t) => {
  const memory = memoryOf(t), told = async (id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]!
  const promise = { ...people, kind: 'promise', content: 'I bring the ladder back.', occurrence: 'm17' }
  const { id } = await memory.remember({ ...promise, by: 'Otto', metadata: { pinned: 'yes' } })
  for (let i = 0; i < 5; i++) await memory.remember({ ...people, content: `It rained on day ${i}.` })
  const before = await told(id)
  memory.pass(3 * day)
  await memory.amend(id, { taskKey: 'me', foundBy: ['who borrowed our steps'], note: 'He meant Sunday.' })
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'borrowed steps', kind: 'promise' })).items.map((i) => i.id), [id])
  assert.deepEqual(await told(id), { ...before, note: 'He meant Sunday.', revision: before.revision + 1 }, 'no fresher, and come up on no other day')
  assert.equal((await memory.count('me')).entries, 6)
  // the same words without their kind are another entry
  assert.notEqual((await memory.remember({ ...people, content: promise.content, occurrence: 'm17' })).id, id)

  // who said it and when tell one happening from another: it is that one from then on
  const rain = await memory.remember({ ...people, content: 'It snowed.' }), at = new Date(2025, 11, 24, 12)
  await memory.amend(rain.id, { taskKey: 'me', by: 'Mei', at, headline: 'Snow' })
  const snow = await told(rain.id)
  assert.deepEqual([snow.by, snow.at, snow.days, snow.headline], ['Mei', at, ['2025-12-24'], 'Snow'])
  assert.equal((await memory.remember({ ...people, content: 'It snowed.', by: 'Mei', at })).id, rain.id)
  const lin = await memory.remember({ ...people, content: 'It snowed.', by: 'Lin' })
  await assert.rejects(memory.amend(lin.id, { taskKey: 'me', by: 'Mei', at }), new RegExp(`entry ${rain.id} says this already`))
  assert.equal((await told(lin.id)).by, 'Lin')
  await assert.rejects(memory.amend(id, { taskKey: 'other', note: 'no' }), /there is no entry/)
  await assert.rejects(memory.amend(id, { taskKey: 'me', by: ' ' }), /by is blank/)
})

test('an unused entry fades as others are written, using it brings it back, and an authoritative one never fades', async (t) => {
  const memory = memoryOf(t)
  const { id } = await memory.remember({ ...people, content: 'The plumber is called Otto.' })
  const rule = await memory.remember({ ...people, content: 'Never deploy on a Friday.', grade: 'authoritative' })
  memory.pass(400 * day)
  const held = async (which: number) => (await memory.recall({ taskKey: 'me', limit: 100, lens: 'lookup' })).items.find((i) => i.id === which)!.retrievability
  assert.ok(await held(id) > 0.9, 'time alone buries nothing')
  for (let i = 0; i < 60; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Entry number ${i} of the log.` })
  assert.ok(await held(id) < 0.5)
  await memory.recall({ taskKey: 'me', query: 'plumber' })
  assert.equal(await held(id), 1)
  assert.equal(await held(rule.id), 1)
  const page = (await memory.recall({ taskKey: 'me', query: 'log', limit: 3 })).items
  assert.deepEqual(page.at(-1)?.content, 'Never deploy on a Friday.', 'it keeps a place on every page')
  assert.equal(page.length, 3)
})

test('an entry nothing replaces can be ended, and stays as history with the reason', async (t) => {
  const memory = memoryOf(t)
  const { id } = await memory.remember({ ...people, content: 'Anna runs the choir.' })
  await assert.rejects(memory.end(id, { taskKey: 'other', reason: 'she left' }), /no entry/)
  assert.equal(await memory.end(id, { taskKey: 'me', reason: 'she left' }), true)
  assert.equal(await memory.end(id, { taskKey: 'me', reason: 'another reason' }), false)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'choir' })).items, [])
  assert.equal((await memory.recall({ taskKey: 'me', query: 'choir', validity: 'history' })).items[0]?.validity?.endedReason, 'she left')
})

test('the same words with an occurrence of their own stand beside the others', async (t) => {
  const memory = memoryOf(t)
  const first = await memory.remember({ ...people, content: 'Good morning!', occurrence: 'message 1' })
  const second = await memory.remember({ ...people, content: 'Good morning!', occurrence: 'message 2' })
  assert.equal((await memory.remember({ ...people, content: 'Good morning!', occurrence: 'message 1' })).id, first.id)
  const { items } = await memory.recall({ taskKey: 'me', query: 'morning' })
  assert.deepEqual(items.map((i) => [i.id, i.occurrence]).sort(), [[first.id, 'message 1'], [second.id, 'message 2']])
})

test('a walk follows one conversation from end to end, over days and whatever was said between', async (t) => {
  let at = 0
  const memory = openMemory(':memory:', { threadKey: 'thread', now: () => new Date((at += 60_000)) })
  t.after(() => memory.close())
  const said = async (scope: string, thread: string, content: string) =>
    (await memory.remember({ taskKey: 'me', scope, content, metadata: { thread } })).id
  const trip = [await said('monday', 'trip', 'Shall we take the ferry?')]
  await said('work', 'build', 'The build is red.')
  trip.push(await said('tuesday', 'trip', 'It leaves at nine.'))
  await said('work', 'build', 'Fixed by lunch.')
  trip.push(await said('wednesday', 'trip', 'Then breakfast on board.'), await said('friday', 'trip', 'I will bring the tent.'))

  const found: MemoryItem[][] = []
  let held: MemoryItem[] = []
  for await (const step of memory.walk({ taskKey: 'me', query: 'ferry', lens: 'wander' }, { maxItems: 4 })) {
    if (step.newItems.length > 0) found.push(step.newItems)
    held = step.items
  }
  assert.deepEqual(found.map((items) => items.map((i) => i.id)), trip.map((id) => [id]))
  assert.deepEqual(found[3]![0]!.reach, { steps: 3, origin: trip[0], from: trip[2], kind: 'precedes-in-thread', weight: 1 })
  assert.ok(held.every((i) => i.content !== undefined), 'each was opened on the way')
})

test('what a writer says two entries have to do with each other is told when both are found', async (t) => {
  const memory = memoryOf(t)
  const five = await memory.remember({ ...people, content: 'The gate closes at five.' })
  const six = await memory.remember({ ...people, content: 'The gate closes at six.', links: [{ to: five.id, kind: 'disputes' }] })
  const items = async () => (await memory.recall({ taskKey: 'me', query: 'gate' })).items
  assert.deepEqual((await items()).map((i) => [i.id, i.links]), [[six.id, [{ to: five.id, kind: 'disputes' }]], [five.id, undefined]])
  await memory.link(five.id, six.id, { kind: 'amends' })
  assert.deepEqual((await items()).find((i) => i.id === five.id)?.links, [{ to: six.id, kind: 'amends' }])
  await assert.rejects(memory.link(five.id, six.id, { kind: 'resembles' }), /name a kind of your own/)
})

test('a recall says how much of the query an entry holds, and shows the passage that does', async (t) => {
  const memory = memoryOf(t)
  const filler = 'Nothing of note happened that day, or the next.\n'.repeat(20)
  const { id } = await memory.remember({ ...people, content: `${filler}The ticket ISSUE-42 was closed by Otto.\n${filler}` })
  await memory.remember({ ...people, content: 'ISSUE-421 is still open, and the ticket has no owner.' })
  const [first, second] = (await memory.recall({ taskKey: 'me', query: 'ticket ISSUE-42', detail: 'matching', passageLength: 60 })).items.sort((a, b) => b.score! - a.score!)
  assert.deepEqual([first?.id, first?.score], [id, 1])
  assert.ok(second!.score! > 0 && second!.score! < 1, 'the name counts only whole')
  assert.match(first!.passage!.text, /ticket ISSUE-42 was closed/)
  assert.ok(first!.passage!.text.length <= 60)
  assert.equal(first!.passage!.start, first!.passage!.contentLength - filler.length - 40)
  assert.equal(first!.content, undefined)
  assert.equal((await memory.recall({ taskKey: 'me', query: 'ticket', detail: 'full', charBudget: 100 })).items.length, 1)
})

test('forgetting takes the entries, their history and their words out of the file', async (t) => {
  const path = join(folder(t), 'memory.db')
  const memory = openMemory(path)
  const old = await memory.remember({ taskKey: 'me', scope: 'health', content: 'Zyxwoquine twice a day.' })
  await memory.remember({ taskKey: 'me', scope: 'health', content: 'Zyxwoquine once a day. 鼻炎药每日一次', supersedes: [old.id] })
  await memory.remember({ ...people, content: 'Otto called about zyxwoquine.' })
  assert.equal(await memory.forget('me', 'health'), 2)
  assert.deepEqual(await memory.count('me'), { entries: 1, authoritative: 0, faded: 0, links: 0, subjects: 0 })
  assert.deepEqual(headlines(await memory.recall({ taskKey: 'me', query: 'zyxwoquine', validity: 'history' })), ['Otto called about zyxwoquine.'])
  assert.equal(await memory.forget('me'), 1)
  memory.close()
  assert.deepEqual(readdirSync(dirname(path)), ['memory.db'])
  const file = readFileSync(path)
  for (const word of ['yxw', 'YXW', '炎药', '每日']) assert.equal(file.includes(word), false, 'not in the rows, nor in an index')
})

test('pruning deletes what has surely faded, and never what is authoritative or history', async (t) => {
  const memory = memoryOf(t)
  const { id } = await memory.remember({ ...people, content: 'The plumber is called Otto.' })
  await memory.remember({ ...people, content: 'Never deploy on a Friday.', grade: 'authoritative' })
  await memory.remember({ ...people, content: 'Anna runs the choir.', validTo: new Date('2030-01-01') })
  for (let i = 0; i < 400; i++) await memory.remember({ taskKey: 'other', scope: 'log', content: `Entry number ${i} of the log.` })
  assert.equal(await memory.prune('me'), 0, 'faded, but not beyond doubt')
  assert.equal(await memory.prune('me', { below: 0.5 }), 1)
  assert.deepEqual((await memory.expand(id)).items, [])
  assert.equal((await memory.count('me')).entries, 2)
  assert.equal(await memory.prune('other', { below: 0, before: new Date('2027-01-01') }), 400)
})

test('a fact that comes back in the same words is answered again, and the time it held before stays as it was', async (t) => {
  const memory = memoryOf(t)
  const said = { ...people, content: 'Mei lives in Paris.' }
  const paris = await memory.remember({ ...said, validFrom: new Date('2020-01-01') })
  const berlin = await memory.remember({ ...people, content: 'Mei lives in Berlin.', validFrom: new Date('2024-01-01'), supersedes: [paris.id] })
  const back = await memory.remember({ ...said, validFrom: new Date('2025-06-01'), supersedes: [berlin.id] })
  const on = async (validity?: Date | 'history') => (await memory.recall({ taskKey: 'me', query: 'Mei lives', validity })).items.map((i) => i.id).sort()
  assert.notEqual(back.id, paris.id)
  assert.deepEqual(await on(), [back.id])
  assert.deepEqual(await on(new Date('2022-01-01')), [paris.id])
  assert.deepEqual(await on(new Date('2024-06-01')), [berlin.id])
  assert.deepEqual(await on('history'), [paris.id, berlin.id, back.id])
  assert.equal((await memory.remember(said)).id, back.id, 'while it holds, the same words refresh it')
  // a time before all of them is a time of its own as well
  const young = await memory.remember({ ...said, validFrom: new Date('2001-01-01'), validTo: new Date('2003-01-01') })
  assert.deepEqual([await on(new Date('2002-01-01')), await on(new Date('2022-01-01')), await on()], [[young.id], [paris.id], [back.id]])
})

test('said again without a date, a fact that had ended holds from now on', async (t) => {
  const memory = memoryOf(t)
  const { id } = await memory.remember({ ...people, content: 'The office is closed.', validFrom: new Date('2025-12-24'), validTo: new Date('2025-12-27') })
  const again = await memory.remember({ ...people, content: 'The office is closed.' })
  const on = async (validity?: Date) => (await memory.recall({ taskKey: 'me', query: 'office', validity })).items.map((i) => i.id)
  assert.deepEqual([await on(), await on(new Date('2025-12-25')), await on(new Date('2025-12-30'))], [[again.id], [id], []])
})

test('the same words about two times are two entries, whichever is told first', async (t) => {
  const memory = memoryOf(t), home = { taskKey: 'me', scope: 'home' }, shop = { ...home, content: 'The shop is closed.' }, june = { validFrom: new Date('2026-06-10'), validTo: new Date('2026-06-20') }, christmas = { validFrom: new Date('2026-12-24'), validTo: new Date('2027-01-02') }
  const winter = await memory.remember({ ...shop, ...christmas }), summer = await memory.remember({ ...shop, ...june })
  const on = async (day: string) => (await memory.recall({ taskKey: 'me', query: 'shop closed', validity: new Date(day) })).items.map((i) => i.id)
  assert.deepEqual([await on('2026-06-15'), await on('2026-09-01'), await on('2026-12-26')], [[summer.id], [], [winter.id]])
  // open to one side each
  const fee = { ...home, content: 'The fee is ten.' }
  const later = await memory.remember({ ...fee, validFrom: new Date('2027-01-01') }), until = await memory.remember({ ...fee, validTo: new Date('2026-07-01') })
  assert.notEqual(later.id, until.id)
})

test('two entries cannot replace one another, which would leave neither', async (t) => {
  const memory = memoryOf(t)
  const a = await memory.remember({ ...people, content: 'Plan A holds.' })
  const b = await memory.remember({ ...people, content: 'Plan B holds.', validFrom: new Date('2026-01-10'), supersedes: [a.id] })
  await memory.remember({ ...people, content: 'Plan B holds.', validFrom: new Date('2025-12-01') })
  await assert.rejects(memory.remember({ ...people, content: 'Plan A holds.', supersedes: [b.id] }), /entry 2 replaces entry 1/)
})

test('however many authoritative entries there are, an ordinary one that matches is found', async (t) => {
  const memory = memoryOf(t)
  for (let i = 0; i < 45; i++) await memory.remember({ taskKey: 'me', scope: 'rules', content: `Rule ${i}: always check step ${i}.`, grade: 'authoritative' })
  const { id } = await memory.remember({ ...people, content: 'The plumber is called Otto.' })
  for (const lens of [undefined, 'lookup'] as const) {
    const { items } = await memory.recall({ taskKey: 'me', query: 'plumber', lens })
    assert.deepEqual([items[0]?.id, items.length, items.at(-1)?.grade], [id, 10, 'authoritative'])
  }
  const only = async (query: string) => (await memory.recall({ taskKey: 'me', query, limit: 1 })).items[0]?.grade
  assert.deepEqual([await only('plumber'), await only('always')], ['associative', 'authoritative'], 'the only place goes to one that matches')
  const last = (await memory.recall({ taskKey: 'me', limit: 4 })).items
  assert.equal(last[0]?.id, id, 'what was written last is there as well')
})

test('a question in Chinese or Japanese finds the one entry that holds its rare word of two characters', async (t) => {
  const memory = memoryOf(t)
  for (let i = 0; i < 60; i++) {
    await memory.remember({ ...people, content: `小李说不知道是什么原因导致超时，第${i}条` })
    await memory.remember({ ...people, content: `田中さんがどこに置いたか忘れた（${i}）` })
  }
  const passport = await memory.remember({ ...people, content: '护照放在书房抽屉' })
  const umbrella = await memory.remember({ ...people, content: '傘は玄関の棚にある' })
  for (const lens of [undefined, 'lookup'] as const) {
    assert.equal((await memory.recall({ taskKey: 'me', query: '不知道护照在哪', lens })).items[0]?.id, passport.id)
    assert.equal((await memory.recall({ taskKey: 'me', query: '傘はどこに置いたか', lens })).items[0]?.id, umbrella.id)
  }
})

test('a query of any length is answered', async (t) => {
  const memory = memoryOf(t)
  await memory.remember({ ...people, content: 'The plan is ready.' })
  for (const query of ['QUJD'.repeat(20_000), '字'.repeat(60_000)]) assert.deepEqual((await memory.recall({ taskKey: 'me', query })).items, [])
})

test('what was found is returned while another process is writing', async (t) => {
  const path = join(folder(t), 'memory.db')
  const memory = openMemory(path)
  const { id } = await memory.remember({ ...people, content: 'The gate closes at five.' })
  await memory.remember({ ...people, content: 'The gate is green.' })
  const other = new DatabaseSync(path)
  other.exec('BEGIN IMMEDIATE')
  const start = performance.now()
  assert.equal((await memory.recall({ taskKey: 'me', query: 'gate' })).items.length, 2)
  assert.equal((await memory.expand(id)).items[0]?.id, id)
  assert.ok(performance.now() - start < 2000, 'and does not wait for it to finish')
  other.exec('ROLLBACK')
  other.close()
  memory.close()
})

test('a new file can be opened by several at once', async (t) => {
  const path = folder(t)
  const source = `const { workerData: { path, go }, parentPort } = require('node:worker_threads')
    import(${JSON.stringify(new URL('../src/index.ts', import.meta.url).href)}).then(({ openMemory }) => {
      parentPort.postMessage('ready')
      Atomics.wait(go, 0, 0)
      for (let i = 0; i < 8; i++) openMemory(path + '/' + i + '.db').close()
    })`
  const go = new Int32Array(new SharedArrayBuffer(4))
  const workers = Array.from({ length: 4 }, () => new Worker(source, { eval: true, workerData: { path, go } }))
  const ended = Promise.all(workers.map((w) => once(w, 'exit')))
  await Promise.all(workers.map((w) => once(w, 'message')))
  Atomics.store(go, 0, 1)
  Atomics.notify(go, 0)
  assert.deepEqual(await ended, [[0], [0], [0], [0]])

  // one that has just been made, while another is at it: whoever comes then waits
  const made = `${path}/made.db`
  openMemory(made).close()
  const holding = new Worker(`const { DatabaseSync } = require('node:sqlite'), { workerData, parentPort } = require('node:worker_threads'), db = new DatabaseSync(workerData, { timeout: 5000 })
    db.exec('PRAGMA journal_mode = DELETE; BEGIN IMMEDIATE')
    parentPort.postMessage('held')
    setTimeout(() => { db.exec('ROLLBACK'); db.close() }, 300)`, { eval: true, workerData: made }), over = once(holding, 'exit')
  await once(holding, 'message')
  openMemory(made).close()
  await over
})

test('pruning by date goes by when an entry was last written', async (t) => {
  const memory = memoryOf(t)
  const { id } = await memory.remember({ ...people, content: 'Otto fixes boilers.' })
  await memory.remember({ ...people, content: 'Anna fixes roofs.' })
  memory.pass(400 * day)
  await memory.remember({ ...people, content: 'Otto fixes boilers.' })
  assert.equal(await memory.prune('me', { below: 0, before: new Date('2027-01-01') }), 1)
  assert.equal((await memory.expand(id)).items.length, 1)
})

test('entries that ended do not crowd out one that holds', async (t) => {
  const memory = memoryOf(t)
  const holds = await memory.remember({ ...people, content: 'Status of the gate: a long note about how the gate is at last open and staying open.' })
  for (let i = 0; i < 30; i++) {
    await memory.remember({ ...people, content: `Status gate ${i}`, validFrom: new Date('2020-01-01'), validTo: new Date('2020-01-02') })
  }
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'status gate', limit: 2 })).items.map((i) => i.id), [holds.id])
})

test('what was remembered is there after the file is closed and opened, for the engine that wrote it', async (t) => {
  const path = join(folder(t), 'memory.db')
  const before = openMemory(path)
  const paris = await before.remember({ ...people, content: 'The client lives in Paris.', metadata: { source: 'call' } })
  await before.remember({ ...people, content: 'The client lives in Berlin.', supersedes: [paris.id] })
  before.close()

  const after = openMemory(path)
  assert.deepEqual(headlines(await after.recall({ taskKey: 'me', query: 'client' })), ['The client lives in Berlin.'])
  const old = (await after.expand(paris.id)).items[0]
  assert.deepEqual([old?.metadata, old?.validity?.supersededBy], [{ source: 'call' }, 2])
  after.close()

  const other = openMemory(path, { engine: 'other' })
  assert.deepEqual((await other.recall({ taskKey: 'me', query: 'client' })).items, [])
  assert.deepEqual((await other.expand(paris.id)).items, [])
  other.close()
})

test('a file of an earlier shape is refused and left as it was', (t) => {
  const path = join(folder(t), 'earlier.db')
  const earlier = new DatabaseSync(path)
  earlier.exec('CREATE TABLE lyntai_memory_node (id INTEGER PRIMARY KEY, engine TEXT, content TEXT)')
  earlier.close()
  assert.throws(() => openMemory(path), /3\.5\.3 or earlier/)
  const still = new DatabaseSync(path)
  assert.deepEqual(still.prepare('SELECT name FROM sqlite_master').all().map((r) => r.name), ['lyntai_memory_node'])
  still.close()
})

test('who only reads can open a file that an earlier version wrote, and is told what it tells once it is brought up to date', async (t) => {
  const path = join(folder(t), 'memory.db'), newer = `${path}.newer`, alone = (file: string) => `${pathToFileURL(file).href}?mode=ro`
  const memory = openMemory(path), ids: number[] = []
  for (const content of ['The passport is in the drawer.', '护照放在书房抽屉里。', 'Otto fixes boilers.', '周五去海边，记得带护照。']) ids.push((await memory.remember({ ...people, content, by: 'Mei' })).id)
  await memory.remember({ ...people, content: 'The passport is in the desk.', supersedes: [ids[0]!], links: [{ to: ids[3]!, kind: 'about' }] })
  await memory.recall({ taskKey: 'me', query: 'passport' })
  memory.close()
  const answers = async (m: Memory) => [
    ...await Promise.all([undefined, 'lookup', 'wander'].flatMap((lens) => ['护照', 'passport', 'boiler', undefined].map((query) => m.recall({ taskKey: 'me', query, lens: lens as 'lookup', validity: 'history', detail: 'full' })))),
    await m.expand(ids[1]!, { lens: 'wander', hops: 2 }), await m.around(ids[2]!), await m.retrace({ taskKey: 'me', id: ids[0]! }), await m.followUps({ taskKey: 'me' }), await m.count('me'),
  ]
  const older = (sql: string) => { const db = new DatabaseSync(path); db.exec(sql); db.close() }
  const triggers = () => { const db = new DatabaseSync(path), all = db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'").all(); db.close(); return all.map(({ name }) => `DROP TRIGGER ${name};`).join(' ') }
  for (const [what, sql] of Object.entries({
    // an entry of the .NET library, which has no index of pairs
    'written to by the other library': `DELETE FROM lyntai_memory_node_pairs WHERE rowid = ${ids[1]}`,
    'by the version before': `${triggers()} ${['beside_fts', 'beside_pairs', 'claim', 'dreamt'].map((name) => `DROP TABLE lyntai_memory_${name};`).join(' ')}
      ${['order', 'recheck', 'kind', 'standing'].map((name) => `DROP INDEX ix_lyntai_memory_node_${name};`).join(' ')}
      ${['recheck', 'confirmed_at', 'entry_kind', 'standing', 'days'].map((name) => `ALTER TABLE lyntai_memory_node DROP COLUMN ${name};`).join(' ')}`,
    'by the other library alone': 'DROP TABLE lyntai_memory_node_pairs; DROP TABLE lyntai_memory_vector',
  })) {
    older(sql)
    const before = readFileSync(path)
    copyFileSync(path, newer)
    openMemory(newer).close()
    const now = () => new Date(Date.UTC(2030, 0, 1)), [old, brought] = [openMemory(alone(path), { now }), openMemory(alone(newer), { now })]
    assert.deepEqual(await answers(old), await answers(brought), what)
    assert.equal((await old.recall({ taskKey: 'me', query: '护照', lens: 'lookup' })).items.length, 2)
    for (const write of [() => old.remember({ ...people, content: 'no' }), () => old.amend(ids[1]!, { taskKey: 'me', note: 'no' }), () => old.end(ids[1]!, { taskKey: 'me', reason: 'no' }), () => old.forget('me')]) {
      await assert.rejects(write(), /attempt to write a readonly database/, what)
    }
    old.close()
    brought.close()
    assert.ok(readFileSync(path).equals(before), `${what}: not a byte of it is changed`)
  }

  // and what cannot be read so says what to do
  assert.throws(() => openMemory(`file:${path.replaceAll('\\', '/')}#1?mode=ro`), /'#' ends the path of a URI/)
  const kinds = openMemory(newer)
  await kinds.remember({ ...people, kind: 'feeling', content: 'I was glad.' })
  kinds.close()
  assert.throws(() => openMemory(alone(newer), { beside: { feeling: 3 } }), /'feeling' stands among the items.*leave the kind out of 'beside', or open the file once for writing/)
  const empty = new DatabaseSync(`${path}.empty`)
  empty.exec('CREATE TABLE notes (text TEXT)')
  empty.close()
  assert.throws(() => openMemory(alone(`${path}.empty`)), /no memory in .* open it once for writing/)
})

test('who only reads is told what others write meanwhile, also of a file that lacked something when it was opened', async (t) => {
  for (const [what, sql] of [['an index of some', 'DELETE FROM lyntai_memory_node_pairs WHERE rowid = 1'], ['the index', 'DROP TABLE lyntai_memory_node_pairs; DROP TRIGGER lyntai_memory_node_pairs_ad'], ['what a dream says', 'DROP TABLE lyntai_memory_dreamt; DROP TABLE lyntai_memory_claim; DELETE FROM lyntai_memory_node_pairs WHERE rowid = 1']] as const) {
    const path = join(folder(t), 'memory.db'), first = openMemory(path), sea = await first.remember({ ...people, content: '海风拂面。', headline: '旧词' }), tea = await first.remember({ ...people, content: '茶凉了。' }), note = await first.remember({ ...people, content: 'She noted it.', from: [sea.id] })
    first.close()
    const other = new DatabaseSync(path)
    other.exec(sql)
    const reader = openMemory(`${pathToFileURL(path).href}?mode=ro`), finds = async (query: string) => (await reader.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.headline)
    assert.deepEqual([await finds('旧词'), await finds('海风')], [['旧词'], ['旧词']], what)
    // another library, that knows of no such index
    const tell = (headline: string) => other.prepare('INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, stability) SELECT engine, task_key, scope, ?1, ?1, ?1, 1, created_at, 0, 20 FROM lyntai_memory_node WHERE id = 1').run(headline)
    tell('纸船')
    assert.deepEqual([await finds('纸船'), await finds('海风')], [['纸船'], ['旧词']], what)
    // what is no longer there has no part in how rare a word is
    for (const text of [...Array.from({ length: 9 }, (_, i) => `雪灯${i}`), '月圆', '雪灯', '雨停', '风大']) tell(text)
    assert.equal((await finds('雪灯')).length, 10)
    other.exec("DELETE FROM lyntai_memory_node WHERE content GLOB '雪灯?'")
    const fresh = openMemory(`${pathToFileURL(path).href}?mode=ro`), { items } = await fresh.recall({ taskKey: 'me', query: '雪灯月圆', lens: 'lookup' })
    assert.deepEqual([await finds('雪灯月圆'), items.map((i) => i.headline)], [['雪灯', '月圆'], ['雪灯', '月圆']], what)
    fresh.close()
    other.close()
    const writer = openMemory(path)
    await writer.amend(sea.id, { taskKey: 'me', headline: '新词' })
    await writer.remember({ ...people, content: '青灯 violet' })
    assert.deepEqual([await finds('旧词'), await finds('新词'), await finds('青灯'), await finds('violet'), await finds('纸船')], [[], ['新词'], ['青灯 violet'], ['青灯 violet'], ['纸船']], what)
    // and so what a dream did there, and what is gone
    const { replaced, entries } = await writer.acceptDream({ id: 'd', taskKey: 'me', direction: 'd', found: [{ what: 'entry', text: '海风里喝茶。', from: [sea.id, tea.id] }], read: [], unread: 0 }, { originals: 'replace' })
    assert.deepEqual([await finds('海风'), (await reader.expand(entries[0]!)).items[0]?.dream?.direction], [['海风里喝茶。'], 'd'], what)
    assert.equal((await reader.expand(note.id)).items[0]?.changed, undefined, 'to stand in its place says the same, and changes nothing')
    await writer.forget('me', replaced)
    assert.deepEqual([(await reader.expand(sea.id)).items[0]?.id, await finds('茶凉')], [entries[0], []], what)
    writer.close()
    reader.close()
  }
})

test('that another had said it makes it another happening, whatever else stands beside the words', async (t) => {
  for (const metadata of [{ source: 'letter' }, { story: 'play' }, { at: '2026-06-01' }, { colour: 'red' }, { thread: 'play' }] as Record<string, string>[]) for (const content of ['It snowed.', '下雪了。']) {
    const memory = memoryOf(t), say = async (by: string) => (await memory.remember({ ...people, content, by, metadata })).id, mei = await say('Mei')
    await memory.amend(mei, { taskKey: 'me', by: 'Lin' })
    const again = await say('Mei'), told = (await memory.recall({ taskKey: 'me', lens: 'lookup' })).items.map((i) => [i.id, i.by]).toSorted()
    assert.deepEqual([again !== mei, await say('Lin'), told], [true, mei, [[mei, 'Lin'], [again, 'Mei']].toSorted()], JSON.stringify(metadata))
  }
})
