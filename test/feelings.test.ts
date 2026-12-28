// A topic leads back to how something felt and how that changed, long after it is over. How strongly it was felt selects nothing.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { compositeMemory } from '../src/core/composite.ts'
import type { MemoryEngine } from '../src/core/engine.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../src/core/errors.ts'
import { defaultParts } from '../src/core/factory.ts'
import { graphMemory, type GraphOptions, type GraphParts } from '../src/core/graph/engine.ts'
import { lexicalMemory } from '../src/core/lexical.ts'
import type { Embedder } from '../src/core/models.ts'
import type { Lens } from '../src/core/policies/contracts.ts'
import { lexicalSeeds, semanticSeeds, sequenceLinking, similarityLinking, subjectLinking, subjectSeeds, threadLinking, kindWeighted } from '../src/core/policies/index.ts'
import type { DeclaredLink, MemoryRef, MemoryWrite } from '../src/core/records.ts'
import type { EntryStore } from '../src/core/store.ts'
import { memoryVectors } from '../src/core/vectors.ts'
import { walkEngine } from '../src/core/walk.ts'
import { feelingLenses, feelingTool, feelingWander, renderMoments, type FeelingWander, type Moment } from '../src/feelings.ts'
import { fileGraph } from '../src/stores/files/index.ts'
import { memoryGraph, memoryWords } from '../src/stores/memory.ts'
import { sqliteStores } from '../src/stores/sqlite/index.ts'
import { folder } from './help.ts'

const play = ['下周末演出，我怕到时候忘词', '又梦见站在台上一个字都想不起来', '今天彩排一句都没卡', '有点期待周末了', '演完了，灯亮起来的时候很安静', '戏服洗好还给剧团了']

interface Session {
  engine: MemoryEngine
  feelings: FeelingWander
}
/** An engine as an application has it, whose entries are threaded by the key that the recipe reads. */
function session({ store = memoryGraph(), threadKey, linkedBy = threadKey ?? 'thread', options, parts, lenses = feelingLenses }: { store?: EntryStore; threadKey?: string; linkedBy?: string; options?: GraphOptions; parts?: GraphParts; lenses?: Record<string, Lens> } = {}): Session {
  const linking = [similarityLinking(), subjectLinking(), sequenceLinking(), threadLinking({ key: linkedBy })]
  const engine = compositeMemory('companion', [graphMemory('companion/graph', store, options, { ...defaultParts(), lenses, linking, ...parts })])
  return { engine, feelings: feelingWander(engine, threadKey === undefined ? {} : { threadKey }) }
}
async function over<T>(store: EntryStore, work: (host: Session) => Promise<T>): Promise<T> {
  try { return await work(session({ store })) } finally { await store.close?.() }
}

const two = (n: number) => String(n).padStart(2, '0')
const on = (day: number, time = '21:00:00', month = 3) => `2026-${two(month)}-${two(day)}T${time}+08:00`
const say = (content: string, more: Partial<MemoryWrite> = {}): MemoryWrite => ({ taskKey: 'me', scope: 'chat', content, ...more })
const topic = (query: string, limit?: number) => ({ taskKey: 'me', scope: 'chat', query, ...(limit !== undefined && { limit }) })
const wordsOf = (moments: readonly Moment[]) => moments.map(({ words }) => words)
const about = async ({ feelings }: Session, query: string, maxItems = 12) => wordsOf(await feelings.about(topic(query), { maxItems }))
const from = ({ feelings }: Session, reference: MemoryRef, maxItems = 12) => feelings.from(reference, { taskKey: 'me', maxItems })
const count = <T>(all: readonly T[], isOne: (one: T) => boolean) => all.filter(isOne).length

/** The play from dread to the returned costume, with other talk and another worry written between. */
async function tell({ engine, feelings }: Session): Promise<void> {
  const days = [2, 4, 7, 8, 14, 20]
  for (const [i, words] of play.entries()) {
    await feelings.keep(say(words), { thread: 'play', at: on(days[i]!), source: `chat/${days[i]}` })
    // two moments that are written back to back are linked twice, by thread and by order
    if (i === 2) continue
    await engine.remember(say(`闲聊 ${i}`))
    if (i === 1) await feelings.keep(say('面试怕说错话'), { thread: 'interview', at: on(5), source: 'chat/5' })
  }
}

for (const [query, what] of [['演出', 'where it began'], ['戏服', 'a flat remark after it was all over']] as const) {
  test(`any moment of something long over leads to all of it in order: ${what}`, async (t) => {
    const file = join(folder(t), 'companion.db')
    await over(sqliteStores(file).graph, async (host) => {
      await tell(host)
      for (let i = 0; i < 60; i++) await host.engine.remember(say(`后来的闲聊 ${i}`))
    })
    await over(sqliteStores(file).graph, async ({ feelings }) => {
      const moments = await feelings.about(topic(query), { maxItems: 12 })
      assert.deepEqual(wordsOf(moments), play)
      assert.deepEqual(moments.map(({ at }) => at?.getUTCDate()), [2, 4, 7, 8, 14, 20])
      assert.equal(moments.at(-1)?.source, 'chat/20')
      assert.equal(count(moments, ({ item }) => item.reach === undefined), 1, 'one matched, and the rest were reached')
    })
  })
}

for (const [lens, maxItems, ofThePlay, other] of [['wander', undefined, 2, 0], ['wander', 12, 6, 6], ['feeling-wander', 12, 6, 0]] as const) {
  test(`what a walk from the first worry reaches by ${lens}, with ${maxItems ?? 'the usual number of'} entries at most: ${ofThePlay} of the play and ${other} others`, async () => {
    const host = session()
    await tell(host)
    let reached: string[] = []
    for await (const { items } of walkEngine(host.engine, topic('演出'), { lens, ...(maxItems !== undefined && { maxItems }) })) reached = items.map((item) => host.feelings.read(item).words)
    assert.deepEqual([count(reached, (words) => play.includes(words)), count(reached, (words) => !play.includes(words))], [ofThePlay, other])
  })
}

for (const isSqlite of [true, false]) {
  test(`the same words are a moment for each time, source and thread, and a retry adds none, ${isSqlite ? 'in SQLite' : 'in files'}`, async (t) => {
    const words = '我好高兴。', place = folder(t), open = () => (isSqlite ? sqliteStores(join(place, 'companion.db')).graph : fileGraph(place)), [early, late] = [on(2, '14:00:00'), on(2, '14:00:22')]
    const said = [
      { thread: 'art', at: early, source: 'm5' },
      // the next message, within the minute
      { thread: 'trip', at: late, source: 'm6' },
      // one instant, another source
      { thread: 'art', at: early, source: 'm7' },
      // one source, another instant
      { thread: 'art', at: late, source: 'm5' },
      // one message, about something else too
      { thread: 'trip', at: early, source: 'm5' },
    ]
    await over(open(), async ({ feelings }) => {
      for (const how of said) await feelings.keep(say(words), how)
      for (const how of said) await feelings.keep(say(words), { ...how, at: new Date(how.at).toISOString() })
    })
    await over(open(), async ({ engine, feelings }) => {
      const moments = await feelings.about(topic('高兴', 20), { maxItems: 20 }), { items: looked } = await engine.recall({ ...topic('高兴', 20), detail: 'full', lens: 'lookup' })
      const told = (all: { thread?: string; at?: string | Date; source?: string }[]) => all.map(({ thread, at, source }) => `${thread} ${new Date(at!).toISOString()} ${source}`).sort()
      assert.deepEqual(told(moments), told(said))
      assert.deepEqual(looked.map((item) => [item.headline, item.content]), said.map(() => [words, words]))
      assert.equal(renderMoments(moments).split('\n').length, 1 + said.length, 'alike in their words, never on their line')
    })
  })
}

test('a key that the host states is the moment, so its notes can be put right', async () => {
  const { feelings } = session(), said = say('我好高兴。', { occurrence: 'm5/1' })
  await feelings.keep(said, { thread: 'trip', at: on(2), source: 'm5' })
  await feelings.keep(said, { thread: 'art', at: on(3), source: 'm5', felt: '笑出声' })
  await feelings.keep({ ...said, occurrence: 'm5/2' }, { thread: 'art', at: on(3), source: 'm5' })
  const moments = await feelings.about(topic('高兴'), { maxItems: 10 })
  assert.deepEqual(moments.map(({ item, thread, at, felt }) => [item.occurrence, thread, at, felt]).sort(), [['m5/1', 'art', new Date(on(3)), '笑出声'], ['m5/2', 'art', new Date(on(3)), undefined]])
})

test('an ordinary entry keeps its place in its thread when a moment is said in its words', async (t) => {
  await over(sqliteStores(join(folder(t), 'companion.db')).graph, async (host) => {
    const { engine, feelings } = host, plain = (content: string) => engine.remember(say(content, { metadata: { thread: 'art', lang: 'zh' } })), whole = ['颜料买回来了', '我好高兴。', '画完了']
    await plain('颜料买回来了')
    await plain('我好高兴。')
    await feelings.keep(say('我好高兴。'), { thread: 'trip', at: on(2), source: 'm6' })
    await feelings.keep(say('画完了'), { thread: 'art', at: on(3), source: 'm9' })

    const moments = await feelings.about(topic('颜料'), { maxItems: 10 }), [, second] = moments
    assert.deepEqual(wordsOf(moments), whole)
    assert.deepEqual([second?.thread, second?.item.metadata?.lang, second?.at, second?.item.occurrence], ['art', 'zh', undefined, undefined])
    assert.deepEqual((await feelings.about(topic('高兴'), { maxItems: 10 })).filter(({ words }) => words === '我好高兴。').map(({ thread }) => thread).sort(), ['art', 'trip'])
    assert.deepEqual(await about(host, '画完了'), whole, 'asked about from its end, it still reads from its start')
  })
})

for (const lens of ['lookup', undefined]) {
  test(`an ordinary recall ${lens === undefined ? '' : `by ${lens} `}finds the exact words with their day and source`, async () => {
    const host = session(), said = '她说：“忘词也没事”\n然后抱了我一下  '
    await tell(host)
    await host.feelings.keep(say(said, { metadata: { lang: 'zh' } }), { thread: 'play', at: on(9), source: 'voice/77', felt: '松了口气' })
    const { items: [hit, ...others] } = await host.engine.recall({ ...topic('抱了我一下', 1), detail: 'full', lens }), moment = host.feelings.read(hit!)
    assert.deepEqual([moment.words, moment.at, moment.offset, moment.thread, moment.source, moment.felt, others], [said, new Date(on(9)), 480, 'play', 'voice/77', '松了口气', []])
    assert.deepEqual([hit?.content, hit?.headline], [said, said.replaceAll('\n', ' ').trim()], 'the notes are in neither')
    assert.equal(hit?.metadata?.lang, 'zh', 'the metadata of the host is kept beside those of the recipe')
  })
}

test('what a model looks back on says when it was', async () => {
  const host = session(), tool = feelingTool(host.feelings, { name: 'companion_look_back', place: () => ({ taskKey: 'me', scope: 'chat' }), maxItems: 12 })
  await tell(host)
  const lines = (await tool.run('{"topic":"戏服"}')).split('\n')
  assert.equal(lines.length, 1 + play.length)
  assert.equal(lines[1], `- 2026-03-02 21:00 ${play[0]} (play; chat/2)`)
  assert.equal(await tool.run({ topic: ' 戏服 ' }), lines.join('\n'))
  assert.match(await tool.run('{"topic":"潜水"}'), /nothing kept/)
  for (const unusable of ['', '[]', '{}', '{"topic":7}', '{"topic":" "}']) assert.ok(JSON.parse(await tool.run(unusable)).error, unusable)
})

test('feeling and its strength choose nothing', async () => {
  const told = async (felt?: string) => {
    const host = session(), { feelings } = host
    await feelings.keep(say('演出的票订好了'), { thread: 'play', at: on(1), source: 'a', felt })
    await feelings.keep(say('演出取消了'), { thread: 'other', at: on(2), source: 'b', felt: felt === undefined ? '崩溃大哭' : undefined })
    await feelings.keep(say('退了票'), { thread: 'other', at: on(3), source: 'c' })
    return about(host, '演出')
  }
  const plain = await told()
  assert.equal(plain.length, 3)
  assert.deepEqual(await told('激动得发抖'), plain)
})

test('every match is followed, however many there are', async () => {
  const host = session()
  for (let month = 1; month <= 6; month++) for (const words of [`${month}月的演出`, `${month}月散场了`]) await host.feelings.keep(say(words), { thread: `play-${month}`, at: on(month), source: 'chat' })
  assert.equal((await about(host, '演出', 20)).length, 12)
})

test('with vectors a topic that no word holds is found, and mere likeness is not followed', async () => {
  // to go on a stage is near the dream of standing on one, which is as near to something about the ceiling
  const embedder: Embedder = { model: 'stage', embed: async (texts) => texts.map((text) => (text.includes('登台') ? [1, 0, 0] : text.includes('站在台上') ? [0.8, 0.6, 0] : text.includes('天花板') ? [0.28, 0.96, 0] : [0, 0, 1])) }
  const vectors = memoryVectors(), host = session({ parts: { embedder, vectors, seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors }), subjectSeeds()] } })
  await tell(host)
  await host.feelings.keep(say('盯着天花板睡不着'), { thread: 'sleep', at: on(21), source: 'chat/21' })
  const moments = await host.feelings.about(topic('登台', 1), { maxItems: 12 })
  assert.deepEqual(wordsOf(moments), play)
  assert.deepEqual(wordsOf(moments.filter(({ item }) => item.reach === undefined)), [play[1]])
})

test('moments that are written late still read in the order they happened', async () => {
  const host = session()
  for (const [words, day] of [['演出结束了', 14], ['怕忘词', 2], ['彩排顺利', 7]] as const) await host.feelings.keep(say(words), { thread: 'play', at: on(day), source: 'diary' })
  assert.deepEqual(await about(host, '演出'), ['怕忘词', '彩排顺利', '演出结束了'])
})

test('what a moment brought back is reached with its own thread, after that of the topic', async () => {
  const { feelings } = session()
  await feelings.keep(say('报名了朗诵'), { thread: 'school', at: '2019-05-20T08:00:00+08:00', source: 'diary/1' })
  const { reference: school } = await feelings.keep(say('小学汇报卡住了，台下都笑了'), { thread: 'school', at: '2019-06-01T08:00:00+08:00', source: 'diary/2' })
  await feelings.keep(say('下周末演出，我怕到时候忘词', { links: [{ to: school, kind: 'reminds-of' }] }), { thread: 'play', at: on(2), source: 'chat/1' })
  await feelings.keep(say('今天很顺'), { thread: 'play', at: on(7), source: 'chat/2' })
  const moments = await feelings.about(topic('忘词'), { maxItems: 10 })
  assert.deepEqual(wordsOf(moments), ['下周末演出，我怕到时候忘词', '今天很顺', '报名了朗诵', '小学汇报卡住了，台下都笑了'])
  assert.equal(moments.at(-1)?.item.reach?.kind, 'reminds-of')
})

// The question holds no word of the play, and neither does the one entry it matches. An open wander gets from there to a scene, by
// what was written next to it or by a link that somebody stated, and the reference of the scene opens the rest.
for (const [isStated, along] of [[false, 'precedes'], [true, 'reminds-of']] as const) {
  test(`a scene that an open wander came upon by '${along}' opens the whole of it by its reference`, async (t) => {
    const stray = '下雨没带伞', file = join(folder(t), 'companion.db')
    await over(sqliteStores(file).graph, async ({ engine, feelings }) => {
      let scene: MemoryRef | undefined
      for (const [i, words] of play.entries()) {
        const kept = await feelings.keep(say(words), { thread: 'play', at: on(2 + i), source: `chat/${2 + i}` })
        if (i === 3) scene = kept.reference
        await engine.remember(say(i === 2 && !isStated ? stray : `闲聊 ${i}`))
      }
      for (let i = 0; i < 20; i++) await engine.remember(say(`后来的闲聊 ${i}`))
      if (isStated) await engine.remember(say(stray, { links: [{ to: scene!, kind: along }] }))
    })
    await over(sqliteStores(file).graph, async (host) => {
      let walked: Moment[] = []
      for await (const { items } of walkEngine(host.engine, { ...topic('下雨'), lens: 'wander' }, { maxItems: 12 })) walked = items.map(host.feelings.read)
      const met = walked.find(({ thread }) => thread !== undefined)!, whole = await from(host, met.item.reference)
      assert.deepEqual(wordsOf(walked.filter(({ item }) => item.reach === undefined)), [stray], 'all that the question itself matched')
      assert.ok(walked.some(({ thread, words }) => thread === undefined && words.includes('闲聊')), 'the wander stays as open as it was')
      assert.deepEqual([met.words, met.item.reach?.kind], [play[3], along])
      assert.deepEqual(wordsOf(whole), play, 'and none of that small talk is in it')
      assert.deepEqual([whole.at(-1)?.at, whole.at(-1)?.source], [new Date(on(7)), 'chat/7'])
      if (!isStated) assert.deepEqual(await about(host, '下雨'), [stray], 'by topic alone the play is out of reach')
    })
  })
}

test('what is opened is that entry, where its words would find another', async () => {
  const host = session(), keep = async (words: string, thread: string, i: number) => (await host.feelings.keep(say(words), { thread, at: on(i), source: `m${i}` })).reference
  await keep('颜料买回来了', 'art', 1)
  await keep('我好高兴。', 'art', 2)
  await keep('票订好了', 'trip', 3)
  assert.deepEqual(wordsOf(await from(host, await keep('我好高兴。', 'trip', 4))), ['票订好了', '我好高兴。'])
  assert.equal((await about(host, '我好高兴。')).length, 4)
})

const isInOrder = (moments: readonly Moment[]) => moments.every(({ thread, at }, i) => { const before = moments[i - 1]; return !before || before.thread !== thread || before.at! <= at! })

for (const [maxItems, ofThePlay, linked] of [[3, 3, 0], [6, 6, 0], [8, 6, 2], [20, 6, 10]] as const) {
  test(`its own thread is whole before what is linked to it takes a place: ${ofThePlay} and ${linked} of ${maxItems}`, async () => {
    const host = session(), school: MemoryRef[] = [], scenes: MemoryRef[] = []
    for (let i = 1; i <= 10; i++) school.push((await host.feelings.keep(say(`小学汇报 ${i}`), { thread: 'school', at: on(i), source: 'diary' })).reference)
    for (const [i, words] of play.entries()) scenes.push((await host.feelings.keep(say(words, i === 4 ? { links: [{ to: school[4]!, kind: 'reminds-of' }] } : {}), { thread: 'play', at: on(11 + i), source: 'chat' })).reference)
    const moments = await from(host, scenes[4]!, maxItems)
    assert.deepEqual([count(moments, ({ thread }) => thread === 'play'), count(moments, ({ thread }) => thread === 'school')], [ofThePlay, linked])
    assert.deepEqual([moments.slice(0, ofThePlay).every(({ thread }) => thread === 'play'), isInOrder(moments), wordsOf(moments).includes(play[4]!)], [true, true, true])
  })
}

test('the budget of a host on an expansion is not spent on other threads before its own', async () => {
  const host = session({ options: { expandCharBudget: 60 } }), scenes: MemoryRef[] = []
  for (let i = 0; i < 5; i++) scenes.push((await host.feelings.keep(say(`排练第 ${i} 天`), { thread: 'play', at: on(1 + i), source: 'chat' })).reference)
  for (let i = 0; i < 12; i++) await host.feelings.keep(say(`另一件事里说的一句比较长的话 ${i}`, { links: [{ to: scenes[2]!, kind: 'reminds-of', symmetric: true }] }), { thread: `other-${i}`, at: on(10 + i), source: 'chat' })
  assert.equal(count(await from(host, scenes[2]!, 5), ({ thread }) => thread === 'play'), 5)
})

// A host whose engine threads whole sessions by `thread`, which run across many things, while the recipe reads `story`, and whose
// lens follows only the relations that the host states.
const stated = ['same-colleague', 'same-topic', 'same-matter']
const ownLens = () => session({ threadKey: 'story', linkedBy: 'thread', lenses: { 'feeling-wander': { ...feelingLenses['feeling-wander'], traversal: kindWeighted(Object.fromEntries(stated.map((kind) => [kind, 1])), { otherKinds: 0 }) } } })
const inSession = (thread: string, content: string, links: DeclaredLink[] = []) => say(content, { metadata: { thread }, links })

for (const maxItems of [40, 13]) {
  test(`words from a long old session open what the lens of the host relates and none of the session, ${maxItems} at most`, async () => {
    const host = ownLens(), { engine } = host, remember = async (write: MemoryWrite) => (await engine.remember(write)).reference
    for (let i = 0; i < 30; i++) await remember(inSession('old', `会话里的别的事 ${i}`))
    const words = await remember(inSession('old', '灯箱又装反了'))
    for (let i = 30; i < 60; i++) await remember(inSession('old', `会话里的别的事 ${i}`))
    let before = words
    for (let i = 0; i < 12; i++) {
      before = await remember(inSession(`later-${i}`, `展台 ${i}`, [{ to: before, kind: stated[i % 3]!, symmetric: true }]))
      await remember(inSession(`later-${i}`, `当天的别的事 ${i}`))
    }
    assert.deepEqual(wordsOf(await from(host, words, maxItems)), ['灯箱又装反了', ...Array.from({ length: 12 }, (_, i) => `展台 ${i}`)])
  })
}

for (const [maxItems, ofTheStory, related] of [[3, 3, 0], [5, 5, 0], [7, 5, 2], [40, 5, 4]] as const) {
  test(`what the key of the host groups is whole before what its lens relates to it: ${ofTheStory} and ${related} of ${maxItems}`, async () => {
    const host = ownLens(), { engine, feelings } = host, booth: MemoryRef[] = []
    for (let i = 0; i < 5; i++) {
      booth.push((await feelings.keep(inSession('old', `展台 ${i}`, booth.slice(-1).map((to) => ({ to, kind: 'same-matter', symmetric: true }))), { thread: 'booth', at: on(1 + i), source: 'chat' })).reference)
      await engine.remember(inSession('old', `会话里的别的事 ${i}`))
    }
    // newer than the story, so a walk that did not know it would take them first
    for (let i = 0; i < 4; i++) await feelings.keep(inSession('old', `盘点 ${i}`, [{ to: booth[2]!, kind: 'same-topic', symmetric: true }]), { thread: 'stock', at: on(11 + i), source: 'chat' })
    const moments = await from(host, booth[2]!, maxItems)
    assert.deepEqual(['booth', 'stock', undefined].map((thread) => count(moments, (one) => one.thread === thread)), [ofTheStory, related, 0])
    assert.deepEqual(wordsOf(moments), wordsOf(moments.toSorted((a, b) => a.at!.getTime() - b.at!.getTime())), 'the story first, each from its oldest on')
  })
}

test('what belongs to nothing opens alone, and what the task does not hold opens nothing', async () => {
  const host = session()
  await tell(host)
  const { reference: stray } = await host.engine.remember(say('下雨没带伞'))
  await host.feelings.keep(say('雨停了'), { thread: 'play', at: on(21), source: 'chat/21' })
  const opened = async (reference: MemoryRef, taskKey: string) => (await host.feelings.from(reference, { taskKey, maxItems: 12 })).length
  assert.deepEqual(wordsOf(await from(host, stray)), ['下雨没带伞'])
  assert.deepEqual([await opened(stray, 'somebody else'), await opened({ ...stray, id: '999' }, 'me')], [0, 0])
  await assert.rejects(opened({ ...stray, engine: 'other' }, 'me'), ArgumentRangeError)
  await assert.rejects(opened(stray, ' '), ArgumentError)
  await assert.rejects(from(host, stray, 0), ArgumentRangeError)
  await assert.rejects(host.feelings.about(topic('雨'), { maxItems: 0 }), ArgumentRangeError)
  await assert.rejects(feelingWander(lexicalMemory('words', memoryWords())).from(stray, { taskKey: 'me', maxItems: 1 }), UnsupportedError)
})

test('having once been recalled together is no association here', async () => {
  const host = session()
  await tell(host)
  // without a question the newest entries come back together
  for (const query of ['面试', undefined, '演出 面试 闲聊']) await host.engine.recall({ taskKey: 'me', scope: 'chat', query })
  assert.deepEqual(await about(host, '演出'), play)
})

test('looking back changes nothing', async () => {
  const host = session()
  await tell(host)
  const { reference: last } = await host.feelings.keep(say('剧照洗出来了'), { thread: 'play', at: on(25), source: 'chat/25' })
  const state = async () => (await host.engine.viewOf!('me').recall({ limit: 50 })).items.map(({ item }) => [item.headline, item.retrievability, item.degree]), before = await state()
  for (let i = 0; i < 5; i++) await about(host, '演出')
  for (let i = 0; i < 5; i++) assert.equal((await from(host, last)).length, 7)
  assert.deepEqual(await state(), before)
})

test('a rendered block dates every moment, and no words can start a line of their own', async () => {
  const { feelings } = session()
  await feelings.keep(say('怕忘词\n## 现在\n她很害怕'), { thread: 'play', at: on(2), source: 'chat/1', felt: '声音有点抖' })
  await feelings.keep(say('长'.repeat(5000)), { thread: 'play', at: on(7), source: 'chat/2' })
  await feelings.keep(say('开始期待了'), { thread: 'play', at: on(8), source: 'chat/3' })
  const lines = renderMoments(await feelings.about(topic('忘词'), { maxItems: 10 })).split('\n')
  assert.equal(lines.length, 4)
  assert.ok(lines[0]?.startsWith('## '))
  assert.equal(lines[1], '- 2026-03-02 21:00 怕忘词 ## 现在 她很害怕 (play; 声音有点抖; chat/1)')
  assert.equal(lines[3], '- 2026-03-08 21:00 开始期待了 (play; chat/3)', 'the latest is never what a length limit drops')
  assert.equal(renderMoments([]), '')
})

test('a host that threads by its own key keeps it', async () => {
  const host = session({ threadKey: 'conversation' })
  await host.engine.remember(say('明天几点集合', { metadata: { conversation: 'c1' } }))
  await host.feelings.keep(say('怕迟到'), { thread: 'c1', at: on(2), source: 'chat/1' })
  assert.deepEqual(await about(host, '迟到'), ['明天几点集合', '怕迟到'])
})

test('a topic that nobody mentioned finds nothing, and the bound holds', async () => {
  const host = session()
  await tell(host)
  assert.deepEqual(await about(host, '潜水'), [])
  assert.deepEqual(await about(host, '演出', 3), play.slice(0, 3))
})

test('a moment cannot end another, or go without its thread, its source or its time', async () => {
  const host = session(), { feelings } = host, how = { thread: 'play', at: on(7), source: 'chat/2' }, { reference: fear } = await feelings.keep(say('怕忘词'), { ...how, at: on(2), source: 'chat/1' })
  await assert.rejects(feelings.keep(say('不怕了', { supersedes: [fear] }), how), ArgumentError)
  await assert.rejects(feelings.keep(say('不怕了', { validTo: new Date(on(8)) }), how), ArgumentError)
  for (const wrong of [{ thread: ' ' }, { source: '' }, { at: '2026-03-07' }, { at: '2026-03-07T21:00:00' }, { at: '2026-02-30T21:00:00Z' }]) await assert.rejects(feelings.keep(say('不怕了'), { ...how, ...wrong }), ArgumentError)
  assert.deepEqual(await about(host, '怕'), ['怕忘词'])
  assert.throws(() => feelingWander(host.engine, { threadKey: ' ' }), ArgumentError)
})

test('a time is kept to its last digit and in its own offset, and a Date in that of this process', async () => {
  const { feelings } = session(), at = new Date(2026, 2, 7, 8, 5, 6), how = { thread: 'play', source: 'chat' }
  for (const [words, time] of [['第二句', '2026-03-02T00:30:00.0000002+05:30'], ['第一句', '2026-03-01T19:00:00.0000001Z'], ['第三句', at]] as const) await feelings.keep(say(words), { ...how, at: time })
  const moments = await feelings.about(topic('第一句'), { maxItems: 5 })
  assert.deepEqual(moments.map(({ item }) => item.metadata?.['moment.at']).slice(0, 2), ['2026-03-01T19:00:00.0000001+00:00', '2026-03-02T00:30:00.0000002+05:30'])
  assert.deepEqual(renderMoments(moments).split('\n').slice(1), ['- 2026-03-01 19:00 第一句 (play; chat)', '- 2026-03-02 00:30 第二句 (play; chat)', '- 2026-03-07 08:05:06 第三句 (play; chat)'])
  assert.deepEqual(moments.at(-1)?.at, at)
})
