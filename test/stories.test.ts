import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { openMemory, type Embedder, type FollowUpQuery, type MemoryItem, type MemoryOptions, type Story } from '../src/index.ts'

/** A memory whose clock moves a minute with every reading, so that no two writes are a burst. */
function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:') {
  let at = Date.UTC(2026, 5, 1)
  const memory = openMemory(path, { now: () => new Date((at += 60_000)), ...options })
  if (path === ':memory:') t.after(() => memory.close())
  return Object.assign(memory, { pass: (days: number) => { at += days * 24 * 60 * 60 * 1000 } })
}

function fileIn(t: TestContext): string {
  const parent = join(import.meta.dirname, '../.tmp')
  mkdirSync(parent, { recursive: true })
  const folder = mkdtempSync(join(parent, 'test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  return join(folder, 'memory.db')
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const chat = { taskKey: 'me', scope: 'chat' }
const on = (day: number, hour = 13) => new Date(Date.UTC(2026, 2, day, hour))
const noon = (day: number, hour = 12) => new Date(2026, 2, day, hour)
const words = (items: MemoryItem[] | undefined) => items?.map((i) => i.content)
const ids = (items: MemoryItem[] | undefined) => items?.map((i) => i.id)
const told = (stories: Story[]) => stories.map((s) => [s.name, words(s.items), s.more])

const play = ['下周末演出，我怕到时候忘词', '又梦见站在台上一个字都想不起来', '今天彩排一句都没卡', '有点期待周末了', '演完了，灯亮起来的时候很安静', '戏服洗好还给剧团了']
const playDays = [2, 4, 7, 8, 14, 20]

/** The play from dread to the returned costume, with other talk and another worry written between. */
async function tellThePlay(memory: ReturnType<typeof memoryOf>): Promise<number[]> {
  const scenes: number[] = []
  for (const [i, content] of play.entries()) {
    scenes.push((await memory.remember({ ...chat, content, story: 'play', by: i % 2 ? 'mei' : 'lin', at: on(playDays[i]!), source: `chat/${playDays[i]}` })).id)
    if (i === 2) continue // two scenes written back to back are tied by the order of writing as well
    await memory.remember({ ...chat, content: `闲聊 ${i}` })
    if (i === 1) await memory.remember({ ...chat, content: '面试怕说错话', story: 'interview', at: on(5), source: 'chat/5' })
  }
  return scenes
}

test('a word of any scene of something long over leads to all of it, in order, each with who said it, when and where', async (t) => {
  const path = fileIn(t)
  const first = memoryOf(t, {}, path)
  const scenes = await tellThePlay(first)
  for (let i = 0; i < 60; i++) await first.remember({ ...chat, content: `后来的闲聊 ${i}` })
  first.close()

  const memory = memoryOf(t, {}, path)
  for (const query of ['演出', '戏服', 'play']) assert.deepEqual(told(await memory.retrace({ taskKey: 'me', query })), [['play', play, 0]])
  for (const id of scenes) assert.deepEqual(told(await memory.retrace({ taskKey: 'me', id })), [['play', play, 0]])
  const last = (await memory.retrace({ taskKey: 'me', query: '忘词' }))[0]!.items.at(-1)!
  assert.deepEqual([last.by, last.at, last.source, last.story], ['mei', on(20), 'chat/20', 'play'])
  assert.deepEqual(await memory.retrace({ taskKey: 'me', query: '潜水' }), [])
  assert.deepEqual(await memory.retrace({ taskKey: 'other', id: scenes[0]! }), [])
  memory.close()
})

test('a scene that wandering came upon opens the whole of it, and none of what was only written beside it', async (t) => {
  const memory = memoryOf(t)
  await tellThePlay(memory)
  const stray = await memory.remember({ ...chat, content: '下雨没带伞' })
  await memory.remember({ ...chat, content: '剧照洗出来了', story: 'play', at: on(25) })

  let met: MemoryItem | undefined
  for await (const step of memory.walk({ taskKey: 'me', query: '下雨', lens: 'wander' }, { maxItems: 12 })) met ??= step.newItems.find((i) => i.story)
  assert.deepEqual([met?.reach?.kind, met?.story], ['precedes', 'play'])
  assert.deepEqual(told(await memory.retrace({ taskKey: 'me', id: met!.id })), [['play', [...play, '剧照洗出来了'], 0]])
  assert.deepEqual(told(await memory.retrace({ taskKey: 'me', id: stray.id })), [[undefined, ['下雨没带伞'], 0]], 'what belongs to nothing comes alone')
})

test('an experience brings what both sides said that it came from, and what became of it since', async (t) => {
  const memory = memoryOf(t)
  const asked = await memory.remember({ ...chat, content: 'Can the gate stay open late on Friday?', by: 'mei', at: on(2), source: 'chat/1' })
  await memory.remember({ ...chat, content: 'Lunch was good.', by: 'mei', at: on(2, 14), source: 'chat/2' })
  const answered = await memory.remember({ ...chat, content: 'Yes, until ten.', by: 'otto', at: on(2, 15), source: 'chat/3' })
  const settled = await memory.remember({
    taskKey: 'me', scope: 'events', content: 'We settled that the gate stays open until ten.', story: 'open evening', at: on(2, 16), from: [asked.id, answered.id], note: 'relieved',
  })
  const later = await memory.remember({ ...chat, content: 'Until eleven after all.', by: 'otto', at: on(3), supersedes: [answered.id] })

  const whole = [asked.id, answered.id, settled.id, later.id]
  for (const start of [{ query: 'open evening' }, { query: 'lately open' }, { id: asked.id }, { id: later.id }, { id: settled.id }]) {
    const stories = await memory.retrace({ taskKey: 'me', ...start })
    assert.deepEqual([stories.length, ids(stories[0]?.items)], [1, whole], JSON.stringify(start))
  }
  const [{ items }] = await memory.retrace({ taskKey: 'me', id: settled.id }) as [Story]
  assert.deepEqual(items.map((i) => i.by), ['mei', 'otto', undefined, 'otto'])
  assert.deepEqual([items[1]!.validity?.supersededBy, items[2]!.from, items[2]!.changed, items[2]!.note], [later.id, [asked.id, answered.id], [answered.id], 'relieved'])
})

test('one entry two stories came from belongs to both, and neither brings the other, nor a summary of both', async (t) => {
  const memory = memoryOf(t)
  const shared = await memory.remember({ ...chat, content: 'The hall is free on Friday.', at: on(1) })
  const concert = await memory.remember({ ...chat, content: 'The concert got the hall.', story: 'concert', at: on(2), from: [shared.id] })
  const dance = await memory.remember({ ...chat, content: 'The dance wanted it too.', story: 'dance', at: on(3), from: [shared.id] })
  const other = await memory.remember({ ...chat, content: 'The boiler was serviced.', at: on(4) })
  const digest = await memory.remember({ ...chat, content: 'What happened this week.', at: on(8), from: [shared.id, concert.id, dance.id, other.id] })

  const opened = async (id: number) => (await memory.retrace({ taskKey: 'me', id })).map((s) => [s.name, ids(s.items)])
  assert.deepEqual(await opened(concert.id), [['concert', [shared.id, concert.id]]])
  assert.deepEqual(await opened(shared.id), [['concert', [shared.id, concert.id]], ['dance', [shared.id, dance.id]]])
  assert.deepEqual(await opened(digest.id), [[undefined, [shared.id, concert.id, dance.id, other.id, digest.id]]])
})

test('the same words are a scene for each time, speaker and story, and told again they are the same one', async (t) => {
  const memory = memoryOf(t)
  const said = [
    { story: 'art', at: on(2), source: 'm5', by: 'mei' }, { story: 'trip', at: on(3), source: 'm6', by: 'mei' },
    { story: 'art', at: on(2), source: 'm5', by: 'lin' }, { story: 'trip', at: on(2), source: 'm5', by: 'mei' },
  ]
  const first = [], again = []
  for (const s of said) first.push((await memory.remember({ ...chat, content: '我好高兴。', ...s })).id)
  for (const s of said) again.push((await memory.remember({ ...chat, content: '我好高兴。', ...s, note: '笑出声' })).id)
  assert.equal(new Set(first).size, 4)
  assert.deepEqual(again, first)
  const kept = (await memory.expand(first[1]!)).items[0]!
  assert.deepEqual([kept.story, kept.at, kept.note, kept.metadata], ['trip', on(3), '笑出声', undefined])
})

test('of a story too long to show, what matched stays, then how it ended, then what is nearest', async (t) => {
  const memory = memoryOf(t)
  for (let i = 1; i <= 20; i++) await memory.remember({ ...chat, content: i === 5 ? '第一次彩排' : `排练第 ${i} 天`, story: 'play', at: on(i) })
  const [story] = await memory.retrace({ taskKey: 'me', query: '彩排', limit: 5 })
  assert.deepEqual([words(story?.items), story?.more], [['排练第 3 天', '排练第 4 天', '第一次彩排', '排练第 6 天', '排练第 20 天'], 15])
})

test('a topic in Chinese finds the story that holds it, and not one that shares a common pair with it', async (t) => {
  const memory = memoryOf(t)
  await memory.remember({ ...chat, content: '阿禾在意怎么保持住自己的样子', story: '搬家', at: on(2) })
  await memory.remember({ ...chat, content: '把记忆的检索修好了', story: '修检索', at: on(3) })
  await memory.remember({ ...chat, content: '今天的天气不错，我们聊了很久的天', story: '闲话', at: on(4) })
  const names = async (query: string) => (await memory.retrace({ taskKey: 'me', query })).map((s) => s.name)
  assert.deepEqual(await names('阿禾和阿竹'), ['搬家'])
  assert.deepEqual(await names('记忆检索'), ['修检索'])
  assert.deepEqual(await names('上次我们说的那个记忆和检索的事'), ['修检索'])
  assert.deepEqual((await memory.stories('me')).map((s) => [s.name, s.entries, s.latest]), [['闲话', 1, on(4)], ['修检索', 1, on(3)], ['搬家', 1, on(2)]])
})

test('with an embedder a topic that no word holds is found by its meaning', async (t) => {
  // "登台" is near the dream of standing on a stage, which is as near to something about the ceiling
  const embedder: Embedder = {
    model: 'stage',
    embed: async (texts) => texts.map((s) => (s.includes('登台') ? [1, 0, 0] : s.includes('站在台上') ? [0.8, 0.6, 0] : s.includes('天花板') ? [0.28, 0.96, 0] : [0, 0, 1])),
  }
  const memory = memoryOf(t, { embedder })
  await tellThePlay(memory)
  await memory.remember({ ...chat, content: '盯着天花板睡不着', story: 'sleep', at: on(21) })
  assert.deepEqual(told(await memory.retrace({ taskKey: 'me', query: '登台' })), [['play', play, 0]])
})

test('what was said around an entry is that of its conversation, else of its source, else of its scope', async (t) => {
  const memory = memoryOf(t, { threadKey: 'chat' })
  const said: number[] = []
  // two conversations at once, and a letter that came between; written later than said, in another order
  for (const i of [3, 0, 5, 1, 4, 2]) said[i] = (await memory.remember({ ...chat, content: `Said ${i}.`, at: on(1, i), metadata: { chat: i % 2 ? 'odd' : 'even' } })).id
  const letter = []
  for (const i of [0, 1]) letter.push((await memory.remember({ ...chat, content: `Line ${i}.`, at: on(1, 2 + i), source: 'letter' })).id)
  const lone = await memory.remember({ ...chat, content: 'By the way.', at: on(1, 6), source: 'm9' })
  const feeling = await memory.remember({ ...chat, content: 'Glad.', at: on(1, 6), kind: 'mood', from: [lone.id] })
  const around = async (id: number, more = {}) => ids(await memory.around(id, more))
  assert.deepEqual(await around(said[2]!), [said[0], said[2], said[4]])
  assert.deepEqual(await around(letter[0]!), letter)
  assert.deepEqual(await around(lone.id, { before: 2, after: 0 }), [said[4], said[5], lone.id])
  assert.deepEqual(await around(feeling.id, { before: 1 }), [lone.id, feeling.id])
  assert.deepEqual([await around(lone.id, { taskKey: 'other' }), await around(999)], [[], []])
})

test('what a scene brought back is another story, which comes after when its tie is followed', async (t) => {
  const memory = memoryOf(t)
  const school = await memory.remember({ ...chat, content: '小学汇报卡住了，台下都笑了', story: 'school', at: new Date('2019-06-01') })
  const fear = await memory.remember({ ...chat, content: '下周末演出，我怕忘词', story: 'play', at: on(2), links: [{ to: school.id, kind: 'reminds-of' }] })
  const opened = async (links?: string[]) => (await memory.retrace({ taskKey: 'me', id: fear.id, links })).map((s) => s.name)
  assert.deepEqual([await opened(), await opened(['reminds-of'])], [['play'], ['play', 'school']])
})

test('looking back changes nothing', async (t) => {
  const memory = memoryOf(t)
  await tellThePlay(memory)
  const state = async () => (await memory.recall({ taskKey: 'me', limit: 50, lens: 'lookup' })).items.map((i) => [i.id, i.retrievability, i.degree, i.revision])
  const before = await state()
  for (let i = 0; i < 5; i++) await memory.retrace({ taskKey: 'me', query: '演出' })
  assert.deepEqual(await state(), before)
})

test('a kind the application puts beside the items moves none of them, and how it changed can be seen', async (t) => {
  const facts = ['The play is on Friday.', 'The play costs ten euros.', 'Friday is the last day of the play.', 'Mei plays the ghost.']
  const memoryWith = async (feels: boolean) => {
    const memory = memoryOf(t, { beside: { feeling: 3 } })
    const known = []
    for (const [i, content] of facts.entries()) {
      known.push((await memory.remember({ ...chat, content })).id)
      if (!feels) continue
      const dread = await memory.remember({ ...chat, content: `I dread the play on Friday, ${i}.`, kind: 'feeling', by: 'mei', at: on(i + 1), from: [known.at(-1)!] })
      if (i === 3) await memory.remember({ ...chat, content: 'Now I look forward to it.', kind: 'feeling', by: 'mei', at: on(9), from: [known.at(-1)!], supersedes: [dread.id] })
    }
    return { memory, known }
  }
  const [plain, felt] = [await memoryWith(false), await memoryWith(true)]
  for (const lens of [undefined, 'lookup', 'wander'] as const) {
    const of = async ({ memory, known }: typeof plain, query?: string) => (await memory.recall({ taskKey: 'me', query, lens })).items.map((i) => known.indexOf(i.id))
    for (const query of ['the play on Friday', 'ghost', undefined]) assert.deepEqual(await of(felt, query), await of(plain, query), `${lens} ${query}`)
  }

  const { memory, known } = felt
  const { items, beside } = await memory.recall({ taskKey: 'me', query: 'ghost', detail: 'full' })
  assert.deepEqual([items[0]?.content, words(beside)?.[0]], ['Mei plays the ghost.', 'Now I look forward to it.'], 'the latest, though it shares no word with the question')
  assert.deepEqual([beside[0]?.kind, beside[0]?.by, beside[0]?.from], ['feeling', 'mei', [known[3]]])
  assert.deepEqual(words((await memory.expand(known[3]!, { detail: 'full' })).beside), ['Now I look forward to it.'])
  const [story] = await memory.retrace({ taskKey: 'me', id: known[3]! })
  assert.deepEqual(words(story?.items)?.toSorted(), ['I dread the play on Friday, 3.', 'Mei plays the ghost.', 'Now I look forward to it.'])
  assert.equal((await memory.recall({ taskKey: 'me', kind: 'feeling', query: 'dread' })).items.length, 3)
})

test('an entry tells the days it came up, so that the application can say when something said of oneself counts', async (t) => {
  const memory = memoryOf(t, { beside: { self: 0 } })
  const me = { taskKey: 'me', scope: 'self', kind: 'self', occurrence: 'hurry' }
  const hurry = await memory.remember({ ...me, content: '我一着急就自己动手', at: noon(1) })
  await memory.remember({ ...me, content: '我一着急就自己动手', at: noon(1, 15) })
  const event = await memory.remember({ ...chat, content: '没等人就改了配置', at: noon(5) })
  await memory.remember({ ...me, content: '我一着急就自己动手', from: [event.id] })
  const own = async (least: number) => (await memory.recall({ taskKey: 'me', kind: 'self', detail: 'full', where: (e) => e.days.length >= least })).items.map((i) => [i.content, i.days])
  assert.deepEqual([await own(3), await own(2)], [[], [['我一着急就自己动手', ['2026-03-01', '2026-03-05']]]], 'twice on one day is one day')
  assert.equal((await memory.remember({ ...me, content: '我一着急就自己动手', at: noon(9) })).id, hurry.id)
  assert.deepEqual((await own(3)).length, 1)
  const { items, beside } = await memory.recall({ taskKey: 'me', query: '自己动手' })
  assert.deepEqual([items, beside], [[], []], 'told only when it is asked for')

  const calmer = await memory.remember({ ...me, content: '我着急时会先停一停', at: noon(20), supersedes: [hurry.id] })
  assert.deepEqual(await own(1), [['我着急时会先停一停', ['2026-03-20']]], 'the new wording has days of its own')
  const before = (await memory.recall({ taskKey: 'me', kind: 'self', validity: 'history', query: '自己动手' })).items[0]
  assert.deepEqual([before?.id, before?.validity?.supersededBy, before?.days.length], [hurry.id, calmer.id, 3])
})

test('a calm promise comes back by itself in a new session, and a strong feeling that is over does not', async (t) => {
  const path = fileIn(t)
  const first = memoryOf(t, {}, path)
  await first.remember({ ...chat, content: 'The concert had me in tears all evening.', note: 'overwhelmed' })
  await first.remember({ ...chat, content: 'Send Lin the reading list.', followUp: true })
  for (let i = 0; i < 40; i++) await first.remember({ ...chat, content: `Small talk number ${i}.` })
  first.close()
  const memory = memoryOf(t, {}, path)
  assert.deepEqual(words(await memory.followUps({ taskKey: 'me' })), ['Send Lin the reading list.'])
  memory.close()
})

test('a follow-up waits for its day, is quiet for a while once it was brought up, and leaves how it ended', async (t) => {
  const memory = memoryOf(t)
  const quarrel = await memory.remember({ ...chat, content: 'Shouted at the landlord on the phone.' })
  const deposit = await memory.remember({ ...chat, content: 'The landlord still owes the deposit.', followUp: true, from: [quarrel.id] })
  const interview = await memory.remember({ ...chat, content: 'How did the interview go?', followUp: new Date(Date.UTC(2026, 5, 5)) })
  const due = async (more: Omit<FollowUpQuery, 'taskKey'> = {}) => ids(await memory.followUps({ taskKey: 'me', ...more }))
  assert.deepEqual([await due(), await due({ all: true })], [[deposit.id], [interview.id, deposit.id]])
  assert.deepEqual(await due({ all: true, where: (e) => e.content.includes('landlord') }), [deposit.id])
  assert.equal((await memory.recall({ taskKey: 'me', query: 'interview' })).items[0]?.id, interview.id, 'asked about, it is there before')

  memory.pass(4)
  assert.deepEqual(await due(), [interview.id, deposit.id], 'the one with a day comes first')
  assert.equal(await memory.raised(deposit.id, { taskKey: 'me' }), true)
  assert.deepEqual([await due(), await due({ quietDays: 0 })], [[interview.id], [interview.id, deposit.id]])
  assert.deepEqual(await due({ quietDays: (e) => (e.content.includes('landlord') ? 0 : 30) }), [interview.id, deposit.id], 'or each for as long as the application says')
  assert.deepEqual(await due({ quietDays: Infinity }), [interview.id])
  memory.pass(4)
  assert.deepEqual(await due(), [interview.id, deposit.id], 'what was never brought up goes first')

  const paid = await memory.remember({ ...chat, content: 'They paid it back.', supersedes: [deposit.id] })
  assert.equal(await memory.end(interview.id, { taskKey: 'me', reason: 'The post is gone.' }), true)
  assert.deepEqual([await due({ all: true }), await memory.raised(deposit.id, { taskKey: 'me' })], [[], false])
  const past = (await memory.recall({ taskKey: 'me', query: 'interview', validity: 'history' })).items[0]
  assert.deepEqual([past?.validity?.endedReason, past?.followUp], ['The post is gone.', undefined])
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'shouted' })).items), [quarrel.id, paid.id], 'what left it open leads to how it ended')
  assert.deepEqual(ids((await memory.retrace({ taskKey: 'me', id: quarrel.id }))[0]?.items), [quarrel.id, deposit.id, paid.id])
})

test('a follow-up can wait for a day by the clock of the computer', async (t) => {
  let now = new Date(2026, 2, 8, 23, 59)
  const memory = openMemory(':memory:', { now: () => now })
  t.after(() => memory.close())
  await memory.remember({ ...chat, content: 'Dentist at nine.', followUp: '2026-03-09' })
  assert.equal((await memory.followUps({ taskKey: 'me' })).length, 0)
  now = new Date(2026, 2, 9)
  assert.equal((await memory.followUps({ taskKey: 'me' })).length, 1)
  for (const followUp of ['next week', '2026-02-31', '']) await assert.rejects(memory.remember({ ...chat, content: 'Dentist.', followUp }), RangeError)
  assert.equal((await memory.count('me')).entries, 1)
})

test('said again while it is open a follow-up is one, for two reasons it is two, and over it opens anew', async (t) => {
  const memory = memoryOf(t)
  const day = new Date(Date.UTC(2026, 6, 1))
  const [parcel, rehearsal] = [await memory.remember({ ...chat, content: '寄了包裹' }), await memory.remember({ ...chat, content: '等小江回复' })]
  const wait = (more = {}) => memory.remember({ ...chat, content: '等小江回复', followUp: true, ...more })
  const first = await wait({ followUp: day })
  assert.notEqual(first.id, rehearsal.id, 'an event told in the same words is not the follow-up')
  assert.equal((await wait({ from: [rehearsal.id] })).id, first.id, 'told without its reason, it takes the one it is said again with')
  const second = await wait({ from: [parcel.id] })
  assert.notEqual(second.id, first.id)
  assert.equal((await wait({ from: [rehearsal.id] })).id, first.id)
  assert.deepEqual((await memory.followUps({ taskKey: 'me', all: true })).find((i) => i.id === first.id)?.followUp?.from, day, 'and it keeps its day')

  await memory.end(first.id, { taskKey: 'me', reason: 'He called.' })
  await memory.end(second.id, { taskKey: 'me', reason: 'It arrived.' })
  assert.equal((await memory.expand(rehearsal.id)).items[0]?.validity, undefined)
  assert.ok(![first.id, second.id].includes((await wait()).id))

  const told = await wait({ occurrence: 'm8' })
  assert.equal((await wait({ occurrence: 'm8' })).id, told.id)
  await memory.end(told.id, { taskKey: 'me', reason: 'He called.' })
  await assert.rejects(wait({ occurrence: 'm8' }), /is over/, 'a message told again does not open it')
})

test('an entry is found by any wording it was given, by its words or by its meaning', async (t) => {
  const embedder: Embedder = { model: 'stand-in', embed: async (texts) => texts.map((s) => [Number(/car|auto/i.test(s)), Number(/insur|cover/i.test(s)), 0.1]) }
  const memory = memoryOf(t, { embedder })
  const write = { taskKey: 'me', scope: 'cards', content: 'Ask before you move somebody’s window.' }
  const card = await memory.remember({ ...write, foundBy: ['I will just bring it to the front', '顺手把它置顶了'] })
  for (let i = 0; i < 20; i++) await memory.remember({ ...chat, content: `I brought number ${i} along.` })
  const found = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items
  assert.deepEqual([(await found('bring it to the front'))[0]?.id, (await found('先置顶再说'))[0]?.id], [card.id, card.id])
  assert.ok((await found('置顶')).every((i) => i.content === undefined && i.headline.length > 0 && i.scope !== ''), 'the wordings are no entries themselves')
  assert.equal((await memory.count('me')).entries, 21)

  await memory.remember({ ...write, foundBy: ['car insurance'] })
  assert.equal((await found('does my auto have cover'))[0]?.id, card.id)
  assert.notEqual((await found('置顶'))[0]?.id, card.id, 'the old wordings are gone')
  assert.equal(await memory.forget('me', 'cards'), 1)
  assert.ok(!ids(await found('car insurance'))!.includes(card.id))
  assert.equal((await memory.count('me')).entries, 20)
})

test('it can be told where the entries come from, and how recent each source is', async (t) => {
  const memory = memoryOf(t)
  await memory.remember({ ...chat, content: 'One.', source: 'letters', at: on(2) })
  await memory.remember({ ...chat, content: 'Two.', source: 'letters', at: on(9) })
  await memory.remember({ ...chat, content: 'Three.', metadata: { source: 'diary', at: '2026-03-04' } })
  await memory.remember({ taskKey: 'me', scope: 'notes', content: 'Four.' })
  const sources = await memory.sources('me')
  assert.deepEqual(sources.map((s) => [s.scope, s.source, s.entries]), [['notes', undefined, 1], ['chat', 'letters', 2], ['chat', 'diary', 1]])
  assert.deepEqual(sources.slice(1).map((s) => s.latest), [on(9), new Date('2026-03-04')])
  assert.equal((await memory.sources('me', 'notes')).length, 1)
})

test('what is written again from the same entries is known to rest on what they became', async (t) => {
  const memory = memoryOf(t)
  const five = await memory.remember({ ...chat, content: 'The gate closes at five.' })
  const plan = { ...chat, content: 'We have to leave by four.', from: [five.id] }
  const { id } = await memory.remember(plan)
  const changed = async () => (await memory.expand(id)).items[0]!.changed
  assert.equal(await changed(), undefined)
  await memory.remember({ ...chat, content: 'The gate closes at six.', supersedes: [five.id] })
  assert.deepEqual(await changed(), [five.id])
  await memory.remember(plan)
  assert.equal(await changed(), undefined)
})

test('what is corrected ended when the correction was said, however late that is written down', async (t) => {
  const memory = memoryOf(t)
  const five = await memory.remember({ ...chat, content: 'The gate closes at five.', at: on(1) })
  const six = await memory.remember({ ...chat, content: 'The gate closes at six.', at: on(5), supersedes: [five.id] })
  const early = await memory.remember({ ...chat, content: 'The gate closes at seven.', at: on(3), supersedes: [six.id] })
  const gate = async (validity: Date) => ids((await memory.recall({ taskKey: 'me', query: 'gate', validity, lens: 'lookup' })).items)
  assert.deepEqual([await gate(on(4)), await gate(on(6))], [[five.id], [six.id]])
  const { items: [now] } = await memory.recall({ taskKey: 'me', query: 'gate' })
  assert.deepEqual([now?.id, now?.earlier?.map((e) => e.id), now?.earlier?.[1]?.end], [early.id, [six.id, five.id], on(5)])
  assert.ok(now!.earlier![0]!.end > on(20), 'said before what it replaces began, it holds from now')
})

test('pruning keeps an open follow-up, and what another entry came from', async (t) => {
  const memory = memoryOf(t)
  const heard = await memory.remember({ ...chat, content: 'The plumber is called Otto.' })
  const settled = await memory.remember({ ...chat, content: 'Otto comes on Monday.', from: [heard.id] })
  const call = await memory.remember({ ...chat, content: 'Call the clinic.', followUp: true })
  await memory.remember({ ...chat, content: 'It rained.' })
  assert.equal(await memory.prune('me', { below: 0, before: new Date('2030-01-01') }), 2)
  assert.deepEqual((await memory.recall({ taskKey: 'me', lens: 'lookup' })).items.map((i) => i.id).toSorted(), [heard.id, call.id])
  assert.deepEqual((await memory.expand(settled.id)).items, [])
})

/** As much of a file of the .NET library as this package reads. Its triggers index every entry alike. */
const dotnet = `
CREATE TABLE lyntai_memory_position (engine TEXT PRIMARY KEY, position REAL NOT NULL);
CREATE TABLE lyntai_memory_node (id INTEGER PRIMARY KEY AUTOINCREMENT, engine TEXT NOT NULL, task_key TEXT NOT NULL, scope TEXT NOT NULL, headline TEXT NOT NULL,
  content TEXT NOT NULL, content_hash TEXT NOT NULL, grade INTEGER NOT NULL, metadata TEXT NULL, created_at TEXT NOT NULL, last_recalled_position REAL NOT NULL,
  recall_count INTEGER NOT NULL DEFAULT 0, stability REAL NOT NULL, salience REAL NOT NULL DEFAULT 1, valid_from TEXT NULL, valid_to TEXT NULL, superseded_by INTEGER NULL,
  superseded_at TEXT NULL, ended_reason TEXT NULL, revision INTEGER NOT NULL DEFAULT 0, recheck TEXT NULL, confirmed_at TEXT NULL, occurrence TEXT NULL);
CREATE TABLE lyntai_memory_edge (from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT '', weight REAL NOT NULL, strengthened_position REAL NOT NULL, connects INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (from_id, to_id, kind));
CREATE TABLE lyntai_memory_node_meta (node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (node_id, key));
CREATE TRIGGER lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node WHEN new.metadata IS NOT NULL BEGIN
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j; END;
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5(headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE TRIGGER lyntai_memory_node_ai AFTER INSERT ON lyntai_memory_node BEGIN INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content); END;
CREATE TRIGGER lyntai_memory_node_ad AFTER DELETE ON lyntai_memory_node BEGIN INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content); END;`

/** What two samples of the .NET library wrote: experiences, how they felt, and what was not settled. */
test('experiences, feelings and open matters that the .NET library wrote are known for what they are', async (t) => {
  const path = fileIn(t)
  const file = new DatabaseSync(path)
  file.exec(dotnet)
  const said = (at: string) => `2026-03-${at}T21:00:00.0000000+08:00`
  // the library's key of a scene: when, in its own ticks, where, and the story
  const key = sha256(`${BigInt(Date.parse(said('02'))) * 10_000n + 621_355_968_000_000_000n}:6:chat/2话剧`)
  const rows: [number, string, Record<string, string>, string | null, string | null, string | null][] = [
    [1, '怕忘词', { thread: '话剧', 'moment.at': said('02'), 'moment.source': 'chat/2', 'moment.felt': '声音有点抖' }, null, null, key],
    [2, '今天很顺', { thread: '话剧', 'moment.at': said('07'), 'moment.source': 'chat/7' }, null, null, null],
    [3, '整个会话里的闲话', { thread: '话剧' }, null, null, null],
    [4, '那我们就用新的入口', { at: said('09'), kind: 'owner', thread: 's1' }, null, null, null],
    [5, '定了入口', { at: said('10'), kind: 'event', story: '入口', 'moment.at': said('10'), 'moment.source': 's1' }, null, null, null],
    [6, '等小江回复', { kind: 'matter' }, 'open-matter;from=2026-03-06T00:00:00.0000000+00:00', '2026-05-31 10:00:00+00:00', 'open-matter/0123'],
    [7, '还没和好', { kind: 'matter' }, 'open-matter', null, 'open-matter/m1'],
    [8, '密钥每月换', {}, 'run: check-key', null, null],
  ]
  file.exec(`INSERT INTO lyntai_memory_position VALUES ('mind', 8)`)
  for (const [id, content, metadata, recheck, confirmed, occurrence] of rows) {
    file.prepare(`INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at,
      last_recalled_position, stability, recheck, confirmed_at) VALUES (?, 'mind', 'me', 'chat', ?, ?, ?, ?, 1, ?, '2026-05-01 10:00:00+00:00', 0, 20, ?, ?)`)
      .run(id, content, content, occurrence ? `${sha256(content)}:${sha256(occurrence)}` : sha256(content), occurrence, JSON.stringify(metadata), recheck, confirmed)
  }
  for (const [a, b, kind] of [[5, 4, 'same-story'], [4, 5, 'same-story'], [7, 2, 'left-open-by']]) {
    file.prepare('INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position) VALUES (?, ?, ?, 1, 0)').run(a!, b!, kind!)
  }
  file.close()

  const memory = memoryOf(t, { engine: 'mind', beside: { feeling: 3 } }, path)
  const play = (await memory.retrace({ taskKey: 'me', query: '忘词' }))[0]!
  assert.deepEqual([play.name, words(play.items)], ['话剧', ['怕忘词', '今天很顺', '还没和好']])
  assert.deepEqual([play.items[0]!.note, play.items[0]!.source, play.items[0]!.at], ['声音有点抖', 'chat/2', new Date(said('02'))])
  assert.deepEqual(told(await memory.retrace({ taskKey: 'me', id: 4 })), [['入口', ['那我们就用新的入口', '定了入口'], 0]])
  assert.deepEqual((await memory.stories('me')).map((s) => s.name), ['入口', '话剧'])
  assert.deepEqual(ids(await memory.followUps({ taskKey: 'me' })), [7], 'the other was brought up yesterday')
  assert.deepEqual((await memory.followUps({ taskKey: 'me', all: true })).map((i) => [i.id, i.followUp?.from, i.followUp?.raised]),
    [[7, undefined, undefined], [6, new Date('2026-03-06'), new Date('2026-05-31T10:00:00Z')]])
  assert.equal((await memory.remember({ ...chat, content: '怕忘词', story: '话剧', at: new Date(said('02')), source: 'chat/2' })).id, 1, 'told again it is the same scene')
  assert.equal((await memory.remember({ ...chat, content: '还没和好', followUp: true })).id, 7, 'and the same matter')

  // what is no fact is kept apart in such a file as well, and what is forgotten leaves it
  await memory.remember({ ...chat, content: '心里踏实多了', kind: 'feeling', from: [2] })
  assert.deepEqual([(await memory.recall({ taskKey: 'me', query: '踏实多了', lens: 'lookup' })).items, words((await memory.recall({ taskKey: 'me', query: '踏实多了', detail: 'full' })).beside)], [[], ['心里踏实多了']])
  assert.equal(await memory.forget('me'), 9)
  memory.close()
  const left = readFileSync(path)
  for (const word of ['怕忘词', '踏实', '实多了']) assert.equal(left.includes(word), false)
})

test('that one gave way to another is a story, found by the words of either', async (t) => {
  const memory = memoryOf(t), home = { taskKey: 'me', scope: 'home' }
  for (const [old, now, before, after] of [['I live in Paris.', 'I live in Berlin.', 'Paris', 'Berlin'], ['大门五点关。', '大门六点关。', '五点', '六点']] as const) {
    const { id } = await memory.remember({ ...home, content: old })
    await memory.remember({ ...home, content: now, supersedes: [id] })
    for (const query of [before, after]) assert.deepEqual((await memory.retrace({ taskKey: 'me', query })).map((s) => s.items.map((i) => i.content)), [[old, now]], query)
  }
  await memory.remember({ ...home, content: 'Rome is far.' })
  assert.deepEqual([await memory.retrace({ taskKey: 'me', query: 'Rome' }), await memory.stories('me')], [[], []])
})

test('a follow-up is one until the day another takes its place', async (t) => {
  let now = new Date('2026-05-01T12:00:00Z')
  const home = { taskKey: 'me', scope: 'home' }
  const memory = openMemory(':memory:', { now: () => now }), { id } = await memory.remember({ ...home, content: 'Call back.', followUp: '2026-04-01' })
  t.after(() => memory.close())
  await memory.remember({ ...home, content: 'From June on the office calls.', supersedes: [id], validFrom: new Date('2026-06-01') })
  const due = async () => (await memory.followUps({ taskKey: 'me', where: (e) => e.followUp !== undefined })).map((i) => [i.id, i.followUp?.from !== undefined])
  assert.deepEqual([await due(), (await memory.expand(id)).items[0]?.followUp !== undefined], [[[id, true]], true])
  now = new Date('2026-06-02')
  assert.deepEqual([await due(), (await memory.expand(id)).items[0]?.followUp], [[], undefined])
})
