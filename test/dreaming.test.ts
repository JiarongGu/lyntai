import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { dreaming, dreamOf, type DreamSettings } from '../src/dreaming/index.ts'
import type { Memory } from '../src/index.ts'
import { folder, home, ids, memoryOf } from './help.ts'

interface Row { source: number; text: string; dream?: true; linked?: number[]; from?: number[]; date?: string; by?: string }
const rowsIn = (user: string): Row[] => user.split('\n').map((line) => JSON.parse(line) as Row)
const cite = (...sources: number[]) => sources.map((source) => ({ source }))

/** A model that says what it is told to: of the records it is shown, and of what it is to check. Whatever is not refused is borne out. */
function model(propose: (rows: Row[]) => object[], { check = () => ({}), review = () => [] }: { check?: (row: { statements: string[]; sources: { text: string }[]; link?: true; fold: boolean }) => object; review?: (asked: { targets: { text: string }[]; sources: { text: string }[] }) => object[] } = {}) {
  const calls: { what: 'dream' | 'check' | 'review'; user: string; system: string }[] = []
  const ask: DreamSettings['ask'] = async ({ system, user }) => {
    const what = system.startsWith('Compare earlier') ? 'review' : system.startsWith('Independently audit') ? 'check' : 'dream'
    calls.push({ what, user, system })
    if (what === 'review') return JSON.stringify({ reviews: review(JSON.parse(user)) })
    if (what === 'check') return JSON.stringify({ checks: (JSON.parse(user) as Parameters<typeof check>[0][]).map((row, i) => ({ id: i + 1, support: row.statements.map(() => [1]), contradicts: false, misattributed: false, kept: row.sources.map((_, n) => n + 1), ...check(row) })) })
    return `Here: ${JSON.stringify({ changes: propose(rowsIn(user)) })}`
  }
  return { ask, calls }
}

const said = ['Mei cannot sleep before a flight.', 'Mei drank tea at ten in the evening.', 'The ferry is cheaper than the plane.', 'Otto wants the window seat.']
async function fill(memory: Memory, contents = said, more: object = {}): Promise<number[]> {
  const all: number[] = []
  for (const content of contents) all.push((await memory.remember({ ...home, content, ...more })).id)
  return all
}
/** What is found, with what dreams wrote as it stands. */
const find = async (memory: Memory, query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup', derived: 'itself' })).items
const lookup = async (memory: Memory, query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items

test('a dream hands back what it made of several entries, and nothing is written before it is accepted', async (t) => {
  const memory = memoryOf(t), [flight, tea] = await fill(memory)
  const { ask, calls } = model((rows) => [
    { kind: 'topic', text: 'Tea in the evening costs Mei her sleep before a flight.', reason: 'she lies awake', evidence: cite(rows[0]!.source, rows[1]!.source) },
    { kind: 'link', text: 'Both are about getting to the island.', evidence: cite(1, 3) },
    { kind: 'rule', text: 'Only one record is cited.', evidence: cite(1) }, { kind: 'rule', text: 'No such record.', evidence: cite(1, 9) }, { kind: 'poem', text: 'No such kind.', evidence: cite(1, 2) },
    { kind: 'merge', text: said[0], evidence: cite(1, 2) },
  ])
  const dreams = dreaming(memory, { ask }), dream = await dreams.dream({ taskKey: 'me' })
  assert.deepEqual([dream.read.length, dream.unread, dream.found.map((f) => f.what), calls.map((c) => c.what)], [4, 0, ['entry', 'link'], ['dream', 'check']])
  assert.deepEqual([rowsIn(calls[0]!.user)[0]?.text, rowsIn(calls[0]!.user)[0]?.date], [said[0], '2026-01-01'])
  assert.equal((await memory.count('me')).entries, 4)

  const { id, entries, left } = await dreams.accept(JSON.parse(JSON.stringify(dream)))
  assert.deepEqual([id, entries.length, left], [1, 1, []])
  const [first] = await find(memory, 'Mei tea flight')
  assert.deepEqual([first?.id, first?.from, dreamOf(first!)], [entries[0], [flight, tea], { id: 1, direction: 'default', form: 'topic', reason: 'she lies awake' }])
  // by day lookup hands out what was said, found through it, and wander follows what it saw and says it
  assert.deepEqual((await lookup(memory, 'costs')).map((i) => [i.id, i.reach?.from]), [[tea, entries[0]], [flight, entries[0]]])
  assert.equal((await memory.expand(flight!, { lens: 'wander', kinds: ['reminds-of'] })).items[1]?.reach?.note, 'Both are about getting to the island.')
  assert.equal((await dreams.dream({ taskKey: 'me' })).read.length, 0)
  await assert.rejects(dreams.accept(dream), /accepted before/)
})

test('a night costs what the day added, and not what the memory holds', async (t) => {
  for (const contents of [Array.from({ length: 60 }, (_, i) => `The boiler made noise number ${100 + i} in room ${i % 7}.`), Array.from({ length: 60 }, (_, i) => `锅炉在第${i % 7}个房间响了第${i}次。`)]) {
    const memory = memoryOf(t), { ask, calls } = model(() => []), dreams = dreaming(memory, { ask })
    await fill(memory, contents)
    const nights = []
    for await (const night of dreams.night({ taskKey: 'me', entries: 20 })) nights.push(night)
    assert.equal(nights.flatMap((n) => n.dream.read).length, 60)
    assert.equal(calls.length, nights.length, 'nothing was found, so nothing was checked')
    calls.length = 0
    const [fresh] = await fill(memory, [`${contents[3]} Again.`])
    const dream = await dreams.dream({ taskKey: 'me' }), rows = rowsIn(calls[0]!.user)
    assert.deepEqual([dream.read, rows.length, rows.some((r) => r.text === contents[3])], [[fresh], 4, true], 'beside the three nearest')
  }
})

test('a new entry brings along what was said of the same before, in whatever script and however long it is itself', async (t) => {
  for (const [early, between, later] of [
    ['我看是地下室太潮了，面粉摸着都发黏。', (i: number) => `今天第${i}位客人买了豆浆。`, '昨晚故意拿一袋面粉放回地下室，今早做出来又塌了；同一个酵种、楼上那袋面粉，好好的。就是潮的事，不怪酵种。'],
    ['The cellar is damp, and the flour is sticky.', (i: number) => `Guest number ${i} bought soup.`, 'Last night I put one bag of flour back into the cellar, and the loaves collapsed; the bag from upstairs was fine.'],
  ] as const) {
    const memory = memoryOf(t), { ask, calls } = model(() => []), dreams = dreaming(memory, { ask })
    await fill(memory, [early, ...Array.from({ length: 12 }, (_, i) => between(i))])
    await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    await fill(memory, [later])
    await dreams.dream({ taskKey: 'me' })
    assert.ok(rowsIn(calls.at(-1)!.user).some((r) => r.text === early), early)
  }
})

test('what is nearest to an entry is told by the words that were said, not by what dreams made of them', async (t) => {
  const read = async (isDreamt: boolean) => {
    const memory = memoryOf(t), all = await fill(memory, ['The stove smokes.', 'Rain on the roof.', 'A letter came.', 'The stove is old.', 'Otto sings.']), shown: string[] = []
    const dreams = dreaming(memory, { check: false, ask: async ({ user }) => { shown.push(user); return '{"changes": []}' } }), dream = await dreams.dream({ taskKey: 'me' })
    await dreams.accept({ ...dream, found: isDreamt ? [{ what: 'entry', form: 'topic', text: 'Smoke, smoke and more smoke from the old chimney.', from: [all[2]!, all[4]!] }] : [] })
    await fill(memory, ['The chimney smokes, more smoke.'])
    await dreams.dream({ taskKey: 'me', direction: 'default' })
    return rowsIn(shown.at(-1)!).filter((r) => !r.dream).map((r) => r.text)
  }
  assert.deepEqual(await read(true), await read(false))
})

test('it begins at the end of what is unread that it is told to, and can take turns', async (t) => {
  const firsts = async (end: DreamSettings['end']) => {
    const memory = memoryOf(t), dreams = dreaming(memory, { ask: model(() => []).ask, end, entries: 4 }), all = await fill(memory, Array.from({ length: 12 }, (_, i) => `Word${i} and nothing${i} else${i}.`)), read = []
    for await (const { dream } of dreams.night({ taskKey: 'me', parts: 2 })) read.push(dream.read.map((id) => all.indexOf(id)))
    return read.map((r) => (r.includes(0) ? 'oldest' : r.includes(11) ? 'newest' : 'between'))
  }
  assert.deepEqual([await firsts(undefined), await firsts('newest'), await firsts('both')], [['oldest', 'between'], ['newest', 'between'], ['newest', 'oldest']])
})

test('how strictly it is checked is a setting', async (t) => {
  const propose = () => [
    { kind: 'topic', text: 'Mei sleeps well on planes.', evidence: cite(1, 2) }, { kind: 'topic', text: 'Tea keeps Mei awake. She will try water.', evidence: cite(1, 2) },
    { kind: 'merge', text: 'Mei had tea and no sleep.', evidence: cite(1, 2) }, { kind: 'link', text: 'Otto drank the tea.', evidence: cite(2, 4) }, { kind: 'topic', text: 'Nobody judged this.', evidence: cite(1, 2) },
  ]
  const check = ({ statements: [text] }: { statements: string[] }) => (text!.includes('sleeps well') ? { contradicts: true } : text!.startsWith('Tea keeps') ? { support: [[1, 2], []] } : text!.startsWith('Mei had') ? { kept: [1] } : text!.startsWith('Otto') ? { misattributed: true } : { id: 99 })
  const found = async (settings: Partial<DreamSettings>) => {
    const memory = memoryOf(t), { ask, calls } = model(propose, { check })
    await fill(memory)
    const dream = await dreaming(memory, { ask, ...settings }).dream({ taskKey: 'me' })
    return [dream.found.map((f) => `${f.what === 'verdict' ? '' : f.text.split(' ')[0]}${f.what === 'entry' && f.hunch ? '?' : ''}`), calls.length, dream.refused.map((f) => ('text' in f ? f.text.split(' ')[0] : ''))]
  }
  assert.deepEqual(await found({}), [['Tea?', 'Mei'], 3, ['Mei', 'Otto', 'Nobody']], 'soft: a detail may be missing, what says more than was said is a hunch, and what nobody judged is asked about once more')
  assert.deepEqual(await found({ check: 'strict' }), [['Tea?'], 3, ['Mei', 'Mei', 'Otto', 'Nobody']], 'and what did not pass can be looked at')
  assert.deepEqual(await found({ check: false }), [['Mei', 'Tea', 'Mei', 'Otto', 'Nobody'], 1, []])
  await assert.rejects(found({ check: 'hard' as never }), /neither false nor 'soft' nor 'strict'/)
  const checker = model(() => [], { check: () => ({ contradicts: true }) })
  assert.deepEqual((await found({ checkedBy: checker.ask }))[0], [])
  assert.equal(checker.calls.length, 1)
})

test('an answer that cannot be read, or that answers something else, is asked for once more, and once only', async (t) => {
  for (const [contents, one, other] of [[said, 'Tea keeps Mei awake. She flies soon.', 'The ferry suits Otto.'], [['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船比坐飞机便宜。', '小鹿想坐窗边。'], '喝茶让小梅睡不着。她快要坐飞机了。', '小鹿想坐船。']] as const) {
    // as a small model did: a bracket amiss, or each statement of one entry as a row of its own and nothing of the next
    const bracket = '{"changes":[{"kind":"topic","text":"Tea.","evidence":[{"source":1},{"source":2]}]}', rows = JSON.stringify({ checks: [1, 1, 2].map((id) => ({ id, support: [[1]], contradicts: false, misattributed: false, kept: [] })) })
    const dream = async (slips: Partial<Record<'dream' | 'check' | 'review', string[]>>) => {
      const memory = memoryOf(t), { ask, calls } = model(() => [{ kind: 'topic', text: one, evidence: cite(1, 2) }, { kind: 'topic', text: other, evidence: cite(3, 4) }]), dreams = dreaming(memory, { ask: async (prompt) => { const sound = await ask(prompt); return slips[calls.at(-1)!.what]?.shift() ?? sound } })
      await fill(memory, [...contents])
      return { calls, dream: await dreams.dream({ taskKey: 'me' }).catch(String), unread: async () => (await dreaming(memory, { ask }).dream({ taskKey: 'me' })).read.length }
    }
    const told = (d: unknown) => { const { found, refused } = d as Awaited<ReturnType<ReturnType<typeof dreaming>['dream']>>; return [found, refused].map((some) => some.map((f) => 'text' in f && f.text)) }
    const slipped = await dream({ dream: [bracket], check: [rows] })
    assert.deepEqual([told(slipped.dream), slipped.calls.map((c) => c.what)], [[[one, other], []], ['dream', 'dream', 'check', 'check']])
    assert.deepEqual(JSON.parse(slipped.calls.at(-1)!.user).map((row: { id: number; statements: string[] }) => [row.id, row.statements.length]), [[1, 2]], 'only what was not answered is asked about again, and is numbered anew')
    assert.deepEqual(told((await dream({ check: [rows, rows] })).dream), [[other], [one]])
    const broken = await dream({ dream: [bracket, bracket] })
    assert.match(broken.dream as string, /did not answer with a JSON object/)
    assert.equal(await broken.unread(), 4)
  }
})

test('a proposal that is not in the form that was asked for is asked for once more where nothing else came, and is never taken for one that is', async (t) => {
  for (const [contents, text, other] of [[said, 'Tea keeps Mei awake.', 'The ferry suits Otto.'], [['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船比坐飞机便宜。', '小鹿想坐窗边。'], '喝茶让小梅睡不着。', '小鹿想坐船。']] as const) {
    const good = { kind: 'topic', text, evidence: cite(1, 2) }, night = async (...replies: unknown[][]) => {
      const memory = memoryOf(t), { ask, calls } = model(() => replies[Math.min(calls.filter((c) => c.what === 'dream').length, replies.length) - 1] as object[]), dreams = dreaming(memory, { ask }), all = await fill(memory, [...contents])
      const seen: { found: unknown[]; dropped: unknown[]; read: number[] }[] = [], failed = await (async () => { for await (const { dream } of dreams.night({ taskKey: 'me' })) seen.push({ found: dream.found.map((f) => 'text' in f && [f.text, f.from.map((id) => all.indexOf(id) + 1)]), dropped: dream.dropped, read: dream.read }) })().catch(String)
      return { seen, failed, asked: calls.filter((c) => c.what === 'dream').length, unread: (await dreaming(memory, { ask: model(() => []).ask }).dream({ taskKey: 'me' })).read.length }
    }
    // `true` and `[1]` are no passage, though a number can be made of either
    for (const bad of [null, 'a dream', { ...good, evidence: [{ id: 1 }, { id: 2 }] }, { ...good, evidence: [true, 2] }, { ...good, evidence: [[1], 2] }, { ...good, evidence: cite(1, 9) }, { ...good, evidence: undefined }, { ...good, kind: 'poem' }, { ...good, text: ' ' }]) {
      const mended = await night([bad], [good]), broken = await night([bad], [bad])
      assert.deepEqual([mended.asked, mended.seen.map((s) => [s.found, s.dropped]), mended.unread], [2, [[[[text, [1, 2]]], []]], 0], JSON.stringify(bad))
      assert.deepEqual([broken.asked, broken.seen, broken.unread], [2, [], 4], 'and what was read for nothing is read again')
      assert.match(String(broken.failed), /'changes'.*none of them in the form/)
    }
    // beside one that can be read it is told of, and so is all else that is no finding
    const mixed = await night([good, null, { ...good, text: other, evidence: cite(3) }, good, { ...good, text: contents[0] }, { ...good, text: other, evidence: ['3', { source: '4' }] }])
    assert.deepEqual([mixed.asked, mixed.seen.map((s) => [s.found, s.dropped])], [1, [[[[text, [1, 2]], [other, [3, 4]]], [{ proposal: null, why: 'form' }, { proposal: { ...good, text: other, evidence: cite(3) }, why: 'evidence' }, { proposal: good, why: 'there' }, { proposal: { ...good, text: contents[0] }, why: 'there' }]]]])
    assert.deepEqual([(await night([])).asked, (await night([{ ...good, evidence: cite(1) }])).asked], [1, 1], 'nothing to say, or too little to go by, is an answer')
  }
})

test('a check is asked for twice at the most, and each of the two once more where it cannot be read', async (t) => {
  for (const [contents, text] of [[said, 'Tea keeps Mei awake.'], [['小梅坐飞机前睡不着。', '小梅晚上喝了茶。'], '喝茶让小梅睡不着。']] as const) {
    const memory = memoryOf(t), { ask, calls } = model(() => [{ kind: 'topic', text, evidence: cite(1, 2) }]), slips = ['{', '{"checks":[]}', '{']
    await fill(memory, [...contents])
    const dream = await dreaming(memory, { ask, checkedBy: async (prompt) => { const sound = await ask(prompt); return slips.shift() ?? sound } }).dream({ taskKey: 'me' })
    assert.deepEqual([dream.found.map((f) => 'text' in f && f.text), calls.filter((c) => c.what === 'check').length], [[text], 4])
  }
})

test('only what can be nothing but a passage of that night is taken out of a text, and a number that anybody said stays', async (t) => {
  const texts = async (contents: string[], text: string, reason?: string, more: object = {}) => {
    const memory = memoryOf(t), { ask } = model(() => [{ kind: 'topic', text, reason, evidence: cite(1, 2) }]), dreams = dreaming(memory, { ask })
    await fill(memory, contents)
    const dream = await dreams.dream({ taskKey: 'me', ...more }), { entries } = await dreams.accept(dream), [f] = dream.found
    assert.equal((await memory.entries({ taskKey: 'me', ids: entries }))[0]?.content, f && 'text' in f && f.text)
    return f?.what === 'entry' ? [f.text, f.reason] : undefined
  }
  assert.deepEqual(await texts(said, 'Mei cannot sleep (record 1). She drank tea (passages 1, 2), at ten (record 10).', 'she lies awake (sources 1 and 2)'), ['Mei cannot sleep. She drank tea, at ten (record 10).', 'she lies awake'], 'and one that it does not cite stays')
  assert.deepEqual(await texts(['小梅睡不着。', '小梅喝了茶。'], '小梅睡不着（记录1）。她喝了茶（来源：1、2）。', '她说过（记录 2）'), ['小梅睡不着。她喝了茶。', '她说过'])
  for (const more of [{}, { fold: true }]) {
    for (const [contents, text, reason] of [
      [['周一在明月馆（2）号厅聚餐。', '周二也在明月馆（2）号厅聚餐。'], '两次聚餐都在明月馆（2）号厅。', '已订（2）号厅'], [['Dinner is in hall (2) on Monday.', 'On Tuesday it is in hall (2) as well.'], 'Both dinners are in hall (2).', 'hall (2) is booked'],
      // nothing tells whether these two are a count or a passage, and in the others the people themselves speak of a record and a source
      [['Mei and Otto came.', 'Lin stayed away.'], 'The guests came (2), and Lin did not (1).', undefined], [['小梅和小鹿来了。', '小林没来。'], '客人到了（2），小林没来（1）。', undefined],
      [['She played a record.', 'It was the second one.'], 'She played the second one (record 2).', undefined], [['会议记录有两份。', '第二份缺页。'], '缺页的是第二份（记录2）。', undefined],
    ] as const) assert.deepEqual(await texts([...contents], text, reason, more), [text, reason])
  }
})

test('a text is checked by its sentences, as whoever reads it would count them', async (t) => {
  const texts = { 'Deliveries come by 6 a.m. on Mondays. The bridge is closed.': 2, 'She said "Stop!" and left. He stayed.': 2, '他说“别来！”就走了。她没走。': 2, '小林说好。周一来！真的？': 3, 'One line\nand another': 2 }, counted: number[] = []
  const memory = memoryOf(t), { ask } = model(() => Object.keys(texts).map((text) => ({ kind: 'topic', text, evidence: cite(1, 2) })), { check: ({ statements }) => { counted.push(statements.length); return {} } })
  await fill(memory)
  await dreaming(memory, { ask }).dream({ taskKey: 'me' })
  assert.deepEqual(counted, Object.values(texts))
})

test('what was read on an earlier night is marked so, and what is seen in it only then is kept beside what was seen before', async (t) => {
  for (const [contents, first, later, more] of [
    [['Dinner on Monday is at the Moon, and all bring a cup.', 'Dinner on Tuesday is at the Moon too, and bring a cup again.'], 'Both dinners are at the Moon.', 'The Moon takes bookings for Wednesday.', 'Whoever comes to dinner brings a cup.'],
    [['周一在明月馆聚餐，全员自带茶杯。', '周二也在明月馆聚餐，仍需自带茶杯。'], '两次聚餐都在明月馆。', '周三明月馆可以续订。', '来聚餐都要自带茶杯。'],
  ] as const) {
    const memory = memoryOf(t), shown: (Row & { known?: true })[][] = [], { ask, calls } = model((rows) => {
      shown.push(rows)
      const old = cite(...contents.map((text) => rows.find((r) => r.text === text)!.source)), told = { kind: 'topic', text: first, evidence: old }
      return shown.length === 1 ? [told] : [told, { kind: 'rule', text: more, evidence: old }]
    }), dreams = dreaming(memory, { ask })
    await fill(memory, [...contents])
    const { entries: [made] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    await fill(memory, [later])
    const next = await dreams.dream({ taskKey: 'me' }), { entries } = await dreams.accept(next)
    assert.deepEqual(shown.map((rows) => rows.filter((r) => !r.dream).map((r) => [r.text, r.known === true])), [contents.map((text) => [text, false]), [...contents.map((text) => [text, true]), [later, false]]])
    // the same entries bear it out, and it goes to be checked as any other does; what stands in the same words is not told twice, and that is said
    assert.deepEqual([next.found.map((f) => f.what === 'entry' && [f.form, f.text]), next.refused, next.dropped.map((d) => [(d.proposal as { text: string }).text, d.why])], [[['rule', more]], [], [[first, 'there']]])
    assert.deepEqual(JSON.parse(calls.findLast((c) => c.what === 'check')!.user).map((row: { statements: string[] }) => row.statements), [[more]])
    assert.deepEqual((await memory.entries({ taskKey: 'me', kind: 'dream', validity: 'current' })).map((i) => [i.id, i.content]), [[made, first], [entries[0], more]])
  }
})

test('what is said of one tie can be said of another, and each is its own', async (t) => {
  for (const [contents, text, topic] of [[said, 'Both are about travel.', 'Mei flies, and wants to sleep.'], [['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船比坐飞机便宜。', '小鹿想坐窗边。'], '都跟出门有关。', '小梅要坐飞机，想睡好。']] as const) {
    const memory = memoryOf(t), link = (...sources: number[]) => ({ kind: 'link', text, evidence: cite(...sources) }), { ask } = model(() => [{ kind: 'topic', text: topic, evidence: cite(1, 2) }, link(1, 3), link(3, 4), link(4, 3), link(1, 4)], { check: (row) => (row.link && row.sources[0]!.text === contents[0] && row.sources[1]!.text === contents[3] ? { misattributed: true } : {}) })
    const dreams = dreaming(memory, { ask }), all = await fill(memory, [...contents]), dream = await dreams.dream({ taskKey: 'me' }), of = (some: { from: number[] }[]) => some.map((f) => f.from.map((id) => all.indexOf(id) + 1))
    assert.deepEqual([of(dream.found), of(dream.refused), dream.dropped.map((d) => [d.proposal, d.why])], [[[1, 2], [1, 3], [3, 4]], [[1, 4]], [[link(4, 3), 'there']]])
    assert.equal((await dreams.accept(dream)).left.length, 0)
    assert.equal((await memory.ties(all, ['reminds-of'])).length, 4)
  }
})

test('links that come alone cost no check', async (t) => {
  const memory = memoryOf(t), { ask, calls } = model(() => [{ kind: 'link', text: 'Both are about travel.', evidence: cite(1, 3) }])
  await fill(memory)
  assert.deepEqual([(await dreaming(memory, { ask }).dream({ taskKey: 'me' })).found.length, calls.length], [1, 1])
})

test('a hunch is marked, borne out or found wrong by what is said later, and counted', async (t) => {
  const memory = memoryOf(t), guess = 'Tea keeps Mei awake before a flight.', other = 'Otto fears the ferry.'
  const { ask } = model((rows) => (rows.some((r) => r.dream) ? [] : [{ kind: 'topic', text: guess, evidence: cite(1, 2) }, { kind: 'topic', text: other, evidence: cite(3, 4) }]), {
    check: () => ({ support: [[]] }),
    review: ({ targets, sources }) => targets.flatMap(({ text }, i) => sources.flatMap((s, n) => (text === guess && s.text.includes('says it is the tea') ? [{ target: i + 1, source: n + 1, outcome: 'confirmed' }] : text === other && s.text.includes('loves the ferry') ? [{ target: i + 1, source: n + 1, outcome: 'corrected' }] : []))),
  })
  await fill(memory)
  const dreams = dreaming(memory, { ask }), { entries } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  assert.deepEqual((await dreams.hunches('me')).open.map((i) => i.id), entries)
  const accepted: number[] = [], outcomes = []
  // an earlier dream comes back with what is nearest to it, one at a time
  for (const later of ['Mei cannot sleep before a flight, and says it is the tea.', 'Otto loves the ferry, and wants the window seat.']) {
    await fill(memory, [later])
    const next = await dreams.dream({ taskKey: 'me' })
    outcomes.push(...next.found.map((f) => f.what === 'verdict' && f.outcome)), accepted.push((await dreams.accept(next)).id)
  }
  assert.deepEqual(outcomes, ['confirmed', 'corrected'])
  const { confirmed, corrected, open } = await dreams.hunches('me')
  assert.deepEqual([ids(confirmed), ids(corrected), open, dreamOf(confirmed[0]!)?.confirmed], [[entries[0]], [entries[1]], [], true])
  for (const id of accepted) assert.equal(await dreams.undo(id, { taskKey: 'me' }), true)
  assert.deepEqual(ids((await dreams.hunches('me')).open), entries)
})

test('which entry spoke against a guess is told by a tie, and by no number among the words', async (t) => {
  for (const [contents, guess, later] of [[['Mei drank tea.', 'Mei cannot sleep.'], 'Tea keeps Mei awake.', 'Mei cannot sleep for the drill next door.'], [['小梅喝了茶。', '小梅睡不着。'], '喝茶让小梅睡不着。', '小梅睡不着是因为隔壁装修。']] as const) {
    const memory = memoryOf(t), { ask } = model((rows) => (rows.length === 2 ? [{ kind: 'topic', text: guess, evidence: cite(1, 2) }] : []), { check: () => ({ support: [[]] }), review: () => [{ target: 1, source: 1, outcome: 'corrected' }] }), dreams = dreaming(memory, { ask })
    await fill(memory, [...contents])
    const { entries: [hunch] } = await dreams.accept(await dreams.dream({ taskKey: 'me' })), [drill] = await fill(memory, [later]), { id } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    const { corrected: [wrong] } = await dreams.hunches('me'), tie = async () => (await memory.ties([hunch!], ['disputes'])).map(({ from, to, derived }) => [from, to, derived])
    assert.deepEqual([wrong?.id, /\d/.test(wrong?.validity?.endedReason ?? '1'), await tie()], [hunch, false, [[drill, hunch, true]]])
    // whoever may not see that one learns that the guess was wrong, and not by which
    const shown = JSON.stringify([await memory.entries({ taskKey: 'me', where: (e) => e.id !== drill }), await memory.expand(hunch!, { where: (e) => e.id !== drill })])
    assert.deepEqual([shown.includes(wrong!.validity!.endedReason!), new RegExp(`\\b${drill}\\b`).test(shown.replaceAll(/"(revision|degree)":\d+/g, ''))], [true, false])
    assert.deepEqual([await dreams.undo(id, { taskKey: 'me' }), await tie(), ids((await dreams.hunches('me')).open)], [true, [], [hunch]])
  }
})

test('a wrong guess is taken back alone, does not come back in the same words, and what was built on it is made anew', async (t) => {
  const memory = memoryOf(t), wrong = 'Otto drank the tea.'
  const { ask } = model((rows) => {
    const dream = rows.find((r) => r.dream)
    return dream ? [{ kind: 'topic', text: 'Otto drank the tea and wants the window.', evidence: cite(dream.source, rows.find((r) => r.text.includes('window'))!.source) }] : [{ kind: 'topic', text: wrong, evidence: cite(1, 2) }, { kind: 'topic', text: 'The ferry costs less.', evidence: cite(1, 3) }]
  })
  const dreams = dreaming(memory, { ask, check: false }), all = await fill(memory, said.slice(0, 3)), { entries: [tea, ferry] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  await fill(memory, ['Otto wants the window seat, and drank tea at ten in the evening.'])
  const { entries: [built] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  assert.ok(ids(await find(memory, 'Otto tea window')).includes(built!))
  await dreams.judge(tea!, { taskKey: 'me', outcome: 'wrong', reason: 'It was Mei.' })
  const now = ids(await find(memory, 'Otto tea window ferry costs'))
  assert.deepEqual([now.includes(tea!), now.includes(built!), now.includes(ferry!), (await memory.expand(tea!)).items[0]?.validity?.endedReason], [false, false, true, 'It was Mei.'])
  const again = await dreams.dream({ taskKey: 'me' })
  assert.ok(all.slice(0, 2).every((id) => again.read.includes(id)))
  assert.ok(!again.found.some((f) => f.what === 'entry' && f.text === wrong))
  await dreams.accept(again)
  assert.deepEqual((await memory.expand(built!)).items, [], 'made anew, the old one is gone')
})

test('what a dream made holds only as long as what it was made of, which is then read again', async (t) => {
  for (const [contents, made, query, other] of [[said, 'Tea at night keeps Mei awake.', 'Mei tea night', 'Mei drank milk at ten in the evening.'], [['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船比坐飞机便宜。'], '晚上喝茶让小梅睡不着。', '小梅 喝茶', '小梅晚上十点喝了牛奶。']] as const) {
    const memory = memoryOf(t), { ask } = model((rows) => (rows.some((r) => r.text === contents[1]) ? [{ kind: 'topic', text: made, evidence: cite(1, 2) }] : [])), dreams = dreaming(memory, { ask })
    const [flight, tea] = await fill(memory, [...contents]), { entries } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    assert.equal((await find(memory, query))[0]?.id, entries[0])
    const milk = await memory.remember({ ...home, content: other, supersedes: [tea!] })
    assert.ok(!ids(await find(memory, query)).includes(entries[0]!))
    assert.ok(!(await lookup(memory, query)).some((i) => i.reach), 'nor does it lead anywhere')
    const next = await dreams.dream({ taskKey: 'me' })
    assert.deepEqual([next.read.includes(flight!), next.read.includes(milk.id)], [true, true])
    await dreams.accept(next)
    assert.deepEqual([(await memory.expand(entries[0]!)).items, (await dreams.dream({ taskKey: 'me' })).read], [[], []])
  }
})

test('once one of what it was made of is forgotten it is gone, and the others are read again', async (t) => {
  for (const contents of [said, ['小梅坐飞机前睡不着。', '小梅晚上十点喝了茶。', '坐船比坐飞机便宜。', '小鹿想坐窗边。']]) {
    const memory = memoryOf(t), { ask } = model((rows) => (rows.length > 3 ? [{ kind: 'topic', text: 'In short 如下。', evidence: cite(1, 2) }] : [])), dreams = dreaming(memory, { ask }), [flight, tea] = await fill(memory, contents)
    const { entries } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    assert.equal(await memory.forget('me', [flight!]), 2)
    const next = await dreams.dream({ taskKey: 'me' })
    assert.deepEqual([next.read, (await memory.expand(entries[0]!)).items], [[tea], []])
    await dreams.accept(next)
    assert.deepEqual((await dreams.dream({ taskKey: 'me' })).read, [], 'and once is enough')
  }
})

test('what is read again is read even where the next dream may read less than the one before, and a night comes to its end', async (t) => {
  const memory = memoryOf(t), ask = model((rows) => (rows.length === 4 ? [{ kind: 'topic', text: 'All in one.', evidence: cite(1, 2, 3, 4) }] : [])).ask, dreams = dreaming(memory, { ask }), all = await fill(memory)
  const { entries: [made] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  await memory.end(all[0]!, { taskKey: 'me', reason: 'She flew, and slept.' })
  const nights = []
  for await (const night of dreams.night({ taskKey: 'me', entries: 2 })) nights.push(night.dream.read)
  assert.deepEqual([nights.map((n) => n.length), nights.flat().sort(), (await memory.expand(made!)).items], [[2, 1], all.slice(1), []])
  // one that may not read all of them reads what it may, and leaves the rest to one that may
  const { entries: [again] } = await dreams.accept({ ...await dreams.dream({ taskKey: 'me', direction: 'other', check: false }), found: [{ what: 'entry', form: 'topic', text: 'Three in one.', from: all.slice(1) }] })
  await memory.end(all[1]!, { taskKey: 'me', reason: 'It was water.' })
  const few = await dreams.dream({ taskKey: 'me', direction: 'other', where: (e) => e.id === all[2] })
  await dreams.accept(few)
  assert.deepEqual([few.read, (await memory.expand(again!)).items, (await dreams.dream({ taskKey: 'me', direction: 'other' })).read], [[all[2]], [], [all[3]]])
})

test('what changed between the dream and the word to accept it is not written, and is read again', async (t) => {
  const memory = memoryOf(t), { ask } = model(() => [{ kind: 'topic', text: 'Tea keeps Mei awake.', evidence: cite(1, 2) }, { kind: 'topic', text: 'The ferry suits Otto.', evidence: cite(3, 4) }]), dreams = dreaming(memory, { ask })
  const [flight, tea, ferry, seat] = await fill(memory), dream = await dreams.dream({ taskKey: 'me' })
  await memory.amend(tea!, { taskKey: 'me', by: 'Lin' })
  const { entries, left } = await dreams.accept(dream)
  assert.deepEqual([(await memory.expand(entries[0]!)).items[0]?.from, left.map((f) => f.from)], [[ferry, seat], [[flight, tea]]])
  assert.deepEqual((await dreams.dream({ taskKey: 'me' })).read, [flight, tea])
})

test('taken back, a dream is as if it had never been: what it had bettered holds again, and what was built on it goes', async (t) => {
  const memory = memoryOf(t), { ask } = model((rows) => {
    const dream = rows.find((r) => r.dream), last = rows.findLast((r) => !r.dream)!
    return dream ? [{ kind: 'topic', text: `${dream.text} And ${last.text}`, evidence: cite(dream.source, last.source), revises: dream.source }, { kind: 'link', text: 'Water.', evidence: cite(1, last.source) }] : [{ kind: 'topic', text: 'Tea keeps Mei awake.', evidence: cite(1, 2) }]
  })
  const dreams = dreaming(memory, { ask }), all = await fill(memory, said.slice(0, 2)), before = async () => JSON.stringify([(await memory.entries({ taskKey: 'me' })).map(({ revision: _, ...i }) => [i.content, i.validity?.end]), (await memory.ties(all, ['reminds-of']))])
  const { entries: [first] } = await dreams.accept(await dreams.dream({ taskKey: 'me' })), [water] = await fill(memory, ['Mei drank water at ten in the evening.'])
  await memory.link(all[0]!, all[1]!, { kind: 'reminds-of' })
  const then = await before(), { id, entries: [better] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  assert.deepEqual([(await memory.expand(first!)).items[0]?.validity?.supersededBy, ids(await find(memory, 'Tea keeps awake')).includes(first!), (await memory.ties([water!], ['reminds-of'])).length], [better, false, 2])
  assert.equal(await dreams.undo(id, { taskKey: 'me' }), true)
  assert.equal(await before(), then)
  assert.deepEqual([(await dreams.dream({ taskKey: 'me' })).read, await dreams.undo(id, { taskKey: 'me' })], [[water], false])
  assert.equal((await memory.ties(all, ['reminds-of'])).length, 1, 'what somebody stated stays theirs')
})

test('what a dream betters says why where the originals do, and nobody is given a reason they did not say', async (t) => {
  for (const [reason, isGuess, told] of [['Almonds gave her a rash.', false, 'Almonds gave her a rash.'], ['She likes the farmer.', true, undefined], [undefined, false, undefined]] as const) {
    const memory = memoryOf(t), shown: Row[][] = [], { ask } = model((rows) => {
      shown.push(rows)
      const dream = rows.find((r) => r.dream), last = rows.findLast((r) => !r.dream)!
      return dream ? [{ kind: 'topic', text: 'Mei takes oat milk now.', reason, evidence: cite(dream.source, last.source), revises: dream.source }] : [{ kind: 'topic', text: 'Mei takes milk in her tea.', evidence: cite(1, 2) }]
    }, { check: (row) => (row.statements[0] === 'Mei takes milk in her tea.' ? { support: [[]] } : isGuess ? { support: [[1], []] } : {}) })
    const dreams = dreaming(memory, { ask })
    await fill(memory, ['Mei drinks tea.', 'Mei takes milk.'])
    const { entries: [first] } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
    await fill(memory, ['Mei takes oat milk, almonds gave her a rash.'])
    const { entries: [better] } = await dreams.accept(await dreams.dream({ taskKey: 'me' })), [item] = (await memory.expand(better!)).items
    assert.deepEqual([item?.earlier?.map((e) => [e.id, e.reason]), (await dreams.hunches('me')).corrected], [[[first, told]], []], 'and what was bettered was not wrong')
  }
  // what somebody said of a change is told to the model with the words, and else a line is what it was
  const memory = memoryOf(t), users: string[] = [], dreams = dreaming(memory, { ask: async ({ user }) => { users.push(user); return '{"changes": [], "reviews": []}' } }), old = await memory.remember({ ...home, content: 'Mei takes almond milk.' })
  await memory.remember({ ...home, content: 'Mei takes oat milk.', supersedes: [old.id], reason: 'Almonds gave her a rash.' }), await fill(memory, ['Mei drinks tea.'])
  await dreams.dream({ taskKey: 'me' })
  assert.deepEqual(rowsIn(users[0]!).map((r) => [Object.keys(r).filter((k) => k !== 'source' && k !== 'date'), (r as { reason?: string }).reason]), [[['reason', 'text'], 'Almonds gave her a rash.'], [['text'], undefined]])
  // and who looks through a dream may say why a guess was wrong
  const guess = await memory.remember({ ...home, content: 'Tea at night.' }), seen = await dreams.dream({ taskKey: 'me' }), { entries: [hunch] } = await dreams.accept({ ...seen, found: [{ what: 'entry', form: 'topic', text: 'Tea keeps her up.', from: [guess.id, seen.read.find((id) => id !== guess.id)!], hunch: true }] })
  await fill(memory, ['Mei sleeps well.'])
  const next = await dreams.dream({ taskKey: 'me' }), sleeps = next.read.at(-1)!
  await dreams.accept({ ...next, seen: { ...next.seen, [hunch!]: (await memory.entries({ taskKey: 'me', ids: [hunch!] }))[0]!.revision }, found: [{ what: 'verdict', of: hunch!, outcome: 'corrected', from: [sleeps], reason: 'It was herbal.' }] })
  assert.equal((await dreams.hunches('me')).corrected[0]?.validity?.endedReason, 'It was herbal.')
})

test('two that somebody has tied so already are left as they are', async (t) => {
  const memory = memoryOf(t), { ask } = model(() => [{ kind: 'link', text: 'Travel.', evidence: cite(1, 3) }]), dreams = dreaming(memory, { ask }), all = await fill(memory)
  await memory.link(all[0]!, all[2]!, { kind: 'reminds-of', note: 'mine' })
  const { left, id } = await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  assert.equal(left.length, 1)
  await dreams.undo(id, { taskKey: 'me' })
  assert.deepEqual((await memory.ties([all[0]!], ['reminds-of'])).map((l) => l.note), ['mine'])
})

test('each direction reads the memory for itself, with what it wants and what it may read', async (t) => {
  const memory = memoryOf(t, { apart: { log: true } }), { ask, calls } = model(() => [{ kind: 'topic', text: 'Mei, in short.', evidence: cite(1, 2) }]), dreams = dreaming(memory, { ask }), all = await fill(memory)
  await fill(memory, ['12:01 opened', '12:02 closed'], { kind: 'log' })
  await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  const person = await dreams.dream({ taskKey: 'me', direction: 'person', wants: 'Only about Mei as a person.', where: (e) => e.content.includes('Mei') })
  assert.deepEqual([person.read, calls.findLast((c) => c.what === 'dream')!.system.endsWith('Only about Mei as a person.')], [all.slice(0, 2), true])
  assert.equal((await dreams.dream({ taskKey: 'me', direction: 'log', where: (e) => e.kind === 'log' })).read.length, 2)
  assert.equal((await dreams.dream({ taskKey: 'me', direction: 'own words', wording: 'Say it in verse.' })).read.length, 4)
  assert.equal(calls.findLast((c) => c.what === 'dream')!.system, 'Say it in verse.')
})

test('what one direction takes back or makes anew, another does not read again', async (t) => {
  const memory = memoryOf(t), dreams = dreaming(memory, { ask: model((rows) => (rows.length > 3 ? [{ kind: 'topic', text: 'In short.', evidence: cite(1, 2) }] : [])).ask, check: false }), all = await fill(memory)
  const [, tea] = all, dream = async (direction: string) => dreams.accept(await dreams.dream({ taskKey: 'me', direction })), unread = async (direction: string) => (await dreams.dream({ taskKey: 'me', direction })).read
  const { id } = await dream('one')
  await dreams.accept({ ...await dreams.dream({ taskKey: 'me', direction: 'other' }), found: [] })
  await dreams.undo(id, { taskKey: 'me' })
  assert.deepEqual([await unread('one'), await unread('other')], [all, []])
  const { entries: [made] } = await dream('one')
  await dreams.judge(made!, { taskKey: 'me', outcome: 'wrong' })
  assert.deepEqual([await unread('one'), await unread('other')], [all.slice(0, 2), []])
  await dream('one'), await memory.forget('me', [tea!]), await dream('one')
  assert.deepEqual([await unread('one'), await unread('other')], [[], []])
})

test('to save room, what a dream wrote can take the place of what it was made from, once nothing of that is missing in it', async (t: TestContext) => {
  const propose = () => [{ kind: 'merge', text: 'Mei had tea at ten, and no sleep before the flight.', evidence: cite(1, 2) }, { kind: 'topic', text: 'Otto wants a cheap seat.', evidence: cite(3, 4) }, { kind: 'link', text: 'No links here.', evidence: cite(1, 4) }]
  const memory = memoryOf(t), { ask, calls } = model(propose, { check: (row) => (row.statements[0]!.startsWith('Otto') ? { kept: [1] } : {}) }), dreams = dreaming(memory, { ask }), all = await fill(memory)
  await assert.rejects(dreams.dream({ taskKey: 'me', fold: true, check: false }), /has to be checked/)
  const { entries } = await dreams.accept(await dreams.dream({ taskKey: 'me', fold: true })), items = await memory.entries({ taskKey: 'me' })
  assert.deepEqual(ids(items).sort(), [all[2], all[3], entries[0]])
  assert.deepEqual([items.find((i) => i.id === entries[0])?.metadata?.['dream.folded'], calls[0]!.system.includes('Every entry replaces its sources')], [JSON.stringify(all.slice(0, 2)), true])
  assert.deepEqual((await lookup(memory, 'Mei tea flight')).map((i) => i.id), entries, 'the words are gone, so lookup tells what it wrote')
  await memory.remember({ ...home, content: 'Mei had tea again.' })
  assert.ok((await dreams.dream({ taskKey: 'me' })).read.includes(entries[0]!), 'it is an original from then on')
})

test('what each dream wrote is its own, though another came to the same words', async (t) => {
  for (const [contents, text] of [[said, 'Tea keeps Mei awake.'], [['小梅坐飞机前睡不着。', '小梅晚上喝了茶。', '坐船便宜。', '小鹿想坐窗边。'], '喝茶让小梅睡不着。']] as const) {
    const memory = memoryOf(t), dreams = dreaming(memory, { ask: model(() => [{ kind: 'topic', text, evidence: cite(1, 2) }]).ask }), all = await fill(memory, [...contents]), accept = async (more: object) => dreams.accept(await dreams.dream({ taskKey: 'me', ...more }))
    const one = await accept({ direction: 'one' }), other = await accept({ direction: 'other' }), dreamt = async () => ids(await memory.entries({ taskKey: 'me', kind: 'dream' }))
    assert.deepEqual([one.entries[0] === other.entries[0], await dreams.undo(one.id, { taskKey: 'me' }), await dreamt()], [false, true, other.entries])
    // and one that is to take the place of the words themselves is there once these are gone, though all that was made of them goes with them
    const folded = await accept({ direction: 'third', fold: true })
    assert.deepEqual((await memory.entries({ taskKey: 'me' })).map((i) => [i.id, i.content, i.derived]).sort(), [[all[2], contents[2], undefined], [all[3], contents[3], undefined], [folded.entries[0], text, undefined]].sort())
  }
})

test('what must not be forgotten is not folded away, whatever led to it', async (t) => {
  const memory = memoryOf(t), { ask } = model((rows) => { const dream = rows.find((r) => r.dream); return dream ? [{ kind: 'topic', text: 'Tea and milk, in short.', evidence: cite(dream.source, rows.find((r) => r.text.includes('milk'))!.source) }] : [{ kind: 'topic', text: 'Tea keeps Mei awake.', evidence: cite(1, 2) }] }), dreams = dreaming(memory, { ask })
  const [rule] = await fill(memory, said.slice(0, 1), { grade: 'authoritative' }), [tea] = await fill(memory, said.slice(1, 2))
  await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  const [milk] = await fill(memory, ['Mei drank milk at ten in the evening.']), before = ids(await memory.entries({ taskKey: 'me' })), dream = await dreams.dream({ taskKey: 'me', fold: true })
  assert.deepEqual([dream.found, dream.read], [[], [milk]], 'an earlier dream led to it')
  // nor where it was marked so, or put into the dream, after that was dreamt
  const found = [{ what: 'entry' as const, form: 'topic' as const, text: 'Tea and milk.', from: [tea!, milk!] }, { what: 'entry' as const, form: 'topic' as const, text: 'No sleep, but milk.', from: [rule!, milk!] }]
  const { entries, left } = await dreams.accept({ ...dream, found: found.slice(1) })
  assert.deepEqual([entries, left, ids(await memory.entries({ taskKey: 'me' }))], [[], found.slice(1), before])
  const next = await dreams.dream({ taskKey: 'me', direction: 'other', fold: true })
  assert.equal((await dreams.accept({ ...next, found: found.slice(0, 1) })).left.length, 0, 'what is not made of it can be')
})

test('a dream that was taken back keeps its number, and what somebody said since of a tie that it saw is theirs', async (t) => {
  const memory = memoryOf(t), dreams = dreaming(memory, { ask: model((rows) => (rows.length < 5 ? [{ kind: 'link', text: 'Travel.', evidence: cite(1, 3) }] : [{ kind: 'topic', text: 'All of it.', evidence: cite(1, 2) }])).ask }), all = await fill(memory), accept = async () => dreams.accept(await dreams.dream({ taskKey: 'me' }))
  const first = await accept()
  assert.deepEqual((await memory.ties([all[0]!], ['reminds-of'])).map((l) => [l.note, l.derived]), [['Travel.', true], ['Travel.', true]])
  await memory.link(all[0]!, all[2]!, { kind: 'reminds-of', symmetric: true, note: 'mine' })
  assert.equal(await dreams.undo(first.id, { taskKey: 'me' }), true)
  assert.deepEqual((await memory.ties([all[0]!], ['reminds-of'])).map((l) => [l.note, l.derived]), [['mine', undefined], ['mine', undefined]])

  await fill(memory, ['Rain.'])
  const second = await accept()
  assert.deepEqual([second.id > first.id, await dreams.undo(first.id, { taskKey: 'me' }), ids(await memory.entries({ taskKey: 'me', kind: 'dream' }))], [true, false, second.entries], 'told once more, it takes back no other')
})

test('nothing of what is forgotten stays in what a dream made of it, nor in the file', async (t) => {
  const path = join(folder(t), 'memory.db'), memory = memoryOf(t, {}, path), { ask } = model(() => [{ kind: 'topic', text: 'Zanzibar keeps Mei awake; 桑给巴尔.', evidence: cite(1, 2) }, { kind: 'link', text: 'Both name Zanzibar.', evidence: cite(1, 3) }]), dreams = dreaming(memory, { ask })
  const [trip] = await fill(memory, ['Mei flies to Zanzibar. 小梅飞桑给巴尔。', ...said])
  await dreams.accept(await dreams.dream({ taskKey: 'me' }))
  assert.equal(await memory.forget('me', [trip!]), 2)
  await memory.scrub()
  memory.close()
  const left = readdirSync(join(path, '..')).map((f) => readFileSync(join(path, '..', f)))
  for (const word of ['anzibar', '桑给', '给巴']) assert.ok(left.every((bytes) => !bytes.includes(word)), word)
})

test('a model that gives no answer that can be used writes nothing and loses nothing', async (t) => {
  const memory = memoryOf(t)
  await fill(memory)
  const dreams = dreaming(memory, { ask: async () => 'I would rather not.' })
  await assert.rejects(dreams.dream({ taskKey: 'me' }), /did not answer with a JSON object/)
  assert.equal((await dreaming(memory, { ask: model(() => []).ask }).dream({ taskKey: 'me' })).read.length, 4)
})
