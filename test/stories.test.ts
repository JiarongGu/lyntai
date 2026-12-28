// Looking back, what is unsettled, how it felt, and several who heard the same: all of it stands on the memory from outside.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { sharedWords } from '../src/companions.ts'
import { feelings } from '../src/feelings.ts'
import { matterOf, openMatters, tellMatters } from '../src/matters.ts'
import { retrace, stories, tellStories } from '../src/retrace.ts'
import { readingTools } from '../src/tools.ts'
import type { Memory } from '../src/index.ts'
import { day, folder, home, ids, memoryOf } from './help.ts'

const on = (date: number) => new Date(2025, 10, date, 12)

/** Six moments of one play, told between other things, in the order they were written and not that in which they happened. */
async function play(memory: Memory): Promise<number[]> {
  const told: number[] = [], small = async (i: number) => { await memory.remember({ ...home, content: `Small talk number ${i}, of the weather.` }) }
  for (const [i, [content, date]] of ([['I fear I forget my lines.', 2], ['The rehearsal went well.', 5], ['I look forward to it.', 8], ['The night of the play passed.', 9], ['The costume went back.', 12], ['We read it aloud before all that.', 1]] as const).entries()) {
    await small(i)
    told.push((await memory.remember({ ...home, content, at: on(date), by: 'Mei', story: 'the play', note: i === 0 ? 'Her voice shook.' : undefined })).id)
  }
  return told
}

test('one thing that went on is brought back whole and in the order it happened, by a topic, its name, or any entry of it', async (t) => {
  const memory = memoryOf(t), told = await play(memory), inOrder = [told[5], ...told.slice(0, 5)]
  for (const query of [{ query: 'rehearsal' }, { query: 'the play' }, { id: told[4] }]) {
    const found = await retrace(memory, { taskKey: 'me', ...query })
    assert.deepEqual(found.map((s) => [s.name, ids(s.items), s.more]), [['the play', inOrder, 0]])
  }
  assert.deepEqual(await retrace(memory, { taskKey: 'me', query: 'small talk weather' }), [], 'what belongs to nothing is no story')
  const [cut] = await retrace(memory, { taskKey: 'me', query: 'rehearsal', limit: 3 })
  assert.deepEqual([ids(cut!.items), cut?.more], [[told[0], told[1], told[4]], 3], 'what matched, how it ended, and what lies nearest')
  assert.deepEqual((await stories(memory, 'me')).map((s) => [s.name, s.entries, s.first, s.latest]), [['the play', 6, on(1), on(12)]])
  assert.ok(tellStories(await retrace(memory, { taskKey: 'me', query: 'the play' })).includes('- 2025-11-02 Mei: I fear I forget my lines. (the play; Her voice shook.)'))
})

test('a story goes on through what came from its entries, what replaced them, and what somebody said belongs to it', async (t) => {
  const memory = memoryOf(t), dread = await memory.remember({ ...home, content: 'I fear I forget my lines.', at: on(2) }), advice = await memory.remember({ ...home, content: 'We go through them on Sunday.', at: on(3), from: [dread.id] })
  const monday = await memory.remember({ ...home, content: 'On Monday, then.', at: on(4), supersedes: [advice.id], reason: 'Sunday the hall is shut.' }), song = await memory.remember({ ...home, content: 'She hummed all day.', at: on(5) })
  await memory.link(song.id, dread.id, { kind: 'same-story' })
  const other = await memory.remember({ ...home, content: 'The trip to Oslo.', at: on(1), story: 'Oslo', links: [{ to: dread.id, kind: 'reminds-of' }] })
  await memory.remember({ ...home, content: 'All in all a good month.', at: on(30), from: [dread.id, other.id] })
  const found = await retrace(memory, { taskKey: 'me', id: monday.id })
  assert.deepEqual(found.map((s) => [s.name, ids(s.items)]), [[undefined, [dread.id, advice.id, monday.id, song.id]]])
  assert.deepEqual(tellStories(found).split('\n').slice(2, 4), ['- 2025-11-03 We go through them on Sunday. (no longer so: Sunday the hall is shut.)', '- 2025-11-04 On Monday, then.'])
  assert.deepEqual((await retrace(memory, { taskKey: 'me', id: dread.id, links: ['reminds-of'], where: (e) => e.id !== song.id })).map((s) => s.name), [undefined, 'Oslo'])
  assert.deepEqual((await retrace(memory, { taskKey: 'me', id: other.id })).map((s) => ids(s.items)), [[other.id]])
  assert.deepEqual(await retrace(memory, { taskKey: 'other', id: dread.id }), [])
})

test('what where hides is not told by what took its place either, nor does it cut a story in two', async (t) => {
  const memory = memoryOf(t), paris = await memory.remember({ ...home, content: 'Mei lives in Paris.', at: on(1) }), rome = await memory.remember({ ...home, content: 'Mei lives in Rome.', at: on(2), supersedes: [paris.id], reason: 'She fell in love.' }), oslo = await memory.remember({ ...home, content: 'Mei lives in Oslo.', at: on(3), supersedes: [rome.id] })
  const [all] = await retrace(memory, { taskKey: 'me', id: oslo.id }), [some] = await retrace(memory, { taskKey: 'me', id: oslo.id, where: (e) => e.id !== rome.id })
  assert.deepEqual([ids(all!.items), all!.items[2]?.earlier?.length, ids(some!.items), some!.items[1]?.earlier?.map((e) => e.id)], [[paris.id, rome.id, oslo.id], 2, [paris.id, oslo.id], [paris.id]])
  const told = JSON.stringify(await retrace(memory, { taskKey: 'me', id: oslo.id, where: (e) => e.id !== paris.id }))
  assert.deepEqual([told.includes('Paris'), told.includes('love'), told.includes('Rome')], [false, false, true])
})

test('what is unsettled comes back by itself on its day, until somebody says how it ended', async (t) => {
  const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), due = async (quietDays = 3) => ids(await book.due({ taskKey: 'me', quietDays }))
  const quarrel = await memory.remember({ ...home, content: 'Argued with the landlord.' }), deposit = await book.open({ ...home, content: 'The landlord owes the deposit.', from: [quarrel.id] })
  const interview = await book.open({ ...home, content: 'How the interview went.' }, { from: new Date(memory.now().getTime() + 4 * day) })
  assert.deepEqual([await due(), (await book.all({ taskKey: 'me' })).length], [[deposit.id], 2])
  assert.equal(tellMatters(await book.due({ taskKey: 'me', quietDays: 3 })).split('\n')[1], '- [2] The landlord owes the deposit.', 'by its number, or a model could not say of which one it hears that it is settled')
  assert.equal(tellMatters([{ headline: 'Ring\nOtto.' }]).split('\n')[1], '- Ring Otto.')

  // told again while it is open it is the same one, and brought up it is left alone for a while
  assert.equal((await book.open({ ...home, content: 'The landlord owes the deposit.' })).id, deposit.id)
  assert.equal(await book.raised({ id: deposit.id, taskKey: 'me' }), true)
  assert.deepEqual([await due(), await due(0)], [[], [deposit.id]])
  memory.pass(5 * day)
  assert.deepEqual(await due(), [interview.id, deposit.id], 'what was never brought up comes first')

  // settled, it is over, and how it ended is what is found
  const [matter] = (await book.all({ taskKey: 'me' })).filter((m) => m.id === deposit.id), paid = await book.settle(matter!, { scope: 'home', content: 'The landlord paid the deposit back.' })
  assert.deepEqual([await due(), ids((await memory.recall({ taskKey: 'me', query: 'landlord deposit', lens: 'lookup' })).items).includes(deposit.id), await book.settle(matter!, { scope: 'home', content: 'Again.' }), await book.raised(matter!)], [[interview.id], false, undefined, false])
  assert.deepEqual(ids((await retrace(memory, { taskKey: 'me', id: quarrel.id }))[0]!.items), [quarrel.id, deposit.id, paid])
  assert.equal(await book.drop({ id: interview.id, taskKey: 'me' }, 'she took another job'), true)
  assert.notEqual((await book.open({ ...home, content: 'The landlord owes the deposit.' })).id, deposit.id, 'it can come back')
  assert.equal(await memory.prune('me', { before: new Date(9e12) }) > 0 && (await book.all({ taskKey: 'me' })).length, 1, 'and is not pruned away')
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
    const ended = await book.settle({ id: matter.id, taskKey: 'me' }, { scope: 'ends', content: done }), { items } = await memory.expand(said.id, { lens: 'wander', hops: 2 })
    assert.deepEqual(items.map((i) => [i.id, i.reach?.kind, i.reach?.steps]), [[said.id, undefined, undefined], [ended, 'settles', 2]], 'through what is over, which is not told itself')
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

test('retrace does not read everything connected to an entry when no story has a name', async (t) => {
  const memory = memoryOf(t), said: number[] = []
  for (let i = 0; i < 120; i++) said.push((await memory.remember({ ...home, content: `Line ${i}.` })).id)
  // each comes from three lines and shares two of them with the next, so all are connected
  const made: number[] = []
  for (let i = 0; i < 100; i++) made.push((await memory.remember({ ...home, content: `Of line ${i}.`, from: said.slice(i, i + 3) })).id)
  const read = new Set<number>(), watched = new Proxy(memory, { get: (_, key) => { const it = memory[key as 'entries']; return key !== 'entries' ? (it as Function).bind(memory) : async (query: { taskKey: string }) => { const items = await memory.entries(query); for (const i of items) read.add(i.id); return items } } })
  const [story] = await retrace(watched, { taskKey: 'me', id: made[50]! })
  assert.deepEqual([ids(story!.items), read.size < 20], [[...said.slice(50, 53), made[50]], true], `${read.size} were read`)

  // a story that has a name is still found several steps away
  const [far, on, nearer, named] = await Promise.all(['Far off.', 'Farther on.', 'Nearer.', 'The night of the play.'].map(async (content, i) => (await memory.remember({ ...home, content, story: i === 3 ? 'the play' : undefined })).id))
  for (const [a, b] of [[far, on], [on, nearer], [nearer, named]]) await memory.link(a!, b!, { kind: 'same-story' })
  assert.deepEqual((await retrace(memory, { taskKey: 'me', id: far })).map((s) => [s.name, ids(s.items)]), [['the play', [far, on, nearer, named]]])
  assert.deepEqual((await stories(memory, 'me')).map((s) => [s.name, s.entries]), [['the play', 1]])
  await assert.rejects(retrace(memory, { taskKey: 'me', id: far, ...{ limt: 3 } }), /retrace: unknown name 'limt'/)
})

test('two matters that ended in the same words ended each by itself', async (t) => {
  for (const [calls, done] of [[['Call Mei.', 'Call Lin.'], 'Called.'], [['给小梅打电话。', '给小林打电话。'], '打过了。']] as const) {
    const memory = memoryOf(t), book = openMatters(memory, { now: memory.now }), ended: number[] = []
    for (const content of calls) { const { id } = await book.open({ ...home, content }); ended.push(id, (await book.settle({ id, taskKey: 'me' }, { scope: 'home', content: done }))!) }
    assert.deepEqual([new Set(ended).size, ids((await retrace(memory, { taskKey: 'me', id: ended[0]! }))[0]!.items), ids((await retrace(memory, { taskKey: 'me', id: ended[2]! }))[0]!.items)], [4, ended.slice(0, 2), ended.slice(2)])
  }
})

test('a feeling goes with what was said, and takes no place from what was asked for', async (t) => {
  const memory = memoryOf(t, { apart: { feeling: true } }), heart = feelings(memory), dread = await memory.remember({ ...home, content: 'I fear I forget my lines.' })
  const shook = await heart.keep({ ...home, content: 'Her voice shook, and I wanted to stay.', from: [dread.id] }), glad = await heart.keep({ ...home, content: 'Glad about the lines of the new song.' })
  const { items } = await memory.recall({ taskKey: 'me', query: 'forget my lines' })
  assert.deepEqual(ids(items), [dread.id])
  assert.deepEqual([ids((await memory.expand(dread.id, { lens: 'wander' })).items), ids((await memory.recall({ taskKey: 'me', kind: 'feeling', query: 'voice' })).items)], [[dread.id], [shook.id]])
  assert.deepEqual([ids(await heart.beside({ taskKey: 'me', items })), ids(await heart.beside({ taskKey: 'me', items, query: 'lines' })), await heart.beside({ taskKey: 'me', items: [] })], [[shook.id], [shook.id, glad.id], []])
})

test('what one makes of the words names no experience that is hidden from who reads it, and loses none for itself', async (t) => {
  for (const [stop, door, sad, alone, tired, why] of [["Let's stop here", 'She shut the door.', 'She had wept.', 'She wants to be alone', 'She is tired', 'as last time'], ['就到这儿吧', '她把门关上了。', '她哭过。', '她想一个人待着', '她累了', '上回也是这样']] as const) {
    const memory = memoryOf(t), words = sharedWords(memory, 'said'), ahe = words.companionOf('ahe'), where = (e: { metadata?: Record<string, string> }) => !e.metadata?.secret
    for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: `${i}` })
    const said = await words.keep(stop, { by: 'xiaoman', source: 'a' }), hidden = await ahe.remember(door, { source: 'b', metadata: { secret: 'yes' } }), wept = await ahe.remember(sad, { source: 'c', metadata: { secret: 'yes' } })
    const first = await ahe.understand(alone, [{ on: said, took: why }], { source: 'd', why, because: [hidden], metadata: { page: 'x' } }), next = await ahe.change(first, tired, { source: 'e', why, because: [wept] }), kept = await ahe.keep(next!, { source: 'f', why, because: [hidden] })
    assert.deepEqual([kept?.because.map((e) => e.content), kept?.kept.map((k) => k.because.map((e) => e.content)), kept?.before.map((u) => [u.text, u.because.map((e) => e.content), u.influences[0]?.took])], [[sad], [[door]], [[alone, [door], why]]])
    // by day a reader with a filter sees the thought, what the application said of it, and neither of the two
    const shown = [await memory.entries({ taskKey: 'ahe', where }), (await memory.recall({ taskKey: 'ahe', query: tired, lens: 'lookup', where, detail: 'full' })).items, ...await Promise.all([first.id, next!.id].map(async (id) => readingTools(memory, { taskKey: 'ahe', where, show: ['understanding', 'page'] }).at(-1)!.run({ id })))].map((some) => (typeof some === 'string' ? some : JSON.stringify(some)))
    for (const text of shown) assert.ok(text.includes(tired) && ![hidden, wept].some((id) => new RegExp(`\\b${id}\\b`).test(text)), text)
    assert.ok(shown[2]!.includes('"page":"x"'))
  }
})

test('several heard the same words, each made its own of them, and a correction changes nobody\'s mind', async (t) => {
  const path = `${folder(t)}/home.db`
  // each time the application tells all of its events again, over the same file
  for (const round of [1, 2, 3]) {
    const memory = memoryOf(t, {}, path)
    memory.pass(round * day)
    const words = sharedWords(memory, 'said'), ahe = words.companionOf('companion/ahe'), shitou = words.companionOf('companion/shitou')
    const said = await words.keep("Let's stop here", { by: 'xiaoman', source: 'table-7/12' }), remark = await words.keep('Xiaoman gets short when tired, not cross', { by: 'shitou', source: 'table-7/14' })
    assert.notEqual((await words.keep("Let's stop here", { by: 'lin', source: 'table-7/12' })).id, said.id, 'the same sentence of two people is two')
    const door = await ahe.remember('last time Xiaoman said that and shut the door', { source: 'table-3/8' }), alone = await ahe.understand('Xiaoman wants to be alone', [{ on: said, took: 'I heard a goodbye' }], { source: 'table-7/13', why: 'that is how it went last time', because: [door] })
    await shitou.understand('Xiaoman is worn out', [{ on: said, took: 'the voice was low' }], { source: 'table-7/16' })
    const tired = await ahe.change(alone, 'Xiaoman is tired, and not sending me away', { source: 'table-7/15', why: 'Shitou has seen this more often', of: [{ on: said }, { on: remark, took: 'short is not cross' }] })
    if (round === 1) {
      assert.deepEqual([tired?.before[0]?.text, tired?.before[0]?.influences[0]?.took, tired?.before[0]?.because.map((e) => e.id), await ahe.toReconsider()], ['Xiaoman wants to be alone', 'I heard a goodbye', [door], []])
      await words.correct(said, "Let's stop the chapter here, and do stay", { by: 'xiaoman', source: 'table-9/2', why: 'too few words' })
      const [mine] = await ahe.toReconsider(), [theirs] = await shitou.toReconsider()
      assert.deepEqual([mine?.text, mine?.influences.map((i) => [i.changed, i.words.at(-1)?.text]), theirs?.text], ['Xiaoman is tired, and not sending me away', [[true, "Let's stop the chapter here, and do stay"], [false, remark.text]], 'Xiaoman is worn out'])
      await ahe.change(mine!, 'Xiaoman wants company and no more writing', { source: 'table-9/3', why: 'stay was the word left out' })
      assert.equal((await shitou.keep(theirs!, { source: 'table-9/3', why: 'the tiredness was real' }))?.kept[0]?.why, 'the tiredness was real')
    }
    // told again nothing is written; and the topic leads to what each thinks now, by the first words too
    assert.deepEqual([await ahe.toReconsider(), await shitou.toReconsider(), (await memory.count('companion/ahe')).entries, (await memory.count('said')).entries], [[], [], 4, 4])
    const [held] = await ahe.recall('stop here')
    assert.deepEqual([held?.text, held?.before.map((u) => u.text), held?.influences[0]?.words[0]?.text, (await words.read(said.id))?.because, (await words.read(said.id))?.entry.validity?.endedReason, held?.entry.earlier?.map((e) => e.reason)], ['Xiaoman wants company and no more writing', ['Xiaoman is tired, and not sending me away', 'Xiaoman wants to be alone'], "Let's stop the chapter here, and do stay", 'too few words', 'too few words', ['stay was the word left out', 'Shitou has seen this more often']])
    // an earlier version of this kept the reason as a note of what took the place
    if (round === 1) {
      const old = await words.keep('Good night', { by: 'lin', source: 'table-1/1' })
      await memory.remember({ taskKey: 'said', scope: 'said', content: 'Good night, then', by: 'lin', source: 'table-1/2', note: 'the then was lost', supersedes: [old.id] })
      assert.equal((await words.read(old.id))?.because, 'the then was lost')
      await memory.forget('said', [old.id, old.id + 1].filter((id) => id > remark.id))
    }
    assert.equal((await ahe.find('table-7/13'))?.text, 'Xiaoman wants to be alone')
    await assert.rejects(ahe.understand('Something else', [{ on: remark }], { source: 'table-7/13' }), /One source is one act/)
    memory.close()
  }
})
