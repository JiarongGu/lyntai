import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { openMemory, type Ask, type Dream, type DreamFinding, type Memory, type MemoryOptions } from '../src/index.ts'

// Taking a dream back leaves the memory as if it had never been accepted, but for what people said since; and what a dream put together
// keeps what belonged to each.

function fileIn(t: TestContext): string {
  const parent = join(import.meta.dirname, '../.tmp')
  mkdirSync(parent, { recursive: true })
  const folder = mkdtempSync(join(parent, 'test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  return join(folder, 'memory.db')
}

function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:') {
  let at = Date.UTC(2026, 5, 1)
  const memory = openMemory(path, { now: () => new Date((at += 60_000)), ...options })
  if (path === ':memory:') t.after(() => memory.close())
  return memory
}

const home = { taskKey: 'me', scope: 'home' }
const write = async (memory: Memory, ...contents: string[]) => {
  const ids: number[] = []
  for (const content of contents) ids.push((await memory.remember({ ...home, content })).id)
  return ids as [number, number, number, number, number]
}
/** A dream made by hand, as plain data. */
const dreamt = (id: string, found: DreamFinding[], read: number[] = [], direction = 'default'): Dream => ({ id, taskKey: 'me', direction, found, read, unread: 0 })
/** What holds now, or whatever is asked for. */
const texts = async (memory: Memory, more = {}) =>
  (await memory.recall({ taskKey: 'me', limit: 100, detail: 'full', lens: 'lookup', ...more })).items.map((i) => i.content!).toSorted()
/** All that is told of every entry, whether or not it holds, but for what says how often it was touched. */
const state = async (memory: Memory) => {
  const { items } = await memory.recall({ taskKey: 'me', limit: 100, detail: 'full', lens: 'lookup', validity: 'history' })
  return items.map(({ revision, retrievability, relevance, degree, ...rest }) => rest).toSorted((a, b) => a.id - b.id)
}
const replace = { originals: 'replace' } as const
const nothing: Ask = async () => '{"entries":[]}'

test('a correction is undone though its note, or the entry that corrected, was forgotten meanwhile', async (t) => {
  for (const which of ['note', 'newer'] as const) {
    const memory = memoryOf(t), [five, six] = await write(memory, 'The gate closes at five.', 'From May on the gate closes at six.')
    const { id, entries } = await memory.acceptDream(dreamt('d', [{ what: 'correction', text: 'Six now.', from: [five, six] }]))
    await memory.forget('me', [which === 'note' ? entries[0]! : six])
    assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
    assert.ok((await texts(memory)).includes('The gate closes at five.'), which)
  }
})

test('taking back a dream that bettered another brings back what had been built on that', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern fell.', 'Otto glued it.', 'It broke at the glue.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'E1', from: [a, b] }], [a, b]))
  await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'E2', from: [a, b, c], builtOn: one.entries }], [c]))
  const before = await state(memory)
  const three = await memory.acceptDream(dreamt('three', [{ what: 'entry', text: 'E3', from: [a, c], replaces: one.entries[0]! }]))
  assert.deepEqual(await texts(memory, { kind: 'dream' }), ['E3'])
  await memory.undoDream(three.id, { taskKey: 'me' })
  assert.deepEqual(await state(memory), before)
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing })).read, [], 'and nothing is to be dreamt anew')
})

test('what goes because it was built on a wrong guess can be said again in the same words', async (t) => {
  const memory = memoryOf(t), [x, y, z] = await write(memory, 'Otto: I still enjoy candy.', 'Mei: Something else than candy?', 'Mei took no candy on Sunday.')
  const built = 'Otto likes candy; Mei took none on Sunday.'
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Mei wants to give up candy.', from: [x, y], hunch: true }], [x, y]))
  await memory.acceptDream(dreamt('two', [{ what: 'entry', text: built, from: [x, y, z], builtOn: one.entries }], [z]))
  await memory.undoDream(one.id, { taskKey: 'me', only: one.entries, reason: 'wrong' })
  const ask: Ask = async ({ system }) => (system.includes('"checks"') ? '{"checks":[{"id":1,"contradicts":false,"misattributed":false,"supported":true}]}'
    : JSON.stringify({ entries: [{ text: built, from: [1, 3] }, { text: 'Mei wants to give up candy.', from: [1, 2] }] }))
  const again = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual([again.read, again.found.map((f) => f.text)], [[x, y, z], [built]], 'though not the guess itself')
  await memory.acceptDream(again)
  assert.deepEqual(await texts(memory, { kind: 'dream' }), [built])
})

test('originals come back though what took their place was forgotten, or faded and pruned', async (t) => {
  for (const how of ['forgotten', 'pruned'] as const) {
    const memory = memoryOf(t), [a, b] = await write(memory, 'The lantern fell.', 'Otto glued it.')
    const before = await state(memory)
    const { id, entries, replaced } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Otto glued what fell.', from: [a, b] }], [a, b]), replace)
    assert.deepEqual(replaced, [a, b])
    if (how === 'forgotten') await memory.forget('me', entries)
    else assert.equal(await memory.prune('me', { before: new Date('2030-01-01') }), 1)
    assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
    assert.deepEqual(await state(memory), before, how)
  }
})

test('what cannot be undone is named, and nothing is lost over it', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'Bread: flour, water, salt.', 'Bread wants an hour to rise.', 'The oven is old.')
  const text = 'Bread: flour, water, salt, an hour to rise.'
  const { id, entries } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text, from: [a, b] }], [a, b, c]), replace)
  await memory.forget('me', [a, b])
  assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: false, missing: [a, b], kept: entries })
  assert.deepEqual(await texts(memory), [text, 'The oven is old.'], 'nothing else holds these words any more')
  assert.deepEqual((await memory.undoDream(id, { taskKey: 'me', only: entries })), { whole: false, missing: [a, b], kept: [] })
  assert.deepEqual(await texts(memory), ['The oven is old.'], 'though it can be taken back by itself')
  assert.equal(await memory.undoDream(999, { taskKey: 'me' }), false)
})

test('what people said since stands, whatever is taken back', async (t) => {
  const gate = ['The gate closes at five.', 'From May on the gate closes at six.'], merged = 'The gate closes at five, from May on at six.'
  const memory = memoryOf(t), [five, six] = await write(memory, ...gate)
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: merged, from: [five, six] }]), replace)
  await memory.remember({ ...home, content: 'The gate closes at seven.', supersedes: one.entries })
  await memory.undoDream(one.id, { taskKey: 'me' })
  assert.deepEqual(await texts(memory), ['The gate closes at seven.'], 'it was said of both')

  const ended = memoryOf(t), [x, y] = await write(ended, ...gate)
  const two = await ended.acceptDream(dreamt('two', [{ what: 'entry', text: merged, from: [x, y] }]), replace)
  await ended.end(two.entries[0]!, { taskKey: 'me', reason: 'The gate is gone.' })
  await ended.undoDream(two.id, { taskKey: 'me' })
  assert.deepEqual([await texts(ended), (await ended.expand(x)).items[0]?.validity?.endedReason], [[], 'The gate is gone.'])

  const both = memoryOf(t), [old, now] = await write(both, ...gate)
  const three = await both.acceptDream(dreamt('three', [{ what: 'correction', text: 'Six now.', from: [old, now] }]))
  await both.remember({ ...home, content: gate[1]!, supersedes: [old] })
  await both.undoDream(three.id, { taskKey: 'me' })
  assert.deepEqual(await texts(both), [gate[1]], 'somebody said the same')
})

test('what is written while a dream stands is tied, and fades, as if the dream had not been there', async (t) => {
  const embedder = { model: 'one', embed: async (texts: string[]) => texts.map((s) => [1, Number(s.match(/\d+/)?.[0] ?? 0) / 40]) }
  const lives = await Promise.all([true, false].map(async (dreams) => {
    const memory = memoryOf(t, { embedder }), ids: number[] = []
    for (let i = 0; i < 8; i++) ids.push((await memory.remember({ ...home, content: `Walk number ${i}.` })).id)
    const found: DreamFinding[] = [1, 3, 5].map((i) => ({ what: 'entry', text: `Walks ${i}, all told.`, from: [ids[i]!, ids[i + 1]!] }))
    const dream = dreams ? await memory.acceptDream(dreamt('d', found), replace) : undefined
    for (let i = 8; i < 12; i++) await memory.remember({ ...home, content: `Walk number ${i}.` })
    if (dream) await memory.undoDream(dream.id, { taskKey: 'me' })
    for (let i = 0; i < 40; i++) await memory.remember({ ...home, content: `Something else, ${i * 1000 + 999}.` })
    const { items } = await memory.recall({ taskKey: 'me', limit: 100, lens: 'lookup' })
    return items.filter((i) => i.headline.startsWith('Walk')).map((i) => [i.headline, i.degree, i.retrievability]).toSorted()
  }))
  assert.equal(lives[0]!.length, 12)
  assert.deepEqual(lives[0], lives[1])
})

test('dreams that lean on one another are taken back in any order, and nothing is left of them', async (t) => {
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const memory = memoryOf(t), [door, hook, shed, fire] = await write(memory, 'The key hangs by the door.', 'Mei put a hook in the shed.', 'Mei took the key to the shed.', 'The shed burned down.')
    const before = await state(memory)
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'The key hangs in the shed.', from: [hook, shed] }], [hook, shed]), replace), inShed = one.entries[0]!
    const two = await memory.acceptDream(dreamt('two', [{ what: 'correction', text: 'In the shed now.', from: [door, inShed] }], [door], 'other'))
    const three = await memory.acceptDream(dreamt('three', [{ what: 'correction', text: 'No key any more.', from: [inShed, fire] }], [fire], 'other'))
    assert.deepEqual(await texts(memory), ['The shed burned down.'])
    for (const which of order) assert.deepEqual(await memory.undoDream([one, two, three][which]!.id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] }, `${order}`)
    assert.deepEqual(await state(memory), before, `${order}`)
  }
})

test('one that bettered an earlier dream and one that merged it miss nothing when that is taken back first', async (t) => {
  for (const how of ['bettered', 'merged'] as const) {
    const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern fell.', 'Otto glued it.', 'It broke at the glue.'), before = await state(memory)
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto glued the lantern.', from: [a, b] }]), how === 'merged' ? replace : {}), made = one.entries[0]!
    const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Glue does not hold it.', ...(how === 'merged' ? { from: [made, c] } : { from: [a, b, c], replaces: made }) }]), replace)
    for (const { id } of [one, two]) assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] }, how)
    assert.deepEqual(await state(memory), before, how)
  }
})

test('an entry of a dream that somebody deleted is missing for the one that bettered it, but not once its own dream is taken back', async (t) => {
  for (const both of [false, true]) {
    const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern fell.', 'Otto glued it.', 'It broke at the glue.')
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto glued the lantern.', from: [a, b] }]))
    const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Glue does not hold it.', from: [a, b, c], replaces: one.entries[0]! }]))
    await memory.forget('me', one.entries)
    if (both) await memory.undoDream(one.id, { taskKey: 'me' })
    assert.deepEqual(await memory.undoDream(two.id, { taskKey: 'me' }), both ? { whole: true, missing: [], kept: [] } : { whole: false, missing: one.entries, kept: [] })
  }
})

test('what somebody says after one entry was taken back stands when the rest of its dream goes', async (t) => {
  const memory = memoryOf(t), [five, six, key, lamp] = await write(memory, 'The gate closes at five.', 'From May on the gate closes at six.', 'Otto has the key.', 'The lamp is out.')
  const { id, entries } = await memory.acceptDream(dreamt('d', [{ what: 'correction', text: 'Six now.', from: [five, six] }, { what: 'entry', text: 'Otto sees to the lamp.', from: [key, lamp] }]))
  await memory.undoDream(id, { taskKey: 'me', only: entries.slice(0, 1), reason: 'Not before May.' })
  assert.ok((await texts(memory)).includes('The gate closes at five.'))
  await memory.remember({ ...home, content: 'From May on the gate closes at six.', supersedes: [five] })
  assert.equal((await memory.undoDream(id, { taskKey: 'me' }) as { whole: boolean }).whole, true)
  assert.deepEqual(await texts(memory), ['From May on the gate closes at six.', 'Otto has the key.', 'The lamp is out.'])
})

test('what was built on a wrong guess stays away though what had bettered the guess is taken back', async (t) => {
  const memory = memoryOf(t), [x, y, z, l] = await write(memory, 'Otto: I still enjoy candy.', 'Mei: Something else than candy?', 'Mei took no candy on Sunday.', 'Lin baked on Monday.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Mei wants to give up candy.', from: [x, y] }]))
  await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Mei gives up candy, and kept to it on Sunday.', from: [x, y, z], builtOn: one.entries }]))
  const three = await memory.acceptDream(dreamt('three', [{ what: 'entry', text: 'Mei may take cake for candy.', from: [x, y, l], replaces: one.entries[0]! }]))
  await memory.undoDream(one.id, { taskKey: 'me', only: one.entries, reason: 'It is Otto who likes it.' })
  assert.deepEqual(await texts(memory, { kind: 'dream' }), ['Mei may take cake for candy.'])
  await memory.undoDream(three.id, { taskKey: 'me' })
  assert.deepEqual(await texts(memory, { kind: 'dream' }), [])
})

test('a conversation leads on through what stands in the place of its messages, and as ever once that is taken back', async (t) => {
  const memory = memoryOf(t, { threadKey: 'chat' }), say = async (content: string) => (await memory.remember({ ...home, content, metadata: { chat: 'one' } })).id
  const said = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot'], ids: number[] = []
  for (const word of said.slice(0, 4)) ids.push(await say(word))
  const { id } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'charlie, then delta', from: ids.slice(2) }]), replace)
  for (const word of said.slice(4)) await say(word)
  const walked = async () => {
    const met: string[] = []
    for await (const step of memory.walk({ taskKey: 'me', query: 'foxtrot', lens: 'wander' }, { maxItems: 20 })) met.push(...step.newItems.map((i) => i.headline))
    return met
  }
  assert.deepEqual(await walked(), ['foxtrot', 'echo', 'charlie, then delta', 'charlie', 'delta', 'bravo', 'alpha'], 'which opens with what it was made from')
  await memory.undoDream(id, { taskKey: 'me' })
  assert.deepEqual(await walked(), said.toReversed())
})

test('of a link that names more than two entries the first two are tied, and untied', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The cable goes out.', 'The pier shows a film.', 'It rained.')
  const tied = async (id: number) => (await memory.expand(id, { kinds: ['dreamt'] })).items.slice(1).map((i) => i.id)
  const { id } = await memory.acceptDream(dreamt('d', [{ what: 'link', text: 'Both on Friday.', from: [b, a, c] }]))
  assert.deepEqual([await tied(a), await tied(b), await tied(c)], [[b], [a], []])
  await memory.undoDream(id, { taskKey: 'me' })
  assert.deepEqual([await tied(a), await tied(b)], [[], []])
})

test('two links of one dream between the same two leave none when it is taken back, and one of two dreams leaves the other', async (t) => {
  const memory = memoryOf(t), [a, b] = await write(memory, 'The cable goes out on Friday.', 'The pier shows a film on Friday.')
  const tied = async () => (await memory.expand(a, { lens: 'wander' })).items.some((i) => i.reach?.kind === 'dreamt')
  const twice = await memory.acceptDream(dreamt('one', [{ what: 'link', text: 'Both on Friday.', from: [a, b] }, { what: 'link', text: 'Both by the sea.', from: [b, a] }]))
  const again = await memory.acceptDream(dreamt('two', [{ what: 'link', text: 'A film needs a cable.', from: [a, b] }]))
  await memory.undoDream(twice.id, { taskKey: 'me' })
  assert.equal(await tied(), true)
  await memory.undoDream(again.id, { taskKey: 'me' })
  assert.equal(await tied(), false)
})

test('words said again while a dream had put them away are the entry they were, and hold', async (t) => {
  for (const how of ['corrected', 'merged'] as const) {
    const memory = memoryOf(t), gate = ['The gate closes at five.', 'From May on the gate closes at six.'], [five, six] = await write(memory, ...gate)
    const { id } = await memory.acceptDream(dreamt('d', [how === 'corrected' ? { what: 'correction', text: 'Six now.', from: [five, six] } : { what: 'entry', text: 'At five, from May on at six.', from: [five, six] }]), replace)
    assert.ok(!(await texts(memory)).includes(gate[0]!))
    assert.equal((await memory.remember({ ...home, content: gate[0]!, note: 'He says so.' })).id, five, how)
    assert.ok((await texts(memory)).includes(gate[0]!), 'who says so now has the last word')
    await memory.undoDream(id, { taskKey: 'me' })
    assert.deepEqual(await texts(memory), gate.toSorted(), how)
  }
  // a message that is only told again, such as from a log, says nothing of today
  const memory = memoryOf(t), message = { ...home, content: 'The gate closes at five.', by: 'Mei', at: new Date(Date.UTC(2026, 4, 2)) }
  const five = (await memory.remember(message)).id, six = (await memory.remember({ ...message, content: 'Six, from now on.', at: new Date(Date.UTC(2026, 4, 9)) })).id
  await memory.acceptDream(dreamt('d', [{ what: 'correction', text: 'Six now.', from: [five, six] }]))
  assert.equal((await memory.remember(message)).id, five)
  assert.deepEqual(await texts(memory), ['Six, from now on.'])
})

test('nothing is told after its day for having been put together with something that still holds', async (t) => {
  let now = new Date(Date.UTC(2026, 5, 1))
  const memory = openMemory(':memory:', { now: () => now })
  t.after(() => memory.close())
  const pads = (await memory.remember({ ...home, content: 'New brake pads are forty.', validTo: new Date(Date.UTC(2026, 5, 6)) })).id, [squeal, oil, chain] = await write(memory, 'The brake squeals when wet.', 'The chain wants oil.', 'The chain is new.')
  const { replaced } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'The brake squeals when wet; pads are forty.', from: [squeal, pads] }]), replace)
  assert.deepEqual([replaced, (await texts(memory)).length], [[], 5], 'it stands before the two, and in the place of neither')
  now = new Date(Date.UTC(2026, 5, 11))
  assert.deepEqual(await texts(memory, { query: 'brake pads' }), ['The brake squeals when wet.'])

  // the same when only later it is said that a part of it is over
  const { entries } = await memory.acceptDream(dreamt('e', [{ what: 'entry', text: 'The chain is new and wants oil.', from: [oil, chain] }]), replace)
  await memory.end(oil, { taskKey: 'me', reason: 'Oiled.' })
  assert.deepEqual(await texts(memory, { query: 'chain' }), ['The chain is new.'], 'the other is back')
  assert.equal((await memory.expand(entries[0]!)).items[0]?.validity?.endedReason, 'what it was built on was taken back')
})

test('what stands in the place of others says what any of them alone had to say, and where they differ each says its own', async (t) => {
  const memory = memoryOf(t), write = async (content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
  const school = await write('The letter from the school.')
  const flour = await write('Bread: flour, water, salt.', { source: 'the blue book', note: 'from her aunt', metadata: { pinned: 'yes', page: '4' }, links: [{ to: school, kind: 'reminds-of' }] })
  const rise = await write('Bread wants an hour to rise.', { note: 'she laughed', metadata: { page: '9' } })
  const { entries: [bread] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Bread: flour, water, salt, an hour to rise.', from: [flour, rise] }]), replace)
  const { items: [made] } = await memory.expand(bread!, { lens: 'lookup' })
  assert.deepEqual([made?.source, made?.note, made?.metadata], ['the blue book', 'from her aunt\nshe laughed', { pinned: 'yes' }])
  assert.deepEqual((await memory.recall({ taskKey: 'me', limit: 10 })).items.find((i) => i.id === bread)?.links, [{ to: school, kind: 'reminds-of' }])
  assert.equal((await memory.expand(rise)).items[0]?.metadata?.page, '9')
})

test('what people said of an entry of a dream was said of what it stood for, and came from what it was made of', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern fell.', 'Otto glued it.', 'It rained.')
  const { id, entries: [made] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Otto glued what fell.', from: [a, b] }]), replace)
  const lesson = (await memory.remember({ ...home, content: 'Hang it lower.', from: [made!] })).id
  await memory.link(made!, c, { kind: 'reminds-of' })
  await memory.undoDream(id, { taskKey: 'me' })
  assert.deepEqual((await memory.expand(lesson)).items[0]?.from, [a, b])
  assert.deepEqual((await memory.expand(a, { kinds: ['reminds-of'] })).items.map((i) => i.id), [a, c])

  // also when that entry is no more
  const other = memoryOf(t), [x, y] = await write(other, 'The gate closes at five.', 'From May on the gate closes at six.')
  const two = await other.acceptDream(dreamt('two', [{ what: 'entry', text: 'At five, from May on at six.', from: [x, y] }]), replace)
  await other.end(two.entries[0]!, { taskKey: 'me', reason: 'The gate is gone.' })
  await other.forget('me', two.entries)
  await other.undoDream(two.id, { taskKey: 'me' })
  assert.deepEqual([await texts(other), (await other.expand(x)).items[0]?.validity?.endedReason], [[], 'The gate is gone.'])
})

test('an entry that corrects one it was made of does not take itself back', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern is red.', 'Otto painted it.', 'Blue was the paint.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto painted the red lantern.', from: [a, b] }]), replace), red = one.entries[0]!
  const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'The lantern is blue, for Otto painted it.', from: [red, c] }]))
  const blue = two.entries[0]!
  const three = await memory.acceptDream(dreamt('three', [{ what: 'entry', text: 'Blue lantern.', from: [red, c], builtOn: [blue], replaces: blue }]))
  assert.deepEqual(await texts(memory, { kind: 'dream' }), ['Blue lantern.'])
  await memory.undoDream(three.id, { taskKey: 'me' })
  assert.deepEqual(await texts(memory, { kind: 'dream' }), ['The lantern is blue, for Otto painted it.'])
})

test('a wrong guess is taken back though a later dream put it into another entry', async (t) => {
  const said = ['Otto: I still enjoy candy.', 'Mei: Something else than candy?', 'Mei took no candy on Sunday.'], wrong = 'Mei wants to give up candy.'
  for (const only of [true, false]) {
    const memory = memoryOf(t), [x, y, z] = await write(memory, ...said)
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: wrong, from: [x, y] }], [x, y]), replace)
    await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Mei is giving up candy, and kept to it on Sunday.', from: [one.entries[0]!, z] }], [one.entries[0]!, z], 'other'), replace)
    assert.equal((await texts(memory)).length, 1)
    assert.deepEqual(await memory.undoDream(one.id, { taskKey: 'me', ...(only ? { only: one.entries, reason: 'It is Otto who likes it.' } : {}) }), { whole: true, missing: [], kept: [] })
    assert.deepEqual(await texts(memory), said.toSorted())
    assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing, direction: 'other' })).read.toSorted(), [x, y, z], 'and the later dream makes it anew')
  }
})

test('an entry takes the place of those alone that it can stand for, and carries what they had in common', async (t) => {
  const memory = memoryOf(t, { beside: { feeling: 3 } })
  const bread = { ...home, kind: 'recipe', story: 'baking', by: 'Mei', metadata: { pinned: 'yes' } }
  const recipe = [(await memory.remember({ ...bread, content: 'Bread: flour, water, salt.', foundBy: ['how do I make a loaf'] })).id, (await memory.remember({ ...bread, content: 'Bread wants an hour to rise.' })).id]
  const felt: number[] = []
  for (const content of ['It smelled of home.', 'I was calm that evening.']) felt.push((await memory.remember({ ...home, content, kind: 'feeling' })).id)
  const said = [(await memory.remember({ ...home, content: 'Take the bus.', by: 'Mei' })).id, (await memory.remember({ ...home, content: 'No, the tram.', by: 'Otto' })).id]
  const { replaced } = await memory.acceptDream(dreamt('d', [
    { what: 'entry', text: 'Bread: flour, water, salt, and an hour to rise.', from: recipe }, { what: 'entry', text: 'Baking smelled of home, and I was calm.', from: felt },
    { what: 'entry', text: 'Mei is for the bus and Otto for the tram.', from: said },
  ]), replace)
  assert.deepEqual(replaced, [...recipe, ...felt], 'who said which is told by the two that differ, so they stay')
  const { items, beside } = await memory.recall({ taskKey: 'me', kind: 'recipe', detail: 'full' })
  assert.deepEqual([items.map((i) => [i.content, i.story, i.by, i.metadata]), beside], [[['Bread: flour, water, salt, and an hour to rise.', 'baking', 'Mei', { pinned: 'yes' }]], []])
  assert.equal((await memory.recall({ taskKey: 'me', query: 'a loaf', lens: 'lookup' })).items[0]?.kind, 'recipe', 'found by the wordings they were found by')
  assert.deepEqual((await memory.recall({ taskKey: 'me', kind: 'feeling', detail: 'full' })).items.map((i) => i.content), ['Baking smelled of home, and I was calm.'])
  assert.ok(!(await texts(memory)).includes('Baking smelled of home, and I was calm.'), 'and no feeling is a fact for it')
  assert.deepEqual((await memory.retrace({ taskKey: 'me', query: 'baking' }))[0]?.items.length, 3)
})

test('a guess takes the place of nothing', async (t) => {
  const memory = memoryOf(t), said = ['Otto: I still enjoy candy.', 'Mei: Something else than candy?'], [x, y] = await write(memory, ...said)
  const { replaced } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Mei wants to give up candy.', from: [x, y], hunch: true }]), replace)
  assert.deepEqual([replaced, await texts(memory, { where: (e: { dream?: object }) => !e.dream })], [[], said.toSorted()])
})

test('forgetting one place leaves what belongs to another, and not a word of itself', async (t) => {
  const path = fileIn(t), memory = memoryOf(t, {}, path)
  const drops = (await memory.remember({ taskKey: 'me', scope: 'health', content: 'Mei takes zyrtecdrops at eight.' })).id
  const [lamp, cat, dog] = await write(memory, 'The lamp was on at eight.', 'The cat slept.', 'The dog barked.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'At eight the lamp is on and Mei takes zyrtecdrops.', from: [lamp, drops] }], [drops, lamp]), replace)
  await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Zyrtecdrops at eight, the cat asleep.', from: [...one.entries, cat] }, { what: 'entry', text: 'The dog and the cat were heard.', from: [dog, cat] }], [cat, dog], 'other'), replace)
  await memory.forget('me', 'health')
  assert.deepEqual(await texts(memory), ['The cat slept.', 'The dog and the cat were heard.', 'The lamp was on at eight.'], 'what the entry that goes had taken the place of is back')
  assert.ok((await memory.dream({ taskKey: 'me', ask: nothing })).read.includes(lamp), 'and read again')
  memory.close()
  assert.equal(existsSync(`${path}-wal`), false)
  assert.equal(/zyrtecdrops/i.test(readFileSync(path, 'latin1')), false)
})

test('forgetting a scope without a name takes no dream of the others with it', async (t) => {
  const memory = memoryOf(t), one = (await memory.remember({ taskKey: 'me', scope: '', content: 'One thing.' })).id, [a, b] = await write(memory, 'A third.', 'A fourth.')
  const { id } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Third and fourth.', from: [a, b] }], [one, a, b]), replace)
  await memory.forget('me', '')
  assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
  assert.deepEqual(await texts(memory), ['A fourth.', 'A third.'])
})

test('what is kept for the memory itself holds on no day, for a program that does not know it', async (t) => {
  const path = fileIn(t), memory = memoryOf(t, { beside: { feeling: 3 } }, path), [a, b] = await write(memory, 'The lantern fell.', 'Otto glued it.')
  await memory.remember({ ...home, content: 'It got dark.', foundBy: ['when did the light go out'] })
  await memory.remember({ ...home, content: 'It was gloomy.', kind: 'feeling', foundBy: ['how was it in the dark'] })
  await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Otto glued what fell.', from: [a, b] }], [a, b]))
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'when did the light go out', lens: 'lookup' })).items[0]?.headline, 'It got dark.')
  memory.close()
  const file = new DatabaseSync(path, { readOnly: true })
  const own = file.prepare("SELECT standing, valid_from, valid_to FROM lyntai_memory_node WHERE standing IN ('dreaming', 'cue', 'beside-cue') ORDER BY standing").all()
  file.close()
  assert.deepEqual(own.map((row) => [row.standing, row.valid_to !== null && row.valid_from === row.valid_to]), [['beside-cue', true], ['cue', true], ['dreaming', true]])
})

test('a link goes with the note of it, and two that dreamt the same at once write it once', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The cable goes out.', 'It rained.', 'The pier shows a film.')
  const { entries } = await memory.acceptDream(dreamt('one', [{ what: 'link', text: 'Both on Friday.', from: [a, c] }, { what: 'entry', text: 'Rain and a cable.', from: [a, b] }]))
  const second = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Rain and a cable.', from: [a, b] }]))
  assert.deepEqual(second.entries, [])
  await memory.forget('me', entries.slice(0, 1))
  assert.ok(!(await memory.expand(a, { lens: 'wander' })).items.some((i) => i.reach?.kind === 'dreamt'))
})

test('the same follow-up of two people, or in two stories, is two', async (t) => {
  const memory = memoryOf(t), call = { ...home, content: 'Call the dentist.' }
  const mei = await memory.remember({ ...call, by: 'Mei', followUp: '2026-06-05', story: 'a crown', note: 'the crown' })
  const otto = await memory.remember({ ...call, by: 'Otto', followUp: '2026-06-20', story: 'a filling' })
  const all = await memory.followUps({ taskKey: 'me', all: true })
  assert.deepEqual(all.map((i) => [i.id, i.by, i.story, i.note]), [[mei.id, 'Mei', 'a crown', 'the crown'], [otto.id, 'Otto', 'a filling', undefined]])
  assert.equal((await memory.remember({ ...call, by: 'Otto', followUp: true, at: new Date('2026-06-03') })).id, otto.id, 'and said again by one of them it is that one')
})

test('a day that was agreed on comes before the quiet after it was brought up', async (t) => {
  let now = new Date(2026, 2, 6, 9)
  const memory = openMemory(':memory:', { now: () => now })
  t.after(() => memory.close())
  const book = await memory.remember({ ...home, content: 'Give Lin the book back.', followUp: '2026-03-06' })
  await memory.raised(book.id, { taskKey: 'me' })
  await memory.remember({ ...home, content: 'Give Lin the book back.', followUp: '2026-03-07' })
  const due = async (day: number) => { now = new Date(2026, 2, day, 9); return (await memory.followUps({ taskKey: 'me' })).length }
  assert.deepEqual([await due(6), await due(7)], [0, 1])
  await memory.raised(book.id, { taskKey: 'me' })
  assert.deepEqual([await due(8), await due(10)], [0, 1], 'and once that day was used, it is quiet again')
})
