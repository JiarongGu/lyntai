import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { openMemory, type Dream, type DreamFinding, type Memory, type MemoryOptions } from '../src/index.ts'

// What goes with an entry that is deleted, and what does not: of one in whose place a dream has put another the words go and the place stays, so that
// nothing that was said of it, and nothing that is known of it, is lost or written over.

const parent = join(import.meta.dirname, '../.tmp')

function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:') {
  let at = Date.UTC(2026, 5, 1)
  const memory = openMemory(path, { now: () => new Date((at += 60_000)), ...options })
  if (path === ':memory:') t.after(() => memory.close())
  return Object.assign(memory, { pass: (ms: number) => { at += ms }, time: () => new Date(at) })
}
function fileIn(t: TestContext): string {
  mkdirSync(parent, { recursive: true })
  const folder = mkdtempSync(join(parent, 'test-'))
  t.after(() => rmSync(folder, { recursive: true }))
  return join(folder, 'memory.db')
}

const home = { taskKey: 'me', scope: 'home' }, replace = { originals: 'replace' } as const, day = 24 * 60 * 60 * 1000
const say = async (memory: Memory, content: string, more = {}) => (await memory.remember({ ...home, content, ...more })).id
const write = async (memory: Memory, ...contents: string[]) => {
  const ids: number[] = []
  for (const content of contents) ids.push(await say(memory, content))
  return ids as [number, number, number, number, number]
}
const entry = (text: string, from: number[], more = {}): DreamFinding => ({ what: 'entry', text, from, ...more })
const correction = (from: number[]): DreamFinding => ({ what: 'correction', text: 'No longer so.', from })
const dreamt = (id: string, ...found: DreamFinding[]): Dream => ({ id, taskKey: 'me', direction: id, found, read: [], unread: 0 })
const everything = { taskKey: 'me', limit: 100, detail: 'full', lens: 'lookup' } as const
const texts = async (memory: Memory, more = {}) => (await memory.recall({ ...everything, ...more })).items.map((i) => i.content!).toSorted()
const one = async (memory: Memory, id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]
/** All that is told now, and what is said to have changed for each. */
const told = async (memory: Memory) => (await memory.recall(everything)).items.map((i) => `${i.content}${i.changed ? ` changed ${i.changed}` : ''}`).toSorted()

/** As the README has it: what was replaced is deleted, and that changes nothing that is told. */
async function fold(memory: Memory, dream: Dream) {
  const answer = await memory.acceptDream(dream, replace), before = await told(memory)
  assert.equal(await memory.forget('me', answer.replaced), answer.replaced.length, 'and nothing with them')
  assert.deepEqual(await told(memory), before)
  return answer
}

test('words that are to be forgotten are left in nothing a dream wrote, and take nothing with them that holds none', async (t) => {
  const word = 'zyrtecdrops', drops = `Mei takes ${word} at eight.`, lamp = 'The lamp is on at eight.', both = `At eight ${word}, and the lamp.`, cook = 'Otto cooks on Friday.'
  type Life = (memory: Memory, a: number, b: number, c: number) => Promise<number[]>
  const lives: Record<string, { stays: string[]; forget: Life }> = {
    'the other that was merged with it is told again': { stays: [cook, lamp], forget: async (m, a, b) => [a, (await m.acceptDream(dreamt('one', entry(both, [a, b])), replace)).entries[0]!] },
    'an earlier dream held it': { stays: [cook, lamp], forget: async (m, a, b, c) => {
      await m.acceptDream(dreamt('before', entry(`On Friday Otto cooks, and Mei has her ${word}.`, [a, c])))
      return [a, (await m.acceptDream(dreamt('one', entry(both, [a, b])), replace)).entries[0]!]
    } },
    'another entry of the same dream held it': { stays: [cook, lamp], forget: async (m, a, b, c) =>
      [a, (await m.acceptDream(dreamt('one', entry(both, [a, b]), entry(`Otto cooks, and Mei has her ${word}.`, [a, c])), replace)).entries[0]!] },
    'a link and a correction noted it': { stays: [cook, lamp], forget: async (m, a, b, c) => {
      await m.acceptDream(dreamt('before', { what: 'link', text: `${word} make one sleepy at the stove.`, from: [a, c] }, { what: 'correction', text: `She takes ${word} now.`, from: [await say(m, 'Mei takes nothing.'), a] }))
      return [a, (await m.acceptDream(dreamt('one', entry(both, [a, b])), replace)).entries[0]!]
    } },
    'it was deleted for what a dream made of it, which is to be forgotten now': { stays: [cook], forget: async (m, a, b, c) => {
      await m.acceptDream(dreamt('before', entry(`On Friday Otto cooks, and Mei has her ${word}.`, [a, c])))
      return (await fold(m, dreamt('one', entry(both, [a, b])))).entries
    } },
    'and that was merged in turn': { stays: [], forget: async (m, a, b, c) => {
      await m.acceptDream(dreamt('before', entry(`On Friday Otto cooks, and Mei has her ${word}.`, [a, c])))
      const first = await fold(m, dreamt('one', entry(both, [a, b])))
      return (await fold(m, dreamt('two', entry(`At eight on Friday ${word}, the lamp, and Otto cooks.`, [first.entries[0]!, c])))).entries
    } },
    'one that was found wrong holds it as history': { stays: [cook], forget: async (m, a, b, c) => {
      const wrong = await m.acceptDream(dreamt('before', entry(`Mei has ${word} on Friday.`, [a, c])))
      const first = await fold(m, dreamt('one', entry(both, [a, b])))
      await m.undoDream(wrong.id, { taskKey: 'me', only: wrong.entries, reason: 'She has them every day.' })
      return first.entries
    } },
  }
  for (const [name, { stays, forget }] of Object.entries(lives)) {
    const path = fileIn(t), memory = memoryOf(t, {}, path), [a, b, c] = await write(memory, drops, lamp, cook)
    await memory.forget('me', await forget(memory, a, b, c))
    assert.deepEqual((await texts(memory)).filter((text) => text === lamp || text === cook), stays.toSorted(), name)
    for (const kind of [undefined, 'dream', 'dream-note']) assert.ok(!JSON.stringify(await memory.recall({ ...everything, kind, validity: 'history' })).includes(word), `${name}: ${kind}`)
    memory.close()
    assert.ok(!readFileSync(path, 'latin1').includes(word), name)
  }

  // three dreams on, one that never heard of Otto stays when what Otto said is to be forgotten
  const memory = memoryOf(t), [key, code, oven] = await write(memory, 'The key is under the stone.', 'The alarm code is on the fridge.', 'The oven takes ten minutes.'), otto = await say(memory, 'Otto has a new job.', { by: 'Otto' })
  const first = await fold(memory, dreamt('one', entry('The key, and Otto.', [key, otto]), entry('The key and the code.', [key, code])))
  await fold(memory, dreamt('two', entry('The key, the code and the oven.', [first.entries[1]!, oven])))
  await memory.forget('me', [otto])
  assert.deepEqual(await texts(memory), ['The key, the code and the oven.'])
})

test('of what is deleted for having been replaced nothing is left that could tell a word of it', async (t) => {
  const path = fileIn(t), embedder = { model: 'one', embed: async (all: string[]) => all.map((s) => [1, s.length]) }
  const memory = memoryOf(t, { embedder, ask: async () => '{"subjects":["qwxkey"]}' }, path)
  const key = await say(memory, 'The key, marked qwxkey, is under the stone.', { foundBy: ['where is qwxkey'], occurrence: 'qwxkey' }), code = await say(memory, 'The code is on the fridge.')
  const { replaced } = await memory.acceptDream(dreamt('one', entry('The key is under the stone, the code on the fridge.', [key, code])), replace)
  assert.deepEqual(replaced, [key, code])
  // the wordings it was found by are those of the other now
  const made = (await memory.recall(everything)).items[0]!.id
  await memory.forget('me', replaced)
  await memory.remember({ ...home, content: 'The key is under the stone, the code on the fridge.', foundBy: [] })
  memory.close()
  const file = new DatabaseSync(path, { readOnly: true })
  const rows = file.prepare(`SELECT id, headline || content AS words, content_hash, entry_kind, days, recheck, metadata, engine FROM lyntai_memory_node WHERE standing = 'gone'`).all().map((r) => ({ ...r }))
  assert.deepEqual(rows, [key, code].map((id) => ({ id, words: '', content_hash: `gone/${id}`, entry_kind: null, days: null, recheck: null, metadata: null, engine: 'memory/own' })), 'nor a digest of them, and no other program takes it for an entry')
  for (const table of ['vector', 'subject']) assert.deepEqual(file.prepare(`SELECT node_id FROM lyntai_memory_${table} WHERE node_id IN (${key}, ${code})`).all(), [])
  file.close()
  assert.ok(made > code)
})

test('what people wrote from an entry, or tied to it, is told of what tells it now', async (t) => {
  const memory = memoryOf(t), [fell, glued] = await write(memory, 'The lantern fell.', 'Otto glued it.')
  const storm = await say(memory, 'It stormed.', { by: 'Lin' }), fallen = await say(memory, 'The vase fell.', { from: [storm] }), mend = await say(memory, 'Mend it.', { from: [fallen] })
  const before = await say(memory, 'Buy tape.', { from: [fell] }), like = await say(memory, 'So did the vase.', { links: [{ to: fell, kind: 'reminds-of' }] })
  const { replaced, entries: [made] } = await memory.acceptDream(dreamt('one', entry('Otto glued the fallen lantern.', [fell, glued])), replace)
  const after = await say(memory, 'Buy more tape.', { from: [fell] }), settled = await say(memory, 'It holds.')
  await memory.link(settled, glued, { kind: 'about' })
  await memory.forget('me', replaced)
  assert.deepEqual([(await one(memory, before))?.from, (await one(memory, after))?.from], [[made], [made]])
  const tied = async (id: number, kind: string) => (await memory.expand(id, { kinds: [kind] })).items.slice(1).map((i) => i.id)
  assert.deepEqual([await tied(settled, 'about'), await tied(like, 'reminds-of'), await tied(made!, 'comes-from')], [[made], [made], []])
  assert.deepEqual((await memory.retrace({ taskKey: 'me', id: before })).map((s) => s.items.map((i) => i.id)), [[before, made, after]])
  assert.deepEqual((await memory.recall(everything)).items.find((i) => i.id === settled)?.links, [{ to: made, kind: 'about' }])
  // but where nothing tells it any more, nobody is said to have written from what that was from
  const two = await fold(memory, dreamt('two', entry('The vase fell, and it is dark.', [fallen, await say(memory, 'It is dark.')])))
  assert.deepEqual((await one(memory, mend))?.from, two.entries)
  await memory.undoDream(two.id, { taskKey: 'me', only: two.entries, reason: 'wrong' })
  assert.equal((await one(memory, mend))?.from, undefined)
  await memory.undoDream(two.id, { taskKey: 'me' })
  assert.equal((await one(memory, mend))?.from, undefined)
})

test('what held on a day before it was merged is told of that day, also once it is deleted', async (t) => {
  const memory = memoryOf(t), [green, five] = await write(memory, 'The gate is green.', 'The gate closes at five.'), then = memory.time()
  const late = await say(memory, 'The gate squeaks.', { validFrom: new Date(then.getTime() + 2 * day) })
  memory.pass(5 * day)
  const { replaced, entries: [gate] } = await memory.acceptDream(dreamt('one', entry('The green gate closes at five, and squeaks.', [green, five, late])), replace)
  const of = async (at: Date) => (await memory.recall({ ...everything, query: 'gate', validity: at })).items
  assert.deepEqual((await of(then)).map((i) => i.id).toSorted((a, b) => a - b), [green, five])
  await memory.forget('me', replaced)
  assert.deepEqual((await of(then)).map((i) => [i.id, i.validity?.from]), [[gate, undefined]])
  assert.deepEqual((await of(new Date(then.getTime() - 5 * day))).length, 1, 'whoever did not say since when leaves it open')
  assert.equal((await one(memory, gate!))?.validity?.end, undefined)

  // of one that began some time, not before that
  const dated = memoryOf(t), from = new Date(Date.UTC(2026, 4, 1)), [a, b] = [await say(dated, 'The shop is shut.', { validFrom: from }), await say(dated, 'The shop is sold.', { validFrom: from })]
  dated.pass(day)
  await fold(dated, dreamt('one', entry('The shop is sold and shut.', [a, b])))
  const asked = async (at: number) => (await dated.recall({ ...everything, validity: new Date(at) })).items.map((i) => i.validity?.from)
  assert.deepEqual([await asked(from.getTime() + day), await asked(from.getTime() - day)], [[from], []])
})

test('what a dream wrote and was put to rest is told of no day, but in history, whatever is left of what it was made of', async (t) => {
  for (const deletes of [false, true]) {
    const memory = memoryOf(t), [shut, green, key, lamp] = await write(memory, 'The gate closes at five.', 'The gate is green.', 'Otto has the key.', 'The lamp is on.')
    const one = await memory.acceptDream(dreamt('one', entry('A green gate, shut at five.', [shut, green]), entry('It is green, and Otto has the key.', [green, key])), replace)
    if (deletes) await memory.forget('me', one.replaced)
    const { entries: [made] } = await memory.acceptDream(dreamt('two', entry('Otto has the key, and the lamp is on.', [one.entries[1]!, lamp])))
    const day = memory.time()
    // the second entry of the first dream is all that is left of the key, and stays, where that was deleted; what was built on it does not
    await say(memory, 'The gate is gone.', { supersedes: [one.entries[0]!] })
    const ids = async (validity: Date | 'history') => (await memory.recall({ ...everything, validity })).items.map((i) => i.id)
    assert.ok(!(await ids(day)).includes(made!), 'neither of a day on which it still stood')
    assert.ok((await ids('history')).includes(made!))
    assert.ok((await memory.expand(lamp, { validity: 'history' })).items.some((i) => i.id === made))
    assert.ok(!(await memory.expand(lamp, { validity: day })).items.some((i) => i.id === made))
  }
})

test('nothing is lost when what was replaced is deleted some time later, whatever has become of it meanwhile', async (t) => {
  const key = 'The key is under the stone.', code = 'The code is on the fridge.', whole = 'The key under the stone, the code on the fridge, and Otto feeds the cat.'
  const memory = memoryOf(t), [a, b] = await write(memory, key, code), x = await say(memory, 'Otto feeds the cat.', { by: 'Otto' })
  const { replaced } = await memory.acceptDream(dreamt('one', entry(whole, [a, b, x])), replace)
  await say(memory, 'Lin feeds the cat.', { supersedes: [x] })
  assert.deepEqual(await texts(memory), ['Lin feeds the cat.', code, key], 'they are back, for it does not hold as a whole')
  await memory.forget('me', replaced)
  assert.deepEqual(await texts(memory), ['Lin feeds the cat.', whole])
  assert.deepEqual([(await memory.recall(everything)).items.find((i) => i.content === whole)?.changed, (await memory.recall(everything)).items.find((i) => i.content === whole)?.dream?.kept], [[x], true])

  // said again meanwhile, they hold by themselves, and are told by the other from then on
  const again = memoryOf(t), [c, d] = await write(again, key, code), one = await again.acceptDream(dreamt('one', entry('Key and code.', [c, d])), replace)
  await say(again, key, { validFrom: new Date(Date.UTC(2026, 5, 2)) })
  await again.forget('me', one.replaced)
  assert.deepEqual(await texts(again), ['Key and code.'])

  // but whoever names one that is told by itself means its words, be it one of several or the only one that was replaced
  const only = memoryOf(t), [lone] = await write(only, key), z = await say(only, 'Otto feeds the cat.', { by: 'Otto' })
  assert.deepEqual((await only.acceptDream(dreamt('one', entry('The key under the stone, and Otto feeds the cat.', [lone, z])), replace)).replaced, [lone])
  await only.end(z, { taskKey: 'me', reason: 'The cat moved.' })
  await only.forget('me', [lone])
  assert.deepEqual(await texts(only, { validity: 'history' }), ['Otto feeds the cat.'])
  const single = memoryOf(t), [e, f] = await write(single, key, code), y = await say(single, 'Otto feeds the cat.', { by: 'Otto' })
  await single.acceptDream(dreamt('one', entry(whole, [e, f, y])), replace)
  await single.end(y, { taskKey: 'me', reason: 'The cat moved.' })
  await single.forget('me', [e])
  assert.deepEqual([await texts(single), await texts(single, { validity: 'history' })], [[code], [code, 'Otto feeds the cat.'].toSorted()])
  // also where the dream had replaced another for an entry that is gone since
  const other = memoryOf(t), [g, h, i, j] = await write(other, key, code, 'It rained.', 'It is dry now.'), more = await other.acceptDream(dreamt('one', entry('Key, and rain.', [g, i])), replace)
  const two = await other.acceptDream(dreamt('two', entry('Key, rain and code.', [more.entries[0]!, h]), correction([j, more.entries[0]!])), replace)
  await other.undoDream(two.id, { taskKey: 'me' })
  await other.end(i, { taskKey: 'me', reason: 'It stopped.' })
  await other.forget('me', [g])
  assert.ok(!(await texts(other, { validity: 'history' })).some((text) => text.startsWith('Key') || text === key))
})

test('an entry does not go for what one it was made of is said to have begun, before now', async (t) => {
  type Then = (memory: ReturnType<typeof memoryOf>, is: Record<'a' | 'x' | 'made' | 'merged', number>) => Promise<unknown>
  const undone = (found: (is: Record<'merged', number>, y: number) => DreamFinding): Then => async (m, is) => { const d = await m.acceptDream(dreamt('three', found(is, await say(m, 'It rains.')))); await m.undoDream(d.id, { taskKey: 'me' }) }
  const lives: Record<string, Then> = {
    'the merged one is corrected, and that is taken back': undone(({ merged }, y) => correction([merged, y])),
    'a link of the merged one is noted, and taken back': undone(({ merged }, y) => ({ what: 'link', text: 'Both.', from: [merged, y] })),
    'the note of a link is forgotten': async (m, { merged }) => m.forget('me', (await m.acceptDream(dreamt('three', { what: 'link', text: 'Both.', from: [merged, await say(m, 'It rains.')] }))).entries),
    'Otto says it again, as of yesterday': async (m) => { m.pass(3 * day); await say(m, 'Otto has the key.', { by: 'Otto', validFrom: new Date(m.time().getTime() - day) }) },
    'Otto says it again, in place of something older': async (m, is) => { m.pass(day); await say(m, 'Otto has the key.', { by: 'Otto', supersedes: [is.a] }); await undone(({ merged }, y) => ({ what: 'link', text: 'Both.', from: [merged, y] }))(m, is) },
  }
  for (const [name, then] of Object.entries(lives)) for (const deleted of [false, true]) {
    const memory = memoryOf(t), old = await say(memory, 'Lin has the key.'), x = await say(memory, 'Otto has the key.', { by: 'Otto' }), [a, b, c] = await write(memory, 'The gate is green.', 'The gate closes at five.', 'It squeaks.')
    const { entries: [made] } = await memory.acceptDream(dreamt('one', entry('The green gate.', [a, b])))
    const { entries: [merged], replaced } = await memory.acceptDream(dreamt('two', entry('Otto has the key to the green gate, which squeaks.', [a, c, x])), replace)
    if (deleted) await memory.forget('me', replaced)
    await then(memory, { a: old, x, made: made!, merged: merged! })
    assert.deepEqual([(await texts(memory)).includes('The green gate.'), (await one(memory, merged!))?.validity?.end, (await one(memory, merged!))?.dream?.kept], [true, undefined, undefined], `${name}, ${deleted ? 'deleted' : 'there still'}`)
  }
})

test('that something was over is known though nothing tells it any more', async (t) => {
  const memory = memoryOf(t), [five, green] = await write(memory, 'The gate closes at five.', 'The gate is green.')
  await memory.acceptDream(dreamt('one', entry('The green gate closes at five.', [five, green])))
  const two = await memory.acceptDream(dreamt('two', entry('A green gate, closed at five.', [five, green])), replace)
  await say(memory, 'The gate closes at five.', { validTo: new Date(memory.time().getTime() + day) })
  memory.pass(2 * day)
  assert.deepEqual(await texts(memory), ['The gate is green.'])
  await memory.forget('me', two.replaced)
  await memory.undoDream(two.id, { taskKey: 'me', only: two.entries, reason: 'wrong' })
  assert.ok(!(await texts(memory)).includes('The green gate closes at five.'), 'or the older dream would tell it again')
})

test('words an entry was corrected to are told, whatever becomes of what tells them', async (t) => {
  // one that corrects what it was made of itself is deleted, and what took its place is put to rest
  const memory = memoryOf(t), [five, may, key] = await write(memory, 'The gate closes at five.', 'From May on it closes at six.', 'Otto has the key.'), said = await say(memory, 'At five, says Otto.', { by: 'Otto' })
  const { entries: [gate] } = await memory.acceptDream(dreamt('one', entry('Five, says Otto, and from May on six.', [five, may, said])), replace)
  const other = await say(memory, 'Lin has the key.', { by: 'Lin' })
  await memory.acceptDream(dreamt('two', correction([said, gate!]), entry('Five, from May on six, and Otto and Lin have keys.', [gate!, key, other])), replace)
  await memory.forget('me', [gate!])
  await memory.end(other, { taskKey: 'me', reason: 'She lost it.' })
  assert.deepEqual(await texts(memory), ['At five, says Otto.', 'From May on it closes at six.', 'Otto has the key.', 'The gate closes at five.'])

  // also where that was an entry of a dream itself, and the only one to tell what was deleted for it
  const again = memoryOf(t), otto = { by: 'Otto' }, [shut, green] = [await say(again, 'It closes at five.', otto), await say(again, 'It is green.', otto)], lamp = await say(again, 'The lamp is on.'), late = await say(again, 'Lin comes late.', { by: 'Lin' })
  const { entries: [merged] } = await fold(again, dreamt('one', entry('It is green and closes at five.', [shut, green])))
  const { entries: [lit] } = await again.acceptDream(dreamt('two', entry('Green, with a lamp, and closes at five.', [merged!, lamp])), replace)
  await again.acceptDream(dreamt('three', correction([merged!, lit!]), entry('Green, with a lamp, closes at five, and Lin comes late.', [lit!, late])), replace)
  await again.forget('me', [lit!])
  await again.end(late, { taskKey: 'me', reason: 'She came early.' })
  assert.deepEqual(await texts(again), ['It is green and closes at five.', 'The lamp is on.'])
})

test('what is told of an entry does not go by the way a word of somebody reached it', async (t) => {
  const seen: unknown[] = []
  for (const order of [['three', 'four'], ['four', 'three']] as const) {
    const memory = memoryOf(t), [a, b, c, d, e] = await write(memory, 'Tea.', 'A cup.', 'A spoon.', 'It is coffee.', 'A big cup.'), [f, g] = await write(memory, 'With milk.', 'A blue cup.')
    const { entries: [merged] } = await memory.acceptDream(dreamt('one', entry('A cup of tea.', [a, b])), replace)
    const { entries: [first] } = await memory.acceptDream(dreamt('two', entry('A blue cup, with a spoon.', [c, g])))
    const second = await memory.acceptDream(dreamt('better', entry('A cup of tea and a spoon.', [merged!, c], { replaces: first })))
    // what the second was built on is corrected, so the first is told again, and bettered in another way
    const three = await memory.acceptDream(dreamt('three', correction([merged!, d]), entry('A big cup of coffee.', [d, e], { replaces: second.entries[0] })), replace)
    const four = await memory.acceptDream(dreamt('four', entry('A big cup of coffee with milk.', [three.entries[1]!, f], { replaces: first })), replace)
    await memory.end(four.entries[0]!, { taskKey: 'me', reason: 'All drunk.' })
    for (const which of order) await memory.undoDream({ three, four }[which].id, { taskKey: 'me' })
    seen.push(await Promise.all([first!, ...second.entries].map(async (id) => (await one(memory, id))?.validity)))
  }
  assert.deepEqual(seen[0], seen[1])
})

test('what was replaced is deleted in whatever language it is, and no word of it is left', async (t) => {
  const days = ['周一', '周二', '周三', '周四', '周五', '周六'], things = ['开会', '排练', '买菜', '看牙', '寄信']
  for (const english of [false, true]) {
    const path = fileIn(t), memory = memoryOf(t, {}, path), ids: number[] = []
    for (let i = 0; i < 40; i++) ids.push(await say(memory, `${english && i % 2 === 0 ? `Take the umbrella, number ${i}. ` : ''}${days[i % 6]}要去${things[i % 5]}，记得带伞。`, { occurrence: `${i}` }))
    const [bird, zoo] = await write(memory, '妹妹怕鸵鸟，别带她去。', '动物园周一关门。')
    const { replaced } = await memory.acceptDream(dreamt('one', entry('动物园周一关门，妹妹不去。', [bird, zoo]), entry('周一开会，周二排练，都要带伞。', ids.slice(0, 2))), replace)
    assert.equal(await memory.forget('me', replaced), 4)
    assert.deepEqual([(await memory.recall({ taskKey: 'me', query: '鸵鸟', lens: 'lookup', validity: 'history' })).items.length, (await memory.recall({ taskKey: 'me', query: '带伞', lens: 'lookup', limit: 100 })).items.length], [0, 39])
    memory.close()
    const bytes = readFileSync(path)
    for (const word of ['鸵鸟', '怕鸵', '鸟，']) assert.ok(!bytes.includes(word), word)
  }
})

test('a conversation goes on after what was said in it was merged and deleted', async (t) => {
  for (const threadKey of [undefined, 'chat']) {
    const memory = memoryOf(t, { threadKey }), told = (content: string, chat = 'one') => say(memory, content, { metadata: { chat } })
    const ties = async (id: number, kind: string) => (await memory.expand(id, { lens: 'wander', kinds: [threadKey ? `${kind}-in-thread` : kind] })).items.slice(1).map((i) => i.id)
    const first = await told('We go to the sea.'), friday = await told('On Friday.'), tent = await told('Lin brings the tent.')
    const { entries: [sea] } = await fold(memory, dreamt('one', entry('To the sea on Friday, with the tent of Lin.', [friday, tent])))
    const boots = await told('Then I shall need boots.')
    assert.deepEqual([await ties(boots, 'follows'), await ties(sea!, 'precedes'), await ties(sea!, 'follows')], [[sea, first], [boots], [first]])
    // once more, of what stands there and the next that was said
    const { entries: [whole] } = await fold(memory, dreamt('two', entry('To the sea on Friday, with a tent and boots.', [sea!, boots])))
    const hat = await told('And a hat.')
    assert.deepEqual(await ties(hat, 'follows'), [whole, first])
    // and where nothing stands there any more, on what was said before
    await memory.forget('me', [whole!])
    assert.deepEqual(await ties(hat, 'follows'), [first])
  }
  // two conversations in one entry: either goes on from it, and another does not
  const memory = memoryOf(t, { threadKey: 'chat' }), said = (content: string, chat: string) => say(memory, content, { metadata: { chat } })
  const [a, b] = [await said('The gate is green.', 'one'), await said('It closes at five.', 'two')]
  const { entries: [gate] } = await fold(memory, dreamt('one', entry('The green gate closes at five.', [a, b])))
  const { entries: [more] } = await fold(memory, dreamt('two', entry('The green gate closes at five, and squeaks.', [gate!, await say(memory, 'It squeaks.')])))
  const before = async (id: number) => (await memory.expand(id, { lens: 'wander', kinds: ['follows-in-thread'] })).items.slice(1).map((i) => i.id)
  assert.deepEqual([await before(await said('Paint it red.', 'one')), await before(await said('Five is early.', 'two')), await before(await said('Hello.', 'three'))], [[more], [more], []])
})

test('a story is told whole though a part of it was merged with something else and deleted', async (t) => {
  const lines = 'I am afraid I will forget my lines.', slip = 'It went without a slip, and Otto bought bread.'
  for (const deleted of [false, true]) {
    const memory = memoryOf(t), fear = await say(memory, lines, { story: 'the play' }), well = await say(memory, 'It went without a slip.', { from: [fear] })
    const bread = await say(memory, 'Otto bought bread.', { from: await write(memory, 'The shop is open again.') })
    const { replaced } = await memory.acceptDream(dreamt('one', entry(slip, [well, bread])), replace)
    if (deleted) await memory.forget('me', replaced)
    const [story] = await memory.retrace({ taskKey: 'me', query: 'the play' })
    assert.deepEqual([story?.items.at(0)?.content, story?.items.at(-1)?.content, story?.items.length], [lines, slip, deleted ? 3 : 5])
  }
  // and it is as far from one entry to another as it was, or another story would be the nearest
  for (const deleted of [false, true]) {
    const memory = memoryOf(t), stage = await say(memory, 'The stage was dark.', { story: 'the play' }), lit = await say(memory, 'The stage was lit.', { supersedes: [stage] })
    const van = await say(memory, 'The van came.', { story: 'the move' }), [late, cold, loud] = await write(memory, 'It came late.', 'It was cold.', 'It was loud.')
    await memory.link(late, van, { kind: 'same-story' })
    const accept = async (dream: Dream) => { const answer = await memory.acceptDream(dream, replace); if (deleted) await memory.forget('me', answer.replaced); return answer.entries[0]! }
    const evening = await accept(dreamt('two', entry('Lit, cold and loud, and the van late.', [await accept(dreamt('one', entry('Lit and cold.', [lit, cold]))), loud, late])))
    assert.deepEqual((await memory.retrace({ taskKey: 'me', id: evening })).map((s) => s.name), ['the move'], deleted ? 'deleted' : 'there still')
  }
})

test('the number of what was deleted for having been replaced leads to what stands in its place', async (t) => {
  const memory = memoryOf(t), [key, code, cat] = await write(memory, 'The key is under the stone.', 'The code is on the fridge.', 'The cat is asleep.')
  const { entries: [both] } = await fold(memory, dreamt('one', entry('Key under the stone, code on the fridge.', [key, code])))
  assert.deepEqual([(await memory.expand(key)).items[0]?.id, (await memory.around(code)).map((i) => i.id), (await memory.retrace({ taskKey: 'me', id: key }))[0]?.items.map((i) => i.id)], [both, [cat, both], [both]])
  const lost = await say(memory, 'The key is lost.', { from: [key, code], links: [{ to: code, kind: 'about' }] })
  await memory.link(key, cat, { kind: 'about' })
  assert.deepEqual([(await one(memory, lost))?.from, (await one(memory, lost))?.changed], [[both], undefined])
  assert.deepEqual((await memory.recall(everything)).items.flatMap((i) => (i.links ?? []).map((l) => [i.id, l.to])).toSorted(), [[lost, both], [both, cat]].toSorted())
  // but what is to be said of the one is not said of all that the other tells, nor is that forgotten
  const refused = new RegExp(`entry ${key} was deleted, and entry ${both} stands in its place`)
  await assert.rejects(say(memory, 'The key is in the shed.', { supersedes: [key] }), refused)
  await assert.rejects(memory.end(key, { taskKey: 'me', reason: 'lost' }), refused)
  await assert.rejects(memory.link(key, code, { kind: 'about' }), /cannot be linked to itself/)
  assert.deepEqual([await memory.forget('me', [key]), (await one(memory, both!))?.validity?.end], [0, undefined])
  await memory.forget('me', [both!])
  assert.deepEqual((await memory.expand(key)).items, [])
})

test('what is written from an entry whose words were over by then, though a dream had merged them, says of no change', async (t) => {
  const memory = memoryOf(t), [five, green] = await write(memory, 'The gate closes at five.', 'The gate is green.')
  const { entries: [gate] } = await memory.acceptDream(dreamt('one', entry('The green gate closes at five.', [five, green])), replace)
  const before = await say(memory, 'Be there by four.', { from: [five] })
  await say(memory, 'The gate is gone.', { supersedes: [gate] })
  const after = await say(memory, 'There was a gate that closed at five.', { from: [five] })
  assert.deepEqual([(await one(memory, before))?.changed, (await one(memory, after))?.changed], [[five], undefined])
})

test('no vector is made of what is deleted while vectors are made anew', async (t) => {
  let model = 'one', asked: (() => void) | undefined, answer: (() => void) | undefined
  const embed = async (all: string[]) => { if (asked) { asked(); await new Promise<void>((go) => { answer = go }) } return all.map((s) => [1, s.length]) }
  const path = fileIn(t), first = memoryOf(t, { embedder: { model, embed } }, path), [key, code] = await write(first, 'The key is under the stone.', 'The code is on the fridge.')
  const { replaced } = await first.acceptDream(dreamt('one', entry('Key under the stone, code on the fridge.', [key, code])), replace)
  first.close()
  model = 'two'
  const memory = memoryOf(t, { embedder: { model, embed } }, path), begun = new Promise<void>((go) => { asked = go }), running = memory.reindex('me')
  await begun
  asked = undefined
  await memory.forget('me', replaced)
  answer!()
  await running
  memory.close()
  const file = new DatabaseSync(path, { readOnly: true })
  assert.deepEqual(file.prepare('SELECT node_id FROM lyntai_memory_vector WHERE node_id IN (?, ?)').all(key, code), [])
  file.close()
})

const pieces = ['鸵', '鸵鸟', '鸟药']
/** What is left of a word that was forgotten, in the file or the log beside it. */
const leftIn = (path: string) => [path, `${path}-wal`].filter((p) => existsSync(p)).flatMap((p) => { const bytes = readFileSync(p); return pieces.filter((piece) => bytes.includes(piece)) })
/** A memory in which it was told, by people and by dreams, and is forgotten. Rows grow as these speak of them, and are moved for it: `size` decides which. */
async function forgotten(t: TestContext, path: string, size: number, options: MemoryOptions = {}) {
  const memory = memoryOf(t, options, path), things = ['大门几点关', '护照在书房抽屉里', '彩排改到下午'], tails = ['记得带伞', '早上再说一遍']
  for (let i = 0; i < size; i++) await say(memory, `第${i}句，${things[i % 3]}，${tails[i % 2]}。`, { scope: 'other' })
  const [drops, lamp, cook] = await write(memory, '妹妹八点吃鸵鸟药，别忘了。', '灯八点还亮着，记得关。', '周五奥托做饭，早上买菜。')
  await memory.acceptDream(dreamt('before', entry('周五：奥托做饭，妹妹吃鸵鸟药。', [drops, cook])))
  await memory.forget('me', (await fold(memory, dreamt('one', entry('八点：吃鸵鸟药，还要关灯。', [drops, lamp])))).entries)
  return memory
}
const touched = (path: string) => [statSync(path).mtimeMs, readFileSync(path).toString('latin1')]

test('once the file is closed not a letter of what was forgotten is on any page of it, then or the next time', async (t) => {
  const seen = { left: 0, killed: 0 }
  for (let size = 36; size <= 60; size += 4) {
    const path = fileIn(t), memory = await forgotten(t, path, size), killed = `${path}.killed`, later = `${path}.later`
    // as the file is where the process ends without closing it
    for (const copy of [killed, later]) for (const end of ['', '-wal']) copyFileSync(path + end, copy + end)
    memory.close()
    assert.deepEqual(leftIn(path), [], `${size} before it`)
    if (leftIn(killed).length > 0) seen.killed++
    memoryOf(t, {}, killed).close()
    assert.deepEqual(leftIn(killed), [], `${size} before it, and killed`)

    // put off, by an application that has no time for it
    memoryOf(t, { scrubOnClose: false }, later).close()
    if (leftIn(later).length > 0) seen.left++
    const sizes: number[] = [], put = memoryOf(t, { scrubOnClose: (bytes) => { sizes.push(bytes); return false } }, later)
    put.close()
    assert.deepEqual(sizes, [statSync(later).size])
    memoryOf(t, {}, later).close()
    assert.deepEqual(leftIn(later), [], `${size} before it, and put off`)
    // and once that is done it is not done again
    const before = touched(later)
    memoryOf(t, { scrubOnClose: () => assert.fail('there is nothing to scrub') }, later).close()
    assert.deepEqual(touched(later), before)
  }
  assert.ok(seen.left > 0 && seen.killed > 0, 'and without that something would have been left')
})

test('what was forgotten can be wiped while the file is open, and nobody has to wait long who closes it', async (t) => {
  const path = fileIn(t), memory = await forgotten(t, path, 40, { scrubOnClose: false }), other = new DatabaseSync(path)
  assert.ok(leftIn(path).length > 0)
  assert.equal(await memory.scrub(), true)
  assert.deepEqual(leftIn(path), [])
  const before = touched(path)
  assert.deepEqual([await memory.scrub(), touched(path)], [true, before], 'and with nothing forgotten since there is nothing to do')
  await say(memory, 'The lamp is on.')

  // one who tidies the log as well is waited for, here until a third has done reading; SQLite by itself gives up at once
  const thread = (source: string) => new Worker(`const { DatabaseSync } = require('node:sqlite'), { workerData, parentPort } = require('node:worker_threads'), db = new DatabaseSync(workerData, { timeout: 5000 }); ${source}`, { eval: true, workerData: path })
  const reading = thread(`db.exec('BEGIN'); db.prepare('SELECT COUNT(*) FROM lyntai_memory_node').get(); parentPort.postMessage(''); setTimeout(() => { db.exec('COMMIT'); db.close() }, 900)`), read = once(reading, 'exit')
  await once(reading, 'message')
  const tidying = thread(`parentPort.postMessage(''); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close()`), tidied = once(tidying, 'exit')
  await once(tidying, 'message')
  await new Promise((done) => setTimeout(done, 200))
  assert.equal(await memory.scrub(), true)
  await Promise.all([read, tidied])

  // whoever closes it while another is writing leaves it to the next
  const second = memoryOf(t, {}, path), rows = () => ({ ...other.prepare('SELECT forgotten, scrubbed FROM lyntai_memory_scrub').get() })
  await second.forget('me', [await say(second, '鸵鸟药在抽屉里。')])
  other.exec('BEGIN IMMEDIATE')
  const start = performance.now()
  second.close()
  assert.ok(performance.now() - start < 4000)
  other.exec('ROLLBACK')
  assert.ok(leftIn(path).length > 0)
  // and what one forgets while another is about to scrub is not crossed out by that
  const { scrubbed } = rows()
  memoryOf(t, { scrubOnClose: () => { void memory.forget('me', 'other'); return true } }, path).close()
  assert.deepEqual([Number(rows().forgotten) - Number(rows().scrubbed), Number(rows().scrubbed) > Number(scrubbed)], [1, true])
  other.close()
  memory.close()
  memoryOf(t, {}, path).close()
  assert.deepEqual(leftIn(path), [])
  const all = memoryOf(t, {}, path)
  assert.deepEqual(await texts(all), ['The lamp is on.', '周五奥托做饭，早上买菜。'])
  all.close()
})

test('a file in which nothing was forgotten is not touched, nor are the rows that others have in it numbered anew', async (t) => {
  const path = fileIn(t), file = new DatabaseSync(path), rows = (table: string) => file.prepare(`SELECT rowid AS id, text FROM ${table}`).all().map((row) => ({ ...row }))
  const plain = memoryOf(t, {}, path)
  await say(plain, 'The key is under the stone.')
  await plain.forget('me', 'nowhere')
  assert.equal(await plain.scrub(), true)
  plain.close()
  assert.deepEqual(file.prepare("SELECT name FROM sqlite_master WHERE name = 'lyntai_memory_scrub'").all(), [])

  file.exec("CREATE TABLE lists (id INTEGER PRIMARY KEY, text TEXT); INSERT INTO lists VALUES (2, 'two'), (3, 'three')")
  const memory = memoryOf(t, {}, path), forget = async () => assert.equal(await memory.forget('me', [await say(memory, 'The key is in the shed.')]), 1)
  await forget()
  assert.equal(await memory.scrub(), true)
  file.exec("CREATE TABLE names (text TEXT PRIMARY KEY); INSERT INTO names VALUES ('one'), ('two'), ('three'); DELETE FROM names WHERE text = 'one'")
  await forget()
  await assert.rejects(memory.scrub(), /the rows of table 'names' have no INTEGER PRIMARY KEY/)
  file.exec("CREATE TABLE notes (text TEXT); INSERT INTO notes (rowid, text) SELECT rowid, text FROM names")
  memory.close()
  const kept = [{ id: 2, text: 'two' }, { id: 3, text: 'three' }]
  assert.deepEqual([rows('lists'), rows('names'), rows('notes')], [kept, kept, kept])

  // the application may know that nothing goes by those numbers, and does it itself: that is known, until something else is forgotten
  file.exec('VACUUM')
  const again = memoryOf(t, {}, path)
  assert.equal(await again.scrub(), true)
  assert.equal(await again.forget('me', [await say(again, 'The key is lost.')]), 1)
  await assert.rejects(again.scrub(), /the rows of table 'n/)
  again.close()
  file.close()
})
