import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { openMemory, type Ask, type Dream, type Memory, type MemoryItem, type MemoryOptions } from '../src/index.ts'

interface Row { source: number; text: string; dream?: true; from?: number[]; linked?: number[]; by?: string; date?: string }

const rowsIn = (user: string): Row[] => user.split('\n').map((line) => JSON.parse(line) as Row)
const fine = { contradicts: false, misattributed: false, supported: true }

/** A model that answers with what it is given, numbered by the texts of the records, and finds every check in order unless told. */
function dreamer(answer: (number: (text: string) => number, rows: Row[]) => object = () => ({ entries: [] }), verdict: (text: string) => object = () => fine) {
  const asked: { system: string; rows: Row[] }[] = [], judged: { id: number; what: string; text: string; records: { text: string }[] }[] = []
  const ask: Ask = async ({ system, user }) => {
    if (system.includes('"checks"')) {
      const lines = user.split('\n').map((line) => JSON.parse(line))
      judged.push(...lines)
      return JSON.stringify({ checks: lines.map(({ id, text }) => ({ id, ...verdict(text) })) })
    }
    const rows = rowsIn(user)
    asked.push({ system, rows })
    return `Here it is:\n${JSON.stringify(answer((text) => rows.findIndex((r) => r.text.startsWith(text)) + 1, rows))}`
  }
  return { ask, asked, judged }
}

function memoryOf(t: TestContext, options: MemoryOptions = {}) {
  let at = Date.UTC(2026, 5, 1)
  const memory = openMemory(':memory:', { now: () => new Date((at += 60_000)), ...options })
  t.after(() => memory.close())
  return memory
}

const home = { taskKey: 'me', scope: 'home' }
const write = async (memory: Memory, ...texts: string[]) => {
  const ids = []
  for (const content of texts) ids.push((await memory.remember({ ...home, content })).id)
  return ids
}
const words = (items: MemoryItem[]) => items.map((i) => i.content)
/** One entry a day, small dreams: what is read when a backlog is larger than a dream can hold. */
async function live(memory: Memory, first: number, last: number): Promise<void> {
  for (let day = first; day <= last; day++) await memory.remember({ ...home, content: `day ${day} walked`, at: new Date(Date.UTC(2026, 0, day)) })
}
const days = (rows: Row[]) => rows.filter((r) => !r.dream).map((r) => Number(r.text.split(' ')[1]))

const lantern = ['The lantern fell in the wind and broke.', 'Otto glued the lantern.', 'In the storm the lantern broke again, at the glue.']

test('a dream hands back what it made of several entries, and nothing is written before it is accepted', async (t) => {
  const memory = memoryOf(t)
  const [fell, glued, again] = await write(memory, ...lantern)
  const text = 'Glue does not hold the lantern in wind: Otto glued it once and it broke at the glue.'
  const { ask, asked, judged } = dreamer((n) => ({ entries: [{ text, from: [n('The lantern'), n('Otto'), n('In the storm')] }] }))
  const dream = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual(dream.found, [{ what: 'entry', text, from: [fell, glued, again] }])
  assert.deepEqual([dream.direction, dream.read, dream.unread], ['default', [fell, glued, again], 0])
  assert.equal(asked[0]?.rows.length, 3)
  assert.deepEqual(judged[0]?.records.map((r) => r.text), lantern, 'and each was checked against the words it came from')
  assert.equal((await memory.count('me')).entries, 3)

  // plain data: it can wait in a file until somebody has looked through it
  const { id, entries } = await memory.acceptDream(JSON.parse(JSON.stringify(dream)) as Dream)
  const { items: [made, ...others] } = await memory.recall({ taskKey: 'me', query: 'lantern', detail: 'full', lens: 'lookup' })
  assert.deepEqual([made?.id, made?.content, made?.kind, made?.dream, made?.from], [entries[0], text, 'dream', { id, direction: 'default', what: 'entry', hunch: undefined }, [fell, glued, again]])
  assert.deepEqual(words(others).toSorted(), lantern.toSorted(), 'every original is there as it was, after what was made of it')
  assert.deepEqual(words((await memory.expand(entries[0]!, { lens: 'lookup', detail: 'full' })).items), [text, ...lantern], 'which opens with all it was made from')
  await assert.rejects(memory.acceptDream(dream), /accepted before/)
})

test('what stands beside the items takes no place from them and moves none, whatever is asked', async (t) => {
  let seed = 7
  const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const vocabulary = 'gate lantern wind glue Friday Monday Mei Otto boat tent ferry garden 窗口 记忆 检索 彩排 演出 天气 护照 书房'.split(' ')
  const sentences = (count: number, longest: number) => Array.from({ length: count }, () => Array.from({ length: 2 + next(longest) }, () => vocabulary[next(vocabulary.length)]).join(' '))
  const [facts, others, queries] = [sentences(80, 20), sentences(60, 6), sentences(25, 3)]
  const memoryWith = async (more: boolean) => {
    const memory = memoryOf(t, { beside: { feeling: 3, self: 2, dream: 3 } }), ids: number[] = []
    for (const [i, content] of facts.entries()) {
      ids.push((await memory.remember({ ...home, content, occurrence: `${i}` })).id)
      if (more) await memory.remember({ ...home, content: others[i % 60]!, kind: i % 3 ? 'feeling' : 'self', from: [ids.at(-1)!], foundBy: [others[(i + 7) % 60]!] })
    }
    if (more) {
      const { ask } = dreamer((_, rows) => ({ entries: rows.slice(1).map((r, i) => ({ text: `${others[i]} ${i}`, from: [1, r.source] })), links: [{ text: others[41], use: 'Ask.', between: [1, 9] }] }))
      await memory.acceptDream(await memory.dream({ taskKey: 'me', ask }))
    }
    return { memory, ids }
  }
  const [plain, full] = [await memoryWith(false), await memoryWith(true)]
  for (const lens of ['lookup', 'wander', undefined] as const) for (const query of [...queries, undefined]) {
    const of = async ({ memory, ids }: typeof plain) => (await memory.recall({ taskKey: 'me', query, lens })).items.map((i) => ids.indexOf(i.id))
    assert.deepEqual(await of(full), await of(plain), `${lens} ${query}`)
  }
  const kinds = (await full.memory.recall({ taskKey: 'me', query: queries[0] })).beside.map((i) => i.kind)
  assert.deepEqual(['feeling', 'self', 'dream'].map((kind) => kinds.filter((k) => k === kind).length), [3, 2, 3])
})

test('what a dream made comes before the first of what it was made from, and nowhere else does it get in the way', async (t) => {
  const memory = memoryOf(t)
  const [fell, glued] = await write(memory, ...lantern)
  for (let i = 0; i < 12; i++) await memory.remember({ ...home, content: `The boat was painted, coat ${i}.` })
  const text = 'Otto glued it, and the wind broke it.'
  const { ask } = dreamer((n) => ({ entries: [{ text, from: [n('The lantern'), n('Otto')] }] }))
  const { entries: [made] } = await memory.acceptDream(await memory.dream({ taskKey: 'me', ask }))
  const asked = async (query?: string, more = {}) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup', ...more })).items.map((i) => i.id)
  assert.deepEqual((await asked('lantern fell wind')).slice(0, 2), [made, fell], 'though it holds less of the question')
  assert.ok(!(await asked('lantern')).includes(made!), 'where it does not match, it is not brought')
  assert.ok(!(await asked()).includes(made!), 'it is no fresher than its words, so it does not stand for what was said last')
  assert.deepEqual((await asked('lantern fell wind', { where: (e: { dream?: object }) => !e.dream }))[0], fell, 'the originals can be read alone')

  const after = await memory.remember({ ...home, content: 'Then it rained.' })
  const before = (await memory.expand(after.id, { kinds: ['follows'] })).items.map((i) => i.headline)
  assert.deepEqual(before, ['Then it rained.', 'The boat was painted, coat 11.'], 'what was said last is not what was dreamt last')
  assert.ok(!(await memory.findUpdates({ ...home, content: 'Otto glued it, and the wind broke it again.' })).some((u) => u.item.id === made))
  assert.deepEqual((await memory.expand(glued!)).items.filter((i) => i.dream).map((i) => i.id), [made], 'and an original leads to it')
})

test('some of what a dream found can be kept, and accepting it can be undone', async (t) => {
  const memory = memoryOf(t)
  const ids = await write(memory, ...lantern, 'The gate closes at five.', 'From May on the gate closes at six.')
  const { ask } = dreamer((n) => ({
    entries: [{ text: 'The lantern breaks in wind.', from: [n('The lantern'), n('In the storm')] }, { text: 'Otto mends things.', from: [n('Otto'), n('The lantern')] }],
    links: [{ text: 'Both are about evenings outside.', use: 'Check the gate when the lantern is lit.', between: [n('Otto'), n('The gate')] }],
    corrections: [{ text: 'The gate closes at six now, not at five.', older: n('The gate'), newer: n('From May') }],
  }))
  const dream = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual(dream.found.map((f) => f.what), ['entry', 'entry', 'correction', 'link'])
  assert.equal(dream.found[3]?.text, 'Both are about evenings outside.\n→ Check the gate when the lantern is lit.')

  const accepted = await memory.acceptDream({ ...dream, found: dream.found.filter((f) => f.text !== 'Otto mends things.') })
  const all = async () => words((await memory.recall({ taskKey: 'me', kind: 'dream', detail: 'full' })).items)
  const notes = async () => (await memory.recall({ taskKey: 'me', kind: 'dream-note' })).items.map((i) => i.dream?.what)
  assert.deepEqual([(await all()).length, (await notes()).toSorted()], [1, ['correction', 'link']])
  const gate = async () => (await memory.recall({ taskKey: 'me', query: 'gate', lens: 'lookup' })).items.map((i) => i.id)
  assert.deepEqual(await gate(), [ids[4]])
  const five = (await memory.expand(ids[3]!, { lens: 'wander' })).items
  assert.equal(five[0]?.validity?.supersededBy, ids[4], 'overturned, and still to be read')
  assert.equal(five.find((i) => i.id === ids[1])?.reach?.kind, 'dreamt', 'wandering goes where a dream saw a connection')
  assert.deepEqual((await memory.expand(ids[1]!)).beside.map((d) => d.dream?.what), ['link'], 'and what it said of it stands beside either end')

  assert.equal(await memory.undoDream(accepted.id, { taskKey: 'other' }), false)
  assert.deepEqual(await memory.undoDream(accepted.id, { taskKey: 'me' }), { whole: true, missing: [], kept: [] })
  assert.deepEqual([await all(), await notes(), (await gate()).toSorted()], [[], [], [ids[3], ids[4]]])
  assert.ok(!(await memory.expand(ids[3]!, { lens: 'wander' })).items.some((i) => i.reach?.kind === 'dreamt'))
  assert.equal(await memory.undoDream(accepted.id, { taskKey: 'me' }), false)
  assert.equal((await memory.dream({ taskKey: 'me', ask })).read.length, 5, 'what it had read is read again')
})

test('a wrong guess is taken back alone, and what was built on it is made anew from the originals', async (t) => {
  const memory = memoryOf(t)
  const said = await write(memory, 'Otto: I still enjoy soda and candy.', 'Mei: Have you thought of something else than candy?')
  const wrong = 'Mei wants to give up candy.', right = 'Mei may have advice for Otto about candy.'
  const guess = dreamer(() => ({ entries: [{ text: right, from: [1, 2] }, { text: wrong, from: [1, 2] }] }), () => ({ ...fine, supported: false }))
  const { entries: [held, guessed] } = await memory.acceptDream(await memory.dream({ taskKey: 'me', ask: guess.ask }))
  const [sunday] = await write(memory, 'Mei took no candy on Sunday.')
  const built = 'Mei is giving up candy, and kept to it on Sunday.'
  const more = dreamer((n, rows) => ({ entries: [{ text: built, from: [n('Mei took'), rows.findIndex((r) => r.dream && r.text === wrong) + 1] }] }))
  const second = await memory.dream({ taskKey: 'me', ask: more.ask })
  assert.deepEqual(second.found, [{ what: 'entry', text: built, from: [...said, sunday].toSorted((a, b) => (a === sunday ? -1 : b === sunday ? 1 : 0)), builtOn: [guessed] }])
  await memory.acceptDream(second)
  const told = async () => words((await memory.recall({ taskKey: 'me', query: 'candy', detail: 'full' })).items.filter((i) => i.dream)).toSorted()
  assert.deepEqual(await told(), [built, right, wrong].toSorted())

  const { items: [bad] } = await memory.expand(guessed!)
  assert.equal(bad?.dream?.hunch, true)
  const take = () => memory.undoDream(bad!.dream!.id, { taskKey: 'me', only: [guessed!], reason: 'It is Otto who likes it.' })
  assert.deepEqual([await take(), await take()], [{ whole: true, missing: [], kept: [] }, false])
  assert.deepEqual(await told(), [right], 'what stands by itself stays')
  assert.equal((await memory.expand(guessed!)).items[0]?.validity?.endedReason, 'It is Otto who likes it.')
  assert.equal((await memory.expand(held!)).items[0]?.validity, undefined)

  await live(memory, 1, 9)
  const anew = 'Otto likes candy; Mei took none on Sunday.'
  const next = dreamer((n) => ({ entries: [{ text: wrong, from: [n('Otto'), n('Mei: Have')] }, { text: anew, from: [n('Otto'), n('Mei took')] }] }))
  const third = await memory.dream({ taskKey: 'me', ask: next.ask, entries: 4 })
  assert.deepEqual([third.read.slice(-3).toSorted(), third.found.map((f) => f.text)], [[...said, sunday], [anew]], 'read before anything new, and the wrong words do not come back')
  await memory.acceptDream(third)
  assert.deepEqual(await told(), [anew, right].toSorted())
  assert.ok((await memory.dream({ taskKey: 'me', ask: dreamer().ask })).read.every((id) => id > sunday!), 'once is enough')
})

test('taking back one entry of a dream undoes what that entry did, and nothing else', async (t) => {
  const memory = memoryOf(t)
  const [five, six, key, lamp] = await write(memory, 'The gate closes at five.', 'From May on the gate closes at six.', 'Otto has the gate key.', 'The gate lamp is out.')
  const { ask } = dreamer((n) => ({
    corrections: [{ text: 'Six now.', older: n('The gate closes'), newer: n('From May') }],
    entries: [{ text: 'Otto sees to the gate, whose lamp is out.', from: [n('Otto'), n('The gate lamp')] }],
    links: [{ text: 'Both are about the evening.', use: 'Check the lamp at six.', between: [n('From May'), n('The gate lamp')] }],
  }))
  const { id, entries } = await memory.acceptDream(await memory.dream({ taskKey: 'me', ask }), { originals: 'replace' })
  const kinds = new Map(await Promise.all(entries.map(async (e) => [(await memory.expand(e)).items[0]!.dream!.what, e] as const)))
  const ended = async (entry: number) => (await memory.expand(entry)).items[0]?.validity?.end !== undefined
  assert.deepEqual(await Promise.all([five!, key!, lamp!].map(ended)), [true, true, true])
  await memory.undoDream(id, { taskKey: 'me', only: [kinds.get('correction')!] })
  assert.deepEqual(await Promise.all([five!, key!, lamp!].map(ended)), [false, true, true])
  await memory.undoDream(id, { taskKey: 'me', only: [kinds.get('entry')!] })
  assert.deepEqual(await Promise.all([five!, key!, lamp!].map(ended)), [false, false, false])
  const follows = async () => (await memory.expand(six!, { lens: 'wander' })).items.some((i) => i.reach?.kind === 'dreamt')
  assert.equal(await follows(), true)
  await memory.undoDream(id, { taskKey: 'me', only: [kinds.get('link')!] })
  assert.equal(await follows(), false)
  assert.equal(await memory.undoDream(id, { taskKey: 'me', only: [five!] }), false)
  await assert.rejects(memory.undoDream(id, { taskKey: 'me', only: [five!], reason: ' ' }), /blank/)
})

test('the check refuses what the records do not bear, and what they only hint at is kept as a hunch', async (t) => {
  const memory = memoryOf(t)
  await write(memory, 'Mei asked for a QR check at the harbour club, to be confirmed.', 'The harbour club: no QR codes after all.', 'A cable is to be sent on Friday.', 'The pier shows a film on Friday.')
  const { ask } = dreamer((n) => ({
    entries: [
      { text: 'Hold any change until it is confirmed.', from: [n('Mei'), n('The harbour')] },
      { text: 'For the harbour club a QR check was asked for and then dropped.', from: [n('Mei'), n('The harbour')] },
      { text: 'Mei does not like QR codes.', from: [n('Mei'), n('The harbour')] },
      { text: 'Nobody judged this.', from: [n('Mei'), n('The pier')] },
    ],
    links: [
      { text: 'The cable is for the film.', use: 'Send the cable to the pier.', between: [n('A cable'), n('The pier')] },
      { text: 'Both are on Friday.', use: 'Ask whether the cable is for the film.', between: [n('A cable'), n('The pier')] },
    ],
  }), (text) => {
    if (text.startsWith('Hold any')) return { ...fine, misattributed: true }
    if (text.startsWith('The cable is')) return { ...fine, contradicts: true }
    if (text.startsWith('Nobody')) return {}
    return { ...fine, supported: !text.startsWith('Mei does') && !text.startsWith('Both') }
  })
  const dream = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual(dream.found.map((f) => [f.text.split('\n')[0], f.hunch]), [
    ['For the harbour club a QR check was asked for and then dropped.', undefined], ['Mei does not like QR codes.', true], ['Both are on Friday.', undefined],
  ])
  await memory.acceptDream(dream)
  assert.deepEqual((await memory.recall({ taskKey: 'me', kind: 'dream', query: 'does not like' })).items[0]?.dream?.hunch, true)
})

test('how findings are checked is a setting: strictly, statement by statement, or not at all', async (t) => {
  const memory = memoryOf(t)
  const written = await write(memory, 'The gate closes at five, because of the dog.', 'The gate closes at five, says Otto.', 'From May on the gate closes at six.')
  const old = written[0]!, now = written[2]!
  const texts = ['The gate closes at five. Otto says so.', 'The gate closes at five.', 'Otto shut the gate early. He was cold.', 'Otto minds the gate.']
  const answer = (n: (text: string) => number) => ({
    entries: texts.map((text) => ({ text, from: [1, 2] })),
    corrections: [{ text: 'It closes at six now.', older: n('The gate closes at five, because'), newer: n('From May') }],
  })
  const asked: string[] = []
  const dream = async (check: false | 'soft' | 'strict' | undefined, verdict: (line: { what: string; statements?: string[] }) => object) => {
    let calls = 0
    const model = dreamer(answer)
    const ask: Ask = async (prompt) => {
      calls++
      if (!prompt.system.includes('"checks"')) return model.ask(prompt)
      asked.push(prompt.system)
      return JSON.stringify({ checks: prompt.user.split('\n').map((l) => JSON.parse(l)).map((l) => ({ id: l.id, contradicts: false, misattributed: false, ...verdict(l) })) })
    }
    const made = await memory.dream({ taskKey: 'me', ask, check })
    return { made, calls, found: made.found.map((f) => [f.text, f.hunch]) }
  }

  const strict = await dream('strict', ({ what, statements = [] }) => {
    if (what === 'correction') return { support: [[1, 2]], kept: true }
    if (statements.join(' ') === texts[1]) return { support: [[1, 2]], kept: false }
    if (statements[0] === texts[3]) return { support: [[7]], kept: true }
    return { support: statements.map((s) => (s.startsWith('Otto shut') ? [] : [2])), kept: true }
  })
  assert.deepEqual(strict.found, [[texts[0], undefined], [texts[2], true], ['It closes at six now.', undefined]],
    'what loses what one of them said is left out, and so is what has no fitting verdict; a statement nothing bears out makes a hunch')
  const soft = await dream(undefined, () => ({ supported: true }))
  assert.deepEqual([soft.found.length, soft.calls, asked[0] === asked[1]], [5, 2, false])

  const none = await dream(false, () => ({}))
  assert.deepEqual([none.calls, none.found.length, none.found.at(-1)], [1, 5, ['It closes at six now.', true]])
  const ended = async () => (await memory.expand(old)).items[0]?.validity?.supersededBy
  const first = await memory.acceptDream(none.made)
  assert.equal(await ended(), undefined, 'what nobody checked sets nothing aside')
  assert.ok((await memory.expand(old)).beside.some((i) => i.dream?.what === 'correction' && i.dream.hunch), 'but is told beside it')
  await memory.undoDream(first.id, { taskKey: 'me' })
  await memory.acceptDream({ ...none.made, id: 'looked at', found: none.made.found.map(({ hunch, ...f }) => f) })
  assert.equal(await ended(), now, 'once somebody looked and took the mark off, it does')
  await assert.rejects(memory.dream({ taskKey: 'me', ask: dreamer().ask, check: 'hard' as 'soft' }), RangeError)
})

test('the model is asked in the words that were measured, and what it calls an entry is kept', async (t) => {
  const memory = memoryOf(t)
  const [fell, glued, again] = await write(memory, ...lantern)
  const systems: string[] = []
  const ask: Ask = async ({ system, user }) => {
    systems.push(system)
    if (system.includes('"checks"')) return JSON.stringify({ checks: user.split('\n').map((l) => JSON.parse(l)).map(({ id, reason }) => ({ id, ...fine, supported: reason !== 'because of the moon' })) })
    return JSON.stringify({ changes: [
      { kind: 'rule', text: 'Do not glue a lantern that hangs in the wind.', promote: true, reason: 'the glue broke', evidence: [{ source: 2 }, { source: 3 }] },
      { kind: 'topic', text: 'Otto glued the lantern after it fell.', evidence: [{ source: 1 }, { source: 2 }], reason: 'because of the moon' },
      { kind: 'link', text: 'Both times it was the wind.', evidence: [{ source: 1 }, { source: 3 }] }, { kind: 'link', text: 'Three.', evidence: [{ source: 1 }, { source: 2 }, { source: 3 }] },
      { kind: 'correction', text: 'Glued no more.', evidence: [{ source: 2 }, { source: 3 }] }, { kind: 'topic', text: 'Revises an original.', revises: 1, evidence: [{ source: 1 }, { source: 2 }] },
      { kind: 'poem', text: 'O lantern.', evidence: [{ source: 1 }, { source: 2 }] },
    ] })
  }
  const dream = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual(dream.found, [
    { what: 'entry', text: 'Do not glue a lantern that hangs in the wind.', from: [glued, again], form: 'rule', general: true, reason: 'the glue broke' },
    { what: 'entry', text: 'Otto glued the lantern after it fell.', from: [fell, glued], form: 'topic', reason: 'because of the moon', hunch: true },
    { what: 'correction', text: 'Glued no more.', from: [glued, again] }, { what: 'link', text: 'Both times it was the wind.', from: [fell, again] },
  ])
  const { entries } = await memory.acceptDream(dream)
  const { items: [rule] } = await memory.expand(entries[0]!)
  assert.deepEqual([rule?.dream?.form, rule?.dream?.general, rule?.dream?.reason], ['rule', true, 'the glue broke'])
  await memory.dream({ taskKey: 'me', ask, wording: 'brief', direction: 'other' })
  assert.ok(systems[0]!.startsWith('Refine memory for search.') && systems[0]!.includes('Include useful links even without a summary.') && systems[2] !== systems[0])
  await assert.rejects(memory.dream({ taskKey: 'me', ask, wording: 'long' as 'full' }), RangeError)
})

test('links are checked with or without anything else beside them, and stay unless they are refused', async (t) => {
  for (const alone of [true, false]) {
    const memory = memoryOf(t)
    await write(memory, 'A cable is to be sent on Friday.', 'The pier shows a film on Friday.', 'The pier is painted.')
    const between = (text: string) => ({ kind: 'link', text, evidence: [{ source: 1 }, { source: 2 }] })
    const { ask, judged } = dreamer(() => ({ changes: [between('The cable is for the film.'), between('Both are on Friday.'), between('Nobody judged this.'), ...(alone ? [] : [{ kind: 'topic', text: 'The painted pier shows a film.', evidence: [{ source: 2 }, { source: 3 }] }])] }),
      (text) => (text.startsWith('The cable') ? { ...fine, contradicts: true } : text.startsWith('Nobody') ? { contradicts: undefined } : { ...fine, supported: !text.startsWith('Both') }))
    const { found } = await memory.dream({ taskKey: 'me', ask })
    assert.deepEqual([found.filter((f) => f.what === 'link').map((f) => [f.text, f.hunch]), judged.length], [[['Both are on Friday.', undefined], ['Nobody judged this.', undefined]], alone ? 3 : 4])
  }
})

test('a link is kept whether the two were only written one after the other or were linked before', async (t) => {
  const memory = memoryOf(t, { threadKey: 'chat' }), ids: number[] = []
  for (const content of ['A parcel broke, packed without corner guards.', 'It rained.', 'A print cracked, also without them.']) ids.push((await memory.remember({ ...home, content, metadata: { chat: 'one' } })).id)
  const [parcel, rain, print] = ids as [number, number, number]
  await memory.link(rain, print, { kind: 'reminds-of' })
  const { ask, asked } = dreamer(() => ({ changes: [[1, 2], [1, 3], [2, 3]].map(([a, b]) => ({ kind: 'link', text: `${a} with ${b}`, evidence: [{ source: a }, { source: b }] })) }))
  const dream = await memory.dream({ taskKey: 'me', ask })
  assert.deepEqual(asked[0]!.rows.map((r) => r.linked), [undefined, [3], [2]], 'what somebody connected is told to the model, what merely followed is not')
  assert.match(asked[0]!.system, /link\s+those again only for something else/)
  assert.deepEqual(dream.found.map((f) => f.from), [[parcel, rain], [parcel, print], [rain, print]])
  assert.equal((await memory.acceptDream(dream)).entries.length, 3)
})

test('an answer may stand among other words, with braces of their own', async (t) => {
  const memory = memoryOf(t)
  await write(memory, ...lantern)
  const ask: Ask = async ({ system }) => (system.includes('"checks"') ? 'As {asked}: {"checks":[{"id":1,"contradicts":false,"misattributed":false,"supported":true}]} (all {1} of them)'
    : 'The set {1, 2} says it. {"note":"a } in it"} {"entries":[{"text":"Glue {and wind} do not go together.","from":[1,2]}]} Hope {that} helps.')
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask })).found.map((f) => f.text), ['Glue {and wind} do not go together.'])
})

test('what does not hold together in an answer is left out, and an answer that is none fails and leaves all unread', async (t) => {
  const memory = memoryOf(t)
  const [fell, glued] = await write(memory, ...lantern)
  await memory.remember({ ...home, content: 'Never deploy on a Friday.', grade: 'authoritative' })
  await memory.remember({ ...home, content: 'Mend the lantern.', followUp: true })
  const { ask, judged } = dreamer((n) => ({
    entries: [
      { text: 'Only one.', from: [1] }, { text: 'Unknown.', from: [1, 77] }, { text: lantern[1], from: [1, 2] }, { text: ' ', from: [1, 2] }, null,
      { text: 'Glue was no help.', from: [n('The lantern'), n('Otto')] }, { text: 'Not a dream.', from: [1, 2], replaces: 3 },
    ],
    links: [{ text: 'No use.', between: [1, 2] }, { text: 'Three.', use: 'None.', between: [1, 2, 3] }],
    corrections: [
      { text: 'Deploy on Friday.', older: n('Never'), newer: n('In the storm') }, { text: 'The other way round.', older: n('In the storm'), newer: n('The lantern') },
      { text: 'It was glued, so it need not be mended.', older: n('Mend'), newer: n('Otto') },
    ],
  }))
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask })).found, [{ what: 'entry', text: 'Glue was no help.', from: [fell, glued] }])
  assert.equal(judged.length, 1)
  for (const answer of ['I would rather not.', '{"entries": "none"}', '[]']) await assert.rejects(memory.dream({ taskKey: 'me', ask: async () => answer }), /did not answer/)
  await assert.rejects(memory.dream({ taskKey: 'me', ask: async () => { throw new Error('down') } }), /down/)
  await assert.rejects(memory.dream({ taskKey: 'me' }), /no model/)
  assert.equal((await memory.dream({ taskKey: 'me', ask })).read.length, 5)
})

test('of a backlog the newest and the oldest are read in turn, across restarts, and each entry once', async () => {
  const folder = join(import.meta.dirname, '../.tmp')
  mkdirSync(folder, { recursive: true })
  const path = join(mkdtempSync(join(folder, 'test-')), 'memory.db')
  const open = () => openMemory(path)
  let memory = open()
  await live(memory, 1, 20)
  const read: number[][] = []
  for (let night = 0; night < 40; night++) {
    memory.close()
    memory = open()
    const { ask, asked } = dreamer()
    const dream = await memory.dream({ taskKey: 'me', ask, entries: 4 })
    read.push(days(asked[0]?.rows ?? []))
    if (night === 1) assert.deepEqual((await memory.dream({ taskKey: 'me', ask, entries: 4 })).read, dream.read, 'a dream nobody accepted is read again')
    await memory.acceptDream(dream)
    if (night === 0) await live(memory, 21, 21)
    if (dream.unread === 0) break
  }
  assert.deepEqual(read[0], [17, 18, 19, 20])
  assert.equal(read[1]?.[0], 1)
  assert.ok(read[2]?.includes(21), 'what came meanwhile has its turn before the backlog is done')
  assert.deepEqual([...new Set(read.flat())].toSorted((a, b) => a - b), Array.from({ length: 21 }, (_, i) => i + 1))
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: dreamer().ask })).read, [])
  memory.close()
  rmSync(dirname(path), { recursive: true })
})

test('an end can be named, so that a part a model will not answer for does not hold up the rest', async (t) => {
  const memory = memoryOf(t)
  await live(memory, 1, 12)
  const refused = async () => { throw new Error('refused') }
  await assert.rejects(memory.dream({ taskKey: 'me', ask: refused, entries: 4 }), /refused/)
  const { ask, asked } = dreamer()
  await memory.dream({ taskKey: 'me', ask, entries: 4, end: 'oldest' })
  assert.equal(days(asked[0]!.rows)[0], 1)
})

test('what is new is read beside what is nearest to it, and an earlier dream comes back to be bettered', async (t) => {
  const memory = memoryOf(t)
  await live(memory, 1, 30)
  const [mended, wind] = await write(memory, 'The lantern was mended with glue.', 'Glue does not like the wind.')
  const first = dreamer((n) => ({ entries: [{ text: 'The lantern is glued and may not stand the wind.', from: [n('The lantern'), n('Glue')] }] }))
  const { entries } = await memory.acceptDream(await memory.dream({ taskKey: 'me', ask: first.ask }))

  const [broke] = await write(memory, 'The lantern broke in the wind.')
  const better = 'The lantern was glued and broke in the wind: glue does not hold it.'
  const { ask, asked } = dreamer((n, rows) => ({ entries: [{ text: better, from: [n('The lantern broke'), rows.find((r) => r.dream)!.source], replaces: rows.find((r) => r.dream)!.source }] }))
  const dream = await memory.dream({ taskKey: 'me', ask, entries: 6 })
  const rows = asked[0]!.rows
  assert.ok(rows.length <= 7 && [mended, wind].every((id) => dream.found[0]!.from.includes(id!)))
  assert.deepEqual([rows.at(-1)?.dream, rows.at(-1)?.from?.map((n) => rows[n - 1]!.text)], [true, ['The lantern was mended with glue.', 'Glue does not like the wind.']])
  assert.deepEqual(dream.read, [broke])
  assert.deepEqual(dream.found, [{ what: 'entry', text: better, from: [broke, mended, wind], replaces: entries[0] }])

  const { id } = await memory.acceptDream(dream)
  const now = async () => words((await memory.recall({ taskKey: 'me', kind: 'dream', detail: 'full' })).items)
  assert.deepEqual(await now(), [better])
  await memory.undoDream(id, { taskKey: 'me' })
  assert.deepEqual(await now(), ['The lantern is glued and may not stand the wind.'])
})

test('a direction says what a dream is for, reads the memory for itself, and stands on what it wrote', async (t) => {
  const memory = memoryOf(t)
  const smaller = await memory.remember({ ...home, content: 'No, take the smaller one, the big one frightens her.', by: 'Mei', at: new Date('2026-03-02T10:00:00Z') })
  await write(memory, 'Mei lit a candle for the cat.')
  const answer = (text: string) => dreamer(() => ({ entries: [{ text, from: [1, 2] }] }))
  await memory.acceptDream(await memory.dream({ taskKey: 'me', ask: answer('Buy small things.').ask }))
  const person = answer('Mei is gentle with animals.')
  const dream = await memory.dream({ taskKey: 'me', ask: person.ask, direction: 'person', wants: 'Only about Mei as a person.' })
  assert.match(person.asked[0]!.system, /Only about Mei as a person\.$/)
  assert.deepEqual([person.asked[0]!.rows[0]?.by, person.asked[0]!.rows[0]?.date, person.asked[0]!.rows.length], ['Mei', '2026-03-02', 2])
  await memory.acceptDream(dream)
  const dreams = (await memory.expand(smaller.id, { detail: 'full' })).items.filter((i) => i.dream)
  assert.deepEqual(dreams.map((d) => [d.content, d.dream?.direction]).toSorted(), [['Buy small things.', 'default'], ['Mei is gentle with animals.', 'person']])
  assert.deepEqual((await memory.dream({ taskKey: 'me', ask: person.ask, direction: 'person' })).read, [])
})

test('a dream that rests on what was corrected since is not brought up, and one that knew of it is', async (t) => {
  const memory = memoryOf(t)
  const [five, six] = await write(memory, 'The gate closes at five.', 'From May on the gate closes at six.', 'Otto has the gate key.')
  const { ask } = dreamer((n) => ({
    entries: [{ text: 'The gate used to close at five and closes at six since May.', from: [n('The gate'), n('From May')] }, { text: 'Otto locks the gate at six.', from: [n('Otto'), n('From May')] }],
    corrections: [{ text: 'Six now.', older: n('The gate'), newer: n('From May') }],
  }))
  await memory.acceptDream(await memory.dream({ taskKey: 'me', ask }))
  const dreams = async () => words((await memory.recall({ taskKey: 'me', query: 'gate', detail: 'full' })).items.filter((i) => i.dream)).toSorted()
  assert.deepEqual(await dreams(), ['Otto locks the gate at six.', 'The gate used to close at five and closes at six since May.'])
  await memory.remember({ ...home, content: 'The gate closes at seven.', supersedes: [six!] })
  assert.deepEqual(await dreams(), [])
  const kept = (await memory.recall({ taskKey: 'me', kind: 'dream', query: 'used to' })).items[0]
  assert.deepEqual([kept?.from, kept?.changed], [[five, six], [six]])
})

test('what changed while a dream was looked through is not written', async (t) => {
  const memory = memoryOf(t)
  const ids = await write(memory, ...lantern)
  const { ask } = dreamer((n) => ({ entries: [{ text: 'It breaks in wind.', from: [n('The lantern'), n('In the storm')] }, { text: 'Otto glued what the wind broke.', from: [n('Otto'), n('The lantern')] }] }))
  const dream = await memory.dream({ taskKey: 'me', ask })
  await memory.end(ids[2]!, { taskKey: 'me', reason: 'It was another lantern.' })
  const { entries } = await memory.acceptDream(dream)
  assert.deepEqual([entries.length, words((await memory.expand(entries[0]!)).items)[0]], [1, 'Otto glued what the wind broke.'])
})

test('forgetting takes what a dream wrote from it as well', async (t) => {
  const memory = memoryOf(t)
  await memory.remember({ taskKey: 'me', scope: 'health', content: 'Mei takes the drops twice a day.' })
  await write(memory, 'Mei was asleep by nine.', 'The lamp was still on.')
  const { ask } = dreamer((n) => ({ entries: [{ text: 'The drops make Mei sleepy.', from: [n('Mei was'), n('Mei takes')] }, { text: 'Mei falls asleep with the lamp on.', from: [n('Mei was'), n('The lamp')] }] }))
  await memory.acceptDream(await memory.dream({ taskKey: 'me', ask }))
  assert.equal(await memory.forget('me', 'health'), 2)
  assert.deepEqual(words((await memory.recall({ taskKey: 'me', kind: 'dream', detail: 'full' })).items), ['Mei falls asleep with the lamp on.'])
})

test('a single new entry with nothing near it costs no call, and is read', async (t) => {
  const memory = memoryOf(t)
  const [id] = await write(memory, 'The lantern fell.')
  const dream = await memory.dream({ taskKey: 'me', ask: async () => { throw new Error('nobody should be asked') } })
  assert.deepEqual([dream.found, dream.read], [[], [id]])
})
