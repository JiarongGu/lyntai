// Who does each kind of work, and what each of them is given to read.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Prompt } from '../../src/core/models.ts'
import { memoryCurated } from '../../src/index.ts'
import { dreamJournal, dreamRecipes, type DreamAsk, type DreamJobs, type DreamMessage } from '../../src/dreaming/index.ts'
import { bytes, classic, fixture, hunch, place, Provider, range, topic } from './provider.ts'

/** Named functions that note who was asked for what. */
function team(provider: Provider, names: string[]) {
  const asked: string[] = [], jobOf = (p: Prompt) => /"(changes|checks|reviews)"/.exec(p.schema!)![1]!
  const by = (name: string): DreamAsk => (prompt, cancel) => { asked.push(`${name}:${jobOf(prompt)}`); return provider.ask(prompt, cancel) }
  return { asked, ask: by('ask'), clients: Object.fromEntries(names.map((name) => [name, by(name)])) }
}

/** A journal with one guess, and something new beside it. */
async function guessed() {
  const provider = new Provider(), by = team(provider, ['a', 'b', 'c', 'd']), fixed = await fixture(undefined, { ask: by.ask, clients: by.clients })
  provider.propose(topic('queue hunch'))
  provider.check(hunch)
  assert.ok(await fixed.journal.apply(await fixed.journal.dream(fixed.book, classic)))
  await fixed.add('queue confirmed')
  by.asked.length = 0
  provider.propose(topic('a claim'))
  return { ...fixed, provider, asked: by.asked }
}

const teams: [string, { client?: string; jobs?: DreamJobs }, string[]][] = [
  ['one function does it all', {}, ['ask:changes', 'ask:checks', 'ask:reviews']],
  ['a client does it all', { client: 'a' }, ['a:changes', 'a:checks', 'a:reviews']],
  ['what is left out stays with the client', { client: 'a', jobs: { check: 'b' } }, ['a:changes', 'b:checks', 'a:reviews']],
  ['what is left out stays with ask', { jobs: { connect: 'c' } }, ['c:changes', 'ask:checks', 'ask:reviews']],
  ['each its own', { client: 'd', jobs: { connect: 'a', check: 'b', review: 'c' } }, ['a:changes', 'b:checks', 'c:reviews']],
  ['nobody reviews', { jobs: { check: 'b', review: false } }, ['ask:changes', 'b:checks']],
]
for (const [name, options, expected] of teams) test('jobs: ' + name, async () => {
  const { journal, book, asked } = await guessed(), { after } = await journal.dream(book, { ...classic, ...options })
  assert.deepEqual(asked, expected)
  assert.deepEqual(after.calls.map((c) => c.client), expected.map((e) => e.split(':')[0]))
  assert.deepEqual(after.calls.map((c) => c.checking), expected.map((e) => !e.endsWith('changes')))
  assert.deepEqual(after.changes.map((c) => c.text), ['a claim'])
  assert.deepEqual(after.deferred, [])
})

test('a guess that nobody reviews stays open, and a later dream can still revise it', async () => {
  const { journal, book, provider, read } = await guessed(), options = { ...classic, jobs: { review: false } } as const
  assert.ok(await journal.apply(await journal.dream(book, options)))
  assert.deepEqual((await read()).score(), { confirmed: 0, corrected: 0, open: 1 })
  provider.propose()
  await journal.dream(book, options)
  const rows = JSON.parse(provider.calls.at(-1)!.user) as { source: number; text: string }[], at = (text: string) => rows.find((r) => r.text === text)!.source
  provider.propose({ ...topic('queue settled', at('[intuition] queue hunch'), at('queue confirmed')), revises: at('[intuition] queue hunch') })
  assert.ok(await journal.apply(await journal.dream(book, options)))
  assert.deepEqual((await read()).score(), { confirmed: 0, corrected: 1, open: 0 })
  assert.equal(provider.reviews.length, 0)
})

test('a check by a client that is missing leaves the window unread', async () => {
  const { journal, book, asked } = await guessed(), { after } = await journal.dream(book, { ...classic, jobs: { check: 'nobody', review: false } })
  assert.deepEqual(asked, ['ask:changes'])
  assert.deepEqual(after.calls.map((c) => [c.client, c.status, c.rejected]), [['ask', 'readable', 1], ['nobody', 'failed', 0]])
  assert.equal(after.calls[1]!.issue, 'Unknown dream client.')
  assert.deepEqual([after.changes.length, after.deferred.length], [0, 3])
})

test('refuse jobs that are unknown or left to nobody, and a fold that would not read everything', async () => {
  const { journal, book, provider } = await fixture()
  for (const jobs of [{ dream: 'a' }, { connect: false }, { check: false }, { shorten: false }, { review: true }, { check: 1 }]) await assert.rejects(journal.dream(book, { jobs: jobs as never }), /jobs/)
  for (const options of [{ jobs: { shorten: 'a' } }, { recipe: dreamRecipes.lean }]) await assert.rejects(journal.dream(book, { ...options, deleteOriginals: true }), /fold/)
  assert.equal(provider.calls.length, 0)
})

// ——— shorten ———

const tale = (n: number) => `Tale ${n} of the lantern. ` + Array(20).fill('It was a long evening by the river.').join(' ')
const rowsOf = (p: Prompt) => (JSON.parse(p.user) as { rows: { source: number; text: string; kind?: string }[] }).rows

/** A journal over messages, with a function that shortens them. `lines` answers for one prompt. */
async function told(texts: string[], lines: (texts: string[]) => unknown, more: object = {}) {
  const provider = new Provider(), shortening: Prompt[] = [], notes = memoryCurated()
  const messages = texts.map((payload, seq): DreamMessage => ({ id: String(seq), seq, kind: 'user', payload, createdAt: new Date(Date.UTC(2026, 0, 1, 9, seq)) }))
  const brief: DreamAsk = async (prompt) => {
    shortening.push(prompt)
    const said = lines((JSON.parse(prompt.user) as { text: string }[]).map((r) => r.text))
    return typeof said === 'string' ? said : JSON.stringify({ lines: said })
  }
  const settings = { notes, ask: provider.ask, clients: { brief }, conversations: () => messages, ...more }, journal = dreamJournal(settings), book = await journal.create({ ...place, threadId: 'talk' })
  return { provider, shortening, messages, journal, book, settings }
}
const firstWords = (texts: string[]) => texts.map((text, i) => ({ id: i + 1, passages: [text.slice(0, 22)] }))
const shortening = { jobs: { shorten: 'brief' } } as const

test('a long original is shortened for the one who connects, and checked and cited whole', async () => {
  const { provider, shortening: asked, journal, book } = await told([tale(1), 'A short one', tale(2)], firstWords)
  provider.propose(topic('Two tales', 1, 3))
  const { after } = await journal.dream(book, shortening)
  assert.deepEqual(asked.map((p) => (JSON.parse(p.user) as { id: number }[]).map((r) => r.id)), [[1, 2]])
  assert.deepEqual(rowsOf(provider.calls[0]!).map((r) => r.text), ['Tale 1 of the lantern.', 'A short one', 'Tale 2 of the lantern.'])
  assert.ok(provider.checks[0]!.user.includes(tale(1)) && provider.checks[0]!.user.includes(tale(2)))
  assert.deepEqual(after.changes[0]!.evidence.map((e) => e.quote), [tale(1), tale(2)])
  assert.deepEqual(after.calls.map((c) => [c.client, c.checking]), [['brief', false], ['ask', false], ['ask', true]])
  assert.deepEqual([after.changes[0]!.callIndex, after.skippedSources], [1, 0])
})

test('a line is asked for once, and again after an edit or by a journal that was given none', async () => {
  const kept = new Map<string, string>(), policy = { headline: ({ key }: { key: string }) => kept.get(key), keepHeadline: ({ key }: { key: string }, line: string) => { kept.set(key, line) } }
  const { provider, shortening: asked, messages, journal, book, settings } = await told([tale(1), tale(2)], firstWords)
  for (let i = 0; i < 4; i++) provider.propose()
  await journal.dream(book, shortening)
  await journal.dream(book, shortening)
  assert.equal(asked.length, 1)
  messages[1] = { ...messages[1]!, payload: tale(3) }
  await journal.dream(book, shortening)
  assert.deepEqual((JSON.parse(asked[1]!.user) as { text: string }[]).map((r) => r.text), [tale(3)])
  await dreamJournal({ ...settings, policy }).dream(book, shortening)
  assert.deepEqual([asked.length, [...kept]], [3, [['event/0', 'Tale 1 of the lantern.'], ['event/1', 'Tale 3 of the lantern.']]])
  provider.propose()
  // another process has what the host kept, with or without somebody to shorten
  await dreamJournal({ ...settings, policy }).dream(book, {})
  assert.equal(asked.length, 3)
  assert.deepEqual(rowsOf(provider.calls.at(-1)!).map((r) => r.text), ['Tale 1 of the lantern.', 'Tale 3 of the lantern.'])
})

test('only passages that are in the original are shown, with whoever says them there', async () => {
  const talk = ['阿禾：海报我印了四十张，\n钱是我垫的。', 'Mira: The tent has a tear. I can sew it on Friday.', '老周：' + '今天天气不错。'.repeat(80)].join('\n')
  const cases: [string, string[], string][] = [
    ['as it stands', ['Mira: The tent has a tear.', '海报我印了四十张'], 'Mira: The tent has a tear. … 海报我印了四十张'],
    ['with the speaker of the line put before', ['Mira: I can sew it on Friday.'], 'Mira: I can sew it on Friday.'],
    ['over a line break', ['海报我印了四十张，\n钱是我垫的。'], '海报我印了四十张， 钱是我垫的。'],
    ['another speaker', ['阿禾：I can sew it on Friday.', 'Mira: The tent has a tear.'], 'Mira: The tent has a tear.'],
    ['retold', ['Mira: She will sew the tent.', 'Mira: The tent has a tear.', ' '], 'Mira: The tent has a tear.'],
    ['nothing that is there', ['Mira sewed it.', '老周：帐篷破了'], talk],
  ]
  for (const [name, passages, expected] of cases) {
    const { provider, journal, book } = await told([talk, 'A short one'], () => [{ id: 1, passages }])
    provider.propose()
    await journal.dream(book, shortening)
    assert.equal(rowsOf(provider.calls[0]!)[0]!.text, expected, name)
  }
})

test('without a usable line an original is read whole', async () => {
  const answers: [string, unknown][] = [['broken', '{'], ['none', []], ['blank', [{ id: 1, passages: [' '] }]], ['no shorter', [{ id: 1, passages: [tale(1)] }]], ['another number', [{ id: 7, passages: ['Tale'] }]], ['another form', [{ id: 1, text: 'Tale' }]]]
  for (const [name, answer] of answers) {
    const { provider, shortening: asked, journal, book } = await told([tale(1), 'A short one'], () => answer)
    provider.propose()
    const { after } = await journal.dream(book, shortening)
    assert.deepEqual([rowsOf(provider.calls[0]!)[0]!.text, asked.length, after.skippedSources], [tale(1), 1, 0], name)
  }
  const { provider, journal, book } = await told([tale(1), 'A short one'], firstWords)
  provider.propose()
  const { after } = await journal.dream(book, { jobs: { shorten: 'nobody' } })
  assert.deepEqual([after.calls.map((c) => c.status), rowsOf(provider.calls[0]!)[0]!.text], [['failed', 'readable'], tale(1)])
})

test('a second attempt fills the lines that are missing and keeps the first ones', async () => {
  let attempt = 0
  const { provider, shortening: asked, journal, book } = await told([tale(1), tale(2)], () => (++attempt === 1 ? [{ id: 1, passages: ['Tale 1'] }] : [{ id: 1, passages: ['lantern'] }, { id: 2, passages: ['Tale 2'] }]))
  provider.propose()
  await journal.dream(book, { ...shortening, retryInvalid: true })
  assert.match(asked[1]!.system, /Expected passages for each id from 1 to 2, copied word for word.*"lines" array/s)
  assert.deepEqual(rowsOf(provider.calls[0]!).map((r) => r.text), ['Tale 1', 'Tale 2'])
})

test('shortening spends the same calls and bytes, and what stays too long waits', async () => {
  const texts = range(1, 6).map(tale), one = await told(texts, firstWords)
  const { after } = await one.journal.dream(one.book, { ...shortening, maxCalls: 1 })
  assert.deepEqual([after.calls.length, one.shortening.length, one.provider.calls.length, after.skippedSources], [1, 1, 0, 6])
  // six lines fit where two or three texts do, so without the lines the others are left for another dream
  for (const lines of [firstWords, () => []]) {
    const { provider, shortening: asked, journal, book } = await told(texts, lines)
    for (let i = 0; i < 8; i++) provider.propose()
    const plan = await journal.dream(book, { ...shortening, maxPromptBytes: 6_400 }), shown = provider.calls.flatMap(rowsOf).length
    for (const prompt of [...provider.calls, ...asked]) assert.ok(bytes(prompt) <= 6_400)
    assert.equal(plan.after.skippedSources, 6 - shown)
    assert.equal(shown === 6, lines === firstWords)
  }
})

// ——— the lean recipe ———

test('lean shows the nearest original itself and tells the others through the dreams over them', async () => {
  const { journal, book, provider, add, read } = await fixture(['quartz archive north', 'quartz archive south', 'quartz archive', 'plum orchard'])
  provider.propose(topic('Quartz archives', 1, 2, 3))
  assert.ok(await journal.apply(await journal.dream(book, {})))
  await add('quartz archive south wing')
  provider.propose({ ...topic('Archives with a wing', 2, 3), revises: 3 })
  const plan = await journal.dream(book, { recipe: dreamRecipes.lean }), shown = rowsOf(provider.calls.at(-1)!)
  assert.deepEqual(shown.map((r) => [r.kind, r.text]), [['note', 'quartz archive south'], ['note', 'quartz archive south wing'], ['dream', 'Quartz archives']])
  // it was built on originals that weren't shown, and is checked by them all the same
  assert.deepEqual((JSON.parse(provider.checks.at(-1)!.user) as { sources: string[] }[])[0]!.sources, ['quartz archive south wing', 'quartz archive north', 'quartz archive south', 'quartz archive'])
  assert.ok(await journal.apply(plan))
  assert.deepEqual((await read()).entries.filter((e) => e.change).map((e) => [e.text, e.sources.length]), [['Archives with a wing', 4]])
})

test('lean shows a dream in one window of a night alone, and an original no dream tells of itself', async () => {
  const { journal, book, provider, add } = await fixture(['quartz a', 'quartz b', 'quartz c'])
  provider.propose(topic('Quartz pair', 1, 2))
  assert.ok(await journal.apply(await journal.dream(book, {})))
  await add('quartz d')
  await add('quartz e')
  for (let i = 0; i < 4; i++) provider.propose()
  await journal.dream(book, { recipe: dreamRecipes.lean, windowSize: 4 })
  const windows = provider.calls.slice(1).map((c) => rowsOf(c).map((r) => r.text))
  assert.equal(windows.flat().filter((text) => text === 'Quartz pair').length, 1)
  for (const text of ['quartz d', 'quartz e']) assert.equal(windows.flat().filter((t) => t === text).length, 1)
})

test('characterRuns finds the neighbour and the dream of a Chinese clause', async () => {
  const texts = ['三号桌的桌腿松了', '菜场的海报贴了十二张', '小周想来帮忙收钱', '雨棚还没人去借', '点心改成芝麻饼了']
  for (const characterRuns of [false, true]) {
    const { journal, book, provider, add } = await fixture(texts)
    provider.propose(topic('海报贴在菜场，还没改', 2, 4))
    assert.ok(await journal.apply(await journal.dream(book, {})))
    await add('海报今天改好了十张')
    provider.propose()
    await journal.dream(book, { recipe: { ...dreamRecipes.incremental, characterRuns } })
    const shown = provider.calls.length === 1 ? [] : rowsOf(provider.calls.at(-1)!).map((r) => r.text)
    assert.equal(shown.includes('菜场的海报贴了十二张'), characterRuns)
    assert.equal(shown.includes('海报贴在菜场，还没改'), characterRuns)
  }
})
