// Files that earlier versions of the package wrote, as SQL in `files/`: `first.sql` by the one that had the core alone, `main.sql` by the last one before 0.2, and `middle.sql` by one between them. In `replaced.sql`, by that
// last one, a dream had put what it wrote in the place of others. `named.sql` is by 0.2.0, which put the numbers of entries among words. All of it is made up.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'
import { sharedWords } from '../src/companions.ts'
import { dreaming, dreamOf } from '../src/dreaming/index.ts'
import { openMemory, type Memory, type MemoryOptions } from '../src/index.ts'
import { matterOf, openMatters } from '../src/matters.ts'
import { retrace, stories } from '../src/retrace.ts'
import { folder, home, ids, memoryOf } from './help.ts'

function fileOf(t: TestContext, name: string): string {
  const path = join(folder(t), 'memory.db'), db = new DatabaseSync(path)
  db.exec(`BEGIN;\n${readFileSync(join(import.meta.dirname, 'files', `${name}.sql`), 'utf8')}COMMIT`)
  db.exec('PRAGMA journal_mode = WAL')
  db.close()
  return path
}
const alone = (path: string) => `${pathToFileURL(path).href}?mode=ro`
const inWords = async (memory: Memory, validity: 'current' | 'history' = 'current') => new Map((await memory.entries({ taskKey: 'me', validity })).map((i) => [i.content!, i]))

/** All that a memory tells, asked in every way. */
async function answers(memory: Memory): Promise<unknown[]> {
  const told = []
  for (const lens of [undefined, 'lookup', 'wander']) for (const query of ['Mei', '小梅', 'beans', '押金', 'seat', undefined]) for (const validity of ['current', 'history'] as const) told.push(ids((await memory.recall({ taskKey: 'me', query, lens, validity })).items))
  const all = await memory.entries({ taskKey: 'me' })
  for (const { id } of all) told.push(ids((await memory.expand(id, { lens: 'wander', hops: 2 })).items), ids(await memory.around(id)))
  return [...told, all.map(({ foundBy: _, ...i }) => i), await memory.count('me'), await memory.sources('me')]
}
const embedder = { model: 'stand-in', embed: async (texts: string[]) => texts.map((t) => [t.length % 7, 1]) }

test('a file of the first version opens as it is, and tells what it told', async (t) => {
  const path = fileOf(t, 'first'), memory = memoryOf(t, {}, path), all = await inWords(memory, 'history')
  const [paris, berlin] = [all.get('Mei lives in Paris.')!, all.get('Mei lives in Berlin.')!]
  assert.deepEqual([paris.source, paris.metadata, paris.validity?.supersededBy, berlin.earlier?.map((e) => e.id), all.get('小梅住在巴黎。')?.grade, all.size], ['letter, 5 January', { source: 'letter, 5 January' }, berlin.id, [paris.id], 'authoritative', 3])
  assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: '小梅 巴黎', lens: 'lookup' })).items), [all.get('小梅住在巴黎。')!.id])
  assert.equal((await memory.remember({ ...home, content: 'Mei lives in Berlin.' })).id, berlin.id, 'the same words are the entry they were')
})

test('why something changed is read from a file of the .NET library, which kept it with what gave way', async (t) => {
  for (const isAlone of [false, true]) {
    const path = fileOf(t, 'first'), db = new DatabaseSync(path)
    db.exec("UPDATE lyntai_memory_node SET ended_reason = 'She found work there.' WHERE superseded_by IS NOT NULL")
    db.close()
    const memory = memoryOf(t, { now: () => new Date(Date.UTC(2026, 5, 1)) }, isAlone ? alone(path) : path), [berlin] = (await memory.recall({ taskKey: 'me', query: 'Mei lives', lens: 'lookup' })).items
    assert.deepEqual([berlin?.headline, berlin?.earlier?.map((e) => [e.headline, e.reason])], ['Mei lives in Berlin.', [['Mei lives in Paris.', 'She found work there.']]])
    if (isAlone) continue
    // that library notes nowhere that it came with the one that took the place, and it goes with that all the same
    await memory.forget('me', [berlin!.id])
    assert.deepEqual((await memory.entries({ taskKey: 'me' })).map((i) => i.validity?.endedReason), [undefined, undefined])
    // nor that somebody had ended one for a day to come, and why, before anything took its place: that is no reason of what did
    const hall = await memory.remember({ ...home, content: 'We rent the hall.' }), other = new DatabaseSync(path)
    other.prepare("UPDATE lyntai_memory_node SET ended_reason = 'It is to be sold.', valid_to = '2027-01-01 00:00:00+00:00' WHERE id = ?").run(hall.id)
    other.close()
    const barn = await memory.remember({ ...home, content: 'We rent the barn.', supersedes: [hall.id] })
    await memory.forget('me', [barn.id])
    assert.equal((await memory.expand(hall.id)).items[0]?.validity?.endedReason, 'It is to be sold.')
  }
})

test('a file of the .NET library is read before it was ever opened for writing, and what an application noted in it stays whatever it is called', async (t) => {
  const path = fileOf(t, 'first'), db = new DatabaseSync(path), noted = { 'dream.what': 'a note of ours', 'from.over': 'another' }
  // it has none of these
  db.exec('DROP TRIGGER IF EXISTS lyntai_memory_node_pairs_ad; DROP TABLE IF EXISTS lyntai_memory_node_pairs; DROP TABLE IF EXISTS lyntai_memory_vector')
  db.prepare("UPDATE lyntai_memory_node SET metadata = ? WHERE content = '小梅住在巴黎。'").run(JSON.stringify(noted))
  db.close()
  const bytes = readFileSync(path), read = async (way: string) => {
    const memory = memoryOf(t, {}, way), { items } = await memory.recall({ taskKey: 'me', query: '巴黎', lens: 'lookup', detail: 'full' })
    assert.deepEqual(items.map((i) => [i.content, i.metadata, i.derived]), [['小梅住在巴黎。', noted, undefined]])
    memory.close()
  }
  await read(alone(path))
  assert.ok(readFileSync(path).equals(bytes), 'and not a byte of it is changed')
  await read(path), await read(alone(path))
})

test('a story named by a .NET sample is listed, and a conversation key of an application is not', async (t) => {
  const path = fileOf(t, 'first'), db = new DatabaseSync(path), note = db.prepare('UPDATE lyntai_memory_node SET metadata = ? WHERE content = ?')
  note.run(JSON.stringify({ 'moment.at': '2026-01-05T09:00:00.0000000+00:00', thread: 'the move' }), 'Mei lives in Berlin.'), note.run(JSON.stringify({ thread: 'chat 7' }), '小梅住在巴黎。')
  db.close()
  for (const way of [alone(path), path]) {
    const memory = memoryOf(t, {}, way)
    assert.deepEqual([(await stories(memory, 'me')).map((s) => [s.name, s.entries]), (await memory.entries({ taskKey: 'me', story: true })).map((i) => i.content)], [[['the move', 1]], ['Mei lives in Berlin.']])
    memory.close()
  }
})

test('a file of a later version tells all that somebody said in it, with who, when, and what it is found by', async (t) => {
  for (const name of ['middle', 'main']) {
    const memory = memoryOf(t, { embedder, threadKey: 'thread' }, fileOf(t, name)), all = await inWords(memory, 'history')
    // the one in the middle had a key of the application's written over that looked like one of its own, and kept no part that said nothing beside its words
    const flight = all.get('Mei cannot sleep before a flight.')!, tea = all.get('小梅晚上喝了茶。')!, owed = all.get('The landlord owes the deposit.')!, glad = all.get('I was glad of it.')!
    assert.deepEqual([flight.by, flight.at?.toISOString(), flight.source, flight.metadata, tea.kind, tea.occurrence, ids(await memory.around(tea.id))], ['Mei', '2025-12-30T09:00:00.000Z', 'chat/1', { thread: 'a', ...(name === 'main' ? { 'said.by': 'a key of its own' } : {}) }, 'said', '#7', [flight.id, tea.id]])
    assert.deepEqual([owed.foundBy, ids((await memory.recall({ taskKey: 'me', kind: 'promise', query: '押金' })).items), owed.from], [['押金', 'money back'], [owed.id], [flight.id]])
    assert.deepEqual([glad.kind, glad.apart, glad.note, (await memory.recall({ taskKey: 'me', kind: 'feeling', query: 'glad' })).items.length, (await memory.recall({ taskKey: 'me', query: 'glad opened', lens: 'lookup', channels: ['words'] })).items.length], ['feeling', true, 'She smiled.', 1, 0])
    assert.deepEqual((await retrace(memory, { taskKey: 'me', query: 'the trip' })).map((s) => s.name), ['the trip'])

    // what is unsettled still is, and written again it is the same matter
    const book = openMatters(memory, { now: memory.now })
    assert.deepEqual([ids(await book.due({ taskKey: 'me', quietDays: 3 })), matterOf(owed)?.opens], [[owed.id], new Date(2025, 11, 31)])
    assert.equal((await book.open({ ...home, content: 'The landlord owes the deposit.', kind: 'promise', occurrence: 'p1' })).id, owed.id)

    // that the first fee was over when this was written from it is no news
    assert.deepEqual([all.get('So we pay more.')?.from?.length, all.get('So we pay more.')?.changed], [2, undefined])
    assert.equal(all.get('The gate is red.')?.validity?.supersededBy, all.get('The gate is green now.')?.id, 'what was corrected is still')
    await memory.remember({ ...home, content: 'A last word.' })
  }
})

test('what dreams made in it is told as it was, and can be taken back', async (t) => {
  for (const name of ['middle', 'main']) {
    const memory = memoryOf(t, { embedder }, fileOf(t, name)), all = await inWords(memory, 'history'), made = all.get('Tea at night keeps Mei awake before a flight.')!
    assert.deepEqual([made.derived, made.from?.length, dreamOf(made)], [true, 2, { id: 15, direction: 'default', form: 'topic', hunch: true, reason: 'she says so' }])
    assert.equal((await memory.recall({ taskKey: 'me', query: 'Mei flight tea' })).items[0]?.id, made.id)
    assert.deepEqual(ids((await memory.recall({ taskKey: 'me', query: 'at night keeps awake', lens: 'lookup' })).items).filter((id) => made.from!.includes(id) || id === made.id).sort(), made.from, 'lookup hands out what it was made of')

    // one that stood in the place of others, whose words were deleted, tells them alone: it is an entry like any other, with what each had said beside its words
    const beans = all.get('豆子 beans: loose soil, after the last frost.')!, bought = all.get('So I bought beans.')!
    assert.deepEqual([beans.derived, beans.metadata?.pinned, JSON.parse(beans.metadata!['dream.parts']!).length, bought.from], [undefined, 'yes', name === 'main' ? 2 : 1, [beans.id]])
    assert.deepEqual((await memory.ties([bought.id], ['needs'])).map((l) => [l.from, l.to]), [[bought.id, beans.id]])
    assert.deepEqual(Object.keys(made.metadata!).sort(), ['dream.direction', 'dream.form', 'dream.hunch', 'dream.id', 'dream.reason'])

    let shown = ''
    const dreams = dreaming(memory, { ask: async ({ user }) => { shown += user; return '{"changes":[],"reviews":[]}' } }), next = await dreams.dream({ taskKey: 'me' })
    assert.ok(next.read.length > 0 && !next.read.includes(all.get('Otto wants the window.')!.id) && !shown.includes('12:01'), 'it reads on where they had stopped')
    assert.equal(await dreams.undo(15, { taskKey: 'me' }), true)
    assert.deepEqual([(await memory.expand(made.id)).items, (await memory.ties([all.get('Otto wants the window.')!.id], ['dreamt'])).length, (await memory.expand(beans.id)).items[0]?.id], [[], 0, beans.id])
  }
})

test('what a dream had put away holds again where its words are there, and what stood in its place leads to it', async (t) => {
  const read = async (memory: Memory) => {
    const all = await inWords(memory), made = all.get('Caffeine keeps her up 咖啡因让人失眠.')!, tea = all.get('Mei drank tea at ten.')!, awake = all.get('小梅躺着睡不着。')!, legumes = all.get('Legumes 豆类: loose soil, no frost.')!, soil = all.get('豆子要松土。')!
    const found = async (query: string, lens?: string) => ids((await memory.recall({ taskKey: 'me', query, lens })).items)
    assert.deepEqual([made.derived, made.from, made.changed, awake.validity], [true, [tea.id, awake.id], undefined, undefined])
    for (const query of ['caffeine', '咖啡因 失眠']) assert.deepEqual([await found(query, 'lookup'), (await found(query, 'wander'))[0]], [[awake.id, tea.id], made.id])
    // of one of the other two the words are gone: what stands in its place is all there is of them, and the other says its own
    assert.deepEqual([legumes.derived, soil.validity, await found('legumes', 'lookup'), await found('松土', 'lookup')], [undefined, undefined, [legumes.id], [soil.id]])
    // what somebody has replaced since does not come back with it
    const before = await inWords(memory, 'history'), nine = ['The fee is nine.', '费用是九块。', 'Charge: nine 九块钱.']
    assert.deepEqual([nine.map((text) => [all.has(text), before.has(text)]), await found('九块', 'lookup'), all.get('It costs ten now.')!.earlier?.length], [nine.map(() => [false, true]), [], 3])
    // and where one was put away for another, all that was said at the bottom of it holds
    const bottom = ['He planted a tree.', '小鹿天天吃。', 'Otto likes fruit.'].map((text) => all.get(text)!.id)
    assert.deepEqual([all.get('Orchard 果园 in full.')!.derived, all.get('Otto, orchard 果园.')!.derived, (await found('orchard', 'lookup')).sort(), (await found('果园', 'lookup')).sort()], [true, true, [...bottom].sort(), [...bottom].sort()])
    return [made, tea, awake, legumes] as const
  }
  const path = fileOf(t, 'replaced'), now = () => new Date(Date.UTC(2026, 5, 1)), old = memoryOf(t, { now }, alone(fileOf(t, 'replaced')))
  await read(old)
  const memory = memoryOf(t, { now }, path), [made, tea, awake, legumes] = await read(memory), dreams = dreaming(memory, { ask: async () => '{"changes": []}' })
  assert.equal(await dreams.undo(dreamOf(made)!.id, { taskKey: 'me' }), true)
  assert.deepEqual(ids(await memory.entries({ taskKey: 'me', ids: [made.id, tea.id, awake.id, legumes.id] })), [tea.id, awake.id, legumes.id], 'taken back, it is gone, and what they had said is there')
})

test('what is forgotten goes from what a dream had once made of it as well, be that history by now or all there is of another', async (t) => {
  const path = fileOf(t, 'replaced'), memory = memoryOf(t, { now: () => new Date(Date.UTC(2026, 5, 1)) }, path), all = await inWords(memory, 'history')
  await memory.forget('me', ['豆子要松土。', 'The fee is nine.', '费用是九块。'].map((text) => all.get(text)!.id))
  const left = await inWords(memory, 'history'), found = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup', detail: 'full' })).items
  assert.deepEqual(['Charge: nine 九块钱.', 'Legumes 豆类: loose soil, no frost.', 'It costs ten now.'].map((text) => left.has(text)), [false, false, true])
  assert.deepEqual([(await found('豆类 松土')).length, (await found('costs ten')).map((i) => i.earlier)[0]], [0, undefined])
  await memory.scrub(), memory.close()
  const bytes = readFileSync(path)
  for (const word of ['oose soil', '松土', 'harge: nine', '九块']) assert.ok(!bytes.includes(word), word)
})

test('where the version before this put the number of an entry among words, it stands where a filter and a move see to it', async (t) => {
  const now = () => new Date(Date.UTC(2026, 5, 1)), path = fileOf(t, 'named')
  for (const way of [alone(path), path, path]) {
    const memory = memoryOf(t, { now }, way), all = await inWords(memory, 'history'), drill = all.get('Mei cannot sleep for the drill next door, and tea has nothing to do with it.')!, away = all.get('小鹿没病，她没来上课是去看外婆了。')!
    for (const [guess, by] of [['Tea keeps Mei awake.', drill], ['小鹿淋雨病了，所以没来。', away]] as const) {
      const { id, validity } = all.get(guess)!
      assert.deepEqual([validity?.end !== undefined, validity?.endedReason, (await memory.ties([id], ['disputes'])).map((l) => [l.from, l.to, l.derived])], [true, 'something said later speaks against it', [[by.id, id, true]]])
    }
    const ahe = sharedWords(memory, 'said').companionOf('ahe'), [tired] = await ahe.recall('tired'), door = (await memory.entries({ taskKey: 'ahe', content: 'She shut the door.' }))[0]!
    assert.deepEqual([tired?.text, tired?.before.map((u) => [u.text, u.influences[0]?.took, ids(u.because)]), tired?.kept.map((k) => ids(k.because)), (await ahe.find('3'))?.text], ['She is tired', [['She wants to be alone', 'a goodbye', [door.id]]], [[door.id]], 'She wants to be alone'])
    assert.ok((await memory.entries({ taskKey: 'ahe', where: () => true })).every((e) => e.metadata === undefined && !('internal' in e)))
    memory.close()
  }
  // and a dream that found one wrong can still be taken back
  const memory = memoryOf(t, { now }, path), dreams = dreaming(memory, { ask: async () => '{"changes": [], "reviews": []}' })
  assert.deepEqual([await dreams.undo(2, { taskKey: 'me' }), (await dreams.hunches('me')).open.map((e) => e.content), (await dreams.hunches('me')).corrected.length, (await memory.ties(ids(await memory.entries({ taskKey: 'me' })), ['disputes'])).length], [true, ['Tea keeps Mei awake.'], 1, 1])
})

test('opened once it is brought up to date for good, and opened for reading alone it tells the same and does not change by a byte', async (t) => {
  for (const [name, options] of [['first', {}], ['middle', { embedder, threadKey: 'thread' }], ['main', { embedder, threadKey: 'thread' }], ['replaced', {}], ['named', {}]] as [string, MemoryOptions][]) {
    const [path, other] = [fileOf(t, name), fileOf(t, name)], now = () => new Date(Date.UTC(2026, 5, 1)), learning = { recall: false, expand: false }, bytes = readFileSync(path)
    for (let time = 0; time < 2; time++) openMemory(other, options).close()
    const old = openMemory(alone(path), { ...options, now }), brought = openMemory(other, { ...options, now, learning }), unread = async (memory: Memory) => (await dreaming(memory, { ask: async () => '{"changes": [], "reviews": []}' }).dream({ taskKey: 'me' })).read
    assert.deepEqual([await answers(old), await unread(old)], [await answers(brought), await unread(brought)], name)
    for (const write of [() => old.remember({ ...home, content: 'no' }), () => old.amend(1, { taskKey: 'me', note: 'no' }), () => old.forget('me')]) await assert.rejects(write(), /attempt to write a readonly database/)
    old.close(), brought.close()
    assert.ok(readFileSync(path).equals(bytes))
  }
})

test('who reads an older file goes on reading while somebody else brings it up to date, and writes to it', async (t) => {
  for (const name of ['first', 'middle', 'main', 'replaced', 'named']) {
    const path = fileOf(t, name), now = () => new Date(Date.UTC(2026, 5, 1)), learning = { recall: false, expand: false }, reader = memoryOf(t, { now }, alone(path)), before = await answers(reader)
    const writer = memoryOf(t, { now, learning }, path)
    assert.deepEqual(await answers(reader), before, name)
    const { id } = await writer.remember({ ...home, content: '海风拂面 and more.' })
    assert.deepEqual([(await reader.recall({ taskKey: 'me', query: '海风', lens: 'lookup' })).items[0]?.id, await answers(reader)], [id, await answers(writer)], name)
  }
})

test('who only reads is told what others write meanwhile, and what cannot be read so says what to do', async (t) => {
  const path = join(folder(t), 'memory.db'), writer = memoryOf(t, {}, path), tea = await writer.remember({ ...home, content: '茶凉了。' }), reader = memoryOf(t, {}, alone(path))
  await writer.remember({ ...home, content: '海风拂面 and more.' })
  assert.deepEqual((await reader.recall({ taskKey: 'me', query: '海风' })).items.length, 1)
  await writer.forget('me', [tea.id])
  assert.deepEqual((await reader.recall({ taskKey: 'me', query: '茶凉' })).items, [])
  assert.throws(() => openMemory(alone(path), { apart: { log: true } }).close() ?? assert.fail('nothing to move'), /nothing to move/)
  await writer.remember({ ...home, kind: 'log', content: '12:01' })
  assert.throws(() => openMemory(alone(path), { apart: { log: true } }), /'log' is not kept apart.*leave the kind out of 'apart', or open the file once for writing/)

  const other = new DatabaseSync(path)
  other.exec("INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, grade, created_at, last_recalled_position, stability) VALUES ('memory', 'me', 'home', '纸船', '纸船', 'x', 1, '2026-01-01 00:00:00+00:00', 0, 20)")
  assert.throws(() => openMemory(alone(path)), /another program wrote.*open it once for writing/)
  openMemory(path).close()
  const then = openMemory(alone(path))
  assert.equal((await then.recall({ taskKey: 'me', query: '纸船' })).items.length, 1)
  then.close(), other.close()

  const empty = new DatabaseSync(`${path}.empty`)
  empty.exec('CREATE TABLE notes (text TEXT)')
  empty.close()
  assert.throws(() => openMemory(alone(`${path}.empty`)), /no memory in .* open it once for writing/)
  assert.throws(() => openMemory(`file:${path.replaceAll('\\', '/')}#1?mode=ro`), /'#' ends the path of a URI/)
})

test('a file of your own can hold the memory beside its tables, and is written anew only where that harms none of them', async (t) => {
  const path = join(folder(t), 'app.db'), app = new DatabaseSync(path)
  app.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT)')
  const memory = memoryOf(t, {}, path)
  await memory.remember({ ...home, content: 'The passport is in the drawer.' })
  await memory.forget('me')
  assert.equal(await memory.scrub(), true)
  app.exec('CREATE TABLE loose (text TEXT)')
  await assert.rejects(memory.scrub(), /the rows of table 'loose' have no INTEGER PRIMARY KEY/)
  app.close()
})
