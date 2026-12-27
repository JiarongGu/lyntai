// An entry that is said otherwise, or not said by anybody any more, after others have made something of it.

import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync, StatementSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { openMemory, type Amendment, type Ask, type Dream, type DreamFinding, type Memory, type MemoryEntry, type MemoryOptions, type MemoryWrite } from '../src/index.ts'

function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:') {
  const memory = openMemory(path, options)
  if (path === ':memory:') t.after(() => memory.close())
  return memory
}

function fileIn(t: TestContext): string {
  mkdirSync('.tmp', { recursive: true })
  const folder = mkdtempSync(join('.tmp', 'test-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  return join(folder, 'memory.db')
}

const home = { taskKey: 'me', scope: 'home' }
const nothing: Ask = async () => '{"entries":[]}'
const replace = { originals: 'replace' } as const
const say = async (memory: Memory, content: string, more: Partial<MemoryWrite> = {}) => (await memory.remember({ ...home, content, ...more })).id
const dreamt = (id: string, found: DreamFinding[], read: number[] = []): Dream => ({ id, taskKey: 'me', direction: 'default', found, read, unread: 0 })
const told = async (memory: Memory, id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]!
const now = async (memory: Memory, more = {}) => (await memory.recall({ taskKey: 'me', lens: 'lookup', limit: 100, detail: 'full', ...more })).items.map((i) => i.id).toSorted((a, b) => a - b)
/** Has a dream make this of the entries in these words. */
const dreams = (memory: Memory, text: string, of: string[], more = {}) => memory.dream({
  taskKey: 'me', check: false, ...more,
  ask: async ({ user }) => { const all = user.split('\n').map((line) => JSON.parse(line).text); return JSON.stringify({ entries: [{ text, from: of.map((words) => all.indexOf(words) + 1) }] }) },
})

test('whatever a dream made of an entry counts no more once that is said otherwise, and all of it is read again', async (t) => {
  for (const [paris, berlin, moved] of [['I live in Paris.', 'I live in Berlin.', 'May moved to Berlin.'], ['我住在巴黎。', '我住在柏林。', '小梅搬去了柏林。']] as const) {
    for (const finding of [{ what: 'correction', text: moved }, { what: 'link', text: moved }, { what: 'entry', text: moved }] as const) {
      for (const [how, stands] of [[{ by: 'June' }, false], [{ at: new Date('2026-02-11') }, false], [{ story: 'work' }, false], [{ note: 'over the phone' }, false], [{ source: 'a letter', metadata: { pinned: 'yes' }, foundBy: ['where?'], headline: 'Berlin' }, true]] as [Partial<Amendment>, boolean][]) {
        for (const again of [false, true]) {
          const memory = memoryOf(t), first = await say(memory, paris, { by: 'May', at: new Date('2026-01-10'), occurrence: '1' }), message = { by: 'May', at: new Date('2026-02-10'), story: 'home', note: 'in the kitchen', occurrence: '2' }, second = await say(memory, berlin, message)
          const { id, entries: [note] } = await memory.acceptDream(dreamt('d', [{ ...finding, from: [first, second] }], [first, second])), what = `${finding.what} ${JSON.stringify(how)} ${again}`
          const linked = async () => (await memory.expand(first, { lens: 'wander', kinds: ['dreamt'] })).items.length > 1, before = await now(memory)
          assert.deepEqual([before.includes(first), await linked()], [finding.what !== 'correction', finding.what === 'link'], what)
          if (again) await say(memory, berlin, { ...message, ...how })
          else await memory.amend(second, { taskKey: 'me', ...how })
          assert.deepEqual([await now(memory), await linked()], stands ? [before, finding.what === 'link'] : [[first, second], false], what)
          assert.deepEqual([(await memory.dream({ taskKey: 'me', ask: nothing })).read, (await told(memory, note!)).changed], stands ? [[], undefined] : [[first, second], [second]], what)
          // that it is said once more as it had been brings nothing back which others may have gone by
          if (!stands) await memory.amend(second, { taskKey: 'me', ...message, occurrence: undefined } as Amendment)
          assert.equal((await now(memory)).includes(note!), stands && finding.what === 'entry')
          assert.deepEqual([await memory.undoDream(id, { taskKey: 'me' }), await now(memory)], [{ whole: true, missing: [], kept: [] }, [first, second]], what)
        }
      }
    }
  }
})

test('where more is said of an entry than a dream was told, what it made stands', async (t) => {
  const memory = memoryOf(t), [a, b] = [await say(memory, 'Beans: sow late.'), await say(memory, 'Beans: water them.')], { entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Beans: sow late, water.', from: [a, b] }]), replace)
  for (const more of [{ by: 'Mei' }, { story: 'garden' }, { note: 'she laughed' }]) await memory.amend(a, { taskKey: 'me', ...more })
  assert.deepEqual([await now(memory), (await told(memory, whole!)).parts], [[whole], [{ id: a, by: 'Mei', story: 'garden', note: 'she laughed' }]])
})

test('a dream is told the day of an entry, and so what it made stands where only the hour is said later, or otherwise', async (t) => {
  const written = new Date('2026-01-15T12:00')
  for (const at of [undefined, new Date('2026-01-15T11:00')]) for (const finding of ['entry', 'link', 'correction'] as const) {
    for (const [then, stands] of [[new Date('2026-01-15T09:00'), true], [new Date('2026-01-14T09:00'), false]] as const) {
      const memory = memoryOf(t, { now: () => written }), [a, b] = [await say(memory, 'Rain on Tuesday. 下雨', { at }), await say(memory, 'Snow on Thursday. 下雪', { at })]
      await memory.acceptDream(dreamt('d', [{ what: finding, text: 'Rain, then snow. 雨雪', from: [a, b] }], [a, b]), replace)
      const before = await now(memory)
      await memory.amend(a, { taskKey: 'me', at: then })
      assert.deepEqual([await now(memory), (await memory.dream({ taskKey: 'me', ask: nothing })).read.length], stands ? [before, 0] : [[a, b], 2], `${finding} ${at} ${then}`)
    }
  }
})

test('an entry that stands in the place of others says what they say now, whenever they are deleted', async (t) => {
  const mornings = new Date('2025-03-04'), before = new Date('2024-05-19')
  for (const [first, change, expected] of [
    [{}, { by: 'June' }, { parts: [{ id: 1, by: 'June' }] }],
    [{ by: 'May' }, { by: 'June' }, { parts: [{ id: 1, by: 'June' }, { id: 2, by: 'May' }] }],
    [{ story: 'garden' }, { story: 'library' }, { parts: [{ id: 1, story: 'library' }, { id: 2, story: 'garden' }] }],
    [{ at: mornings }, { at: before }, { at: mornings, days: ['2024-05-19', '2025-03-04'], parts: [{ id: 1, at: before }] }],
    [{ note: 'blue', source: 'a card' }, { note: 'red', source: 'a letter' }, { parts: [{ id: 1, note: 'red', source: 'a letter' }, { id: 2, note: 'blue', source: 'a card' }] }],
    [{}, { at: before }, { parts: [{ id: 1, at: before }] }],
    [{}, { metadata: {}, foundBy: [] }, {}],
    [{}, { metadata: { colour: 'blue' }, foundBy: ['另一种说法'] }, { metadata: { colour: 'blue' }, parts: [{ id: 1, metadata: { colour: 'blue' } }], found: true }],
  ] as [Partial<MemoryWrite>, Partial<Amendment>, Record<string, unknown>][]) {
    for (const layers of [1, 2]) for (const isLate of [false, true]) {
      const memory = memoryOf(t), a = await say(memory, 'I read on Mondays.', { ...first, metadata: 'metadata' in change ? { mark: 'amber' } : undefined, foundBy: 'metadata' in change ? ['old phrase'] : undefined }), b = await say(memory, '我在窗边看书。', first)
      const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'I read by the window on Mondays. 窗边', from: [a, b] }]), replace), all = [one.entries[0]!], replaced = [one.replaced]
      if (layers === 2) {
        const c = await say(memory, 'And in the evening.', first), two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'By the window on Mondays, and in the evening. 窗边', from: [all[0]!, c] }]), replace)
        all.push(two.entries[0]!), replaced.push(two.replaced)
      }
      const amend = () => memory.amend(a, { taskKey: 'me', ...change }), top = all.at(-1)!, what = `${JSON.stringify(change)} ${layers} ${isLate}`
      // the first layer may be gone before, and then what stood there says nothing itself
      if (isLate && layers === 2) await memory.forget('me', [...replaced[1]!])
      await amend()
      for (const ids of replaced) await memory.forget('me', ids)
      const { by, story, at, note, source, metadata, days, parts } = await told(memory, top), found = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.some((i) => i.id === top)
      const { found: isFound = false, days: on = days, ...is } = expected
      assert.deepEqual([await now(memory), { by, story, at, note, source, metadata }], [[top], { by: undefined, story: undefined, at: undefined, note: undefined, source: undefined, metadata: undefined, ...is, parts: undefined }].map((x, i) => (i === 0 ? x : Object.fromEntries(Object.entries(x).filter(([key]) => key !== 'parts')))), what)
      assert.deepEqual(parts?.find((p) => p.id === a), (is.parts as { id: number }[] | undefined)?.find((p) => p.id === 1) && { ...(is.parts as { id: number }[])[0], id: a }, what)
      assert.deepEqual([days, await found('old phrase'), await found('另一种说法')], [on, false, isFound], what)
    }
  }
})

test('what was said of an entry while it was told by itself again is told by what stands there once it is deleted', async (t) => {
  for (const [first, second, whole] of [['The gate is green.', 'The gate squeaks.', 'The green gate squeaks.'], ['大门是绿的。', '大门会响。', '绿的大门会响。']] as const) {
    const memory = memoryOf(t), a = await say(memory, first), b = await say(memory, second), { replaced, entries: [gate] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: whole, from: [a, b] }]), replace)
    assert.equal(await say(memory, first, { source: 'chat/9' }), a, 'said again it is itself again')
    await memory.amend(a, { taskKey: 'me', note: 'he painted it', foundBy: ['colour of the gate'] })
    assert.deepEqual(await now(memory), [a, gate], 'and the other is told as before')
    await memory.forget('me', replaced)
    assert.deepEqual([await now(memory), (await told(memory, gate!)).parts], [[gate], [{ id: a, source: 'chat/9', note: 'he painted it' }]])
    assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'colour', lens: 'lookup' })).items.map((i) => i.id), [gate])
  }
})

test('of what stood between and was taken back no part is left, and what that had stood for is told as it is now', async (t) => {
  const memory = memoryOf(t), a = await say(memory, 'The gate is green. 绿门', { note: 'in May' }), b = await say(memory, 'It squeaks. 会响', { by: 'Otto' }), c = await say(memory, 'It is of iron. 铁的', { source: 'a letter' })
  const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'The green gate squeaks. 绿门会响', from: [a, b] }]), replace), two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'The green iron gate squeaks. 绿铁门会响', from: [one.entries[0]!, c] }]), replace), parts = async () => (await told(memory, two.entries[0]!)).parts
  assert.deepEqual([one.replaced, two.replaced], [[a], [one.entries[0], c]])
  await memory.forget('me', two.replaced)
  assert.deepEqual(await parts(), [{ id: a, note: 'in May' }, { id: one.entries[0], note: 'in May' }, { id: c, source: 'a letter' }])
  await memory.undoDream(one.id, { taskKey: 'me' })
  await memory.amend(a, { taskKey: 'me', note: 'in June' })
  assert.deepEqual([(await told(memory, a)).note, await parts()], ['in June', [{ id: a, note: 'in June' }, { id: c, source: 'a letter' }]])
})

test('what a dream had read and made nothing of is read again as well, once it is said otherwise', async (t) => {
  const memory = memoryOf(t), [a, b] = [await say(memory, 'I live in Paris.', { by: 'May' }), await say(memory, '下雨了。')]
  await memory.acceptDream(dreamt('d', [], [a, b]))
  await memory.amend(b, { taskKey: 'me', by: 'Otto' })
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing })).read, [], 'that somebody said it is more, and not otherwise')
  await memory.amend(a, { taskKey: 'me', by: 'June' })
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing })).read, [a])
})

test('what alone tells the deleted names which of all it was made of is said otherwise, through whatever stood between', async (t) => {
  for (const isEarly of [false, true]) {
    const memory = memoryOf(t), a = await say(memory, 'I live in Paris. 巴黎', { by: 'May' }), b = await say(memory, 'The flat is small. 小'), c = await say(memory, 'It has a stove. 炉子')
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'A small flat in Paris. 巴黎的小公寓', from: [b, a] }]), replace)
    const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'A small flat in Paris, with a stove. 有炉子', from: [one.entries[0]!, c] }]), replace), whole = two.entries[0]!
    assert.deepEqual([one.replaced, two.replaced], [[b], [one.entries[0], c]])
    await memory.forget('me', one.replaced)
    if (!isEarly) await memory.forget('me', two.replaced)
    await memory.amend(a, { taskKey: 'me', by: 'Lin' })
    if (isEarly) await memory.forget('me', two.replaced)
    const item = await told(memory, whole)
    assert.deepEqual([item.dream?.kept, item.changed], [true, [a]], String(isEarly))
  }
})

test('what somebody said of an entry that stands in the place of others stays, whatever is said of these', async (t) => {
  const memory = memoryOf(t), a = await say(memory, 'The gate is green.', { metadata: { colour: 'green' } }), b = await say(memory, 'The gate squeaks.')
  const { replaced, entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'The green gate squeaks.', from: [a, b] }]), replace)
  await memory.amend(whole!, { taskKey: 'me', note: 'oil it', metadata: { colour: 'dark green', due: 'May' }, foundBy: ['noise in the garden'] })
  await memory.amend(a, { taskKey: 'me', metadata: { colour: 'blue', size: 'large' }, foundBy: ['way in'] })
  await memory.forget('me', replaced)
  const { note, metadata } = await told(memory, whole!)
  assert.deepEqual([note, metadata], ['oil it', { colour: 'dark green', due: 'May', size: 'large' }])
  for (const query of ['noise in the garden', 'way in']) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.id), [whole], query)
})

test('nor is it lost, or back again, where one of these comes to say the very same, or something else', async (t) => {
  type Told = Partial<Record<'note' | 'source' | 'by' | 'mark', string>> & { found: boolean[] }
  const both = { note: 'n', source: 's', by: 'Mei', metadata: { mark: 'blue' }, foundBy: ['sunflower', '向日葵'] }, none = { metadata: {}, foundBy: [] }
  for (const [said, later, expected] of [
    // what stood there already, and is confirmed; what a part says as well for a time; what a part says otherwise
    [{ metadata: { mark: 'green' }, foundBy: ['pinetrees', '松树'] }, [none], { mark: 'green', found: [true, false] }],
    [both, [both, { ...none, note: 'another', source: 'another', by: 'Otto' }], { note: 'n', source: 's', by: 'Mei', mark: 'blue', found: [false, true] }],
    // what is taken away stays so while a part has it, whatever else that comes to say
    [none, [{ source: 'chat' }], { found: [false, false] }], [none, [{ metadata: { mark: 'red' }, foundBy: ['pinetrees', '松树', 'sunflower', '向日葵'] }], { found: [false, true] }],
    // and is said again by whoever says it anew
    [none, [none, { metadata: { mark: 'green' }, foundBy: ['pinetrees', '松树'] }], { mark: 'green', found: [true, false] }],
  ] as [Partial<Amendment>, Partial<Amendment>[], Told][]) {
    for (const layers of [1, 2]) {
      const memory = memoryOf(t), a = await say(memory, 'She travels. 旅行', { metadata: { mark: 'green' }, foundBy: ['pinetrees', '松树'] }), b = await say(memory, 'She plays tennis. 网球')
      const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: 'She travels and plays. 旅行', from: [a, b] }]), replace), replaced = [one.replaced], c = await say(memory, 'She sings. 唱歌', { by: said.by }), what = `${JSON.stringify([said, later])} ${layers}`
      await memory.amend(one.entries[0]!, { taskKey: 'me', ...said })
      let top = one.entries[0]!
      if (layers === 2) {
        // what the one between says of itself is a part of what stands there after it
        const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: 'She travels, plays and sings. 旅行', from: [top, c] }]), replace)
        replaced.push(two.replaced), top = two.entries[0]!
        assert.deepEqual(two.replaced, [one.entries[0], c])
        await memory.forget('me', two.replaced)
      }
      for (const change of later) await memory.amend(a, { taskKey: 'me', ...change })
      for (const ids of replaced) await memory.forget('me', ids)
      const item = await told(memory, top), its = item.parts?.find((p) => p.id === one.entries[0]) ?? item, finds = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.some((i) => i.id === top)
      const is: Told = { note: its.note, source: its.source, by: its.by, mark: item.metadata?.mark, found: [await finds('pinetrees') && await finds('松树'), await finds('sunflower') && await finds('向日葵')] }
      assert.deepEqual(is, { note: undefined, source: undefined, by: undefined, mark: undefined, ...expected }, what)
    }
  }
})

test('a merged entry has the days of all it was made of, also of one that it does not stand for, whatever is said of the others', async (t) => {
  const memory = memoryOf(t), [a, b] = [await say(memory, 'The gate is green.', { at: new Date('2026-01-05T12:00') }), await say(memory, 'The gate squeaks.', { at: new Date('2026-01-07T12:00'), by: 'Otto' })]
  const { replaced, entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'The green gate squeaks.', from: [a, b] }]), replace), days = async () => (await told(memory, whole!)).days
  assert.deepEqual([replaced, await days()], [[a], ['2026-01-05', '2026-01-07']])
  await memory.amend(a, { taskKey: 'me', source: 'a letter', at: new Date('2026-01-05T15:00') })
  assert.deepEqual([await days(), (await told(memory, whole!)).source], [['2026-01-05', '2026-01-07'], 'a letter'])
  await memory.amend(whole!, { taskKey: 'me', at: new Date('2026-01-09T12:00') })
  await memory.amend(a, { taskKey: 'me', source: 'a card' })
  assert.deepEqual([await days(), (await told(memory, whole!)).source], [['2026-01-07', '2026-01-09'], 'a card'], 'and those that are said of it itself')
})

test('a conversation goes on after what was merged and deleted, by the key each message has now', async (t) => {
  const memory = memoryOf(t, { threadKey: 'chat' }), one = await say(memory, 'One.', { metadata: { chat: 'a' } }), two = await say(memory, 'Two.', { metadata: { chat: 'b' } })
  const { replaced, entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'One, two.', from: [one, two] }]), replace)
  await memory.amend(two, { taskKey: 'me', metadata: { chat: 'c' } })
  await memory.forget('me', replaced)
  const follows = async (chat: string) => { const id = await say(memory, `Next in ${chat}.`, { metadata: { chat } }); return (await memory.expand(id, { lens: 'wander', kinds: ['follows-in-thread'] })).items.slice(1).map((i) => i.id) }
  assert.deepEqual([await follows('b'), await follows('c'), await follows('a')], [[], [whole], [whole]])
})

test('what is not to be shown stays so when it is deleted for what was merged of it', async (t) => {
  const memory = memoryOf(t), secret = await say(memory, 'Meet in Paris.', { source: 'private', note: 'her code is 98765', metadata: { pin: 'own' } }), other = await say(memory, 'Meet on Friday. 周五见。', { source: 'public', metadata: { room: '4' } })
  const { replaced, entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Meet in Paris on Friday. 周五见。', from: [secret, other] }]), replace)
  const all = [{ id: secret, source: 'private', note: 'her code is 98765', metadata: { pin: 'own' } }, { id: other, source: 'public', metadata: { room: '4' } }]
  for (const isDeleted of [false, true]) {
    if (isDeleted) await memory.forget('me', replaced)
    let seen: unknown
    const shown = async (where?: (e: { id: number; source?: string; content: string; metadata?: Record<string, string> }) => boolean) => {
      const { items } = await memory.recall({ taskKey: 'me', query: '周五 Paris', lens: 'lookup', where, ranking: ({ found }) => { seen = found.map(({ parts, metadata }) => ({ parts, metadata })); return [] } })
      assert.deepEqual(items.map(({ parts, metadata }) => ({ parts, metadata })), seen, 'and whoever decides sees no more')
      return seen
    }
    assert.deepEqual(await shown(), [{ parts: all, metadata: { pin: 'own', room: '4' } }])
    for (const where of [(e) => e.source !== 'private', (e) => e.id !== secret, (e) => e.metadata?.pin === undefined || e.id === whole] as Parameters<typeof shown>[0][]) assert.deepEqual(await shown(where), [{ parts: all.slice(1), metadata: { room: '4' } }], String(where))
    // whether the words of one were to be shown cannot be told once they are gone
    assert.deepEqual(await shown((e) => !e.content.includes('code')), [isDeleted ? { parts: undefined, metadata: undefined } : { parts: all, metadata: { pin: 'own', room: '4' } }])
  }
})

test('what is hidden by when it was written, or by whether it holds, stays so when it is deleted, and no dream is told of it either', async (t) => {
  let time = new Date('2026-01-01T03:00:00Z')
  const path = fileIn(t), memory = openMemory(path, { now: () => time }), secret = await say(memory, 'She travels. 旅行', { note: 'the password', source: 'private', story: 'the trip', metadata: { token: 'hide' }, at: new Date('2025-11-11T12:00') })
  time = new Date('2026-03-01T03:00:00Z')
  const other = await say(memory, 'She plays tennis. 网球', { note: 'shared', story: 'the trip', at: new Date('2025-10-10T12:00') })
  const { replaced, entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'She travels and plays. 旅行', from: [secret, other] }]), replace)
  await say(memory, 'Another matter. 别的事')
  const hides: [(e: MemoryEntry) => boolean, number[]][] = [[(e) => e.written >= new Date('2026-02-01'), [other]], [(e) => !e.validity?.supersededBy, []], [(e) => e.validity?.end === undefined, []], [(e) => e.source !== 'private', [other]]]
  for (const isDeleted of [false, true]) {
    if (isDeleted) assert.equal(await memory.forget('me', replaced), 2)
    for (const [i, [where, left]] of hides.entries()) {
      let ranked = '', line: Record<string, unknown> = {}
      const { items: [item] } = await memory.recall({ taskKey: 'me', query: '旅行 travels', lens: 'lookup', where, ranking: ({ found }) => { ranked = JSON.stringify(found); return [] } }), what = `${where} ${isDeleted}`
      assert.deepEqual([item!.id, item!.parts?.map((p) => p.id) ?? [], item!.metadata, item!.story], [whole, left, undefined, left.length > 0 ? 'the trip' : undefined], what)
      const dream = await memory.dream({ taskKey: 'me', direction: `d${i}`, where, ask: async ({ system, user }) => { if (system.includes('"checks"')) { ranked += user; return '{"checks":[]}' } ranked += user; const all = user.split('\n').map((l) => JSON.parse(l)); line = all.find((l) => l.text.includes('She travels and')); return JSON.stringify({ entries: [{ text: 'Of both.', from: all.map((l) => l.source) }] }) } })
      assert.deepEqual([line.note, line.story], [undefined, left.length > 0 ? 'the trip' : undefined], what)
      assert.doesNotMatch(ranked + JSON.stringify(item), /password|hide|private|2025-11-11T/, what)
      // and what it was not told is nothing that would have to be as it was
      assert.deepEqual((await memory.acceptDream({ ...dream, direction: 'none', found: [] })).entries, [])
      assert.deepEqual((await memory.dream({ taskKey: 'me', direction: 'none', where, ask: nothing })).read.includes(whole!), false, what)
      await memory.undoDream((await memory.acceptDream(dreamt(`undo${i}${isDeleted}`, []))).id, { taskKey: 'me' })
    }
  }
  // where another program has deleted the very places nothing is known of when that was
  memory.close()
  const file = new DatabaseSync(path)
  file.exec(`DELETE FROM lyntai_memory_node WHERE id IN (${secret}, ${other})`)
  file.close()
  const after = openMemory(path)
  for (const [where, left] of hides) assert.deepEqual((await after.expand(whole!, { lens: 'lookup', where: (e) => e.id === whole || where(e) })).items[0]?.parts?.map((p) => p.id), String(where).includes('source') ? left : undefined, String(where))
  after.close()
})

test('what a dream was not told of an entry may be said otherwise before it is accepted', async (t) => {
  for (const how of ['hidden', 'shown', 'said of it itself'] as const) {
    const memory = memoryOf(t), secret = await say(memory, 'She travels.', { note: 'the password', by: 'Mei' }), other = await say(memory, 'She plays tennis.', { by: 'Mei', story: 'home' })
    await say(memory, 'It rains.')
    const { entries: [whole], replaced } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'She travels and plays.', from: [secret, other] }]), replace)
    if (how === 'said of it itself') await memory.amend(whole!, { taskKey: 'me', note: 'the password' })
    const dream = await dreams(memory, 'Rain, and tennis.', ['She travels and plays.', 'It rains.'], { direction: 'other', ...(how === 'shown' ? {} : { where: (e: MemoryEntry) => e.id !== secret }) })
    assert.deepEqual([replaced, (await told(memory, whole!)).note], [[secret], 'the password'])
    await memory.amend(whole!, { taskKey: 'me', note: 'fine' })
    assert.equal((await memory.acceptDream(dream)).entries.length, how === 'hidden' ? 1 : 0, how)
  }
})

test('what somebody has said of a merged entry itself is no secret of one that is hidden, though that says the same', async (t) => {
  const memory = memoryOf(t), secret = await say(memory, 'She travels.', { note: 'soon', metadata: { mark: 'green', pin: 'own' } }), other = await say(memory, 'She plays tennis.'), { entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'She travels and plays.', from: [secret, other] }]), replace), where = (e: { id: number }) => e.id !== secret
  const seen = async () => { const { note, metadata } = (await memory.expand(whole!, { lens: 'lookup', where })).items[0]!; return { note, metadata } }
  assert.deepEqual(await seen(), { note: undefined, metadata: undefined })
  await memory.amend(whole!, { taskKey: 'me', note: 'soon', metadata: { mark: 'green' } })
  assert.deepEqual(await seen(), { note: 'soon', metadata: { mark: 'green' } })
})

test('of one that is not to be shown not even its number is told, though another says the same', async (t) => {
  const memory = memoryOf(t), ids = [await say(memory, 'Flour.', { source: 'a card' }), await say(memory, 'Water. 水', { source: 'a card' }), await say(memory, 'Salt.', { source: 'a letter' })]
  const { entries: [bread], replaced } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Flour, water, salt. 水', from: ids }]), replace)
  for (const isDeleted of [false, true]) {
    if (isDeleted) await memory.forget('me', replaced)
    assert.deepEqual((await memory.expand(bread!, { lens: 'lookup', where: (e) => e.id !== ids[0] })).items[0]?.parts, [{ id: ids[1], source: 'a card' }, { id: ids[2], source: 'a letter' }])
  }
})

test('nor is it told by what stood for it in its turn, before that is deleted or after', async (t) => {
  for (const [a, b, c, first, second] of [['Meet in Paris.', 'Meet on Friday.', 'Bring the tent.', 'In Paris on Friday.', 'In Paris on Friday, with the tent.'], ['巴黎见。', '周五见。', '带上帐篷。', '周五巴黎见。', '周五巴黎见，带上帐篷。']] as const) {
    const memory = memoryOf(t), secret = await say(memory, a, { by: 'Mei', source: 'private', note: 'her code is 98765', metadata: { pin: 'own' } }), other = await say(memory, b, { by: 'Mei', story: 'the trip' }), tent = await say(memory, c, { by: 'Mei', metadata: { size: '2' } })
    // of the first two it can stand for one alone, and says what that said
    const one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: first, from: [secret, other] }]), replace), two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: second, from: [one.entries[0]!, tent] }]), replace), whole = two.entries[0]!
    assert.deepEqual([one.replaced, two.replaced], [[secret], [one.entries[0], tent]])
    const seen = async (where?: (e: { id: number }) => boolean) => { const { by, source, note, metadata, parts } = (await memory.expand(whole, { lens: 'lookup', where })).items[0]!; return { by, source, note, metadata, parts } }
    for (const ids of [undefined, one.replaced, two.replaced]) {
      if (ids) await memory.forget('me', ids)
      const all = await seen(), hidden = await seen((e) => e.id !== secret), tentless = await seen((e) => e.id !== tent)
      assert.deepEqual([all.by, all.metadata, all.parts?.map((p) => p.note)], ['Mei', { pin: 'own', size: '2' }, ['her code is 98765', 'her code is 98765', undefined]], first)
      assert.deepEqual(hidden, { by: 'Mei', source: undefined, note: undefined, metadata: { size: '2' }, parts: [{ id: tent, metadata: { size: '2' } }] })
      assert.deepEqual([tentless.by, tentless.metadata, tentless.parts?.length], ['Mei', { pin: 'own' }, 2])
    }
  }
})

test('a name is gone with the last who says it, in whatever order they are forgotten', async (t) => {
  for (const [name, secret, a, b, whole, later, near] of [
    ['Quartzotter', 'Quartzotter moved in.', 'She likes apples.', 'Fresh apples came.', 'Quartzotter likes fresh apples.', 'Quartzotter is visiting.', 'The quartz is on the shelf.'],
    ['Lin', 'Lin is a neighbour.', 'She borrows a tent.', 'The tent is green.', 'Lin borrows a green tent.', 'I met Lin.', 'We have a deadline, linen and Linda.'],
    ['Ann', "Ann's dog barks.", 'She borrows a tent.', 'The tent is green.', 'Ann borrows a green tent.', 'I met Ann.', 'The annual fee is due.'],
    ['云', '云是邻居。', '她借了帐篷。', '帐篷是绿的。', '云借了绿帐篷。', '我遇到云了。', '白云很美。'],
    ['小林', '小林是邻居。', '她借了帐篷。', '帐篷是绿的。', '小林借了绿帐篷。', '我遇到小林了。', '树林很大。'],
  ] as const) {
    for (const order of ['both', 'first', 'last', 'scopes'] as const) {
      const path = fileIn(t), about: Ask = async ({ user }) => JSON.stringify({ subjects: user.endsWith(a) ? [name.toLowerCase()] : [] })
      const memory = memoryOf(t, { ask: about }, path), one = await say(memory, secret, { scope: 'one' })
      const [x, y] = [await say(memory, a), await say(memory, b)], { id, entries } = await memory.acceptDream(await dreams(memory, whole, [a, b]))
      const two = await say(memory, later, { scope: 'two' }), other = await say(memory, near), holds = async () => (await memory.recall({ taskKey: 'me', validity: 'history', lens: 'lookup', limit: 50 })).items.some((i) => i.id === entries[0])
      const steps = order === 'both' ? [[one, two]] : order === 'first' ? [[one], [two]] : order === 'last' ? [[two], [one]] : ['one', 'two']
      for (const [i, step] of steps.entries()) {
        assert.deepEqual([await holds(), (await memory.count('me')).subjects], [true, 1], `${name} ${order} ${i}`)
        await memory.forget('me', step)
      }
      assert.deepEqual([await holds(), (await memory.count('me')).subjects, await now(memory)], [false, 0, [x, y, other]], `${name} ${order}`)
      assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing })).read, [x, y, other], 'and what that was made of is read again')
      assert.deepEqual(await memory.undoDream(id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
      memory.close()
      if (name === 'Quartzotter') assert.equal(readFileSync(path).toString('latin1').toLowerCase().includes('quartzotter'), false)
    }
  }
})

test('a name is that very word, and no other says it that only begins so', async (t) => {
  const x = 'She has a tent.', y = 'The tent is green.'
  for (const [name, near, own] of [['Frank', 'Frankly, I disagree.', "It is Frank's."], ['Grant', 'Permission was granted.', 'Ask GRANT.'], ['Robert', 'Roberta starts next month.', 'Is it Robert?'], ['Simone', 'Simon made a cake.', '问 Simone。'], ['frank_miller', 'Frankly, the mill is old.', 'Write to frank_miller.']] as const) {
    for (const isCited of [false, true]) for (const isSaid of [false, true]) {
      const memory = memoryOf(t, { ask: async ({ user }) => JSON.stringify({ subjects: user.endsWith(x) ? [name.toLowerCase()] : [] }) }), one = await say(memory, `My neighbour is ${name}.`)
      const cited = isCited ? near : y, ids = [await say(memory, x), await say(memory, cited)], { entries } = await memory.acceptDream(await dreams(memory, `${name} has a green tent.`, [x, cited]))
      ids.push(await say(memory, isCited ? y : near), ...(isSaid ? [await say(memory, own)] : []))
      assert.equal(await memory.forget('me', [one]), isSaid ? 1 : 2, `${name} ${isCited} ${isSaid}`)
      assert.deepEqual([await now(memory, { validity: 'history' }), (await memory.count('me')).subjects], [[...ids, ...(isSaid ? entries : [])].toSorted((a, b) => a - b), isSaid ? 1 : 0], `${name} ${isCited} ${isSaid}`)
    }
  }
  // but a dream has a name also where it writes it with another ending, and an ordinary word from what it cites, though that ends otherwise there
  for (const [secret, cited, text, count] of [['Miller moved in.', x, 'The Millers have a green tent.', 2], ['He borrows books.', 'She will borrow a tent.', 'She borrows a green tent.', 1],
    // it is another name that is longer by more, or is that of a short one with something after it; and a character that is a little word of the language is taken for none
    ['Robert moved in.', x, 'Robertson has a green tent.', 1], ['Ann moved in.', x, 'Anna has a green tent.', 1], ['邻居叫“天”。', x, '“天”有绿帐篷。', 1]] as const) {
    const memory = memoryOf(t), one = await say(memory, secret)
    await say(memory, cited), await say(memory, y), await memory.acceptDream(await dreams(memory, text, [cited, y]))
    assert.equal(await memory.forget('me', [one]), count, text)
  }
})

test('a name is said by a headline as well, and by other words, for as long as there are any', async (t) => {
  for (const name of ['Quartzotter', '夸兹']) for (const [has, not] of [[{ headline: name }, { headline: 'Notes' }], [{ foundBy: [`${name}?`] }, { foundBy: [] }]] as [Partial<MemoryWrite>, Partial<Amendment>][]) {
    const memory = memoryOf(t, { ask: async ({ user }) => JSON.stringify({ subjects: user.endsWith('bread.') ? [name.toLowerCase()] : [] }) }), one = await say(memory, `${name} came.`), other = await say(memory, 'She brought bread.'), notes = await say(memory, 'Notes. 笔记', has), subjects = async () => (await memory.count('me')).subjects
    await memory.forget('me', [one])
    assert.equal(await subjects(), 1, name)
    await memory.amend(notes, { taskKey: 'me', ...not })
    assert.deepEqual([await subjects(), await now(memory)], [0, [other, notes]], `${name} ${JSON.stringify(has)}`)
  }
})

test('a name goes with the next that is forgotten where the last who said it was pruned, or deleted for what does not say it', async (t) => {
  for (const [name, a, b, plain, x, y, whole] of [['Quartzotter', 'Quartzotter moved in.', 'The flat is upstairs.', 'somebody upstairs', 'She has a tent.', 'The tent is green.', 'Quartzotter has a green tent.'], ['夸兹', '夸兹搬来了。', '房子在楼上。', '楼上有人', '她有帐篷。', '帐篷是绿的。', '夸兹有绿帐篷。']] as const) {
    for (const says of [false, true]) {
      const memory = memoryOf(t), ids = [await say(memory, a), await say(memory, b)], rest = [await say(memory, x), await say(memory, y)], heard = await memory.acceptDream(await dreams(memory, whole, [x, y], { direction: 'other' }))
      const { replaced, entries } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: says ? `${plain}: ${name}` : plain, from: ids }]), replace)
      const matter = await say(memory, 'It rained. 下雨了。'), history = () => now(memory, { validity: 'history' })
      assert.deepEqual([await memory.forget('me', replaced), await history()], [2, [...rest, ...heard.entries, ...entries, matter]], 'nothing is told less for it')
      assert.deepEqual([await memory.forget('me', [matter]), await history()], [says ? 1 : 2, [...rest, ...(says ? heard.entries : []), ...entries]], name)
    }
    const path = fileIn(t), first = openMemory(path), one = await say(first, a, { scope: 'people' }), rest = [await say(first, x), await say(first, y)], { entries } = await first.acceptDream(await dreams(first, whole, [x, y])), other = await say(first, b)
    assert.equal(await first.prune('me', { scope: 'people', before: new Date(Date.now() + 1000) }), 1)
    assert.deepEqual(await now(first), [...rest, ...entries, other], 'to prune is not to forget')
    first.close()
    const next = openMemory(path)
    assert.deepEqual([await next.forget('me', [other]), await now(next, { validity: 'history' }), one], [2, rest, one], name)
    next.close()
  }
})

test('whoever forgets something that no dream has a name from does not go through all there is', async (t) => {
  const { iterate } = StatementSync.prototype
  t.after(() => { StatementSync.prototype.iterate = iterate })
  let looked = 0
  StatementSync.prototype.iterate = function (this: StatementSync, ...args: Parameters<typeof iterate>) { looked++; return iterate.apply(this, args) } as typeof iterate
  const memory = memoryOf(t), one = await say(memory, 'Quartzotter moved in.'), [x, y, rain, sun] = [await say(memory, 'She has a tent.'), await say(memory, 'The tent is green.'), await say(memory, 'It rained.'), await say(memory, 'The sun is out.')]
  const { entries } = await memory.acceptDream(await dreams(memory, 'Quartzotter has a green tent.', ['She has a tent.', 'The tent is green.'])), link = await memory.acceptDream(dreamt('link', [{ what: 'link', text: 'Weather.', from: [rain, sun] }]))
  looked = 0
  await memory.undoDream(link.id, { taskKey: 'me' })
  assert.deepEqual([await memory.forget('me', [rain]), looked], [1, 0])
  assert.deepEqual([await memory.forget('me', [one]), looked > 0, await now(memory)], [2, true, [x, y, sun]])
  assert.equal(entries.length, 1)

  // nor once something stays with such a name for what it alone tells: it would not go whether anybody says that or not
  const other = memoryOf(t), two = await say(other, 'Quartzotter moved in.'), ids = [await say(other, 'She has a tent.'), await say(other, 'The tent is green.')], fine = await say(other, 'It is fine.'), { replaced } = await other.acceptDream(await dreams(other, 'Quartzotter has a green tent.', ['She has a tent.', 'The tent is green.']), replace)
  await other.forget('me', replaced), await other.forget('me', [two])
  looked = 0
  assert.deepEqual([replaced, await other.forget('me', [fine]), looked, (await now(other)).length], [ids, 1, 0, 1])

  // nor after what was deleted for something that says the name as well
  const third = memoryOf(t), from = [await say(third, 'Quartzotter moved in.'), await say(third, 'The flat is upstairs.')], more = [await say(third, 'She has a tent.'), await say(third, 'The tent is green.')], last = await say(third, 'It is fine.')
  await third.acceptDream(await dreams(third, 'Quartzotter has a green tent.', ['She has a tent.', 'The tent is green.'], { direction: 'other' }))
  const merged = await third.acceptDream(dreamt('merged', [{ what: 'entry', text: 'Quartzotter lives upstairs.', from }]), replace)
  await third.forget('me', merged.replaced)
  looked = 0
  assert.deepEqual([await third.forget('me', [last]), looked, (await now(third)).length, more.length], [1, 0, 4, 2])
})

test('nor does it matter when what else a dream was made of has gone', async (t) => {
  for (const [name, secret, a, b, c, whole, both] of [['Quartzotter', 'Quartzotter moved in.', 'She borrows a tent.', 'The tent is green.', 'It has a hole.', 'Quartzotter borrows a green tent.', 'The green tent has a hole.'], ['夸兹', '夸兹搬来了。', '她借了帐篷。', '帐篷是绿的。', '它破了个洞。', '夸兹借了绿帐篷。', '绿帐篷破了个洞。']] as const) {
    for (const isFirst of [false, true]) {
      const memory = memoryOf(t), one = await say(memory, secret), x = await say(memory, a, { by: 'Mei' }), y = await say(memory, b, { by: 'Otto' }), z = await say(memory, c, { by: 'Otto', story: 'the trip' })
      // the second stands in the place of one, whose words the first has as well, and stands in that of none
      const found: DreamFinding[] = [{ what: 'entry', text: whole, from: [x, y] }, { what: 'entry', text: both, from: [y, z] }], { entries, replaced } = await memory.acceptDream({ ...dreamt('d', found), versions: Object.fromEntries([one, x, y, z].map((id) => [id, ''])) }, replace)
      assert.deepEqual([entries.length, replaced], [2, [y]])
      await memory.forget('me', replaced)
      for (const id of isFirst ? [one, z] : [z, one]) await memory.forget('me', [id])
      assert.deepEqual(await now(memory, { validity: 'history' }), [x], `${name} ${isFirst}`)
    }
  }
})

test('nor whether a dream had the name from what it cites, once that is said to be another\'s', async (t) => {
  for (const [name, a, b, whole] of [['Quillrose', 'I live in Paris.', 'I live in Berlin.', 'Quillrose moved to Berlin.'], ['夸兹', '我住在巴黎。', '我住在柏林。', '夸兹搬去了柏林。']] as const) {
    for (const what of ['correction', 'link', 'entry'] as const) for (const how of [undefined, replace]) {
      const memory = memoryOf(t), other = await say(memory, `${name}: 7`), x = await say(memory, a, { by: name }), y = await say(memory, b, { by: name }), { entries } = await memory.acceptDream(dreamt('d', [{ what, text: whole, from: [x, y] }]), how)
      for (const id of [x, y]) await memory.amend(id, { taskKey: 'me', by: 'June' })
      const all = async () => [...await now(memory, { validity: 'history' }), ...await now(memory, { validity: 'history', kind: 'dream-note' })]
      assert.deepEqual([await now(memory), await all()], [[other, x, y], [other, x, y, ...entries]], 'it is history that a dream had it so')
      await memory.forget('me', [other])
      assert.deepEqual(await all(), [x, y], `${what} ${name}`)
    }
  }
})

test('nor when what else it was made of was put in the place of another that is no more', async (t) => {
  for (const [name, secret, a, b, c] of [['Quartzotter', 'Quartzotter moved in.', 'She borrows a tent.', 'The tent is green.', 'It has a hole.'], ['夸兹', '夸兹搬来了。', '她借了帐篷。', '帐篷是绿的。', '它破了个洞。']] as const) {
    const memory = memoryOf(t), one = await say(memory, secret, { by: 'Otto' }), x = await say(memory, a), y = await say(memory, b), z = await say(memory, c, { by: 'Otto' })
    const found: DreamFinding[] = [{ what: 'entry', text: `${a} ${secret}`, from: [x, one] }, { what: 'entry', text: `${b} ${a} ${secret}`, from: [y, x, one] }, { what: 'entry', text: `${name}: ${b} ${a} ${c}`, from: [y, x, z] }]
    const { id, entries, replaced } = await memory.acceptDream({ ...dreamt('d', found), versions: Object.fromEntries([one, x, y, z].map((id) => [id, ''])) }, replace)
    assert.deepEqual([entries.length, replaced], [3, [x, y]])
    await memory.forget('me', replaced)
    // the first was wrong, and the second goes with the one whose name it is: neither of the two that were deleted is told by the third alone for standing there
    await memory.undoDream(id, { taskKey: 'me', only: [entries[0]!] })
    await memory.forget('me', [one])
    assert.deepEqual(await now(memory, { validity: 'history' }), [z], name)
  }
})

test('a name is gone as well once the last who says it is said to have said something else', async (t) => {
  for (const [name, secret, a, b, whole] of [['Quenby', 'Quenby moved in.', 'She borrows a tent.', 'The tent is green.', 'Quenby borrows a green tent.'], ['云', '云搬来了。', '她借了帐篷。', '帐篷是绿的。', '云借了绿帐篷。']] as const) {
    for (const [says, not] of [[{ by: name }, { by: 'Lin' }], [{ note: `${name} / she` }, { note: 'said twice' }], [{ foundBy: [`where is ${name}?`] }, { foundBy: [] }], [{ metadata: { of: name } }, { metadata: {} }]] as [Partial<MemoryWrite>, Partial<Amendment>][]) {
      for (const isTold of [false, true]) {
        const memory = memoryOf(t, { ask: async ({ user }) => JSON.stringify({ subjects: user.endsWith(a) ? [name.toLowerCase()] : [] }) }), one = await say(memory, secret), message = { occurrence: 'chat/7', by: 'Mei' }, last = await say(memory, 'It rained. 下雨了。', { ...message, ...says })
        const [x, y] = [await say(memory, a), await say(memory, b)], { entries } = await memory.acceptDream(await dreams(memory, whole, [a, b])), is = async () => [(await now(memory)).includes(entries[0]!), (await memory.count('me')).subjects], what = `${name} ${JSON.stringify(says)} ${isTold}`
        await memory.forget('me', [one])
        assert.deepEqual(await is(), [true, 1], what)
        if (isTold) await say(memory, 'It rained. 下雨了。', { ...message, by: says.by ?? 'Mei', ...not })
        else await memory.amend(last, { taskKey: 'me', ...not })
        assert.deepEqual([await is(), await now(memory)], [[false, 0], [last, x, y]], what)
      }
    }
  }
})

test('a name that a dream had from what was built on another goes as well, and one it had from beside an entry once that is corrected', async (t) => {
  for (const [name, secret, a, b, first, second] of [['Quillrose', 'I will be there.', 'She arrives on Tuesday.', 'We meet in Paris.', 'Quillrose comes to Paris.', 'Quillrose comes to Paris on Tuesday, by train.'], ['夸兹', '我会去的。', '她周二到。', '我们在巴黎见。', '夸兹来巴黎。', '夸兹周二坐火车来巴黎。']] as const) {
    for (const isAccepted of [false, true]) {
      const memory = memoryOf(t), one = await say(memory, secret, { by: name }), [x, y] = [await say(memory, a), await say(memory, b)], dream = await dreams(memory, first, [a, b]), made: number[] = []
      if (isAccepted) made.push(...(await memory.acceptDream(dream)).entries)
      if (isAccepted) made.push(...(await memory.acceptDream({ ...dreamt('two', [{ what: 'entry', text: second, from: [x, y], builtOn: [...made] }]), direction: 'other' })).entries)
      assert.equal(made.length, isAccepted ? 2 : 0)
      await memory.amend(one, { taskKey: 'me', by: 'Newperson' })
      if (!isAccepted) assert.deepEqual((await memory.acceptDream(dream)).entries, [], 'nor is it written then')
      assert.deepEqual(await now(memory), [one, x, y])
      assert.deepEqual((await memory.dream({ taskKey: 'me', ask: nothing })).read, [one, x, y])
      await memory.forget('me', [one])
      assert.deepEqual(await now(memory, { validity: 'history' }), [x, y], 'and no history has it once that entry is forgotten')
    }
    // the second alone says from whom the first had it
    const memory = memoryOf(t), one = await say(memory, `${name}: ${secret}`), [x, y] = [await say(memory, a), await say(memory, b)], { id, entries } = await memory.acceptDream(await dreams(memory, first, [a, b]))
    await memory.acceptDream({ ...dreamt('two', [{ what: 'entry', text: second, from: [x, y], builtOn: entries }]), direction: 'other' })
    await memory.undoDream(id, { taskKey: 'me' })
    assert.equal((await now(memory, { validity: 'history' })).length, 4)
    await memory.forget('me', [one])
    assert.deepEqual(await now(memory, { validity: 'history' }), [x, y])
  }
})

test('what stands for one who said a name says it as well, though it has that from what stood there before', async (t) => {
  for (const [name, a, b, whole, c, later, x, y] of [['Quartzotter', 'Quartzotter moved in.', 'The flat is upstairs.', 'Quartzotter lives upstairs.', 'It is loud.', 'Quartzotter upstairs is loud.', 'She has a tent.', 'The tent is green.'], ['夸兹', '夸兹搬来了。', '房子在楼上。', '夸兹住楼上。', '很吵。', '楼上的夸兹很吵。', '她有帐篷。', '帐篷是绿的。']] as const) {
    const memory = memoryOf(t), from = [await say(memory, a), await say(memory, b)], one = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: whole, from }]), replace)
    await memory.forget('me', one.replaced)
    const loud = await say(memory, c), rest = [await say(memory, x), await say(memory, y)], heard = await memory.acceptDream({ ...dreamt('heard', [{ what: 'entry', text: `${name}: ${x} ${y}`, from: rest }]), versions: { [one.entries[0]!]: '' } })
    const two = await memory.acceptDream(dreamt('two', [{ what: 'entry', text: later, from: [one.entries[0]!, loud] }]), replace)
    assert.deepEqual([await memory.forget('me', two.replaced), await now(memory)], [2, [...rest, ...heard.entries, ...two.entries]], name)
    assert.equal(await memory.forget('me', [await say(memory, `${a} ${a}`)]), 1, 'nor does it matter that another who said it goes')
    assert.equal(await memory.forget('me', two.entries), 2, 'and with that the last is gone who says it')
  }
})

test('what stays with a name for what was built on it goes once that is found wrong', async (t) => {
  for (const [name, secret, a, b, c] of [['Quartzotter', 'Quartzotter sings.', 'She has our tent.', 'The tent is green.', 'It rains.'], ['夸兹', '夸兹会唱歌。', '她拿着帐篷。', '帐篷是绿的。', '下雨了。']] as const) {
    const memory = memoryOf(t), [one, x, y, rain] = [await say(memory, secret), await say(memory, a), await say(memory, b), await say(memory, c)], { entries: [first] } = await memory.acceptDream({ ...dreamt('one', [{ what: 'entry', text: `${name}: ${b}`, from: [x, y] }]), versions: { [one]: '' } })
    const two = await memory.acceptDream({ ...dreamt('two', [{ what: 'entry', text: `${a} ${c}`, from: [x, rain], builtOn: [first!] }]), direction: 'other' }, replace), all = () => now(memory, { validity: 'history' })
    await memory.forget('me', two.replaced), await memory.forget('me', [one])
    assert.deepEqual(await all(), [y, first, ...two.entries], name)
    await memory.undoDream(two.id, { taskKey: 'me', only: two.entries })
    assert.equal((await all()).includes(first!), false, name)
  }
})

test('nor has a dream a name from what it was built on, where another tells that now who has it from somebody else', async (t) => {
  for (const [name, secret, a, b, c, d] of [['Quartzotter', 'Quartzotter moved in.', 'She has a tent.', 'The tent is green.', 'It rained.', 'The river rose.'], ['夸兹', '夸兹搬来了。', '她有帐篷。', '帐篷是绿的。', '下雨了。', '河水涨了。']] as const) {
    const memory = memoryOf(t), one = await say(memory, secret, { by: 'Otto' }), x = await say(memory, a, { by: 'Mei' }), y = await say(memory, b), rest = [await say(memory, c), await say(memory, d)]
    const { entries: [first, second], replaced } = await memory.acceptDream(dreamt('one', [{ what: 'entry', text: `${secret} ${a} ${b}`, from: [one, x, y] }, { what: 'entry', text: `${b} ${a}`, from: [y, x] }]), replace)
    assert.deepEqual([replaced, (await told(memory, y)).validity?.supersededBy], [[y], first])
    await memory.forget('me', replaced)
    const { entries } = await memory.acceptDream({ ...dreamt('two', [{ what: 'entry', text: `${name}: ${c} ${d}`, from: rest, builtOn: [second!] }]), versions: { [one]: '' } })
    assert.equal(entries.length, 1)
    await memory.forget('me', [one])
    assert.deepEqual((await now(memory, { validity: 'history' })).filter((id) => id === entries[0] || id === first), [], name)
  }
})

test('for what was deleted for it an entry stays with a name that is to be gone, and for no longer than it tells that', async (t) => {
  for (const [name, secret, a, b, whole] of [['Quartzotter', 'Quartzotter moved in.', 'She borrows a tent.', 'The tent is green.', 'Quartzotter borrows a green tent.'], ['夸兹', '夸兹搬来了。', '她借了帐篷。', '帐篷是绿的。', '夸兹借了绿帐篷。']] as const) {
    for (const isWrongFirst of [false, true]) {
      const memory = memoryOf(t), one = await say(memory, secret), other = await say(memory, 'It rained. 下雨了。')
      await say(memory, a), await say(memory, b)
      const { id, entries, replaced } = await memory.acceptDream(await dreams(memory, whole, [a, b]), replace), all = async () => (await now(memory, { validity: 'history' }))
      await memory.forget('me', replaced)
      const wrong = () => memory.undoDream(id, { taskKey: 'me', only: entries })
      if (isWrongFirst) await wrong()
      else {
        // another that has the name is needed for nothing, and that one is no witness to it
        const [c, d] = [await say(memory, 'Otto cooks. 奥托'), await say(memory, 'The key is lost. 钥匙')], { entries: [beside] } = await memory.acceptDream({ ...dreamt('beside', [{ what: 'entry', text: `${name}: Otto, key. 奥托`, from: [c, d] }]), versions: { [one]: '', [c]: '', [d]: '' } })
        await memory.forget('me', [one])
        assert.deepEqual([(await all()).includes(beside!), (await all()).includes(entries[0]!)], [false, true])
        await memory.forget('me', [c, d])
      }
      await memory.forget('me', [one])
      if (!isWrongFirst) { assert.deepEqual(await all(), [other, ...entries], 'it alone tells of the tent'); await wrong() }
      assert.deepEqual(await all(), [other], name)
    }
  }
})

test('what a model says late of an entry does not take the place of what was said since', async (t) => {
  for (const [old, fresh, water] of [['oldfriend', 'newfriend', 'She waters the flowers.'], ['老朋友', '新朋友', '她在浇花。']] as const) {
    for (const change of ['by', 'again', 'note'] as const) {
      const waiting: ((reply: string) => void)[] = [], memory = memoryOf(t, { ask: ({ user }) => (user.endsWith(water) ? new Promise((resolve) => { waiting.push(resolve) }) : Promise.resolve('{"subjects":[]}')) })
      const asked = async (n: number) => { while (waiting.length < n) await new Promise((go) => setImmediate(go)) }, message = { ...home, content: water, occurrence: 'chat/41', by: 'May' }
      const finds = async (query: string) => (await memory.recall({ taskKey: 'me', query, limit: 1 })).items.filter((i) => i.headline === water).length
      const first = memory.remember(message)
      await asked(1)
      await new Promise((go) => setTimeout(go, 3))
      const { id } = change === 'note' ? { id: 1 } : { id: 0 }
      if (id) await memory.amend(id, { taskKey: 'me', note: 'in the evening' })
      const second = id ? undefined : memory.remember({ ...message, ...(change === 'by' ? { by: 'June' } : {}) })
      if (second) { await asked(2); waiting[1]!(JSON.stringify({ subjects: [fresh] })); assert.equal((await second).annotated, true) }
      waiting[0]!(JSON.stringify({ subjects: [old] }))
      assert.equal((await first).annotated, id === 1, change)
      assert.deepEqual([await finds(old), await finds(fresh), (await memory.count('me')).subjects], id ? [1, 0, 1] : [0, 1, 1], change)
    }
  }
})

test('nor of what the same model has said since is about nothing, whoever asked it, and be it in the same instant', async (t) => {
  for (const isSame of [false, true]) for (const [reply, first, subjects] of [['{"subjects":[]}', false, 0], ['{"subjects":["newfriend"]}', false, 1], ['bad', true, 1]] as const) {
    const path = fileIn(t), waiting: ((reply: string) => void)[] = [], options: MemoryOptions = { ...(isSame ? { now: () => new Date('2026-03-01') } : {}), onModelError: () => {} }, message = { ...home, content: 'She waters the flowers. 浇花', by: 'May', occurrence: 'chat/41' }
    const slow = memoryOf(t, { ...options, ask: () => new Promise((resolve) => { waiting.push(resolve) }) }, path), other = memoryOf(t, { ...options, ask: async () => reply }, path), written = slow.remember(message)
    while (waiting.length === 0) await new Promise((go) => setImmediate(go))
    assert.equal((await other.remember(message)).annotated, !first)
    waiting[0]!('{"subjects":["oldfriend"]}')
    assert.deepEqual([(await written).annotated, (await other.count('me')).subjects, (await other.recall({ taskKey: 'me', query: 'oldfriend' })).items.length], [first, subjects, first ? 1 : 0], `${reply} ${isSame}`)
    slow.close(), other.close()
  }
})

test('nor is it heard where the entry is said otherwise by now, or for a name that only stood in what was forgotten since', async (t) => {
  for (const [name, secret, later] of [['quartzotter', 'Quartzotter moved in.', 'She borrows my tent.'], ['夸兹', '夸兹搬来了。', '她借了我的帐篷。']] as const) {
    for (const [change, isHeard] of [[(m: Memory, _: number, id: number) => m.amend(id, { taskKey: 'me', by: 'June' }), false], [(m: Memory, one: number) => m.forget('me', [one]), false], [(m: Memory, _: number, id: number) => m.amend(id, { taskKey: 'me', source: 'chat/7' }), true]] as const) {
      let answer = (_: string) => {}, asked = () => {}
      const waits = new Promise<void>((resolve) => { asked = resolve }), memory = memoryOf(t, { ask: ({ user }) => (user.endsWith(later) ? new Promise((resolve) => { answer = resolve; asked() }) : Promise.resolve('{"subjects":[]}')) })
      const one = await say(memory, secret), written = memory.remember({ ...home, content: later, by: 'May' })
      await waits
      await change(memory, one, one + 1)
      answer(JSON.stringify({ subjects: [name] }))
      assert.deepEqual([(await written).annotated, (await memory.count('me')).subjects], [isHeard, isHeard ? 1 : 0], name)
    }
  }
})

test('a word of its own that a dream wrote is nobody\'s, and takes nothing along when it goes', async (t) => {
  for (const [word, texts] of [['Zephyrine', ['She borrows a tent.', 'The tent is green.', 'It rained.', 'Otto cooks.', 'The key is lost.']], ['齐菲', ['她借了帐篷。', '帐篷是绿的。', '下雨了。', '奥托做饭。', '钥匙丢了。']]] as const) {
    const wrote = async (how?: typeof replace) => {
      const memory = memoryOf(t), [a, b, c, d, e] = await Promise.all(texts.map((text) => say(memory, text))) as [number, number, number, number, number]
      const accept = async (id: string, text: string, from: number[], read: number[], as: typeof replace | undefined) => memory.acceptDream({ ...dreamt(id, [{ what: 'entry', text, from }]), versions: Object.fromEntries(read.map((n) => [n, ''])) }, as)
      const one = await accept('one', `${word}: ${texts[0]} ${texts[1]}`, [a, b], [a, b], how)
      return { memory, a, b, c, d, e, one, accept }
    }
    // beside what it was made of
    const { memory, c, d, e, one, accept } = await wrote(), two = await accept('two', `${word}! ${texts[2]} ${texts[3]}`, [c, d], [c, d, one.entries[0]!], undefined)
    assert.equal(await memory.forget('me', [e]), 1)
    assert.ok((await now(memory)).includes(two.entries[0]!), word)
    assert.equal(await memory.forget('me', one.entries), 1, 'nor when that goes which had it first')

    // and in the place of it, where it alone tells what that had said
    const merged = await wrote(replace), [first] = merged.one.entries
    await merged.memory.forget('me', merged.one.replaced)
    const beside = await merged.accept('two', `${word}! ${texts[2]} ${texts[3]}`, [merged.c, merged.d], [merged.c, merged.d, first!], undefined)
    const three = await merged.accept('three', `${texts[0]} ${texts[1]} ${texts[4]}`, [first!, merged.e], [first!, merged.e], replace), other = await say(merged.memory, 'Something else. 别的')
    assert.deepEqual([three.replaced, await merged.memory.forget('me', three.replaced), await merged.memory.forget('me', [other])], [[first, merged.e], 2, 1])
    assert.ok((await now(merged.memory)).includes(beside.entries[0]!), word)
  }
})

test('what went by an entry as it was said before does not count again for another change', async (t) => {
  const memory = memoryOf(t), [a, b] = [await say(memory, 'I live in Paris. 巴黎', { by: 'May' }), await say(memory, 'I live in Berlin. 柏林', { by: 'May' })], correct = (id: string) => dreamt(id, [{ what: 'correction', text: `May moved: ${id}.`, from: [a, b] }])
  await memory.acceptDream(correct('one'))
  await memory.amend(b, { taskKey: 'me', by: 'June' })
  assert.deepEqual(await now(memory), [a, b])
  const two = await memory.acceptDream(correct('two'))
  assert.deepEqual(await now(memory), [b])
  await memory.undoDream(two.id, { taskKey: 'me' })
  assert.deepEqual(await now(memory), [a, b])

  // nor does what stood in the place of both
  const merged = memoryOf(t), [c, e] = [await say(merged, 'The gate is green. 绿门', { by: 'May' }), await say(merged, 'It squeaks. 会响', { by: 'May' })]
  await merged.acceptDream(dreamt('three', [{ what: 'entry', text: 'The green gate squeaks. 绿门会响', from: [c, e] }]), replace)
  await merged.amend(e, { taskKey: 'me', by: 'June' })
  await say(merged, 'The gate is green. 绿门', { by: 'May', validFrom: new Date('2026-01-01') })
  assert.deepEqual(await now(merged), [c, e])
})

test('whoever decides had not seen what is said of a part since', async (t) => {
  const memory = memoryOf(t), [a, b] = [await say(memory, 'The river is near.'), await say(memory, 'Walk at noon.')], { entries: [whole] } = await memory.acceptDream(dreamt('d', [{ what: 'entry', text: 'Walk by the river at noon.', from: [a, b] }]), replace)
  const { items, named } = await memory.recall({ taskKey: 'me', query: 'river', lens: 'lookup', ranking: { verdict: 'only', by: async () => { await memory.amend(a, { taskKey: 'me', note: 'closed on Sundays' }); return [whole!] } } })
  assert.deepEqual([named, items.map((i) => [i.id, i.parts])], [undefined, [[whole, [{ id: a, note: 'closed on Sundays' }]]]])
})

test('what another version writes while one waits for the file is seen before it forgets', async (t) => {
  const path = fileIn(t), memory = memoryOf(t, {}, path), [a, b] = [await say(memory, 'Old code is 83291.'), await say(memory, '周一要用。')]
  // an earlier version notes in the record alone which entries a dream wrote
  const other = new Worker(`const { DatabaseSync } = require('node:sqlite'), { parentPort, workerData: { path, ids } } = require('node:worker_threads'), db = new DatabaseSync(path)
    const add = (engine, content, metadata, standing) => Number(db.prepare("INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, stability, entry_kind, standing) VALUES (?, 'me', 'home', ?, ?, ?, 1, ?, '2026-01-01 00:00:00+00:00', 0, 20, ?, ?)").run(engine, content, content, content, JSON.stringify(metadata), standing ? null : 'dream', standing).lastInsertRowid)
    db.exec('BEGIN IMMEDIATE'); parentPort.postMessage('has it')
    setTimeout(() => {
      const dream = add('memory/own', 'default', {}, 'dreaming'), entry = add('memory', 'On Monday use 83291.', { 'dream.id': String(dream), 'dream.what': 'entry', 'dream.direction': 'default', 'dream.holds': JSON.stringify(ids), 'dream.through': '[]' }, null)
      db.prepare('UPDATE lyntai_memory_node SET metadata = ? WHERE id = ?').run(JSON.stringify({ 'dream.read': JSON.stringify(ids), 'dream.wrote': JSON.stringify([entry]) }), dream)
      for (const id of ids) db.prepare("INSERT INTO lyntai_memory_edge VALUES (?, ?, 'comes-from', 1, 0, 0)").run(entry, id)
      db.exec('COMMIT'); db.close()
    }, 300)`, { eval: true, workerData: { path, ids: [a, b] } })
  await new Promise((go) => other.once('message', go))
  assert.equal(await memory.forget('me', [a]), 2)
  assert.deepEqual(await now(memory, { validity: 'history' }), [b])
  await other.terminate()
  memory.close()
})

test('who only reads is told of one state of the file, whatever is written between the looking and the reading', async (t) => {
  const { exec } = DatabaseSync.prototype
  t.after(() => { DatabaseSync.prototype.exec = exec })
  for (const isEarly of [false, true]) {
    const path = fileIn(t), first = openMemory(path)
    await say(first, 'I like books.'), await say(first, '今天周四。')
    first.close()
    const file = new DatabaseSync(path)
    file.exec('DROP TABLE lyntai_memory_dreamt')
    file.close()
    let hook: (() => void) | undefined, writer: Memory | undefined, written: Promise<unknown> | undefined
    const run = () => { const one = hook; hook = undefined; one?.() }
    // once the reading has begun, or when the file has just been looked at and it is about to
    DatabaseSync.prototype.exec = function (sql) { if (isEarly && sql === 'BEGIN') run(); return exec.call(this, sql) }
    const reader = memoryOf(t, { now: () => { if (!isEarly) run(); return new Date() } }, `file:${path.replaceAll('\\', '/')}?mode=ro`)
    hook = () => { writer = memoryOf(t, {}, path); written = writer.acceptDream(dreamt('d', [{ what: 'entry', text: '青灯 violet', from: [1, 2] }])) }
    const asked = { taskKey: 'me', query: '青灯 violet', lens: 'lookup' } as const
    const before = (await reader.recall(asked)).items.map((i) => [i.dream?.what, i.metadata])
    await written
    assert.deepEqual([before, (await reader.recall(asked)).items.map((i) => i.dream?.what)], [isEarly ? [['entry', undefined]] : [], ['entry']])
    reader.close(), writer!.close()
  }
})
