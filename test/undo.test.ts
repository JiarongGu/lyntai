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
