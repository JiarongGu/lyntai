// A task of one memory taken into another, where others live already.

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { exportTask, importTask, type Carried } from '../src/carry.ts'
import { companionNumbers, sharedWords } from '../src/companions.ts'
import { dreaming, dreamNumbers } from '../src/dreaming/index.ts'
import { byCalendar, openMemory, SqliteStore, type Memory, type MemoryItem, type MemoryOptions } from '../src/index.ts'
import { matterOf, openMatters } from '../src/matters.ts'
import { day, embedder, home, ids } from './help.ts'

/** A memory with the store it is kept in. */
function kept(t: TestContext, options: MemoryOptions = {}): { store: SqliteStore; memory: Memory; pass: (time: number) => void } {
  let at = Date.UTC(2026, 0, 1, 12)
  const store = new SqliteStore(':memory:'), memory = openMemory(store, { now: () => new Date((at += 60_000)), ...options })
  t.after(() => store.close())
  return { store, memory, pass: (time) => void (at += time) }
}

/** All that is told of the entries of a task, by the numbers they had. */
async function toldOf(memory: Memory, taskKey: string, was: (id: number) => number): Promise<unknown> {
  const all = await memory.entries({ taskKey }), of = ({ taskKey: _, revision: _r, ...i }: MemoryItem) => ({
    ...i, id: was(i.id), retrievability: Number(i.retrievability.toFixed(6)), from: i.from?.map(was).sort(), changed: i.changed?.map(was), earlier: i.earlier?.map((e) => ({ ...e, id: was(e.id) })), links: i.links?.map((l) => ({ ...l, to: was(l.to) })).sort((a, b) => a.to - b.to),
    linkedBy: i.linkedBy?.map((l) => ({ ...l, from: was(l.from) })), validity: i.validity && { ...i.validity, supersededBy: i.validity.supersededBy && was(i.validity.supersededBy) },
  })
  const ties = (await memory.ties(ids(all))).map((t) => ({ ...t, from: was(t.from), to: was(t.to) }))
  return { entries: all.map(of).sort((a, b) => a.id - b.id), ties: ties.sort((a, b) => a.from - b.from || a.to - b.to || (a.kind < b.kind ? -1 : 1)), counts: await memory.count(taskKey), notes: await memory.notes(taskKey) }
}

async function fill(memory: Memory, pass: (time: number) => void): Promise<void> {
  const flight = await memory.remember({ ...home, by: 'Mei', at: new Date('2025-11-02'), source: 'chat/7', content: 'Mei cannot sleep before a flight.', metadata: { page: '12', 'said.by': 'ours' }, internal: '{"of":"the trip"}', foundBy: ['flugangst', '怕坐飞机'] })
  const tea = await memory.remember({ ...home, content: '小梅十点喝了茶。', story: 'the night', note: 'she laughed', recheck: 'ask her' }), sum = await memory.remember({ ...home, content: 'Tea keeps her up.', from: [flight.id, tea.id], derived: true })
  await memory.link(flight.id, tea.id, { kind: 'disputes', note: 'so she says' }), await memory.link(flight.id, tea.id, { kind: 'disputes' })
  const nine = await memory.remember({ ...home, content: 'The fee is nine.', validFrom: new Date('2025-01-01') }), ten = await memory.remember({ ...home, content: 'The fee is ten.', supersedes: [nine.id], reason: 'The rent went up.' })
  await memory.remember({ ...home, content: 'No fee since.', from: [nine.id] })
  await memory.remember({ ...home, content: 'The fee is nine.', supersedes: [ten.id] })
  const sings = await memory.remember({ ...home, content: 'Otto sings.' })
  await memory.end(sings.id, { taskKey: 'me', reason: 'He lost his voice.' })
  await memory.remember({ ...home, content: 'Otto plays the flute.', supersedes: [sings.id] })
  // over as soon as it was said
  const gate = await memory.remember({ ...home, content: 'The gate is shut.', validFrom: new Date('2025-03-01') })
  await memory.end(gate.id, { taskKey: 'me', reason: 'She misheard.', at: new Date('2025-03-01') })
  await memory.remember({ ...home, content: 'The gate is open.', validTo: new Date('2026-06-01') }), await memory.remember({ ...home, content: 'Never open the red valve.', grade: 'authoritative', kind: 'rule' })
  await memory.remember({ taskKey: 'me', scope: 'work', content: 'It rained.', occurrence: 'm1' }), await memory.remember({ taskKey: 'me', scope: 'log', kind: 'log', content: 'Line one.' })
  await openMatters(memory).open({ ...home, content: 'Ring Otto.', from: [sings.id] }, { from: '2026-02-01' })
  await memory.confirm(tea.id, { taskKey: 'me' }), await memory.note('me', 'mine/1', { is: true })
  for (let i = 0; i < 8; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Rain, day ${i}.` })
  pass(day), await memory.recall({ taskKey: 'me', query: 'fee' }), await memory.expand(sum.id)
}

test('a task that is carried is what it was, as well remembered, wherever it comes to', async (t) => {
  const options: MemoryOptions = { embedder, annotate: async ({ content }) => (content.includes('fee') ? ['the fee'] : []), apart: { log: true } }, from = kept(t, options), before = kept(t, options), empty = kept(t, options)
  await fill(from.memory, from.pass)
  // others live there, and have the numbers already
  for (let i = 0; i < 30; i++) await before.memory.remember({ taskKey: 'other', scope: 'home', content: `Something else ${i}.`, foundBy: [`words ${i}`] })
  const lines = exportTask(from.store, { taskKey: 'me' }), others = await toldOf(before.memory, 'other', (id) => id), is = await toldOf(from.memory, 'me', (id) => id)
  // by the clock of each, all that came to its end has done so
  for (const one of [from, before, empty]) one.pass(3 * day)
  assert.ok(lines.every((line) => !line.includes('\n')))

  for (const [to, isFree] of [[empty, true], [before, false]] as const) {
    const carried = importTask(to.store, lines, { taskKey: 'mei', renumbering: [{ note: (name, value) => (name.startsWith('mine/') ? value : undefined) }] }), was = new Map([...carried.numbers].map(([old, now]) => [now, old]))
    assert.deepEqual([carried.there, carried.loose, carried.left, [...carried.numbers].every(([old, now]) => old === now)], [0, 0, [], isFree])
    await to.memory.reindex()
    assert.ok([...carried.numbers].every(([, now], i, all) => i === 0 || now > all[i - 1]![1]), 'in the order they were written')
    assert.deepEqual(await toldOf(to.memory, 'mei', (id) => was.get(id)!), is)
    // found by whatever it was found by
    for (const query of ['flugangst', '怕坐飞机', 'fee', '喝茶', 'rule']) {
      const found = async (memory: Memory, taskKey: string) => (await memory.recall({ taskKey, query, lens: 'lookup', limit: 20 })).items.map((i) => i.headline)
      assert.deepEqual(await found(to.memory, 'mei'), await found(from.memory, 'me'), query)
    }
    const again = importTask(to.store, lines, { taskKey: 'mei' })
    assert.deepEqual([again.entries, again.ties, again.there, again.left], [0, 0, carried.entries, ['mine/1']], 'the same once more adds nothing')
    assert.deepEqual(await toldOf(to.memory, 'mei', (id) => was.get(id)!), is)
  }
  assert.deepEqual(await toldOf(before.memory, 'other', (id) => id), others, 'and nothing changed for those who were there')
  const [matter] = await before.memory.due({ taskKey: 'mei', since: new Date(0) })
  assert.ok([matter, ...await before.memory.due({ taskKey: 'mei' })].some((m) => m && matterOf(m)?.opens?.getFullYear() === 2026))
})

test('where some of the numbers are taken all that come after are new, so that a later entry still has a higher one', async (t) => {
  const from = kept(t), to = kept(t), numbers = async (memory: Memory, taskKey: string, many: number) => { const all: number[] = []; for (let i = 0; i < many; i++) all.push((await memory.remember({ taskKey, scope: 'home', content: `Line ${i}.` })).id); return all }
  await numbers(from.memory, 'me', 2), await numbers(from.memory, 'away', 3), await numbers(from.memory, 'last', 2)
  await numbers(to.memory, 'other', 1), await numbers(to.memory, 'gone', 1), await numbers(to.memory, 'other two', 2), await to.memory.forget('gone')
  const carried = importTask(to.store, exportTask(from.store, { taskKey: 'away' }), { taskKey: 'away' })
  assert.deepEqual([...carried.numbers], [[3, 5], [4, 6], [5, 7]])
  assert.deepEqual([...importTask(to.store, exportTask(from.store, { taskKey: 'me' }), { taskKey: 'me' }).numbers], [[1, 8], [2, 9]], 'though nobody has the second of them any more')
  assert.deepEqual([...importTask(to.store, exportTask(from.store, { taskKey: 'last' }), { taskKey: 'last' }).numbers], [[6, 10], [7, 11]])
})

test('a number is given once, so nothing that names one that is gone comes to mean another', async (t) => {
  const from = kept(t), to = kept(t), secret = await to.memory.remember({ ...home, content: 'A private word.' }), then = await to.memory.remember({ ...home, content: 'Something else.', supersedes: [secret.id], reason: 'No matter.' })
  await to.memory.forget('me', [then.id])
  await from.memory.remember({ ...home, content: 'One.' }), await from.memory.remember({ taskKey: 'mei', scope: 'home', content: 'Hello there.' })
  const { numbers } = importTask(to.store, exportTask(from.store, { taskKey: 'mei' }), { taskKey: 'mei' })
  assert.deepEqual([[...numbers], (await to.memory.recall({ taskKey: 'mei', query: 'hello', detail: 'full' })).items.map((i) => [i.content, i.earlier])], [[[2, 3]], [['Hello there.', undefined]]])

  // what a dream had written is gone, and what comes to its number elsewhere is not cleared away for that, but read
  const night = kept(t), day = kept(t), ask = async () => '{"changes": []}'
  for (const content of ['Mei cannot sleep.', 'Mei drank tea.']) await night.memory.remember({ ...home, content })
  const dreams = dreaming(night.memory, { ask }), { entries: [made] } = await dreams.accept({ ...await dreams.dream({ taskKey: 'me' }), found: [{ what: 'entry', form: 'topic', text: 'Tea.', from: [1, 2] }] })
  await night.memory.forget('me', [1])
  importTask(day.store, exportTask(night.store, { taskKey: 'me' }), { taskKey: 'me' })
  const later = await day.memory.remember({ ...home, content: 'Otto sings.' }), there = dreaming(day.memory, { ask }), next = await there.dream({ taskKey: 'me' })
  assert.deepEqual([later.id > made!, next.read.sort()], [true, [2, later.id]])
  await there.accept(next)
  assert.deepEqual(ids(await day.memory.entries({ taskKey: 'me' })).sort(), [2, later.id])
})

test('when it was last written comes along, and whose a reason is', async (t) => {
  let at = '2026-01-01'
  const options: MemoryOptions = { now: () => new Date(at), aging: byCalendar() }, from = kept(t, options), [empty, before, after] = [kept(t, options), kept(t, options), kept(t, options)]
  for (const content of ['It rained.', 'It snowed.']) await from.memory.remember({ ...home, content })
  const nine = await from.memory.remember({ ...home, content: 'The fee is nine.', validTo: new Date('2025-12-01') }), ten = await from.memory.remember({ ...home, content: 'The fee is ten.', supersedes: [nine.id], reason: 'The rent went up.' })
  await before.memory.remember({ taskKey: 'other', scope: 'home', content: 'Long ago.' })
  at = '2026-05-01', await from.memory.remember({ ...home, content: 'It rained.' })
  at = '2026-05-20', await after.memory.remember({ taskKey: 'other', scope: 'home', content: 'Just now.' })
  at = '2026-06-01'
  const lines = exportTask(from.store, { taskKey: 'me' }), told = async (memory: Memory) => (await memory.entries({ taskKey: 'me' })).map((i) => [i.content, i.retrievability.toFixed(6)]), is = await told(from.memory)
  for (const to of [empty, before, after]) {
    const { numbers } = importTask(to.store, lines, { taskKey: 'me', aging: options.aging })
    assert.deepEqual(await told(to.memory), is, 'as well remembered, by the calendar too')
    await to.memory.forget('me', [numbers.get(ten.id)!])
    assert.equal((await to.memory.entries({ taskKey: 'me', ids: [numbers.get(nine.id)!] }))[0]?.validity?.endedReason, undefined)
    assert.deepEqual([await to.memory.prune('me', { before: new Date('2026-02-01'), below: 0 }), (await to.memory.entries({ taskKey: 'me', validity: 'current' })).map((i) => i.content)], [1, ['It rained.']])
  }
})

test('one scope can be carried by itself, and what is over stays so without the one that took its place', async (t) => {
  const from = kept(t), to = kept(t), paris = await from.memory.remember({ ...home, content: 'Mei lives in Paris.' })
  await from.memory.remember({ taskKey: 'me', scope: 'work', content: 'Mei lives in Berlin.', supersedes: [paris.id], reason: 'She found work there.', links: [{ to: paris.id, kind: 'reminds-of', symmetric: true }] })
  await from.memory.note('me', 'mine', 1)
  const carried = importTask(to.store, exportTask(from.store, { taskKey: 'me', scope: 'home' }), { taskKey: 'mei', scope: 'old' })
  assert.deepEqual([carried.entries, carried.ties, carried.loose, carried.left], [1, 0, 1, []])
  const [item] = await to.memory.entries({ taskKey: 'mei', scope: 'old' })
  assert.deepEqual([item?.content, item?.validity?.end instanceof Date, item?.validity?.supersededBy, item?.validity?.endedReason], ['Mei lives in Paris.', true, undefined, 'She found work there.'])
  assert.deepEqual((await to.memory.recall({ taskKey: 'mei', query: 'Mei lives' })).items, [])
})

test('what was replaced is over since then, and can be reopened as before, where nobody has what took its place', async (t) => {
  const from = kept(t), to = kept(t), june = new Date('2026-06-01'), old: number[] = []
  for (const [content, validTo] of [['The fee is nine.', june], ['The gate is shut.', june], ['小梅会唱歌。', undefined], ['It rains.', undefined]] as const) old.push((await from.memory.remember({ ...home, content, validTo })).id)
  const [nine, shut, sings, rains] = old as [number, number, number, number], replace = (id: number, content: string, reason?: string) => from.memory.remember({ taskKey: 'me', scope: 'work', content, supersedes: [id], reason })
  const ten = await replace(nine, 'The fee is ten.')
  await replace(shut, 'The gate is open.', 'She looked.'), await replace(sings, '小梅只哼歌。'), await replace(rains, 'It snows.')
  // ended as well, and only after it had been replaced
  await from.memory.end(sings, { taskKey: 'me', reason: '她嗓子哑了。' }), await from.memory.forget('me', [ten.id])
  const { numbers } = importTask(to.store, exportTask(from.store, { taskKey: 'me', scope: 'home' }), { taskKey: 'me' })
  const told = async (memory: Memory, ids: number[]) => (await memory.entries({ taskKey: 'me', ids })).map(({ content, validity }) => [content, validity?.end, validity?.endedReason]), there = old.map((id) => numbers.get(id)!)
  const is = await told(from.memory, old)
  assert.deepEqual([is.every(([, end]) => end! < june), is.map(([, , reason]) => reason)], [true, [undefined, 'She looked.', '她嗓子哑了。', undefined]])
  assert.deepEqual(await told(to.memory, there), is)
  for (const [{ memory }, ids] of [[from, old], [to, there]] as const) for (const id of ids) await memory.reopen(id, { taskKey: 'me' })
  assert.deepEqual((await told(to.memory, there)).map(([, end]) => end), [june, june, undefined, undefined], 'what its writer had said of its end still stands')
  assert.deepEqual(await told(to.memory, there), await told(from.memory, old))
})

test('what names entries by their numbers names the same ones afterwards', async (t) => {
  const from = kept(t), to = kept(t), ask = async ({ system, user }: { system: string; user: string }) => JSON.stringify(system.startsWith('Independently') ? { checks: [{ id: 1, support: [[1]], contradicts: false, misattributed: false }] } : system.startsWith('Compare') ? { reviews: [] }
    : { changes: user.includes('"source":2') ? [{ kind: 'topic', text: `In short, of ${user.split('\n').length}.`, evidence: [{ source: 1 }, { source: 2 }] }] : [] })
  for (let i = 0; i < 9; i++) await to.memory.remember({ taskKey: 'other', scope: 'home', content: `Something else ${i}.` })
  for (const content of ['Mei cannot sleep.', 'Mei drank tea.']) await from.memory.remember({ ...home, content })
  const dreams = dreaming(from.memory, { ask }), { id } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  const words = sharedWords(from.memory, 'said'), ahe = words.companionOf('ahe'), said = await words.keep("Let's stop here", { by: 'xiaoman', source: '1' }), door = await ahe.remember('She shut the door.', { source: '2' })
  const alone = await ahe.understand('She wants to be alone', [{ on: said, took: 'a goodbye' }], { source: '3', because: [door] })
  await words.correct(said, "Let's stop the chapter", { by: 'xiaoman', source: '4', why: 'too few words' })
  await ahe.keep(alone, { source: '5', why: 'it was late', because: [door] })

  const carry = (taskKey: string, numbers?: Carried['numbers']) => importTask(to.store, exportTask(from.store, { taskKey }), { taskKey, numbers, renumbering: [dreamNumbers, companionNumbers] })
  const heard = carry('said'), mine = carry('ahe', heard.numbers), night = carry('me')
  assert.deepEqual([mine.left, night.left, [...night.numbers].some(([old, now]) => old === now)], [[], [], false])
  // as version 0.2 wrote such a task out, with the account among the metadata
  const older = exportTask(from.store, { taskKey: 'ahe' }).map((line) => { const { internal, metadata, ...entry } = JSON.parse(line); return JSON.stringify(internal === undefined ? { ...entry, metadata } : { ...entry, metadata: { ...metadata, understanding: internal } }) }), elder = importTask(to.store, older, { taskKey: 'elder', numbers: heard.numbers, renumbering: [companionNumbers] })
  const told = async (taskKey: string, { numbers }: Carried) => { const was = new Map([...numbers].map(([old, now]) => [now, old])); return (await to.memory.entries({ taskKey })).map(({ content, metadata, internal, recheck }) => [content, metadata, internal?.replaceAll(/\b\d+\b(?=[\],])/g, (id) => String(was.get(Number(id)))), recheck]) }
  assert.ok(older.some((line) => line.includes('understanding')) && (await told('elder', elder)).some(([, , internal]) => internal))
  assert.deepEqual(await told('elder', elder), await told('ahe', mine))
  const there = sharedWords(to.memory, 'said').companionOf('ahe'), tell = (u: Awaited<ReturnType<typeof there.recall>>[number] | undefined) => [u?.text, u?.influences.map((i) => [i.took, i.changed, i.words.map((w) => w.text)]), u?.because.map((e) => e.content), u?.kept.map((k) => [k.why, k.because.map((e) => e.content)])]
  assert.deepEqual(tell((await there.recall('alone'))[0]), tell((await ahe.recall('alone'))[0]))
  assert.deepEqual([(await there.toReconsider()).length, (await there.recall('alone'))[0]?.influences[0]?.words.length], [(await ahe.toReconsider()).length, 2])

  // what the dream has read it has read, and it can be taken back
  const then = dreaming(to.memory, { ask })
  assert.deepEqual((await then.dream({ taskKey: 'me' })).read, [])
  assert.equal(await then.undo(id, { taskKey: 'me' }), true)
  assert.deepEqual((await to.memory.entries({ taskKey: 'me' })).map((i) => i.content), ['Mei cannot sleep.', 'Mei drank tea.'])

  // where nobody says what the numbers mean, what has them is left behind
  const bare = kept(t)
  await bare.memory.remember({ taskKey: 'other', scope: 'home', content: 'One.' })
  assert.deepEqual(importTask(bare.store, exportTask(from.store, { taskKey: 'me' }), { taskKey: 'me' }).left, ['dreaming/1'])
})

test('what a dream says of a guess that was wrong, and of what it folded away, means nobody else where it comes to', async (t) => {
  for (const [contents, guess, later, short] of [[['Mei drank tea.', 'Mei cannot sleep.'], 'Tea keeps Mei awake.', 'Mei cannot sleep for the drill next door.', 'Mei, and the drill next door.'], [['小梅喝了茶。', '小梅睡不着。'], '喝茶让小梅睡不着。', '小梅睡不着是因为隔壁装修。', '小梅和隔壁的装修。']] as const) {
    const from = kept(t), to = kept(t), dreams = dreaming(from.memory, { check: false, ask: async () => '{"changes": []}' }), written: number[] = [], accept = async (found: object[], more: object = {}) => dreams.accept({ ...await dreams.dream({ taskKey: 'me', ...more }), found: found as never })
    for (const content of contents) written.push((await from.memory.remember({ ...home, content })).id)
    const { entries: [hunch] } = await accept([{ what: 'entry', form: 'topic', text: guess, from: written, hunch: true }]), { id: drill } = await from.memory.remember({ ...home, content: later })
    await accept([{ what: 'verdict', of: hunch, outcome: 'corrected', from: [drill] }])
    await from.memory.remember({ taskKey: 'me', scope: 'work', content: short })
    for (let i = 0; i < 9; i++) await to.memory.remember({ taskKey: 'other', scope: 'home', content: `Something else ${i}.` })
    const carry = () => importTask(to.store, exportTask(from.store, { taskKey: 'me' }), { taskKey: 'me', renumbering: [dreamNumbers, companionNumbers] }), { numbers } = carry(), there = dreaming(to.memory, { ask: async () => '{"changes": []}' })
    const { corrected: [wrong] } = await there.hunches('me')
    assert.deepEqual([wrong?.id, /\d/.test(wrong!.validity!.endedReason!), (await to.memory.ties([wrong!.id], ['disputes'])).map((l) => [l.from, l.to])], [numbers.get(hunch!), false, [[numbers.get(drill), numbers.get(hunch!)]]])
    assert.equal((await to.memory.entries({ taskKey: 'me', ids: [numbers.get(drill)!] }))[0]?.content, later)

    // what was folded away is gone, so in another memory there is no number for it
    const { entries: [folded] } = await dreams.accept({ ...await dreams.dream({ taskKey: 'me', direction: 'other', fold: true, check: 'soft' }), found: [{ what: 'entry', form: 'merge', text: short, from: written }] }), other = kept(t)
    for (let i = 0; i < 9; i++) await other.memory.remember({ taskKey: 'other', scope: 'home', content: `Something else ${i}.` })
    const then = importTask(other.store, exportTask(from.store, { taskKey: 'me' }), { taskKey: 'me', renumbering: [dreamNumbers] })
    const [item] = await other.memory.entries({ taskKey: 'me', ids: [then.numbers.get(folded!)!] })
    assert.deepEqual([(await from.memory.entries({ taskKey: 'me', ids: [folded!] }))[0]?.metadata?.['dream.folded'], item?.content, item?.metadata?.['dream.folded']], [JSON.stringify(written), short, '[]'])
  }
})

test('a text that is not whole is refused before anything is written, by the line', async (t) => {
  const from = kept(t), to = kept(t)
  await from.memory.remember({ ...home, content: 'One.' })
  const [, line] = exportTask(from.store, { taskKey: 'me' }), entry = JSON.parse(line!)
  for (const [bad, error] of [['{', /line 3 is no JSON/], [JSON.stringify({ ...entry, v: 2 }), /line 3 is of version 2/], [JSON.stringify({ ...entry, content: undefined }), /line 3 is no entry/], [JSON.stringify({ ...entry, written: 'then' }), /line 3 has a date that is none/], [JSON.stringify({ ...entry, reason: 'so' }), /line 3 says why it ended, and not when/], ['null', /line 3 is of version undefined/], ['{"v": 1, "record": "cat"}', /line 3 is no entry/]] as const) {
    assert.throws(() => importTask(to.store, [line!, '', bad], { taskKey: 'me' }), error)
  }
  assert.equal((await to.memory.count('me')).entries, 0)
  assert.throws(() => importTask(to.store, [line!], { taskKey: ' ' }), /taskKey is blank/)
})
