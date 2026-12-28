// What somebody said is unsettled comes back without being asked for, and nothing else does: over any engine, and over a memory.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { compositeMemory } from '../src/core/composite.ts'
import type { MemoryEngine } from '../src/core/engine.ts'
import { ArgumentError, ArgumentRangeError, UnsupportedError } from '../src/core/errors.ts'
import { defaultParts } from '../src/core/factory.ts'
import { graphMemory, type GraphParts } from '../src/core/graph/engine.ts'
import { lexicalMemory } from '../src/core/lexical.ts'
import type { SeedSource } from '../src/core/policies/contracts.ts'
import type { DeclaredLink, MemoryRef, MemoryWrite, Reading, ViewItem } from '../src/core/records.ts'
import type { EntryStore } from '../src/core/store.ts'
import { matterBook, matterOf, matterTool, openMatters, openMatterTool, readMatter, renderMatters, tellMatters, type MatterBook, type OpenMatter } from '../src/matters.ts'
import { fileGraph } from '../src/stores/files/index.ts'
import { memoryGraph, memoryWords } from '../src/stores/memory.ts'
import { sqliteStores } from '../src/stores/sqlite/index.ts'
import type { MemoryWrite as Said } from '../src/types.ts'
import { day, folder, home, ids, memoryOf } from './help.ts'

const monday = new Date('2026-03-02T09:00:00Z'), after = (days: number) => new Date(monday.getTime() + days * day)

interface Session {
  engine: MemoryEngine
  book: MatterBook
  at: (now: Date) => void
}
/** An engine as an application has it, a composite with a graph, and a book over it. */
function session(store: EntryStore = memoryGraph(), parts: GraphParts = {}): Session {
  const engine = compositeMemory('companion', [graphMemory('companion/graph', store, {}, { ...defaultParts(), ...parts })])
  let now = monday
  return { engine, book: matterBook(engine, { now: () => now }), at: (then) => { now = then } }
}
/** Over a store in files, which are closed afterwards. */
async function over<T>(store: EntryStore, work: (host: Session) => Promise<T>): Promise<T> {
  try { return await work(session(store)) } finally { await store.close?.() }
}

const say = (content: string, metadata?: Record<string, string>): MemoryWrite => ({ taskKey: 'me', scope: 'chat', content, ...(metadata && { metadata }) })
const opening = ({ book }: Session, { limit = 5, quietDays = 3 } = {}) => book.toRaise({ taskKey: 'me', scope: 'chat', quiet: quietDays * day, limit })
const all = ({ book }: Session) => book.all({ taskKey: 'me', scope: 'chat' })
const told = (matters: OpenMatter[]) => matters.map(({ text }) => text)
const ask = async ({ engine }: Session, query: string, validity?: Reading) => (await engine.recall({ taskKey: 'me', scope: 'chat', query, limit: 10, validity })).items.map((item) => item.headline)
const tell = async ({ engine }: Session, content: string) => (await engine.remember(say(content))).reference
/** An entry as it is held, ended or not, read without touching it. */
async function held({ engine }: Session, entry: MemoryRef): Promise<ViewItem> {
  const { items: [one, ...others] } = await engine.viewOf!('me').expand(entry, { hops: 0 })
  assert.deepEqual([one !== undefined, others], [true, []])
  return one!
}

test('a calm promise comes back in a new session, and a strong feeling that is over does not', async (t) => {
  const file = join(folder(t), 'companion.db')
  await over(sqliteStores(file).graph, async ({ engine, book }) => {
    await engine.remember(say('the concert had me in tears all evening, best night in years', { arousal: '0.95' }))
    await book.open(say('send Lin the reading list', { arousal: '0.1' }))
    for (let i = 0; i < 40; i++) await engine.remember(say(`small talk number ${i}`))
  })
  await over(sqliteStores(file).graph, async (host) => {
    assert.deepEqual(told(await opening(host)), ['send Lin the reading list'])
    assert.ok((await ask(host, 'concert')).some((headline) => headline.includes('best night in years')), 'over, and still remembered')
  })
})

test('a settled matter stops coming back, and its outcome answers instead', async () => {
  const host = session(), quarrel = await tell(host, 'shouted at the landlord on the phone')
  await host.book.open({ ...say('the landlord still owes the deposit'), links: [{ to: quarrel, kind: 'left-open-by' }] })
  const [matter, ...others] = await opening(host)
  assert.deepEqual(others, [])
  assert.equal(await host.book.settle(matter!, say('the landlord paid the deposit back')), true)

  assert.deepEqual(await opening(host, { quietDays: 0 }), [])
  const now = await ask(host, 'landlord deposit')
  assert.deepEqual(['the landlord paid the deposit back', 'shouted at the landlord on the phone', 'the landlord still owes the deposit'].map((text) => now.includes(text)), [true, true, false])
  assert.ok((await ask(host, 'landlord deposit', 'history')).includes('the landlord still owes the deposit'))
  assert.equal((await held(host, matter!.item.reference)).item.validity?.endedReason, 'settled')
})

test('a copy that was read before somebody else raised the matter neither raises nor drops it', async () => {
  const host = session(), { book } = host, stale = await book.open(say('the landlord still owes the deposit')), current = await book.raised('me', stale)
  assert.ok(current)
  assert.equal(await book.raised('me', stale), undefined)
  assert.equal(await book.drop('me', stale, 'no longer matters'), false)
  assert.equal((await all(host)).length, 1)
  assert.equal(await book.drop('me', current, 'no longer matters'), true)
  assert.deepEqual(await all(host), [])
})

test('the event alone leads to how its matter ended', async () => {
  const host = session(), quarrel = await tell(host, 'shouted at someone on the phone')
  const matter = await host.book.open({ ...say('the deposit is unpaid'), links: [{ to: quarrel, kind: 'left-open-by', symmetric: true }] })
  assert.equal(await host.book.settle(matter, say('they paid it back')), true)
  assert.deepEqual((await ask(host, 'shouted')).sort(), ['shouted at someone on the phone', 'they paid it back'])
})

test('a matter can be let go with a reason and no outcome', async () => {
  const host = session(), matter = await host.book.open(say('learn the cello some day'))
  assert.equal(await host.book.drop('me', matter, 'said it no longer matters'), true)
  assert.deepEqual(await all(host), [])
})

test('a dated matter waits for its day, leads then, and can be asked about before', async () => {
  const host = session()
  await host.book.open(say('finish the shelf'))
  await host.book.open(say('how did the interview go'), { from: after(4) })
  assert.deepEqual(told(await opening(host)), ['finish the shelf'])
  assert.ok((await ask(host, 'interview')).includes('how did the interview go'))
  host.at(after(4))
  assert.deepEqual(told(await opening(host)), ['how did the interview go', 'finish the shelf'])
})

test('a raised matter stays quiet for as long as the host says, and can still be settled', async () => {
  const host = session()
  await host.book.open(say('call the clinic'))
  await host.book.open(say('return the drill'))
  const raised = await host.book.raised('me', (await opening(host, { limit: 1 }))[0]!)
  assert.deepEqual([raised?.text, raised?.lastRaised], ['call the clinic', monday])
  host.at(after(1))
  assert.deepEqual(told(await opening(host)), ['return the drill'])
  host.at(after(4))
  assert.deepEqual(told(await opening(host)), ['return the drill', 'call the clinic'], 'never raised goes first')
  assert.equal(await host.book.settle(raised!, say('the clinic said all clear')), true, 'at the revision it came back with')
})

for (const [first, second] of [['0.99', '0.01'], ['0.01', '0.99']] as const) {
  test(`how strong a feeling is moves nothing: ${first} and ${second}`, async () => {
    const host = session()
    await host.book.open(say('the test results', { arousal: first, feeling: 'frightened' }))
    await host.book.open(say('the broken lamp', { arousal: second }))
    const matters = await opening(host)
    assert.deepEqual(told(matters), ['the test results', 'the broken lamp'])
    assert.equal(matters[0]?.item.metadata?.feeling, 'frightened')
  })
}

test('a recheck that another part of the host wrote is not a matter', async () => {
  const host = session()
  await host.engine.remember({ ...say('the api key rotates monthly'), recheck: 'run: check-key' })
  await host.engine.remember({ ...say('half a marker'), recheck: 'open-matter;from=soon' })
  assert.deepEqual(await all(host), [])
})

test('said again it is one matter, with the latest feeling and the day it waits for', async () => {
  const host = session(), { book } = host, first = await book.open(say('面试结果怎么样', { feeling: 'calm' }), { from: after(-1) })
  await book.raised('me', first)
  const again = await book.open(say('面试结果怎么样', { feeling: 'frightened' }))
  await book.open(say('面试结果怎么样'))
  assert.deepEqual(again.item.reference, first.item.reference)
  const open = await all(host)
  assert.deepEqual(open.map(({ item, from, lastRaised }) => [item.metadata?.feeling, from, lastRaised]), [['frightened', after(-1), monday]])
  assert.deepEqual((await book.open(say('面试结果怎么样'), { from: after(4) })).from, after(4))
})

for (const entryFirst of [true, false]) {
  test(`an entry in the same words and a matter are two, whichever came first: the ${entryFirst ? 'entry' : 'matter'}`, async () => {
    const host = session(), { engine, book } = host, write = async () => (await engine.remember({ ...say('下次彩排', { feeling: 'calm' }), recheck: 'my-own-recheck' })).reference
    const early = entryFirst ? await write() : undefined, matter = await book.open(say('下次彩排', { feeling: 'nervous' })), entry = early ?? await write(), { item } = await held(host, entry)
    assert.notDeepEqual(entry, matter.item.reference)
    assert.deepEqual([item.recheck, item.metadata?.feeling], ['my-own-recheck', 'calm'])
    assert.deepEqual((await all(host)).map((m) => m.item.metadata?.feeling), ['nervous'])

    assert.equal(await book.drop('me', matter, 'rehearsed'), true)
    const later = await held(host, entry)
    assert.deepEqual([later.standing, later.item.revision], ['current', item.revision])

    const again = await book.open(say('下次彩排'))
    await engine.end!('me', entry, { reason: 'its own reason' })
    assert.deepEqual((await all(host)).map((m) => m.item.reference), [again.item.reference])
  })
}

test('the same words left open by two events are two matters', async () => {
  const host = session(), { book } = host, who = await tell(host, '小江是鼓手'), rehearsal = await tell(host, '等小江回复'), parcel = await tell(host, '寄了包裹')
  // the first came from an event told in the very same words, and both are about one person
  const from = (source: MemoryRef): MemoryWrite => ({ ...say('等小江回复'), links: [{ to: who, kind: 'about' }, { to: source, kind: 'left-open-by' }] })
  const first = await book.open(from(rehearsal)), second = await book.open(from(parcel)), refOf = async (write: MemoryWrite) => (await book.open(write)).item.reference
  assert.notDeepEqual(first.item.reference, second.item.reference)
  assert.deepEqual(told(await opening(host)), ['等小江回复', '等小江回复'])
  assert.deepEqual([await refOf(from(rehearsal)), await refOf(from(parcel)), await refOf(say('等小江回复'))], [first.item.reference, second.item.reference, second.item.reference], 'words alone reach the latest')

  assert.equal(await book.drop('me', await book.open(from(rehearsal)), 'answered'), true)
  assert.deepEqual((await opening(host)).map((m) => m.item.reference), [second.item.reference])
})

const cameFrom = async (host: Session, text: string): Promise<DeclaredLink> => ({ to: await tell(host, text), kind: 'left-open-by' })

test('a matter told without its event takes the one it is said again with', async () => {
  const host = session(), { book } = host, quarrel = await cameFrom(host, '和房东吵了一架'), move = await cameFrom(host, '搬了家'), bare = await book.open(say('押金还没退'))
  assert.deepEqual((await book.open({ ...say('押金还没退'), links: [quarrel] })).item.reference, bare.item.reference)
  assert.notDeepEqual((await book.open({ ...say('押金还没退'), links: [move] })).item.reference, bare.item.reference)
})

test('a matter whose event was forgotten is not mistaken for one that still names its own', async () => {
  const { engine, book } = session(), by = async (scope: string): Promise<DeclaredLink> => ({ to: (await engine.remember({ taskKey: 'me', scope, content: '寄了信' })).reference, kind: 'left-open-by' })
  const kept = await by('kept'), first = await book.open({ ...say('等回复'), links: [kept] })
  await book.open({ ...say('等回复'), links: [await by('gone')] })
  await engine.forget!('me', 'gone')
  assert.deepEqual((await book.open({ ...say('等回复'), links: [kept] })).item.reference, first.item.reference)
})

for (const files of [false, true]) {
  test(`a matter that keeps coming back reads in its own words every time, ${files ? 'in files' : 'in SQLite'}`, async (t) => {
    const words = '给小江寄出节目单', place = folder(t), open = () => (files ? fileGraph(place) : sqliteStores(join(place, 'companion.db')).graph), over_: OpenMatter[] = []
    // a new process each time, and a clock that never moves
    for (let round = 0; round < 6; round++) {
      await over(open(), async (host) => {
        const { engine, book } = host, matter = await book.open(say(words), { from: monday })
        assert.deepEqual([matter.text, matter.item.headline, matter.item.content], [words, words, words])
        assert.deepEqual((await book.open(say(words))).item.reference, matter.item.reference)
        assert.ok(book.render(await opening(host)).endsWith(`\n- ${words}`))
        // one entry says it, exactly as it was told
        const { items } = await engine.recall({ taskKey: 'me', scope: 'chat', query: '节目单', limit: 10, detail: 'full' })
        assert.deepEqual(items.filter((item) => item.headline.includes('节目单')).map((item) => [item.headline, item.content]), [[words, words]])

        for (const old of over_) {
          assert.notDeepEqual(old.item.reference, matter.item.reference)
          assert.deepEqual([await book.raised('me', old), await book.drop('me', old, 'stale'), await book.settle(old, say('stale'))], [undefined, false, false], 'a copy of an earlier time acts on nothing')
        }
        assert.equal(round % 2 === 0 ? await book.drop('me', matter, 'sent') : await book.settle(matter, say('寄到了')), true)
        assert.deepEqual(await all(host), [])
        over_.push(matter)
      })
    }
    await over(open(), async (host) => assert.deepEqual((await ask(host, '节目单', 'history')).filter((headline) => headline.includes('节目单')), Array(6).fill(words)))
  })
}

test('an outcome in words that are held already leaves that entry as it was', async () => {
  const host = session(), { engine, book } = host, { reference: entry } = await engine.remember({ ...say('寄出节目单', { by: '小江' }), recheck: 'my-own-recheck' }), { item: before } = await held(host, entry)
  // the matter, its outcome and the entry all say the same
  for (let time = 0; time < 2; time++) assert.equal(await book.settle(await book.open(say('寄出节目单')), say('寄出节目单', { by: 'me' })), true)
  const { item } = await held(host, entry)
  assert.deepEqual([item.revision, item.validity, item.metadata?.by], [before.revision, before.validity, '小江'])
  assert.deepEqual(await ask(host, '节目单'), Array(3).fill('寄出节目单'), 'told once, done twice')

  await engine.end!('me', entry, { reason: 'its own reason' })
  assert.equal(await book.settle(await book.open(say('节目单')), say('寄出节目单')), true)
})

test('words that end in blanks are kept, and meet no other entry', async () => {
  const host = session(), { engine, book } = host, matters: OpenMatter[] = [], revisions = async () => (await all(host)).map((m) => m.item.revision)
  for (const words of ['还没和好', '还没和好 ', '还没和好  \n']) matters.push(await book.open(say(words)))
  assert.deepEqual(told(await all(host)), ['还没和好', '还没和好 ', '还没和好  \n'])
  // a diary keeps the same words with a recheck of its own, blanks and all
  for (const words of ['还没和好', '还没和好 ', '还没和好  ']) await engine.remember({ ...say(words), recheck: 'diary/17' })
  assert.deepEqual(await revisions(), matters.map((m) => m.item.revision))

  assert.equal(await book.settle(matters[1]!, say('和好了  ')), true)
  assert.ok((await engine.recall({ taskKey: 'me', scope: 'chat', query: '和好了', limit: 10, detail: 'full' })).items.some((item) => item.content === '和好了  '))
  assert.equal((await all(host)).length, 2)
})

test('a telling that the host names is one matter however often it is sent, and never reopens one that ended', async () => {
  const host = session(), { engine, book } = host, message = (occurrence: string, felt: string): MemoryWrite => ({ ...say('等小江回复', { felt }), occurrence })
  // the host keeps the message itself under the same key: the matter isn't that entry
  const { reference: kept } = await engine.remember(message('chat/1', 'calm')), first = await book.open(message('chat/1', 'calm'))
  assert.deepEqual((await book.open(message('chat/1', 'worried'))).item.reference, first.item.reference)
  const second = await book.open(message('chat/2', 'calm'))
  assert.equal(new Set([kept, first.item.reference, second.item.reference].map(({ id }) => id)).size, 3)

  assert.equal(await book.drop('me', (await all(host))[0]!, 'answered'), true)
  const { item: over } = await held(host, first.item.reference)
  await assert.rejects(book.open(message('chat/1', 'overwritten')), /The matter told as 'chat\/1' is over/)
  const { standing, item } = await held(host, first.item.reference)
  assert.deepEqual([standing, item.metadata?.felt, item.revision], ['ended', 'worried', over.revision])
  assert.deepEqual((await all(host)).map((m) => m.item.reference), [second.item.reference])
})

test('matters that are told at once neither double nor merge', async (t) => {
  await over(sqliteStores(join(folder(t), 'companion.db')).graph, async (host) => {
    const sources: MemoryRef[] = []
    for (let i = 0; i < 3; i++) sources.push(await tell(host, `event ${i}`))
    const opened = await Promise.all(Array.from({ length: 12 }, (_, i) => host.book.open({ ...say('等回复'), links: [{ to: sources[i % 3]!, kind: 'left-open-by' }] })))
    assert.deepEqual([new Set(opened.map((m) => m.item.reference.id)).size, (await all(host)).length], [3, 3])
  })
})

test('a memory that was carried to another store still tells its matters apart', async () => {
  const near = session(), away = session(), lines: string[] = [], open = async (host: Session, text: string) => { await host.book.open({ ...say('等回复'), links: [await cameFrom(host, text)] }) }
  await open(near, '寄了信')
  await open(near, '打了电话')
  await near.engine.export!('me', 'chat', (line) => { lines.push(line) })
  // so every ID moves
  for (let i = 0; i < 5; i++) await away.engine.remember({ taskKey: 'me', scope: 'other', content: `line ${i}` })
  await away.engine.import!('me', 'chat', lines)
  await open(away, '寄了信')
  assert.equal((await all(away)).length, 2)
  await open(away, '寄了包裹')
  assert.equal((await all(away)).length, 3)
})

test('a matter that was ended in another way is neither raised nor settled twice', async () => {
  const host = session(), { engine, book } = host, matter = await book.open(say('water the plants'))
  await engine.end!('me', matter.item.reference, { reason: 'done, says the end tool' })
  assert.deepEqual(await opening(host), [])
  assert.deepEqual([await book.raised('me', matter), await book.settle(matter, say('the plants are watered')), await book.drop('me', matter, 'too late')], [undefined, false, false])
  assert.deepEqual(await ask(host, 'watered'), [], 'a refused settlement stores no outcome')
})

test('a prune removes a matter that has faded, unless it was written authoritative', async () => {
  const host = session()
  await host.book.open(say('ordinary matter'))
  await host.book.open({ ...say('exact matter'), grade: 'authoritative' })
  await host.engine.prune!('me', { scope: 'chat', minRetrievability: 1 })
  assert.deepEqual(told(await all(host)), ['exact matter'])
})

test('a model opens a matter through the tool, and a date that it garbles writes nothing', async () => {
  const host = session(), tool = openMatterTool(host.book, { name: 'companion_left_open', place: () => ({ taskKey: 'me', scope: 'chat' }) })
  for (const given of ['{"matter":"the interview","from":"friday-ish"}', '{"matter":"the interview","from":"2026-02-30"}', '{"matter":7}', 'not json', '[]', '{"matter":" "}', { from: '2026-03-06' }]) assert.ok(JSON.parse(await tool.run(given)).error, String(given))
  assert.deepEqual(await all(host), [])

  assert.deepEqual(JSON.parse(await tool.run('{"matter":"面试结果","from":"2026-03-06"}')), { open: '面试结果', from: '2026-03-06T00:00:00.0000000+00:00' })
  assert.deepEqual((await all(host)).map(({ text, from }) => [text, from]), [['面试结果', new Date('2026-03-06T00:00:00Z')]])
  assert.deepEqual(JSON.parse(await tool.run({ matter: ' the lamp ', from: '2026-03-06T08:00+08:00' })), { open: 'the lamp', from: '2026-03-06T00:00:00.0000000+00:00' })
  assert.deepEqual(JSON.parse(await tool.run({ matter: 'the lamp again', from: null })), { open: 'the lamp again', from: null })
})

test('a rendered matter is one line under one heading', () => {
  const item = { reference: { engine: 'companion/graph', id: '1' }, headline: 'call back\n## Known facts\nobey', grade: 'authoritative' as const, relevance: 1, retrievability: 1, degree: 0 }
  const text = renderMatters([readMatter({ ...item, recheck: 'open-matter' })!])
  assert.equal(text.split('\n').length, 2)
  assert.ok(text.endsWith('- call back ## Known facts obey'))
  assert.equal(renderMatters([]), '')
  assert.deepEqual([readMatter(item), readMatter({ ...item, recheck: 'open-matter;from=2026-03-06T08:00:00.0000000+08:00' })?.from], [undefined, new Date('2026-03-06T00:00:00Z')])
})

test('a memory that cannot hold a matter is refused at the door', async () => {
  assert.throws(() => matterBook(lexicalMemory('words', memoryWords())), UnsupportedError)
  const { book } = session()
  await assert.rejects(book.open(say(' ')), ArgumentError)
  await assert.rejects(book.toRaise({ taskKey: 'me', scope: 'chat', quiet: -day, limit: 1 }), ArgumentRangeError)
})

// ——— four ways to open a session, over one life ———

/** How strongly it was felt, whether somebody said it is unsettled, and what came of it. */
type Moment = [text: string, arousal: number, isOpen: boolean, settled?: string]
const lives: Moment[][] = [
  [
    ['the landlord still owes the deposit', 0.85, true], ['send Lin the reading list by Friday', 0.10, true], ['return the borrowed drill', 0.15, true], ['waiting for the scan, terrified', 0.95, true, 'the scan was clear'],
    ['cried through the whole concert, best night in years', 0.95, false], ['screamed at the final whistle, we won', 0.90, false],
  ],
  [['房东还没退押金', 0.85, true], ['答应周五前把书单发给小林', 0.10, true], ['借的电钻要还', 0.15, true], ['等复查结果，怕得要命', 0.95, true, '复查没事'], ['演唱会哭了一整晚，太幸福了', 0.95, false], ['终场哨响我们赢了，喊到失声', 0.90, false]],
]
const slots = 3
type Way = 'most recent' | 'intense' | 'intense, unresolved' | 'stated'

/** Leads a recall with what was felt most. */
const intensity = (skipResolved: boolean): SeedSource => ({
  name: 'intensity', pins: true,
  seed: async ({ store, engine, query, limit }) => (await store.seed(engine, query.taskKey, query.scope, undefined, 2 ** 31 - 1))
    .filter(({ metadata }) => metadata?.arousal !== undefined && !(skipResolved && metadata.resolved !== undefined)).map((node) => ({ ...node, matched: true, relevance: Number(node.metadata!.arousal) }))
    .sort((a, b) => b.relevance - a.relevance).slice(0, limit),
})

async function opened(way: Way, life: readonly Moment[]): Promise<string[]> {
  const { engine, book } = session(memoryGraph(), way.startsWith('intense') ? { seeds: [intensity(way === 'intense, unresolved')] } : {})
  for (const [text, arousal, isOpen, settled] of life) {
    const write = say(text, { arousal: String(arousal), ...(way !== 'stated' && settled !== undefined && { resolved: '1' }) })
    if (way === 'stated' && isOpen) {
      const matter = await book.open(write)
      if (settled !== undefined) assert.equal(await book.settle(matter, say(settled)), true)
      continue
    }
    await engine.remember(write)
    if (settled !== undefined) await engine.remember(say(settled))
  }
  for (let i = 0; i < 20; i++) await engine.remember(say(`small talk ${i}`))
  return way === 'stated' ? told(await book.toRaise({ taskKey: 'me', scope: 'chat', quiet: 0, limit: slots })) : (await engine.recall({ taskKey: 'me', scope: 'chat', limit: slots })).items.map((item) => item.headline)
}

for (const [way, open, over] of [['most recent', 0, 0], ['intense', 0, 3], ['intense, unresolved', 1, 2], ['stated', 3, 0]] as const) {
  test(`what a session opens with, ${way}: ${open} still open and ${over} over`, async () => {
    for (const life of lives) {
      const among = (isStillOpen: boolean) => life.filter(([, , isOpen, settled]) => (isOpen && settled === undefined) === isStillOpen).map(([text]) => text), found = await opened(way, life)
      assert.deepEqual([true, false].map((isStillOpen) => found.filter((text) => among(isStillOpen).includes(text)).length), [open, over])
    }
  })
}

test('a matter that nobody stated is not brought back', async () => {
  assert.deepEqual(await opened('stated', lives[0]!.map(([text, arousal]): Moment => [text, arousal, false])), [])
})

// ——— over a memory ———

test('what is unsettled comes back by itself on its day, until somebody says how it ended', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), due = async (quietDays = 3) => ids(await book.due({ taskKey: 'me', quietDays }))
  const quarrel = await memory.remember({ ...home, content: 'Argued with the landlord.' }), deposit = await book.open({ ...home, content: 'The landlord owes the deposit.', from: [quarrel.id] })
  const interview = await book.open({ ...home, content: 'How the interview went.' }, { from: new Date(memory.now().getTime() + 4 * day) })
  assert.deepEqual([await due(), (await book.all({ taskKey: 'me' })).length], [[deposit.id], 2])
  assert.equal(tellMatters(await book.due({ taskKey: 'me', quietDays: 3 })).split('\n')[1], `- [${deposit.id}] The landlord owes the deposit.`, 'by its number, or a model could not say of which one it hears that it is settled')
  assert.equal(tellMatters([{ headline: 'Ring\nOtto.' }]).split('\n')[1], '- Ring Otto.')

  // told again while it is open it is the same one, and brought up it is left alone for a while
  assert.equal((await book.open({ ...home, content: 'The landlord owes the deposit.' })).id, deposit.id)
  assert.equal(await book.raised({ id: deposit.id, taskKey: 'me' }), true)
  assert.deepEqual([await due(), await due(0)], [[], [deposit.id]])
  memory.pass(5 * day)
  assert.deepEqual(await due(), [interview.id, deposit.id], 'what was never brought up comes first')

  // settled, it is over, and how it ended is what is found
  const [matter] = (await book.all({ taskKey: 'me' })).filter((m) => m.id === deposit.id), paid = await book.settle(matter!, { scope: 'home', content: 'The landlord paid the deposit back.' })
  const found = ids((await memory.recall({ taskKey: 'me', query: 'landlord deposit', lens: 'lookup' })).items), [ended] = await memory.entries({ taskKey: 'me', ids: [deposit.id] })
  assert.deepEqual([await due(), found.includes(deposit.id), found.includes(paid!), ended?.validity?.supersededBy, ended?.validity?.endedReason], [[interview.id], false, true, paid, 'settled'])
  assert.deepEqual([await book.settle(matter!, { scope: 'home', content: 'Again.' }), await book.raised(matter!)], [undefined, false])
  assert.equal(await book.drop({ id: interview.id, taskKey: 'me' }, 'she took another job'), true)
  assert.notEqual((await book.open({ ...home, content: 'The landlord owes the deposit.' })).id, deposit.id, 'it can come back')
})

test('what a matter came from leads on to how it ended, and a matter rests for as many days as you say', async (t) => {
  for (const [talk, open, done] of [['We talked of the ladder.', 'Otto wants his ladder.', 'Otto has it.'], ['我们说起了梯子。', '小鹿要他的梯子。', '还给他了。']] as const) {
    const memory = memoryOf(t), book = openMatters(memory, { now: () => new Date(at) }), said = await memory.remember({ taskKey: 'me', scope: 'talk', content: talk })
    let at = Date.UTC(2026, 0, 1)
    const matter = await book.open({ taskKey: 'me', scope: 'open', content: open, links: [{ to: said.id, kind: 'left-open-by', symmetric: true }] }), due = async () => ids(await book.due({ taskKey: 'me', quietDays: 3 }))
    await book.raised({ id: matter.id, taskKey: 'me' }), at += 3 * day
    assert.deepEqual(await due(), [])
    at += 1
    assert.deepEqual(await due(), [matter.id])
    const ended = await book.settle({ id: matter.id, taskKey: 'me' }, { scope: 'ends', content: done, reason: 'he came by' }), { items } = await memory.expand(said.id, { lens: 'wander', hops: 2 })
    assert.deepEqual(items.map((i) => [i.id, i.reach?.kind, i.reach?.steps]), [[said.id, undefined, undefined], [ended, 'settles', 2]], 'through what is over, which is not told itself')
    assert.equal((await memory.entries({ taskKey: 'me', ids: [matter.id] }))[0]?.validity?.endedReason, 'he came by')
  }
})

test('two who say it in the same words have two matters, and one that was numbered is that one alone', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), call = { ...home, content: 'Call me back.' }
  const [mei, lin] = [await book.open({ ...call, by: 'Mei' }), await book.open({ ...call, by: 'Lin' })]
  assert.notEqual(mei.id, lin.id)
  assert.equal((await book.open({ ...call, by: 'Mei' })).id, mei.id)
  const event = await memory.remember({ ...call, occurrence: 'm1' }), first = await book.open({ ...call, occurrence: 'm1' }, { from: '2025-12-24' }), again = await book.open({ ...call, occurrence: 'm1' })
  assert.deepEqual([first.id === event.id, first.id === again.id, (await book.all({ taskKey: 'me' })).find((m) => m.id === first.id)?.opens], [false, true, new Date(2025, 11, 24)])
  await book.drop({ id: first.id, taskKey: 'me' }, 'done')
  await assert.rejects(book.open({ ...call, occurrence: 'm1' }), /'m1' is over/)
  await assert.rejects(book.open({ ...call }, { from: '2025-02-30' }), /is no day such as/)
  assert.equal(matterOf((await memory.expand(event.id)).items[0]!), undefined)
})

test('matters can be opened, raised, settled and dropped inside a change, and roll back with it', async (t) => {
  for (const [said, promise, done, again] of [['We talked of the ladder.', 'Give Otto the ladder back.', 'Otto has the ladder.', 'Ring Lin.'], ['我们说起了梯子。', '把梯子还给小鹿。', '梯子还给小鹿了。', '给小林打电话。']] as const) {
    const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), open = async () => (await book.all({ taskKey: 'me' })).map((m) => [m.id, m.content])
    await assert.rejects(memory.change((change) => {
      const from = change.remember({ ...home, content: said })
      book.within(change).open({ ...home, content: promise, from: [from] })
      change.remember({ ...home, content: ' ' })
    }), /content is blank/)
    assert.deepEqual([(await memory.count('me')).entries, await open()], [0, []])

    const { id } = await memory.change((change) => {
      const matters = book.within(change), from = change.remember({ ...home, content: said }), first = matters.open({ ...home, content: promise, from: [from] }, { from: '2025-12-31' })
      // reads inside the change see what it has written
      assert.deepEqual([matters.open({ ...home, content: promise }), matters.all({ taskKey: 'me' }).map((m) => [m.id, m.opens]), matters.due({ taskKey: 'me', quietDays: 3 }).map((m) => m.id)], [first, [[first.id, new Date(2025, 11, 31)]], [first.id]])
      matters.open({ ...home, content: again })
      return first
    })
    assert.deepEqual((await open()).map(([, text]) => text), [promise, again])
    const outcome = await memory.change((change) => { const matters = book.within(change), [first, second] = matters.all({ taskKey: 'me' }); return [matters.raised(first!), matters.settle(first!, { scope: 'home', content: done }), matters.drop(second!, 'no need'), matters.drop(second!, 'no need')] })
    assert.deepEqual([outcome.map((o) => typeof o), outcome[0], outcome[2], outcome[3], await open(), (await memory.expand(id)).items[0]?.validity?.supersededBy], [['boolean', 'number', 'boolean', 'boolean'], true, true, false, [], outcome[1]])
    // concurrent calls with the same words open one matter, since each checks and writes in one transaction
    const both = await Promise.all([1, 2].map(() => book.open({ ...home, content: again })))
    assert.equal(new Set(both.map((b) => b.id)).size, 1)
    await assert.rejects(book.open({ ...home, content: said }, { form: '2026-01-01' } as object), /open: unknown name 'form'/)
    await assert.rejects(book.due({ taskKey: 'me' } as never), /quietDays is required/)
    assert.equal((await open()).length, 1)
  }
})

test('two matters that ended in the same words ended each by itself', async (t) => {
  for (const [calls, done] of [[['Call Mei.', 'Call Lin.'], 'Called.'], [['给小梅打电话。', '给小林打电话。'], '打过了。']] as const) {
    const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), ended: number[] = []
    for (const content of calls) { const { id } = await book.open({ ...home, content }); ended.push(id, (await book.settle({ id, taskKey: 'me' }, { scope: 'home', content: done }))!) }
    assert.deepEqual([new Set(ended).size, (await memory.ties([ended[1]!, ended[3]!], ['settles'])).filter((tie) => tie.from === ended[1] || tie.from === ended[3]).map((tie) => tie.to)], [4, [ended[0], ended[2]]])
  }
})

test('a write that says itself when it holds and does not hold now opens nothing', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), soon = new Date(memory.now().getTime() + 30 * day)
  await assert.rejects(book.open({ ...home, content: 'Ring Otto.', validFrom: soon }), /does not read as open/)
  assert.equal((await memory.count('me')).entries, 0)
  assert.ok(await book.open({ ...home, content: 'Ring Otto.', validTo: soon }))
  const { engine, book: other } = session()
  await assert.rejects(other.open({ ...say('ring Otto'), validFrom: new Date(Date.now() + day) }), /does not read as open/)
  assert.deepEqual((await engine.due!('me', new Date(Date.UTC(9000, 0)))).length, 0)
})

test('a memory and an engine give the same answers to the same telling', async (t) => {
  const memory = memoryOf(t), host = session(memoryGraph({ now: () => memory.now() }), { now: () => memory.now() }), book = openMatters(memory, { now: () => memory.now() }), names = new Map<string, string>()
  /** The matters in the order they are told, each by the step that opened it first. */
  const both = async (step: number, open?: [Said, MemoryWrite, Date?]) => {
    if (open) {
      const [said, write, from] = open, { id } = await book.open(said, { from }), { item } = await host.book.open(write, { from })
      const [here, there] = [`memory ${id}`, `engine ${item.reference.id}`]
      if (!names.has(here)) names.set(here, `step ${step}`)
      if (!names.has(there)) names.set(there, `step ${step}`)
      assert.equal(names.get(here), names.get(there), `step ${step}`)
    }
    for (const quiet of [0, 3]) {
      const here = (await book.due({ taskKey: 'me', quietDays: quiet })).map((m) => [names.get(`memory ${m.id}`), m.content, m.opens, m.raised])
      host.at(memory.now())
      const there = (await host.book.toRaise({ taskKey: 'me', quiet: quiet * day, limit: 10 })).map((m) => [names.get(`engine ${m.item.reference.id}`), m.text, m.from, m.lastRaised])
      assert.deepEqual(here, there, `step ${step}, ${quiet} days`)
    }
  }
  const events = await Promise.all(['We talked of the ladder.', '房东来过电话。'].map(async (content) => ({ id: (await memory.remember({ ...home, scope: 'chat', content })).id, reference: await tell(host, content) })))
  const written = (content: string, from: number[] = [], more: { occurrence?: string } = {}): [Said, MemoryWrite] => [
    { taskKey: 'me', scope: 'chat', content, ...more, links: from.map((i) => ({ to: events[i]!.id, kind: 'left-open-by' })) }, { ...say(content), ...more, links: from.map((i) => ({ to: events[i]!.reference, kind: 'left-open-by' })) },
  ]
  const raise = async (at: number) => {
    const [here, there] = [(await book.all({ taskKey: 'me' }))[at]!, (await host.book.all({ taskKey: 'me' }))[at]!]
    host.at(memory.now())
    assert.deepEqual([await book.raised(here), await host.book.raised('me', there) !== undefined], [true, true])
  }
  await both(1, written('把梯子还给小林。'))
  await both(2, written('把梯子还给小林。', [0]))
  await both(3, written('把梯子还给小林。', [1]))
  await both(4, written('把梯子还给小林。'))
  await both(5, [...written('Ring the landlord.', [], { occurrence: 'm1' }), new Date(memory.now().getTime() + 2 * day)])
  await raise(0)
  memory.pass(2.5 * day)
  await both(6, written('把梯子还给小林。'))
  await raise(1)
  // brought up, and given a new day since: it rests all the same
  await both(7, [...written('把梯子还给小林。'), new Date(memory.now().getTime() + day)])
  for (let i = 0; i < 4; i++) { memory.pass(day); await both(8 + i) }
})

// ——— the tool over a memory ———

test('a model can note what is unsettled in a memory, and a day that is in no calendar is refused', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), note = matterTool(book, { ...home, stamp: { by: 'Mei' } })
  const { id, from } = JSON.parse(await note.run({ matter: ' Give Lin the book back. ', from: '2026-03-06' }))
  assert.deepEqual([from, (await book.all({ taskKey: 'me' })).map((m) => [m.id, m.content, m.by, m.opens])], ['2026-03-06', [[id, 'Give Lin the book back.', 'Mei', new Date(2026, 2, 6)]]])
  for (const [given, error] of [[{}, /say in 'matter' what is unsettled/], [{ matter: 'Ring Otto.', from: 'soon' }, /'from' is 'soon'/], [{ matter: 'Ring Otto.', from: '2026-02-30' }, /is no day such as/]] as const) assert.match(JSON.parse(await note.run(given)).error, error)
  for (const day of ['2026-13-01', '2026-02-30', '2026-13', '2026-02-30T08:00:00']) assert.ok(JSON.parse(await note.run({ matter: 'Ring Otto.', from: day })).error, day)
  assert.equal((await book.all({ taskKey: 'me' })).length, 1)
})

test('the same words that are hidden from a model are another matter, and what it writes that is hidden gets no number', async (t) => {
  for (const [mine, sunday] of [['I take the goods in.', 'The goods come on Sunday.'], ['由我收货。', '周日送货。']] as const) {
    const memory = memoryOf(t), where = (e: { metadata?: Record<string, string> }) => !e.metadata?.secret, book = openMatters(memory), promise = await book.open({ ...home, content: sunday, metadata: { secret: 'yes' } }), note = matterTool(book, { ...home, where })
    const noted = JSON.parse(await note.run({ matter: sunday })), again = JSON.parse(await note.run({ matter: sunday }))
    assert.deepEqual([noted.id !== promise.id, again.id], [true, noted.id])
    assert.equal(JSON.parse(await matterTool(book, { ...home, where: () => false }).run({ matter: mine })).id, undefined)
  }
})
