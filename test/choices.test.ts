import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openMemory, type Ask, type Embedder, type MemoryItem, type MemoryOptions } from '../src/index.ts'

// What the package leaves to the application, and what it does when the application says nothing.

/** A memory whose clock moves a minute with every reading, so that no two writes are a burst. */
function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:') {
  let at = Date.UTC(2026, 5, 1)
  const memory = openMemory(path, { now: () => new Date((at += 60_000)), ...options })
  if (path === ':memory:') t.after(() => memory.close())
  return memory
}

function fileIn(t: TestContext): string {
  const parent = join(import.meta.dirname, '../.tmp')
  mkdirSync(parent, { recursive: true })
  const folder = mkdtempSync(join(parent, 'test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  return join(folder, 'memory.db')
}

const home = { taskKey: 'me', scope: 'home' }
const words = (items: MemoryItem[] | undefined) => items?.map((i) => i.content)
const ids = (items: MemoryItem[]) => items.map((i) => i.id)

const lantern = ['The lantern fell in the wind and broke.', 'Otto glued the lantern.', 'In the storm the lantern broke again, at the glue.']
const lesson = 'Glue does not hold the lantern in wind.'
/** A model that makes one entry of all it reads, and finds every check in order. */
const dreamer = (seen: string[][] = []): Ask => async ({ system, user }) => {
  const rows = user.split('\n').map((line) => JSON.parse(line) as { id: number; text: string })
  if (system.includes('"checks"')) return JSON.stringify({ checks: rows.map(({ id }) => ({ id, contradicts: false, misattributed: false, supported: true })) })
  seen.push(rows.map((r) => r.text))
  return JSON.stringify({ entries: [{ text: lesson, from: rows.map((_, i) => i + 1) }] })
}

test('a kind nobody described is like any other entry, and is found alone when asked for', async (t) => {
  const memory = memoryOf(t)
  const soup = await memory.remember({ ...home, kind: 'recipe', content: 'Onion soup: brown the onions slowly.', metadata: { serves: '4' } })
  await memory.remember({ ...home, content: 'The onions are in the shed.' })
  const { items, beside } = await memory.recall({ taskKey: 'me', query: 'onion soup', lens: 'lookup' })
  assert.deepEqual([items[0]?.id, items[0]?.kind, items.length, beside], [soup.id, 'recipe', 2, []])
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', kind: 'recipe' })).items), [soup.id])
  assert.notEqual((await memory.remember({ ...home, kind: 'wish', content: 'Onion soup: brown the onions slowly.' })).id, soup.id, 'the same words of another kind are another entry')
  await assert.rejects(memory.remember({ ...home, kind: 'dream', content: 'I flew.' }), /what a dream wrote/)
})

test('a kind can be moved beside the items and back, and a program that says nothing leaves it where it is', async (t) => {
  const path = fileIn(t)
  const facts = ['The ferry leaves at nine.', '九点的船票在抽屉里']
  const opened = async <T>(options: MemoryOptions, use: (memory: ReturnType<typeof memoryOf>) => Promise<T>) => {
    const memory = memoryOf(t, options, path)
    try { return await use(memory) } finally { memory.close() }
  }
  const told = (memory: ReturnType<typeof memoryOf>) => Promise.all(['ferry', '船票', 'crossing'].map(async (query) => {
    const { items, beside } = await memory.recall({ taskKey: 'me', query, detail: 'full', lens: 'lookup' })
    return [items.length, beside.length]
  }))
  await opened({}, async (memory) => {
    for (const content of facts) await memory.remember({ ...home, content })
    await memory.remember({ ...home, kind: 'mood', content: 'The ferry makes me sick. 看到船票就晕', foundBy: ['how was the crossing'] })
    assert.deepEqual(await told(memory), [[2, 0], [2, 0], [1, 0]])
  })
  for (const options of [{ beside: { mood: 1 } }, {}]) {
    await opened(options, async (memory) => assert.deepEqual(await told(memory), [[1, 1], [1, 1], [0, 1]], JSON.stringify(options)))
  }
  await opened({}, (memory) => memory.remember({ ...home, kind: 'mood', content: 'The ferry was calm.' }))
  await opened({ beside: { mood: 0 } }, async (memory) => {
    assert.deepEqual(await told(memory), [[1, 0], [1, 0], [0, 0]])
    assert.equal((await memory.recall({ taskKey: 'me', kind: 'mood' })).items.length, 2)
  })
  await opened({ beside: { mood: false } }, async (memory) => assert.deepEqual(await told(memory), [[3, 0], [2, 0], [1, 0]]))
  assert.throws(() => openMemory(':memory:', { beside: { mood: -1 } }), /mood/)
})

test('the application says how fast entries fade and what weighs more, by whatever it knows of them', async (t) => {
  const live = async (options: MemoryOptions) => {
    const memory = memoryOf(t, options)
    const promise = await memory.remember({ ...home, kind: 'promise', content: 'I bring the ladder back.' })
    const talk = await memory.remember({ ...home, content: 'The ladder is heavy.' })
    for (let i = 0; i < 400; i++) await memory.remember({ ...home, content: i % 80 ? `Small talk ${i}.` : `The ladder again, ${i}.` })
    const { items } = await memory.recall({ taskKey: 'me', query: 'ladder', lens: 'wander' })
    const place = items.findIndex((i) => i.id === promise.id)
    return { memory, promise: promise.id, talk: talk.id, place, left: items[place]!.retrievability }
  }
  const plain = await live({}), kept = await live({ fades: (e) => (e.kind === 'promise' ? 0 : 1) }), slow = await live({ fades: 0.5 })
  assert.ok(kept.place < plain.place, `${kept.place} before ${plain.place}`)
  assert.ok(plain.left < slow.left && slow.left < 1 && kept.left === 1)
  const heavy = await live({ weight: (e) => (e.kind === 'promise' ? 2 : 1) })
  assert.equal(heavy.place, 0)

  await kept.memory.prune('me', { below: 0.9 })
  assert.equal((await kept.memory.expand(kept.promise)).items.length, 1, 'what does not fade is not pruned for it')
  assert.equal((await kept.memory.expand(kept.talk)).items.length, 0)
  await assert.rejects(live({ weight: () => NaN }), /weight gave NaN/)
  assert.throws(() => openMemory(':memory:', { fades: -1 }), /fades/)
})

test('a recall can be narrowed by anything known of an entry, however far down the entry lies', async (t) => {
  const embedder: Embedder = { model: 'same', embed: async (texts) => texts.map((_, i) => [1, i / 1000]) }
  for (const options of [{}, { embedder }]) {
    const memory = memoryOf(t, options)
    const old = await memory.remember({ ...home, content: 'Tea with Mei.', by: 'Mei', at: new Date('2020-05-01') })
    for (let i = 0; i < 1100; i++) await memory.remember({ ...home, content: `Tea number ${i}.`, occurrence: `${i}` })
    for (const query of [undefined, 'tea']) {
      const { items } = await memory.recall({ taskKey: 'me', query, where: (e) => e.at?.getFullYear() === 2020 })
      assert.deepEqual(ids(items), [old.id], `${query}`)
    }
  }
})

test('what the application does not want to see is told nowhere, and bars no way', async (t) => {
  const memory = memoryOf(t, { beside: { secret: 3 } })
  const write = async (content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
  const code = await write('PRIVATE the code is 1234.', { kind: 'private', story: 'the lock' })
  const changed = await write('The code has been changed.', { supersedes: [code], story: 'the lock' })
  const hidden = await write('PRIVATE Lin is ill.', { kind: 'private', from: [changed], story: 'the lock' })
  const dinner = await write('We moved the dinner.', { from: [hidden, changed], story: 'the lock' })
  await write('I am worried.', { kind: 'secret', from: [changed] })
  const where = (e: { kind?: string }) => e.kind !== 'private' && e.kind !== 'secret', asked = { taskKey: 'me', where }
  const told: MemoryItem[] = []
  const { items: [found] } = await memory.recall({ ...asked, query: 'code', detail: 'full' })
  assert.deepEqual([found?.id, found?.earlier], [changed, undefined])
  for (const lens of [undefined, 'wander', 'lookup'] as const) {
    const { items, beside } = await memory.recall({ ...asked, query: 'code PRIVATE worried', lens })
    told.push(...items, ...beside)
    for await (const step of memory.walk({ ...asked, query: 'code', lens })) told.push(...step.newItems)
    const opened = await memory.expand(changed, { ...asked, lens, validity: 'history' })
    told.push(...opened.items, ...opened.beside)
  }
  told.push(...await memory.around(changed, { where }), ...(await memory.retrace({ ...asked, query: 'PRIVATE' })).flatMap((s) => s.items))
  assert.ok(told.length > 10 && told.every(where) && told.every((i) => (i.earlier ?? []).length === 0))
  assert.deepEqual(ids((await memory.retrace({ ...asked, query: 'the lock' }))[0]!.items), [changed, dinner], 'though one of its sources is not shown')
  assert.deepEqual((await memory.stories('me', { where: (e) => e.kind === 'secret' })), [])

  // a way through what is not shown, to what lies behind it
  const chain = [await write('First.'), await write('PRIVATE second.', { kind: 'private' }), await write('PRIVATE third.', { kind: 'private' }), await write('Fourth.')]
  await memory.link(chain[0]!, chain[1]!, { kind: 'then' }); await memory.link(chain[1]!, chain[2]!, { kind: 'then' }); await memory.link(chain[2]!, chain[3]!, { kind: 'then' })
  const { items } = await memory.expand(chain[0]!, { where, kinds: ['then'] })
  assert.deepEqual([ids(items), items[1]?.reach?.steps, items[1]?.reach?.from], [[chain[0], chain[3]], 3, undefined], 'and it is not named on the way')
  for (const looked of [(await memory.expand(chain[1]!, { where, kinds: ['then'] })).items, (await memory.expand(chain[1]!, { where, kinds: ['then'], detail: 'full' })).items]) assert.deepEqual(ids(looked), [chain[3]], 'nor told when it is opened')
  const { items: [moved] } = await memory.expand(dinner, { where })
  assert.deepEqual([moved?.from, moved?.changed, (await memory.around(dinner, { where })).find((e) => e.id === dinner)?.from, (await memory.expand(dinner)).items[0]?.from], [[changed], undefined, [changed], [changed, hidden]])
  const instead = await write('PRIVATE the dinner is off.', { kind: 'private', supersedes: [dinner] })
  assert.deepEqual([(await memory.expand(dinner, { where })).items[0]?.validity?.supersededBy, (await memory.expand(dinner)).items[0]?.validity?.supersededBy], [undefined, instead])

  // an application that chooses nothing has stopped, whatever else would lead on
  const stopped = memoryOf(t), near = (await stopped.remember({ ...home, content: 'PRIVATE zebra.', kind: 'private' })).id
  await stopped.remember({ ...home, content: 'Behind it.', from: [near] })
  await stopped.remember({ ...home, content: 'The zebra is shown.' })
  const steps: number[] = []
  for await (const step of stopped.walk({ ...asked, query: 'zebra', lens: 'wander' }, { choose: () => [] })) steps.push(step.newItems.length)
  assert.deepEqual(steps, [1])

  // a walk whose only match is not shown sets out from there all the same
  const alone = memoryOf(t), zebra = (await alone.remember({ ...home, content: 'PRIVATE zebra.', kind: 'private' })).id
  await alone.remember({ ...home, content: 'Behind it.', from: [zebra] })
  for (const lens of [undefined, 'wander'] as const) {
    const met: MemoryItem[] = []
    for await (const step of alone.walk({ ...asked, query: 'zebra', lens })) met.push(...step.newItems)
    assert.deepEqual([met.map((i) => i.headline), met[0]?.from, met[0]?.reach?.origin], [['Behind it.'], undefined, undefined], `${lens}`)
  }

  const only: MemoryItem[] = []
  for await (const step of memory.walk({ taskKey: 'me', kind: 'private' })) only.push(...step.newItems)
  assert.ok(only.length > 2 && only.every((i) => i.kind === 'private'), 'and a kind that was asked for holds for the whole of a walk')
  await assert.rejects(memory.recall({ taskKey: 'me', where: (async () => true) as never }), /promise/)
  for (const limit of [1.3, NaN]) await assert.rejects(memory.recall({ taskKey: 'me', limit }), /limit is/)
})

test('what belongs to one story is the application\'s to say, when it writes, later, and when it looks', async (t) => {
  const memory = memoryOf(t)
  const write = async (content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
  const source = await write('The letter from the school.')
  const first = await write('We looked at the school.', { story: 'moving', from: [source] })
  const other = await write('The boat was painted.', { story: 'boat' })
  const stray = await write('The keys came by post.')
  const habit = await write('I like to go and look for myself.', { kind: 'trait', from: [first, other] })
  const felt = await write('I was glad to be back.', { kind: 'mood', from: [first] })
  const moving = async (more = {}) => ids((await memory.retrace({ taskKey: 'me', query: 'moving', ...more }))[0]!.items)

  assert.deepEqual(await moving(), [source, first, felt], 'what came of this story alone is part of it, and what came of several is not')
  await memory.link(stray, first, { kind: 'same-story' })
  assert.deepEqual(await moving(), [source, first, stray, felt])
  assert.deepEqual(ids((await memory.retrace({ taskKey: 'me', id: stray }))[0]!.items), [source, first, stray, felt], 'from either end')
  assert.deepEqual(await moving({ where: (e: { story?: string }) => e.story === 'moving' }), [first])
  const behind = (await memory.retrace({ taskKey: 'me', id: habit, where: (e) => e.kind !== 'trait' })).flatMap((s) => ids(s.items))
  assert.ok(behind.includes(first) && behind.includes(other) && !behind.includes(habit), 'what is not shown still leads to what is')
})

test('some entries can be forgotten by their ids, and nothing else goes with them but what a dream wrote of them', async (t) => {
  const memory = memoryOf(t, { ask: undefined })
  const five = await memory.remember({ ...home, content: 'The gate closes at five.' })
  const six = await memory.remember({ ...home, content: 'The gate closes at six.', supersedes: [five.id], foundBy: ['how long is the park open'] })
  const key = await memory.remember({ ...home, content: 'Otto has the key.' })
  await memory.acceptDream(await memory.dream({ taskKey: 'me', ask: dreamer() }))
  assert.equal(await memory.forget('other', [six.id]), 0)
  assert.equal(await memory.forget('me', []), 0)
  assert.equal(await memory.forget('me', [six.id]), 2)
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', validity: 'history', lens: 'lookup' })).items).toSorted(), [five.id, key.id])
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'park open', lens: 'lookup' })).items, [])
})

test('a dream reads what the application lets it, and is checked by whom it says, or by nobody', async (t) => {
  const memory = memoryOf(t, { beside: { mood: 3 } })
  for (const content of lantern) await memory.remember({ ...home, content, by: content.startsWith('Otto') ? 'Mei' : 'Otto' })
  await memory.remember({ ...home, kind: 'mood', content: 'The storm frightened me.', by: 'Otto' })
  const seen: string[][] = []
  await memory.dream({ taskKey: 'me', ask: dreamer(seen) })
  await memory.dream({ taskKey: 'me', ask: dreamer(seen), where: (e) => e.by === 'Otto' })
  assert.deepEqual(seen, [lantern, [lantern[0], lantern[2], 'The storm frightened me.']], 'all that stands among the items when nothing is said')

  const strict: Ask = async () => '{"checks":[{"id":1,"contradicts":true,"misattributed":false,"supported":false}]}'
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: dreamer(), checkedBy: strict })).found, [])
  let calls = 0
  const { found } = await memory.dream({ taskKey: 'me', check: false, ask: (prompt) => { calls++; return dreamer()(prompt) } })
  assert.deepEqual([found.length, calls], [1, 1])
})

test('what a dream made can take the place of what it was made from, which can then be brought back or deleted', async (t) => {
  const embedder: Embedder = { model: 'one', embed: async (texts) => texts.map((s) => [1, s.length / 100]) }
  const memory = memoryOf(t, { embedder })
  const write = async (content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
  const [fell, glued, again] = [await write(lantern[0]!), await write(lantern[1]!), await write(lantern[2]!)]
  const rule = await write('Never leave the lantern lit.', { grade: 'authoritative' }), mend = await write('Mend the lantern.', { followUp: true })
  const about = async () => ids((await memory.recall({ taskKey: 'me', query: 'lantern', lens: 'lookup' })).items).toSorted((a, b) => a - b)

  const seen: string[][] = []
  const dream = await memory.dream({ taskKey: 'me', ask: dreamer(seen) })
  const first = await memory.acceptDream(dream, { originals: 'replace' })
  assert.deepEqual(await about(), [rule, mend, first.entries[0]], 'but never of what is authoritative or still to be followed up')
  const [made] = (await memory.expand(first.entries[0]!, { lens: 'lookup' })).items
  assert.deepEqual([made?.content, made?.kind, made?.dream?.what, made?.from, made?.changed], [lesson, undefined, 'entry', [fell, glued, again, rule, mend], undefined])
  assert.deepEqual([(await memory.expand(fell)).items[0]?.validity?.supersededBy, (await memory.count('me')).entries], [made?.id, 6])
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: dreamer(seen) })).read, [], 'its own words are nothing new to it')
  assert.ok((await memory.dream({ taskKey: 'me', ask: dreamer(seen), direction: 'other' })).read.includes(made!.id))

  assert.deepEqual(await memory.undoDream(first.id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
  assert.deepEqual(await about(), [fell, glued, again, rule, mend])

  const { entries } = await memory.acceptDream({ ...dream, id: 'again' }, { originals: 'replace' })
  assert.equal(await memory.forget('me', [fell, glued, again]), 3)
  assert.deepEqual(await about(), [rule, mend, ...entries], 'what took their place stays')
  await assert.rejects(memory.acceptDream({ ...dream, id: 'more' }, { originals: 'burn' as 'keep' }), RangeError)
})

test('what dreams make can stand beside the items, or weigh less, where the application wants it', async (t) => {
  const memory = memoryOf(t, { beside: { dream: 3 } })
  for (const content of lantern) await memory.remember({ ...home, content })
  await memory.acceptDream(await memory.dream({ taskKey: 'me', ask: dreamer() }))
  const { items, beside } = await memory.recall({ taskKey: 'me', query: 'lantern', detail: 'full', lens: 'lookup' })
  assert.deepEqual([words(items)?.toSorted(), words(beside)], [lantern.toSorted(), [lesson]])
  const light = memoryOf(t, { weight: (e) => (e.dream ? 0.5 : 1) })
  for (const content of lantern) await light.remember({ ...home, content })
  await light.acceptDream(await light.dream({ taskKey: 'me', ask: dreamer() }))
  assert.equal((await light.recall({ taskKey: 'me', query: 'lantern', detail: 'full', lens: 'lookup' })).items.at(-1)?.content, lesson)
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: dreamer(), direction: 'other' })).read.length, 3, 'and no dream reads another')
})

test('a kind that was put aside comes back by no subject it has', async (t) => {
  const name = 'file:put-aside?mode=memory&cache=shared', before = openMemory(name, { ask: async ({ user }) => (user.includes('market') ? '{"subjects":["spring","market"]}' : '{"subjects":["spring"]}') }), { id } = await before.remember({ taskKey: 'me', scope: 'home', content: 'I miss the flower market.', kind: 'feeling' })
  const asked: string[] = [], memory = openMemory(name, { beside: { feeling: 0 }, ask: async ({ user }) => { asked.push(user); return '{"subjects":["spring"]}' } })
  t.after(() => { memory.close(); before.close() })
  for (const lens of ['lookup', 'wander', undefined] as const) { const { items, beside } = await memory.recall({ taskKey: 'me', query: 'spring', lens }); assert.deepEqual([items, beside], [[], []]) }
  const clocks = await memory.remember({ taskKey: 'me', scope: 'home', content: 'The clocks go forward.' })
  assert.equal(/spring|market/.test(asked[0]!), false, 'nor is a model told of it')
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'spring' })).items.map((i) => i.id), [clocks.id])
  assert.deepEqual((await memory.recall({ taskKey: 'me', kind: 'feeling', query: 'flower' })).items.map((i) => i.id), [id])
})
