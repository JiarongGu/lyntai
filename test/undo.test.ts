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
  assert.equal((await memory.expand(entries[0]!)).items[0]?.dream?.kept, true, 'which it says itself')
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

/** As the README has it: accepted in the place of the originals, which are deleted then. */
const fold = async (memory: Memory, dream: Dream) => {
  const answer = await memory.acceptDream(dream, replace), before = await texts(memory)
  assert.equal(await memory.forget('me', answer.replaced), answer.replaced.length, 'and nothing with them')
  assert.deepEqual(await texts(memory), before, 'which changes nothing that is told')
  return answer
}
const away = ['The spare key is under the stone.', 'The alarm code is on the fridge.'], cat = 'Otto feeds the cat.', whole = 'The key is under the stone, the alarm code on the fridge, and Otto feeds the cat.'

test('what is all that is left of what was deleted for it stays, whatever becomes of its other parts, and says so', async (t) => {
  for (const how of ['corrected', 'ended', 'corrected by a dream', 'given an end'] as const) {
    const memory = memoryOf(t), [key, code] = await write(memory, ...away), x = (await memory.remember({ ...home, content: cat, by: 'Otto' })).id
    const { entries: [made] } = await fold(memory, dreamt('d', [{ what: 'entry', text: whole, from: [key, code, x] }]))
    const later = await memory.acceptDream(dreamt('later', [{ what: 'entry', text: 'All is seen to.', from: [made!, (await write(memory, 'The plants are watered.'))[0]] }]))
    if (how === 'corrected') await memory.remember({ ...home, content: 'Lin feeds the cat.', supersedes: [x] })
    else if (how === 'ended') await memory.end(x, { taskKey: 'me', reason: 'The cat moved.' })
    else if (how === 'given an end') await memory.remember({ ...home, content: cat, by: 'Otto', validTo: new Date(Date.UTC(2026, 5, 1, 1)) })
    else await memory.acceptDream(dreamt('e', [{ what: 'correction', text: 'Lin now.', from: [x, (await memory.remember({ ...home, content: 'Lin feeds the cat.', by: 'Otto' })).id] }]))
    const { items: [told] } = await memory.expand(made!)
    assert.deepEqual([told?.validity?.end, told?.dream?.kept, (await texts(memory)).includes(whole)], [undefined, true, true], how)
    if (how !== 'given an end') assert.deepEqual(told?.changed, [x], how)
    assert.equal((await memory.expand(later.entries[0]!)).items[0]?.validity?.endedReason, 'what it was built on was taken back', 'what was built on it goes all the same')
    // and no dream takes it for something that is so
    assert.ok(!(await memory.dream({ taskKey: 'me', direction: 'other', ask: nothing })).read.includes(made!))
    assert.deepEqual((await memory.acceptDream(dreamt('more', [{ what: 'entry', text: 'More.', from: [made!, x] }]))).entries, [])
  }
})

test('taking back what it was built on leaves it as well, and names it, and it is taken back by its own dream', async (t) => {
  const memory = memoryOf(t), [tea, strong, tin] = await write(memory, 'Mei likes tea.', 'Mei likes it strong.', 'The tea is in the blue tin.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Mei likes strong tea.', from: [tea, strong] }]), replace)
  const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Mei likes strong tea, from the blue tin.', from: [one.entries[0]!, tin] }], [], 'other'), replace), kept = two.entries[0]!
  await memory.forget('me', [tin])
  assert.deepEqual(await memory.undoDream(one.id, { taskKey: 'me' }), { whole: false, missing: [tin], kept: [kept] })
  assert.deepEqual(await texts(memory), ['Mei likes it strong.', 'Mei likes strong tea, from the blue tin.', 'Mei likes tea.'])
  const { items: [item] } = await memory.expand(kept)
  assert.deepEqual([item?.dream?.kept, item?.from], [true, [tea, strong]])
  assert.deepEqual(await memory.undoDream(item!.dream!.id, { taskKey: 'me', only: [kept] }), { whole: false, missing: [tin], kept: [] })
  assert.deepEqual(await texts(memory), ['Mei likes it strong.', 'Mei likes tea.'])
})

test('one merged entry may take the place of another, which is deleted, and all that hung on it hangs on the other', async (t) => {
  const memory = memoryOf(t), [lamp, cat, dog, old, now] = await write(memory, 'The lamp was on.', 'The cat slept.', 'The dog barked.', 'The gate closes at five.', 'It closes at six.')
  const lin = (await memory.remember({ ...home, content: 'Lin was out.', by: 'Lin' })).id
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Lamp on, cat asleep, gate at six, Lin out.', from: [lamp, cat, now, lin] }, { what: 'correction', text: 'Six now.', from: [old, now] },
    { what: 'link', text: 'Both at night.', from: [now, dog] }]), replace), first = one.entries[0]!
  const written = (await memory.remember({ ...home, content: 'A quiet night.', from: [first] })).id
  await memory.forget('me', one.replaced)
  const two = await fold(memory, dreamt('two', [{ what: 'entry', text: 'Lamp on, cat asleep, dog awake, gate at six, Lin out.', from: [first, dog] }], [], 'other')), last = two.entries[0]!
  assert.deepEqual((await memory.expand(old)).items[0]?.validity?.supersededBy, last, 'what the one had corrected is not told again')
  assert.deepEqual((await memory.recall({ taskKey: 'me', kind: 'dream-note', limit: 9 })).items.map((i) => i.dream?.what).toSorted(), ['correction', 'link'], 'nor is the note of it gone')
  assert.deepEqual((await memory.expand(written)).items[0]?.from, [last], 'and what people wrote from the one is told to come from what tells it now')
  // it rests on what the first had not taken the place of
  await memory.end(lin, { taskKey: 'me', reason: 'She was in.' })
  assert.deepEqual([(await memory.expand(last)).items[0]?.changed, (await memory.expand(last)).items[0]?.dream?.kept], [[lin], true])
  // and somebody may go on writing after what is gone
  assert.ok((await memory.remember({ ...home, content: 'Morning.' })).id > last)
})

test('what an entry had put away is back when the one that took its place goes, though the entry itself was deleted', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The lantern fell.', 'Otto glued it.', 'It rained.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto glued the lantern.', from: [a, b] }]), replace)
  const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Otto glued the lantern in the rain.', from: [one.entries[0]!, c] }], [], 'other'), replace)
  await memory.forget('me', one.entries)
  assert.deepEqual((await memory.recall({ taskKey: 'me', lens: 'lookup' })).items[0]?.earlier?.map((e) => e.id), [c, b, a], 'told as what it took the place of, though the one between is gone')
  await memory.undoDream(two.id, { taskKey: 'me', only: two.entries, reason: 'It was dry.' })
  assert.deepEqual(await texts(memory), ['It rained.', 'Otto glued it.', 'The lantern fell.'])
})

test('forgetting a word takes what holds it, and not what only shares a dream or an entry with it', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'One.', 'Two.', 'Three.'), secret = (await memory.remember({ ...home, content: 'Lin has zyrtecdrops.', by: 'Lin' })).id
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'One, and Lin has zyrtecdrops.', from: [a, secret] }, { what: 'entry', text: 'One and two.', from: [a, b] }]), replace)
  assert.deepEqual(one.replaced, [a, b])
  await memory.forget('me', one.replaced)
  await fold(memory, dreamt('two', [{ what: 'entry', text: 'One, three, and Lin has zyrtecdrops.', from: [one.entries[0]!, c] }], [], 'other'))
  await memory.forget('me', [secret])
  assert.deepEqual(await texts(memory), ['One and two.'])

  const history = (m: Memory) => texts(m, { kind: 'dream', validity: 'history' }), drops = { ...home, content: 'Lin has zyrtecdrops.', by: 'Lin' }
  // one that was made of nothing but another that held it, which is gone since
  const after = memoryOf(t), [tea, cup] = await write(after, 'Tea.', 'A cup.'), told = (await after.remember(drops)).id
  const held = await after.acceptDream(dreamt('one', [{ what: 'entry', text: 'Tea, and zyrtecdrops.', from: [tea, told] }]))
  await after.acceptDream(dreamt('two', [{ what: 'entry', text: 'Tea in a cup, with zyrtecdrops.', from: [tea, cup], builtOn: held.entries }], [], 'other'))
  await after.undoDream(held.id, { taskKey: 'me' })
  await after.forget('me', [told])
  assert.deepEqual(await history(after), [])
  // nor what was built on that in turn, whichever of the two went first
  for (const order of [[0, 1], [1, 0]]) {
    const further = memoryOf(t), [leaf, mug, spoon] = await write(further, 'Tea.', 'A cup.', 'A spoon.'), secret = (await further.remember(drops)).id
    const first = await further.acceptDream(dreamt('one', [{ what: 'entry', text: 'Tea, and zyrtecdrops.', from: [leaf, secret] }]))
    const second = await further.acceptDream(dreamt('two', [{ what: 'entry', text: 'Tea in a cup, with zyrtecdrops.', from: [leaf, mug], builtOn: first.entries }]))
    await further.acceptDream(dreamt('three', [{ what: 'entry', text: 'A cup, a spoon and zyrtecdrops.', from: [mug, spoon], builtOn: second.entries }]))
    for (const n of order) await further.undoDream([first, second][n]!.id, { taskKey: 'me' })
    await further.forget('me', [secret])
    assert.deepEqual(await history(further), [], `${order}`)
  }
  // and one that never did, whose sources had gone into another that held it: it stays as history whatever else of that is forgotten
  const beside = memoryOf(t), [x, y] = await write(beside, 'Tea.', 'A cup.'), other = (await beside.remember(drops)).id, third = (await beside.remember({ ...home, content: 'Lin was out.', by: 'Lin' })).id
  await beside.acceptDream(dreamt('one', [{ what: 'entry', text: 'Tea in a cup.', from: [x, y] }]))
  await fold(beside, dreamt('two', [{ what: 'entry', text: 'Tea in a cup, Lin out, with zyrtecdrops.', from: [x, y, other, third] }], [], 'other'))
  await beside.forget('me', [other])
  await beside.forget('me', [third])
  assert.deepEqual(await history(beside), ['Tea in a cup.'])
})

test('that something gave way to a second entry stays news where one takes the place of both', async (t) => {
  const at = { seven: 'The front gate closes at seven.', six: 'One gate closes at six now.' }
  for (const order of [['six', 'seven'], ['seven', 'six']] as const) {
    const memory = memoryOf(t), [front, back] = await write(memory, 'The front gate closes at five.', 'The back gate closes at five.'), id = { six: 0, seven: 0 }
    for (const which of order) id[which] = (await write(memory, at[which]))[0]!
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Both gates close at five.', from: [front, back] }, { what: 'correction', text: 'The front one at six.', from: [front, id.six] }, { what: 'correction', text: 'The back one at six.', from: [back, id.six] }]))
    const changed = async () => (await memory.expand(one.entries[0]!)).items[0]?.changed
    assert.equal(await changed(), undefined, 'that they are at six was said in the same breath')
    await memory.undoDream(one.id, { taskKey: 'me', only: [one.entries[1]!], reason: 'It is the back gate alone.' })
    await memory.remember({ ...home, content: at.seven, supersedes: [front] })
    assert.deepEqual(await changed(), [front])
    await fold(memory, dreamt('two', [{ what: 'entry', text: 'The back gate closes at six, the front gate at seven.', from: [id.six, id.seven] }], [], 'other'))
    assert.deepEqual(await changed(), [front], `${order}`)
  }
})

test('that a source was merged is no change of what was made of it, and that the merged entry is over is one', async (t) => {
  const memory = memoryOf(t), [a, b, c] = await write(memory, 'The gate closes at six.', 'The gate is green.', 'Otto has the key.')
  const plan = (await memory.remember({ ...home, content: 'Leave by five.', from: [a] })).id
  await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto locks the gate at six.', from: [a, c] }]))
  const { entries: [gate] } = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'The green gate closes at six.', from: [a, b] }]), replace)
  const changed = async () => [(await memory.expand(plan)).items[0]?.changed, await texts(memory, { kind: 'dream', validity: 'current' }), (await texts(memory)).includes('Otto locks the gate at six.')]
  assert.deepEqual(await changed(), [undefined, ['Otto locks the gate at six.'], true])
  await memory.remember({ ...home, content: 'The gate is gone.', supersedes: [gate!] })
  assert.deepEqual(await changed(), [[a], ['Otto locks the gate at six.'], false])
})

test('what is told to hold only from some later day on is told by no dream before that', async (t) => {
  for (const how of ['keep', 'replace'] as const) {
    const memory = memoryOf(t), [fee, key] = await write(memory, 'The fee is ten.', 'Otto takes the fee.')
    await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Otto takes the fee of ten.', from: [fee, key] }]), { originals: how })
    await memory.remember({ ...home, content: 'The fee is ten.', validFrom: new Date(Date.UTC(2027, 0, 1)) })
    assert.deepEqual(await texts(memory), ['Otto takes the fee.'], how)
  }
})

test('what was written and does not count is named, and only what was replaced is called so', async (t) => {
  const memory = memoryOf(t), [shed, red, oars, open] = await write(memory, 'The boat is in the shed.', 'The boat is red.', 'The oars hang behind the door.', 'The shed is open now.'), locked = (await memory.remember({ ...home, content: 'The shed is locked.', by: 'Otto' })).id
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'The red boat is in the locked shed.', from: [shed, red, locked] }]), replace)
  const two = await memory.acceptDream(dreamt('two', [{ what: 'correction', text: 'Open now.', from: [locked, open] }, { what: 'entry', text: 'The boat is in the locked shed, its oars behind the door.', from: [one.entries[0]!, oars] }]), replace)
  assert.deepEqual([one.overruled, two.entries.length, two.overruled, two.replaced], [[], 2, two.entries.slice(1), []])
  await memory.forget('me', two.replaced)
  assert.deepEqual(await texts(memory), ['The boat is in the shed.', 'The boat is red.', 'The oars hang behind the door.', 'The shed is open now.'])

  // two that overturn one another
  const ring = memoryOf(t), [a, c] = await write(ring, 'a', 'c'), b = (await ring.remember({ ...home, content: 'b', by: 'Otto' })).id, d = (await ring.remember({ ...home, content: 'd', by: 'Otto' })).id
  const { entries: [first, second] } = await ring.acceptDream(dreamt('one', [{ what: 'entry', text: 'a and b', from: [a, b] }, { what: 'entry', text: 'c and d', from: [c, d] }]), replace)
  const both = await ring.acceptDream(dreamt('two', [{ what: 'correction', text: 'no b', from: [b, second!] }, { what: 'correction', text: 'no d', from: [d, first!] }]))
  assert.deepEqual([both.overruled, await texts(ring)], [both.entries, ['a', 'b', 'c', 'd']])
  // what is made since of an entry that the ring speaks of counts, and goes on to, whatever has the ring looked at again
  const [e, f] = await write(ring, 'e', 'f'), since = await ring.acceptDream(dreamt('three', [{ what: 'entry', text: 'b and e', from: [b, e] }]), replace)
  const told = () => texts(ring), before = await told()
  assert.deepEqual([since.overruled, before], [[], ['a', 'b', 'b and e', 'c', 'd', 'f']])
  const passing = await ring.acceptDream(dreamt('four', [{ what: 'correction', text: 'no a', from: [a, f] }, { what: 'correction', text: 'nor b', from: [b, f] }]))
  assert.ok(!(await told()).includes('b and e'))
  await ring.undoDream(passing.id, { taskKey: 'me' })
  assert.deepEqual(await told(), before)
  await ring.undoDream(since.id, { taskKey: 'me' })
  await ring.undoDream(both.id, { taskKey: 'me' })
  assert.deepEqual(await texts(ring), ['a and b', 'b', 'c and d', 'd', 'e', 'f'])

  // also one that takes the place of what one of the ring says is so now
  const other = memoryOf(t), [x, p, q] = await write(other, 'x', 'p', 'q'), y = (await other.remember({ taskKey: 'me', scope: 'work', content: 'y' })).id
  // each of the two takes the place of what it has of its own scope
  const pair = await other.acceptDream(dreamt('one', [{ what: 'entry', text: 'x and y', from: [x, y] }, { what: 'entry', text: 'y and x', from: [y, x] }]), replace)
  const no = await other.acceptDream(dreamt('two', [{ what: 'correction', text: 'p', from: [pair.entries[0]!, p] }, { what: 'correction', text: 'q', from: [pair.entries[1]!, q] }]))
  assert.deepEqual([no.overruled, await texts(other)], [no.entries, ['p', 'q', 'x', 'y']])
  await other.acceptDream(dreamt('three', [{ what: 'entry', text: 'p and x', from: [p, x] }]), replace)
  const standing = await texts(other), [more] = await write(other, 'more')
  await other.undoDream((await other.acceptDream(dreamt('four', [{ what: 'correction', text: 'no y', from: [y, more] }]))).id, { taskKey: 'me' })
  assert.deepEqual([standing, await texts(other)], [['p and x', 'q', 'y'], ['more', 'p and x', 'q', 'y']])
})

test('what a person said of one bettering of an entry stands though another one counts again', async (t) => {
  for (const order of [['other', 'better'], ['better', 'other']] as const) {
    const memory = memoryOf(t), from = await write(memory, 'Mei likes tea.', 'She drinks it in the evening.'), entry = (text: string, more = {}) => [{ what: 'entry' as const, text, from, ...more }]
    const { entries: [tea, evening] } = await memory.acceptDream(dreamt('one', [...entry('Tea.'), ...entry('An evening drink.')]))
    await memory.acceptDream(dreamt('two', entry('Tea in the evening.', { replaces: tea, builtOn: [evening!] })))
    // what that was built on is bettered, so the first is told again, and bettered in another way
    const other = await memory.acceptDream(dreamt('three', entry('A drink for the evening.', { replaces: evening })))
    const better = await memory.acceptDream(dreamt('four', entry('Evening tea.', { replaces: tea })))
    const given = (await memory.remember({ ...home, content: 'Mei has given up tea.', supersedes: better.entries })).id
    for (const which of order) await memory.undoDream({ other, better }[which].id, { taskKey: 'me' })
    assert.equal((await memory.expand(tea!)).items[0]?.validity?.supersededBy, given, `${order}`)
  }
})

test('an entry whose ground is taken back is over then, though a part of it was to hold until some later day', async (t) => {
  const memory = memoryOf(t), otto = { ...home, content: 'Otto feeds the cat.', by: 'Otto' }, cat = (await memory.remember(otto)).id, [key] = await write(memory, 'The key is under the stone.')
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Otto feeds the cat, with the key under the stone.', from: [cat, key] }]), replace)
  await fold(memory, dreamt('two', [{ what: 'entry', text: 'Otto finds the key under the stone and feeds the cat.', from: [one.entries[0]!, cat] }], [], 'other'))
  await memory.remember({ ...otto, validTo: new Date(Date.UTC(2026, 11, 1)) })
  await memory.undoDream(one.id, { taskKey: 'me' })
  assert.deepEqual(await texts(memory), ['Otto feeds the cat.', 'The key is under the stone.'])
})

test('what a person says of an entry a dream has bettered twice is said of all three, in whatever order the dreams go', async (t) => {
  for (const order of [[1, 2], [2, 1]]) {
    const memory = memoryOf(t), [tea, black, evening, cup] = await write(memory, 'Mei likes tea.', 'It is black tea.', 'She drinks it in the evening.', 'The cup is blue.')
    const { entries: [likes] } = await memory.acceptDream(dreamt('before', [{ what: 'entry', text: 'Mei likes black tea.', from: [tea, black] }]), replace)
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'Tea.', from: [likes!, evening] }]))
    const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'Tea in the evening.', from: [likes!, evening], replaces: one.entries[0]! }]))
    const [morning] = await write(memory, 'She likes green tea, in the morning.')
    // the second, which was built on the merged entry, is put to rest by what the third says of that
    const three = await memory.acceptDream(dreamt('three', [{ what: 'correction', text: 'Green now.', from: [likes!, morning] }, { what: 'entry', text: 'Tea in the morning, from the blue cup.', from: [morning, cup], replaces: two.entries[0]! }]))
    const given = (await memory.remember({ ...home, content: 'Mei has given up tea.', supersedes: [three.entries[1]!] })).id
    assert.equal((await memory.expand(one.entries[0]!)).items[0]?.validity?.supersededBy, given, 'at once')
    for (const n of order) await memory.undoDream([one, two, three][n]!.id, { taskKey: 'me' })
    assert.ok(!(await texts(memory)).includes('Tea.'), `${order}`)
    assert.ok((await texts(memory, { validity: 'history' })).includes('Tea.'))
  }
})

test('what stands in the place of others says what any of them alone had to say, and where they differ each says its own', async (t) => {
  const memory = memoryOf(t), write = async (content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
  const school = await write('The letter from the school.')
  const flour = await write('Bread: flour, water, salt.', { source: 'the blue book', note: 'from her aunt', metadata: { pinned: 'yes', page: '4' }, links: [{ to: school, kind: 'reminds-of' }] })
  const rise = await write('Bread wants an hour to rise.', { note: 'she laughed', metadata: { page: '9' } })
  const { entries: [bread] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Bread: flour, water, salt, an hour to rise.', from: [flour, rise] }]), replace)
  const { items: [made] } = await memory.expand(bread!, { lens: 'lookup' })
  assert.deepEqual([made?.source, made?.note, made?.metadata], [undefined, undefined, { pinned: 'yes' }], 'no word of the book is told of the hour, and a mark goes on counting')
  const parts = [{ id: flour, source: 'the blue book', note: 'from her aunt', metadata: { pinned: 'yes', page: '4' } }, { id: rise, note: 'she laughed', metadata: { page: '9' } }]
  assert.deepEqual(made?.parts, parts)
  assert.deepEqual((await memory.expand(bread!, { lens: 'lookup', where: (e) => e.note !== 'she laughed' })).items[0]?.parts, parts.slice(0, 1), 'what is not to be shown is not told of here either')
  assert.deepEqual((await memory.recall({ taskKey: 'me', limit: 10 })).items.find((i) => i.id === bread)?.links, [{ to: school, kind: 'reminds-of' }])
  assert.equal((await memory.expand(rise)).items[0]?.metadata?.page, '9')
  // told when they are gone as well, and when what stands there gives way to another; and what all say is said of the whole
  const crust = await write('The crust wants steam.', { note: 'she laughed', source: 'a letter', at: new Date('2026-03-02') })
  const { replaced, entries: [loaf] } = await memory.acceptDream(dreamt('e', [{ what: 'entry', text: 'Bread, risen for an hour, with steam for the crust.', from: [bread!, crust] }]), replace)
  await memory.forget('me', [...replaced, flour, rise])
  const { items: [last] } = await memory.expand(loaf!, { lens: 'lookup' })
  assert.deepEqual([last?.source, last?.parts], [undefined, [...parts, { id: bread, metadata: { pinned: 'yes' } }, { id: crust, at: new Date('2026-03-02'), source: 'a letter', note: 'she laughed' }]])
  const same = [await write('Tea at four.', { source: 'a card', note: 'dry' }), await write('Cake as well.', { source: 'a card', note: 'dry' })]
  const { entries: [tea] } = await memory.acceptDream(dreamt('f', [{ what: 'entry', text: 'Tea and cake at four.', from: same }]), replace)
  const { items: [four] } = await memory.expand(tea!, { lens: 'lookup' })
  assert.deepEqual([four?.source, four?.note, four?.parts], ['a card', 'dry', undefined])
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

test('however many dreams were built on one, taking that back leaves the others what they came from, and no more', async (t) => {
  const memory = memoryOf(t), [first] = await write(memory, 'Day 0.'), dreams: number[] = [], made: number[] = [], days: number[] = []
  for (let day = 1, top = first; day <= 12; day++) {
    const next = (await write(memory, `Day ${day}.`))[0], { id, entries } = await memory.acceptDream(dreamt(`${day}`, [{ what: 'entry', text: `Up to day ${day}.`, from: [top, next] }]), replace)
    dreams.push(id), made.push(entries[0]!), days.push(next), top = entries[0]!
  }
  assert.deepEqual(await memory.undoDream(dreams[0]!, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
  assert.equal((await texts(memory)).length, 13)
  const from = async (n: number) => (await memory.expand(made[n]!)).items[0]?.from
  // the one that was made of what is no more came from what that was made of
  assert.deepEqual([await from(1), await from(2), await from(11)], [[first, days[0], days[1]], [made[1], days[2]].toSorted((a, b) => a! - b!), [made[10], days[11]].toSorted((a, b) => a! - b!)])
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

test('what is kept for the memory itself is not among the entries, for a program that does not know it', async (t) => {
  const path = fileIn(t), memory = memoryOf(t, { beside: { feeling: 3 } }, path), [a, b] = await write(memory, 'The lantern fell.', 'Otto glued it.')
  await memory.remember({ ...home, content: 'It got dark.', foundBy: ['when did the light go out'] })
  await memory.remember({ ...home, content: 'It was gloomy.', kind: 'feeling', foundBy: ['how was it in the dark'] })
  await memory.forget('me', (await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Otto glued what fell.', from: [a, b] }], [a, b]), replace)).replaced)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'when did the light go out', lens: 'lookup' })).items[0]?.headline, 'It got dark.')
  memory.close()
  const file = new DatabaseSync(path, { readOnly: true })
  const under = (engine: string) => file.prepare('SELECT DISTINCT standing FROM lyntai_memory_node WHERE engine = ? ORDER BY standing').all(engine).map((row) => row.standing)
  assert.deepEqual([under('memory'), under('memory/own')], [[null, 'beside'], ['beside-cue', 'cue', 'dreaming', 'gone']])
  file.close()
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
