// Companions share the words and keep their own minds. A correction says whose understanding is worth another look and changes
// nobody's, and an application that tells its events again at every start changes nothing either.

import assert from 'node:assert/strict'
import { existsSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sharedWords, type Companion, type SharedWords } from '../src/companions.ts'
import { compositeMemory } from '../src/core/composite.ts'
import type { MemoryEngine } from '../src/core/engine.ts'
import { ArgumentError, UnsupportedError } from '../src/core/errors.ts'
import { defaultParts } from '../src/core/factory.ts'
import { graphMemory } from '../src/core/graph/engine.ts'
import { lexicalMemory } from '../src/core/lexical.ts'
import type { MemoryRef } from '../src/core/records.ts'
import type { EntryStore } from '../src/core/store.ts'
import { memoryGraph, memoryWords } from '../src/stores/memory.ts'
import { sqliteStores } from '../src/stores/sqlite/index.ts'
import { folder } from './help.ts'

interface Home {
  engine: MemoryEngine
  words: SharedWords
  ahe: Companion
  shitou: Companion
}
function homeOf(store: EntryStore = memoryGraph()): Home {
  const engine = compositeMemory('home', [graphMemory('home/graph', store, {}, defaultParts())]), words = sharedWords(engine)
  return { engine, words, ahe: words.companionOf('companion/ahe'), shitou: words.companionOf('companion/shitou') }
}
async function inFile<T>(file: string, work: (home: Home) => Promise<T>): Promise<T> {
  const { graph, close } = sqliteStores(file)
  try { return await work(homeOf(graph)) } finally { close() }
}

const lived = async ({ engine }: Home, taskKey: string, content: string) => (await engine.remember({ taskKey, scope: 'lived', content })).reference
const ask = async ({ engine }: Home, taskKey: string, query: string) => (await engine.recall({ taskKey, query, limit: 20 })).items.map((item) => item.headline)
const only = <T>(all: readonly T[]): T => { assert.equal(all.length, 1); return all[0]! }

const enough = '到这里吧', tired = '小满是累了，不是赶我走', reminder = '小满累的时候话就短，不是赶人', staying = 'Saturday afternoon I am staying in'

test('after a reopen a topic leads back to every line that shaped a thought, and each companion decides alone', async (t) => {
  const place = folder(t), first = join(place, 'first.db'), moved = join(place, 'moved.db')
  let project: MemoryRef | undefined, revision: string | undefined
  await inFile(first, async (home) => {
    const { engine, words, ahe, shitou } = home, said = await words.keep(enough, { by: 'Xiaoman', source: 'table-7/12' }), door = await lived(home, 'companion/ahe', '上次小满说完就关了门')
    const alone = await ahe.understand('小满想一个人待着', [{ on: said, effect: '听成了送客' }], { source: 'table-7/13', why: '上次就是这样', because: [door] })

    // a remark that another companion made aloud, remembered later, and the two lines thought over together
    const remark = await words.keep(reminder, { by: 'Shitou', source: 'table-7/14' })
    await shitou.understand('小满今天撑不住了', [{ on: said, effect: '声音很轻' }], { source: 'table-7/14' })
    assert.ok(await ahe.change(alone, tired, { why: '石头见过的次数比我多', source: 'table-7/15', of: [{ on: said, effect: '今天确实到这里' }, { on: remark, effect: '短话不等于生气' }] }))

    project = (await engine.remember({ taskKey: 'project/balcony', scope: 'log', content: 'the east pots get sun after two' })).reference
    revision = await engine.viewOf!('project/balcony').revisionOf(project)
    assert.ok(await words.correct(said, '这一章写到这里，人别走', { why: '话说短了', by: 'Xiaoman', source: 'table-9/2' }))
  })
  // nothing may be left behind in a journal: what follows reads the closed file alone
  assert.equal(existsSync(`${first}-wal`), false)
  renameSync(first, moved)

  await inFile(moved, async (home) => {
    const { words, ahe, shitou } = home
    // the topic is in the first words and nowhere in what either companion thinks
    const mine = only(await ahe.recall(enough)), theirs = only(await shitou.recall(enough))
    assert.deepEqual([mine.text, mine.why, mine.source], [tired, '石头见过的次数比我多', 'table-7/15'])
    assert.deepEqual(mine.influences.map(({ words: said, effect, changed }) => [said[0]?.text, said[0]?.by, said[0]?.source, said.at(-1)?.text, said[0]?.endedBecause, effect, changed]), [
      [enough, 'Xiaoman', 'table-7/12', '这一章写到这里，人别走', '话说短了', '今天确实到这里', true], [reminder, 'Shitou', 'table-7/14', reminder, undefined, '短话不等于生气', false],
    ])
    const alone = only(mine.before), [heard] = alone.influences
    assert.deepEqual([alone.text, alone.why, alone.givenUpBecause, alone.stands], ['小满想一个人待着', '上次就是这样', '石头见过的次数比我多', false])
    assert.deepEqual([alone.influences.length, heard?.words[0]?.text, heard?.effect], [1, enough, '听成了送客'])
    assert.equal(only(alone.because).content, '上次小满说完就关了门')
    // and by what it once thought it finds what it thinks now
    assert.deepEqual(only(await ahe.recall('一个人待着')).entry.reference, mine.entry.reference)
    assert.deepEqual(await ahe.recall('快递单号'), [])

    assert.deepEqual(only(await ahe.toReconsider()).entry.reference, mine.entry.reference)
    const [one, other] = mine.influences.map(({ words: said }) => said.at(-1)!)
    assert.ok(await ahe.change(mine, '小满想有人陪，只是不想再写了', { why: '他说了人别走', source: 'table-9/3', of: [{ on: one!, effect: '这回说全了' }, { on: other!, effect: '仍然成立' }] }))
    // one changed; the other is as it was, to the revision, and still waits for its own decision
    assert.equal(only(await shitou.toReconsider()).entry.revision, theirs.entry.revision)
    const lamp = await lived(home, 'companion/shitou', '那天他是扶着桌子站起来的')
    assert.ok(await shitou.keep(theirs, { why: '累是真的，订正没有改这一点', source: 'table-9/3', because: [lamp] }))
    assert.equal(words.taskKey, 'said')
  })

  await inFile(moved, async (home) => {
    const { engine, ahe, shitou } = home
    assert.deepEqual([await ahe.toReconsider(), await shitou.toReconsider()], [[], []])
    const changed = only(await ahe.recall('这一章写到这里'))
    assert.deepEqual([changed, ...changed.before].map(({ source }) => source), ['table-9/3', 'table-7/15', 'table-7/13'])
    assert.deepEqual(changed.influences.map(({ words: said }) => said[0]?.text), ['这一章写到这里，人别走', reminder])
    assert.equal(changed.before[0]?.influences[0]?.words[0]?.text, enough, 'what it had heard then is still what it heard')
    assert.equal((await ask(home, 'companion/ahe', tired)).includes(tired), false)

    const kept = only(await shitou.recall(enough)), decision = only(kept.kept)
    assert.deepEqual([kept.text, kept.stands, kept.before.length], ['小满今天撑不住了', true, 0])
    assert.deepEqual([decision.why, only(decision.words).text, only(decision.because).content], ['累是真的，订正没有改这一点', '这一章写到这里，人别走', '那天他是扶着桌子站起来的'])
    assert.deepEqual(only(await shitou.recall('扶着桌子')).entry.reference, kept.entry.reference, 'found by what it had lived through as well')

    // a companion that is let go takes its own memory and nobody else's, and the experience of the project never moved
    await engine.forget!('companion/ahe')
    assert.equal(await ahe.trace(changed.entry.reference), undefined)
    assert.ok(await shitou.trace(kept.entry.reference))
    assert.equal(await engine.viewOf!('project/balcony').revisionOf(project!), revision)
    assert.deepEqual(await ask(home, 'project/balcony', 'east pots sun'), ['the east pots get sun after two'])
  })
})

// Compared by the whole exported memory, so that a repeat which only strengthened or aged something would show.
test('every event that is told again at each start writes nothing, and answers what it answered', async (t) => {
  const file = join(folder(t), 'home.db')
  let before: string[] | undefined
  for (let start = 1; start <= 3; start++) {
    await inFile(file, async ({ engine, words, ahe, shitou }) => {
      const said = await words.keep(enough, { by: 'Xiaoman', source: 'message-12' }), joke = await words.keep('我把自行车卖了', { by: 'Laozhou', source: 'message-13' })
      const door = await ahe.remember('上次小满说完就关了门', { source: 'turn-1' }), alone = await ahe.understand('小满想一个人待着', [{ on: said }], { source: 'turn-1', why: '上次就是这样', because: [door] })
      const weary = await shitou.understand('小满今天撑不住了', [{ on: said }, { on: joke }], { source: 'turn-1' }), now = await words.correct(said, '这一章写到这里，人别走', { why: '话说短了', by: 'Xiaoman', source: 'message-31' })
      assert.equal(now?.source, 'message-31')
      assert.equal(await words.withdraw(joke, '说着玩的'), true)
      const kept = await shitou.keep(start === 1 ? only(await shitou.toReconsider()) : weary, { why: '累是真的', source: 'turn-2' })
      assert.equal(only(kept!.kept).why, '累是真的')
      const changed = await ahe.change(alone, '小满想有人陪', { why: '他说了人别走', source: 'turn-2', of: [{ on: now! }] })
      assert.deepEqual([changed?.text, changed?.stands, changed?.before.length], ['小满想有人陪', true, 1])
      assert.deepEqual([alone.stands, alone.source, only(alone.because).reference], [start === 1, 'turn-1', door])
      assert.deepEqual([await ahe.toReconsider(), await shitou.toReconsider()], [[], []])

      const held: string[] = []
      for (const task of [words.taskKey, ahe.taskKey, shitou.taskKey]) await engine.export!(task, undefined, (line) => { held.push(line) })
      assert.deepEqual(held, before ??= held)
    })
  }
})

test('only what rests on the corrected words is marked, not the same words from another source nor what sounds alike', async () => {
  const home = homeOf(), { words, ahe } = home, keep = (by: string, source: string) => words.keep(staying, { by, source })
  // another person in the same session, and the same person in another
  const xiaoman = await keep('Xiaoman', 'session-1'), laozhou = await keep('Laozhou', 'session-1'), again = await keep('Xiaoman', 'session-2'), idOf = ({ entry }: { entry: { reference: MemoryRef } }) => entry.reference.id
  assert.equal(new Set([xiaoman, laozhou, again].map(idOf)).size, 3)
  assert.deepEqual([(await words.read(xiaoman.entry.reference))?.by, laozhou.by, again.source], ['Xiaoman', 'Laozhou', 'session-2'])
  // one conclusion drawn from each, in the same words, and one from two of them
  const fromXiaoman = await ahe.understand('bring dinner over on Saturday', [{ on: xiaoman }], { source: 'turn-1' }), fromLaozhou = await ahe.understand('bring dinner over on Saturday', [{ on: laozhou }], { source: 'turn-2' })
  await ahe.understand('nobody goes out on Saturday', [{ on: laozhou }, { on: again }], { source: 'turn-3' })
  const both = await ahe.understand('they are staying in together', [{ on: laozhou }, { on: xiaoman }], { source: 'turn-4' })
  // the words themselves, resting on no source
  await lived(home, 'companion/ahe', `Xiaoman said: ${staying}`)

  await words.correct(xiaoman, 'Sunday afternoon I am staying in', { why: 'the wrong day', by: 'Xiaoman', source: 'session-3' })
  const marked = await ahe.toReconsider(), { words: said } = only((await ahe.trace(fromLaozhou.entry.reference))!.influences)
  assert.deepEqual(new Set(marked.map(idOf)), new Set([fromXiaoman, both].map(idOf)))
  assert.deepEqual(marked.find(({ source }) => source === 'turn-4')?.influences.map(({ changed }) => changed), [false, true])
  assert.deepEqual([said.at(-1)?.by, said.at(-1)?.stands, said.length], ['Laozhou', true, 1])

  // a message that is delivered twice is the same telling, and reopens nothing
  const twice = await keep('Xiaoman', 'session-1')
  assert.deepEqual([twice.entry.reference, twice.stands], [xiaoman.entry.reference, false])
})

test('one source is one act, so a turn that is thought again with another result is refused, and the first can be asked for', async () => {
  const { words, ahe, shitou } = homeOf(), said = await words.keep('the soup was interesting', { by: 'Xiaoman', source: 'note-1' }), [on] = [[{ on: said }]]
  const liked = await ahe.understand('Xiaoman liked the soup', on, { source: 'turn-1' }), kept = await ahe.keep(liked, { why: 'nothing says otherwise', source: 'turn-2' }), polite = (await ahe.change(kept!, 'Xiaoman was being polite', { why: 'the bowl was left half full', source: 'turn-3' }))!
  for (const source of ['turn-1', 'turn-2', 'turn-3']) await assert.rejects(ahe.understand('Xiaoman was not hungry', on, { source }), /One source is one act/)
  await assert.rejects(ahe.change(polite, 'Xiaoman was not hungry', { why: 'a guess', source: 'turn-1' }), /One source is one act/)
  await assert.rejects(ahe.keep(polite, { why: 'still so', source: 'turn-2' }), /One source is one act/)

  const found = async (source: string) => { const one = await ahe.find(source); return one && [one.entry.reference, one.entry.revision, one.stands] }, [first] = polite.before
  assert.deepEqual(await found('turn-3'), [polite.entry.reference, polite.entry.revision, true])
  assert.deepEqual([await found('turn-2'), await found('turn-1')], [[liked.entry.reference, first?.entry.revision, false], [liked.entry.reference, first?.entry.revision, false]])
  assert.equal(await ahe.find('turn-4'), undefined)
  // a source is one companion's: the first turn of the other is its own
  assert.equal((await shitou.understand('Xiaoman was not hungry', on, { source: 'turn-1' })).stands, true)
  await assert.rejects(ahe.understand('the soup was cold', [], { source: 'turn-5' }), ArgumentError)
})

test('one that was kept comes up again only when its words change once more, even by a correction that is dated back', async () => {
  const { engine, words, shitou } = homeOf(), said = await words.keep('dinner is on Sunday', { by: 'Laozhou', source: 'note-1' })
  await shitou.keep(await shitou.understand('Laozhou wants everyone there', [{ on: said }], { source: 'turn-1' }), { why: 'it is Laozhou', source: 'turn-2' })
  // the host writes this correction itself and dates it back, so by the clock nothing ended after the companion last looked
  const { reference: monday } = await engine.remember({ taskKey: words.taskKey, scope: 'said', content: 'dinner is on Monday', occurrence: 'note-2', validFrom: new Date(Date.now() - 365 * 86_400_000), supersedes: [said.entry.reference] })
  const seen = only(await shitou.toReconsider()), days = ['dinner is on Sunday', 'dinner is on Monday', 'dinner is on Tuesday']

  // corrected again before the companion answers: the answer covers what it was shown, and no more
  assert.ok(await words.correct((await words.read(monday))!, days[2]!, { why: 'wrong again', by: 'Laozhou', source: 'note-3' }))
  assert.deepEqual((await shitou.keep(seen, { why: 'the day does not matter', source: 'turn-3' }))?.entry.reference, seen.entry.reference)
  const again = only(await shitou.toReconsider())
  assert.deepEqual(only(again.influences).words.map(({ text }) => text), days)
  await shitou.keep(again, { why: 'nor does this one', source: 'turn-4' })
  assert.deepEqual(await shitou.toReconsider(), [])
  assert.deepEqual((await shitou.find('turn-4'))?.kept.map((kept) => only(kept.words).text), days, 'each decision keeps what the words said when it was made')
})

test('a repeated withdrawal keeps a trailing BOM and trims a next-line character in the reason', async () => {
  for (const suffix of ['\ufeff', '\u0085']) {
    const { words } = homeOf()
    const said = await words.keep('the ferry leaves at nine', { by: 'Mei', source: 'm1' })
    assert.equal(await words.withdraw(said, 'gone' + suffix), true)
    assert.equal(await words.withdraw(said, 'gone' + suffix), true)
    assert.equal(await words.withdraw(said, 'gone'), suffix === '\u0085')
  }
})

test('words that are withdrawn or erased bring up what rests on them, and an answer to a stale reading changes nothing', async () => {
  const { engine, words, ahe } = homeOf(), said = await words.keep('I sold the bicycle', { by: 'Laozhou', source: 'note-1' }), held = await ahe.understand('Laozhou will need a lift', [{ on: said }], { source: 'turn-1' })
  assert.equal(await words.withdraw(said, 'it was a joke'), true)
  assert.equal(await words.withdraw(said, 'again'), false)
  assert.equal(await words.correct(said, 'I lent the bicycle', { why: 'too late', by: 'Laozhou', source: 'note-2' }), undefined)

  const seen = only(await ahe.toReconsider()), now = seen.influences[0]?.words.at(-1)
  assert.deepEqual([now?.endedBecause, now?.stands], ['it was a joke', false])
  assert.ok(await ahe.change(seen, 'Laozhou was joking', { why: 'nothing was sold', source: 'turn-2' }))
  assert.equal(await ahe.change(seen, 'Laozhou moved away', { why: 'a second answer to one reading', source: 'turn-3' }), undefined)
  assert.equal(await ahe.keep(held, { why: 'a stale answer', source: 'turn-4' }), undefined)
  assert.deepEqual(await ahe.toReconsider(), [])

  await engine.forget!(words.taskKey)
  const left = only(await ahe.toReconsider())
  assert.deepEqual([left.text, left.influences[0]?.words], ['Laozhou was joking', []])
  await ahe.keep(left, { why: 'it was funny all the same', source: 'turn-5' })
  assert.deepEqual(await ahe.toReconsider(), [])
})

test('coming back to a thought that was given up is a new one, and the way there is kept with every reason', async () => {
  const home = homeOf(), { words, ahe } = home, said = await words.keep('the soup was interesting', { by: 'Xiaoman', source: 'note-1' }), meals: MemoryRef[] = []
  // more than an expansion returns by default
  for (let i = 1; i <= 12; i++) meals.push(await lived(home, 'companion/ahe', `meal ${i} was finished to the last spoon`))
  const liked = await ahe.understand('Xiaoman liked the soup', [{ on: said }], { source: 'turn-1', because: meals })
  assert.equal(liked.because.length, 12)
  const polite = (await ahe.change(liked, 'Xiaoman was being polite', { why: 'the bowl was left half full', source: 'turn-2' }))!, return_ = () => ahe.change(polite, 'Xiaoman liked the soup', { why: 'Xiaoman asked for the recipe', source: 'turn-3' }), back = (await return_())!
  assert.notDeepEqual(back.entry.reference, liked.entry.reference)
  assert.equal(back.stands, true)
  assert.deepEqual(back.before.map(({ givenUpBecause }) => givenUpBecause).reverse(), ['the bowl was left half full', 'Xiaoman asked for the recipe'])
  // told again, each act answers with what it made
  assert.deepEqual((await return_())?.entry.reference, back.entry.reference)
  assert.deepEqual((await ahe.understand('Xiaoman liked the soup', [{ on: said }], { source: 'turn-1' })).entry.reference, liked.entry.reference)
})

// Why a companion is a task and not a scope: the layout that looks simpler hands one companion the thought of another.
test('in one task with a scope each a recall brings one companion the thought of the other, and with a task each it does not', async () => {
  const home = homeOf(), { engine, words, ahe, shitou } = home, { reference: said } = await engine.remember({ taskKey: 'shared', scope: 'said', content: staying }), links = [{ to: said, kind: 'rests-on', symmetric: true }]
  await engine.remember({ taskKey: 'shared', scope: 'ahe', content: 'Xiaoman is tired', links })
  await engine.remember({ taskKey: 'shared', scope: 'shitou', content: 'Xiaoman hopes for company', links })
  assert.ok((await engine.recall({ taskKey: 'shared', scope: 'ahe', query: 'Xiaoman tired' })).items.some(({ headline }) => headline === 'Xiaoman hopes for company'))

  const heard = [{ on: await words.keep(staying, { by: 'Xiaoman', source: 'message-12' }) }]
  await ahe.understand('Xiaoman is tired', heard, { source: 'turn-1' })
  await shitou.understand('Xiaoman hopes for company', heard, { source: 'turn-1' })
  assert.deepEqual(await ask(home, 'companion/ahe', 'Xiaoman tired'), ['Xiaoman is tired'])
})

test('what an understanding keeps of itself is written as the .NET library writes it, and read from there', async () => {
  const { engine, words, ahe } = homeOf(), said: Awaited<ReturnType<typeof words.keep>>[] = []
  for (let i = 0; i < 12; i++) said.push(await words.keep(`line ${i}`, { by: 'Lin', source: `m${i}` }))
  const door = await ahe.remember('the door shut', { source: 'day-1' })
  // the later saying first, whose number an object would put last
  const made = await ahe.understand('they "are" tired', [{ on: said[10]!, effect: 'a\tsigh 😀' }, { on: said[1]!, effect: '到此为止' }], { source: 'day-2', why: 'so\u3000it seems', because: [door, door], metadata: { page: '7' } }), kept = await ahe.keep(made, { source: 'day-3', why: 'still' })
  assert.deepEqual(made.entry.metadata, { page: '7', understanding: `{"source":"day-2","why":"so\\u3000it seems","effects":{"11":"a\\tsigh \\uD83D\\uDE00","2":"到此为止"},"because":["${door.id}"],"sources":["day-2"]}` })
  assert.equal(made.entry.recheck, 'rests-on 11 11 home/graph\nrests-on 2 2 home/graph')
  assert.equal(kept?.entry.metadata?.understanding, `{"source":"day-2","why":"so\\u3000it seems","effects":{"11":"a\\tsigh \\uD83D\\uDE00","2":"到此为止"},"because":["${door.id}"],"kept":[{"source":"day-3","why":"still","seen":["11","2"]}],"sources":["day-2","day-3"]}`)
  assert.deepEqual(kept?.influences.map(({ effect }) => effect), ['a\tsigh 😀', '到此为止'])

  await words.withdraw(said[1]!, 'not so')
  const changed = await ahe.change(only(await ahe.toReconsider()), 'they sleep', { source: 'day-4', why: 'the light is out' })
  assert.deepEqual([changed?.entry.recheck, changed?.entry.metadata?.understanding], ['rests-on 11 11 home/graph\nrests-on 2 2-withdrawn home/graph', `{"source":"day-4","why":"the light is out","before":"${made.entry.reference.id}","line":["day-2","day-3"],"sources":["day-2","day-3","day-4"]}`])
  const { items } = await engine.expand!({ reference: changed!.entry.reference, taskKey: ahe.taskKey, validity: 'history', includedKinds: ['once-thought'] })
  assert.deepEqual(items.map(({ reference }) => reference.id), [changed!.entry.reference.id, made.entry.reference.id])
})

test('an influence that was read can be rested on again, and words that are named twice are one', async () => {
  const { words, ahe } = homeOf(), one = await words.keep('one', { by: 'Lin', source: 'a' }), two = await words.keep('two', { by: 'Lin', source: 'b' })
  const first = await ahe.understand('both', [{ on: one }, { on: two, effect: 'second' }, { on: one, effect: 'first' }], { source: '1' })
  assert.deepEqual(first.influences.map(({ words: said, effect }) => [said[0]?.text, effect]), [['one', 'first'], ['two', 'second']])
  const next = await ahe.change(first, 'both still', { source: '2', why: 'so', of: first.influences.map((influence) => ({ ...influence, effect: `${influence.effect} again` })) })
  assert.deepEqual(next?.influences.map(({ effect }) => effect), ['first again', 'second again'])
})

test('what cannot be kept is refused before anything is written', async () => {
  const { engine, words, ahe } = homeOf(), how = { by: 'Lin', source: 'a' }, said = await words.keep('hello', how)
  assert.throws(() => sharedWords(lexicalMemory('words', memoryWords())), UnsupportedError)
  assert.throws(() => sharedWords(engine, ' '), ArgumentError)
  assert.throws(() => words.companionOf('said'), /memory is its own/)
  for (const wrong of [words.keep(' ', how), words.keep('hello', { ...how, by: '' }), words.keep('hello', { ...how, source: ' ' }), words.withdraw(said, ' '), words.recall(' '), ahe.recall(' '), ahe.find(''), ahe.remember('x', { source: 'x'.repeat(201) })]) await assert.rejects(wrong, ArgumentError)
  await assert.rejects(words.keep('hello', { by: 'Lin', source: 'x'.repeat(195) }), /are 198 characters together, and 197 is the most/)
  assert.ok(await words.keep('hello', { by: 'Lin', source: 'x'.repeat(194) }))
  const heldIn = async (task: string) => (await engine.viewOf!(task).recall({ validity: 'history' })).items.length
  assert.deepEqual([await heldIn('said'), await heldIn('companion/ahe'), await ahe.recall('hello', 0)], [2, 0, []])
})
