import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openMemory, type Ask, type Embedder, type Memory, type MemoryOptions, type RankedEntry, type Ranking, type RankingOptions } from '../src/index.ts'

// stands in for a model that knows these words mean the same
const meanings = [/car|automobile|vehicle/i, /cat|kitten/i, /rent|lease/i, /garden|yard/i]
const embedder: Embedder = {
  model: 'stand-in',
  embed: async (texts) => texts.map((text) => [...meanings.map((m) => Number(m.test(text))), 0.1]),
}
const ask: Ask = async ({ user }) => {
  const fact = user.slice(user.lastIndexOf('Fact:\n'))
  return `Here you are: {"subjects": [${/wife|Mei/.test(fact) ? '"Mei"' : ''}]}`
}

function memoryOf(t: TestContext, options: MemoryOptions) {
  let at = Date.UTC(2026, 0, 1)
  const memory = openMemory(':memory:', { now: () => new Date((at += 60_000)), ...options })
  t.after(() => memory.close())
  return memory
}
const home = { taskKey: 'me', scope: 'home' }

test('with an embedder an entry is found by what it means, and tied to what resembles it', async (t) => {
  const memory = memoryOf(t, { embedder })
  const car = await memory.remember({ ...home, content: 'The automobile is at the garage.' })
  await memory.remember({ ...home, content: 'We pay the lease in May.' })
  assert.equal(car.embedded, true)
  const found = await memory.recall({ taskKey: 'me', query: 'my car', lens: 'lookup' })
  assert.equal(found.items[0]?.id, car.id)
  assert.equal(found.items[0]?.score, 0, 'none of the words are there')

  const vehicle = await memory.remember({ taskKey: 'me', scope: 'home', content: 'A vehicle needs insurance.' })
  const tied = await memory.expand(vehicle.id, { kinds: ['resembles'] })
  assert.deepEqual(tied.items.map((i) => i.id), [vehicle.id, car.id])
})

/** Knows how near to the question each entry is: the first of these the nearest, and what is not among them far from it. */
const nearBy = (order: string[], question: string): Embedder => ({
  model: 'by order',
  embed: async (texts, role) => texts.map((text) => { const place = order.findIndex((start) => text.startsWith(start)), at = role === 'query' && text === question ? 0 : place < 0 ? 1.5 : 0.02 * (1 + place); return [Math.cos(at), Math.sin(at)] }),
})

test('what the words put first stays in front though its meaning is far, and the application says what counts for how much', async (t) => {
  for (const [question, exact, middling] of [
    ['blue lantern harbour festival', 'The blue lantern of the harbour festival.', (i: number) => `Note ${String(i).padStart(2, '0')}: the harbour, ${'and so on, '.repeat(i)}that year.`],
    ['码头灯节的蓝灯笼', '码头灯节的蓝灯笼。', (i: number) => `第${String(i).padStart(2, '0')}条：那年码头灯节的灯笼，${'说了又说，'.repeat(i)}就这样。`],
  ] as const) {
    // each is longer than the one before, and so the words count for less in it
    const notes = Array.from({ length: 15 }, (_, i) => middling(i)), others = Array.from({ length: 40 }, (_, i) => `${i}. Otto fixes boilers. 奥托修锅炉。`)
    // by meaning the first ten hold no word of the question, then come those that hold one, as the words have them, and what holds them all is the last
    const strange = Array.from({ length: 10 }, (_, i) => `${String.fromCharCode(97 + i)}${i} zzz`), embedder = nearBy([...strange, ...notes, exact], question)
    const ask = async (ranking?: MemoryOptions['ranking'], more = {}) => {
      const memory = memoryOf(t, { embedder, ranking })
      for (const content of [exact, ...strange, ...notes, ...others]) await memory.remember({ ...home, content })
      return (await memory.recall({ taskKey: 'me', query: question, lens: 'lookup', limit: 60, detail: 'full', ...more })).items.map((i) => i.content!)
    }
    const place = async (content: string, ranking?: MemoryOptions['ranking']) => (await ask(ranking)).indexOf(content) + 1
    const own = await place(exact)
    assert.ok(own <= 5, `${question}: ${own}`)
    assert.ok(await place(exact, { k: 60 }) > 10, 'which is no matter of course: the ten that are in the middle by both came before it')
    assert.ok(await place(exact, { words: 2 }) < own)
    assert.equal(await place(strange[0]!, { meaning: 2 }), 1)
    assert.equal(await place(strange[0]!, { words: 0 }), 1)
    assert.equal(await place(exact, { meaning: 0 }), 1)
    // how many are looked at by meaning, whatever is asked for
    const strangers = async (ranking?: MemoryOptions['ranking'], more = {}) => (await ask(ranking, more)).filter((content) => strange.includes(content)).length
    assert.deepEqual([await strangers({ nearest: 4 }), await strangers(), await strangers({ nearest: 4 }, { where: (e: { content: string }) => e.content !== strange[1] })], [4, 10, 4])
    // and where one alone is asked for, and the application wants none of those that are nearer
    assert.deepEqual(await ask({}, { limit: 1, where: (e: { content: string }) => e.content === strange[9] }), [strange[9]])
  }
  for (const ranking of [{ words: -1 }, { k: NaN }, { nearest: 0 }, { nearest: 2.5 }, { wanderFrom: 'there' as 'best' }, { by: 'me' as 'rule' }, { verdict: 'last' as 'vote' }, { shown: 0 }, { passageLength: 1.5 }]) assert.throws(() => openMemory(':memory:', { ranking }), /ranking\.\w+/)
})

test('how the words and the meaning are put together has names, and a recall may choose for itself', async (t) => {
  const question = 'blue lantern', exact = 'The blue lantern.', near = 'What lit the way that evening.', others = Array.from({ length: 12 }, (_, i) => `${i}. Otto fixes boilers.`)
  const options = { embedder: nearBy([near, ...others, exact], question) }, memory = memoryOf(t, options), wordly = memoryOf(t, { ...options, ranking: { words: 2, nearest: 1 } })
  for (const m of [memory, wordly]) for (const content of [exact, near, ...others]) await m.remember({ ...home, content })
  const first = async (m: Memory, ranking?: Ranking) => (await m.recall({ taskKey: 'me', query: question, lens: 'lookup', ranking })).items.map((i) => i.headline)
  assert.deepEqual([(await first(memory, 'words'))[0], (await first(memory, 'meaning'))[0]], [exact, near])
  assert.deepEqual(await first(memory, 'even'), await first(memory))
  // what a recall leaves out is as the memory was told
  assert.deepEqual([await first(wordly), await first(wordly, 'meaning'), await first(wordly, { meaning: 3 })], [[exact, near], [near, exact], [near, exact]])
  assert.deepEqual(await first(wordly, 'words'), await first(wordly))
  assert.throws(() => openMemory(':memory:', { ranking: 'best' as 'even' }), /there is no ranking 'best'/)
  await assert.rejects(first(memory, 'best' as 'even'), /there is no ranking 'best'/)
})

test('somebody else than the rule can have the last word on what comes first', async (t) => {
  const failed: string[] = [], memory = memoryOf(t, { onModelError: (_, during) => failed.push(during) }), long = `${'It rained. '.repeat(60)}The ferry leaves at six. ${'It rained. '.repeat(60)}`
  const ids: number[] = []
  for (const content of ['The ferry.', 'The ferry was late, and nobody at the harbour could say why.', '渡轮六点开。 The ferry at six.', long]) ids.push((await memory.remember({ ...home, content, by: 'Mei' })).id)
  const rule = await memory.remember({ ...home, content: 'Never miss the ferry.', grade: 'authoritative' }), other = await memory.remember({ ...home, content: 'Otto fixes boilers.' })
  const recall = async (ranking?: Ranking, more = {}) => { const { items, named } = await memory.recall({ taskKey: 'me', query: 'ferry', lens: 'lookup', ranking, ...more }); return [items.map((i) => i.id), named] as const }
  const [before] = await recall()
  const ordinary = before.filter((id) => id !== rule.id), last = ordinary.at(-1)!

  let seen: RankedEntry[] = []
  // whom it names is first, of those it was shown; what is authoritative keeps its place and is not put to it
  assert.deepEqual(await recall(({ query, found }) => { assert.equal(query, 'ferry'); seen = found; return [last, rule.id, other.id, last, 999] }), [[last, ...ordinary.slice(0, -1), rule.id], [last]])
  assert.deepEqual(seen.map((e) => [e.id, e.places, e.by]), ordinary.map((id, i) => [id, { words: i + 2, meaning: undefined }, 'Mei']), 'the first by its words is the authoritative one')
  const passage = seen.find((e) => e.id === ids[3])!.passage
  assert.ok(passage.length <= 400 && passage.includes('leaves at six'), 'of a long one it is shown what matches')
  assert.deepEqual(await recall(async () => [last], { limit: 2 }), [[last, rule.id], [last]])
  const many = memoryOf(t, {}), notes = await Promise.all(Array.from({ length: 30 }, (_, i) => many.remember({ ...home, content: `Ferry ${i}.` })))
  assert.deepEqual((await many.recall({ taskKey: 'me', query: 'ferry', limit: 1, ranking: ({ found }) => { seen = found; return [found.at(-1)!.id] } })).items.map((i) => i.id), [seen.at(-1)!.id])
  assert.deepEqual([seen.length, notes.length], [20, 30], 'however few are asked for')
  // or it alone is told, or it is one voice more
  assert.deepEqual(await recall({ by: () => [last], verdict: 'only' }), [[last, rule.id], [last]])
  assert.deepEqual(await recall({ by: () => [], verdict: 'only' }), [[rule.id], []])
  const [voted] = await recall({ by: () => [last], verdict: 'vote', words: 6 })
  assert.deepEqual(voted.slice(0, 2), [ordinary[0], last])
  assert.deepEqual(await recall({ by: ({ found }) => { seen = found; return [] }, shown: 2, passageLength: 5 }), [before, []])
  assert.deepEqual(seen.map((e) => e.passage.length <= 5), [true, true])
  // it is not asked where nothing is, and what it cannot do is left as the rule has it
  assert.deepEqual(await recall(() => assert.fail('nothing is asked'), { query: undefined }), await recall(undefined, { query: undefined }))
  assert.deepEqual(await recall(() => assert.fail('nothing is found'), { query: 'zebra', kind: 'recipe' }), [[], undefined])
  assert.deepEqual([await recall(() => { throw new Error('down') }), await recall(async () => 5 as unknown as number[]), failed], [[before, undefined], [before, undefined], ['rank', 'rank']])
  // what is deleted while it looks is not told
  assert.deepEqual(await recall(async ({ found }) => { await memory.forget('me', [last]); return found.map((e) => e.id) }), [[...ordinary.slice(0, -1), rule.id], ordinary.slice(0, -1)])
  const name = 'file:while-it-looks?mode=memory&cache=shared', [here, there] = [openMemory(name), openMemory(name)], ferry = await here.remember({ ...home, content: 'The ferry.' })
  const white = await here.remember({ ...home, content: 'The ferry is white.' })
  const still = await here.recall({ taskKey: 'me', query: 'ferry', lens: 'lookup', ranking: async () => { await there.forget('me', [white.id]); return [ferry.id] } })
  assert.deepEqual([still.items.map((i) => i.id), still.named], [[ferry.id], [ferry.id]], 'nor what another deletes beside the one it names')
  const met = await here.recall({ taskKey: 'me', query: 'ferry', ranking: async () => { await there.forget('me'); return [ferry.id] } })
  here.close()
  there.close()
  assert.deepEqual([met.items, met.named], [[], undefined], 'nobody has judged what is there')
})

test('a model can say which of them answer, and only these are remembered better for being found', async (t) => {
  const asked: { system: string; user: string }[] = [], says = { answer: '{"relevant":[2]}' }, look: Ask = async (prompt) => { asked.push(prompt); return says.answer }
  const failed: string[] = [], memory = memoryOf(t, { onModelError: (_, during) => failed.push(during) })
  const [short, asks, late] = [await memory.remember({ ...home, content: 'The boiler.' }), await memory.remember({ ...home, content: 'Otto fixed\n3. the boiler.', by: 'Mei', at: new Date(2025, 11, 24, 12) }), await memory.remember({ ...home, content: 'The boiler was cold again on a day in spring.' })]
  const ask = async (more = {}, ranking: RankingOptions = {}) => memory.recall({ taskKey: 'me', query: 'who fixed the boiler', lens: 'lookup', ranking: { by: 'model', ask: look, ...ranking }, ...more })
  const before = (await memory.recall({ taskKey: 'me', query: 'who fixed the boiler', lens: 'lookup' })).items.map((i) => i.id), found = await ask()
  assert.deepEqual([found.items.map((i) => i.id), found.named], [[before[1], before[0], before[2]], [before[1]]])
  assert.match(asked[0]!.user, /^Question:\nwho fixed the boiler\n\nNotes:\n1\. .+\n2\. .+\n3\. .+$/, 'an entry is one line, whatever is in it')
  assert.match(asked[0]!.user, /\. \(2025-12-24\) Mei: Otto fixed 3\. the boiler\.(\n|$)/)
  // that none of them answers is an answer, and one that fits nothing is none
  says.answer = 'None of them, I think: {"relevant":[]}'
  assert.deepEqual([(await ask()).named, (await ask({}, { verdict: 'only' })).items], [[], []])
  says.answer = 'The form is {"relevant":[1,4,7]}. The second it is: {"relevant":[2]}'
  assert.deepEqual((await ask()).named, [before[1]])
  for (const answer of ['I would rather not say.', '{"relevant":[9]}', '{"relevant":"the first"}']) { says.answer = answer; const { items, named } = await ask(); assert.deepEqual([items.map((i) => i.id), named], [before, undefined]) }
  assert.deepEqual(failed, ['rank', 'rank', 'rank'])

  // without a lens what is found is fresh again: here only what was named
  for (let i = 0; i < 6; i++) await memory.remember({ ...home, content: `It rained on day ${i}.` })
  const fresh = async () => Promise.all([short, asks, late].map(async ({ id }) => (await memory.expand(id, { lens: 'lookup' })).items[0]!.retrievability)), faded = await fresh()
  says.answer = '{"relevant":[1]}'
  const [named] = (await ask({ lens: undefined })).named!, now = await fresh()
  assert.deepEqual([short, asks, late].map(({ id }, i) => [id === named, now[i]! > faded[i]!]).filter(([is, was]) => is !== was), [])

  // wandering starts at what it names, and a walk asks once
  says.answer = '{"relevant":[3]}'
  assert.equal((await ask({ lens: 'wander' })).items[0]!.id, (await ask({ lens: 'wander' })).named![0])
  asked.length = 0
  for await (const _ of memory.walk({ taskKey: 'me', query: 'who fixed the boiler', lens: 'wander', ranking: { by: 'model', ask: look } })) continue
  assert.equal(asked.length, 1)
  await assert.rejects(memory.recall({ taskKey: 'me', query: 'boiler', ranking: 'model' }), /there is no model to look at what was found/)
  assert.throws(() => openMemory(':memory:', { ranking: 'model' }), /there is no model to look at what was found/)
})

test('with a model to ask, entries about the same thing are tied, and its name finds them', async (t) => {
  const memory = memoryOf(t, { ask })
  const born = await memory.remember({ ...home, content: 'My wife was born in Tainan.' })
  const tea = await memory.remember({ ...home, content: 'Mei takes no sugar.' })
  await memory.remember({ ...home, content: 'The roof leaks.' })
  assert.equal(born.annotated, true)
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'where is Mei from' })).items.map((i) => i.id).sort(), [born.id, tea.id])
  assert.deepEqual((await memory.expand(tea.id, { kinds: ['shares-subject'] })).items.map((i) => i.id), [tea.id, born.id])
})

test('a model that fails costs its part alone, and reindex makes up for the vector', async (t) => {
  let down = true
  const failed: string[] = []
  const memory = memoryOf(t, {
    embedder: { model: 'stand-in', embed: async (texts, role) => { if (down) throw new Error('down'); return embedder.embed(texts, role) } },
    ask: async () => 'I would rather not say.',
    onModelError: (_, during) => failed.push(during),
  })
  const { id, embedded, annotated } = await memory.remember({ ...home, content: 'The kitten sleeps upstairs.' })
  assert.deepEqual([embedded, annotated, failed.sort()], [false, false, ['ask', 'embed']])
  assert.equal((await memory.recall({ taskKey: 'me', query: 'kitten' })).items[0]?.id, id)
  assert.deepEqual(await memory.reindex(), { embedded: 0, failed: 1 })
  down = false
  assert.deepEqual((await memory.recall({ taskKey: 'me', query: 'cat' })).items, [])
  assert.deepEqual(await memory.reindex(), { embedded: 1, failed: 0 })
  assert.deepEqual(await memory.reindex(), { embedded: 0, failed: 0 })
  assert.equal((await memory.recall({ taskKey: 'me', query: 'cat' })).items[0]?.id, id)
})

test('an entry is kept before a model is asked, so nothing the model does can lose it', async (t) => {
  let answer = (_: number[][]) => {}
  const slow: Embedder = { model: 'slow', embed: ([text]) => (text!.startsWith('First') ? new Promise((resolve) => { answer = resolve }) : Promise.resolve([[1, 0]])) }
  const memory = memoryOf(t, { embedder: slow })
  const first = memory.remember({ ...home, content: 'First we eat.' })
  const second = await memory.remember({ ...home, content: 'Then we go.' })
  const before = (await memory.expand(second.id, { kinds: ['follows'] })).items
  assert.deepEqual(before.map((i) => i.headline), ['Then we go.', 'First we eat.'], 'in the order they were said, the first still waiting')
  answer([[1, 0]])
  assert.deepEqual(await first, { id: before[1]!.id, embedded: true, annotated: false })

  const closing = openMemory(':memory:', { embedder: slow })
  const cut = closing.remember({ ...home, content: 'First we pack.' })
  const { id } = (await closing.recall({ taskKey: 'me', lens: 'lookup' })).items[0]!
  closing.close()
  answer([[1, 0]])
  assert.deepEqual(await cut, { id, embedded: false, annotated: false })
})

test('a listener that fails itself does not fail the write', async (t) => {
  const down = async () => { throw new Error('down') }
  const memory = memoryOf(t, { embedder: { model: 'none', embed: down }, ask: down, onModelError: () => { throw new Error('no disk to log to') } })
  const { embedded } = await memory.remember({ ...home, content: 'The kitten sleeps upstairs.' })
  assert.equal(embedded, false)
  assert.equal((await memory.count('me')).entries, 1)
})

test('vectors of another model are not compared until they are made again', async (t) => {
  const changing = { ...embedder }
  const memory = memoryOf(t, { embedder: changing })
  await memory.remember({ ...home, content: 'The yard needs water.' })
  changing.model = 'another'
  const found = async () => (await memory.recall({ taskKey: 'me', query: 'garden' })).items.length
  assert.equal(await found(), 0)
  assert.deepEqual(await memory.reindex('me'), { embedded: 1, failed: 0 })
  assert.equal(await found(), 1)
})

test('an entry unlike everything around it fades slower', async (t) => {
  const memory = memoryOf(t, { embedder })
  for (let i = 0; i < 4; i++) await memory.remember({ ...home, content: `The car was washed, time ${i}.` })
  const usual = await memory.remember({ ...home, content: 'The car was waxed.' })
  const odd = await memory.remember({ ...home, content: 'A cat moved in.' })
  for (let i = 0; i < 40; i++) await memory.remember({ taskKey: 'me', scope: 'log', content: `Line ${i} of the log.` })
  const held = async (id: number) => (await memory.expand(id, { lens: 'lookup' })).items[0]!.retrievability
  assert.ok(await held(odd.id) > await held(usual.id))
})

test('what a write may replace is named, by its words and by its meaning, and nothing is changed', async (t) => {
  const memory = memoryOf(t, { embedder })
  const lease = await memory.remember({ ...home, content: 'The lease ends in June.' })
  const june = await memory.remember({ ...home, content: 'Holidays start in June.' })
  await memory.remember({ ...home, content: 'The rent was 900.', validTo: new Date('2025-01-01') })
  await memory.remember({ taskKey: 'me', scope: 'work', content: 'The office rent ends in June.' })
  const candidates = await memory.findUpdates({ ...home, content: 'The rent runs until August, not June.' })
  assert.deepEqual(candidates.map((c) => [c.item.id, c.byWords, c.byMeaning]), [[lease.id, true, true], [june.id, true, false]])
  assert.equal(candidates[0]?.item.revision, 0)
})

test('what a slow model says of an entry goes by what was there, and names nothing that was forgotten since', async (t) => {
  for (const [name, first, later, own, others] of [
    ['quartzotter', 'Quartzotter is a new neighbour.', 'She borrows my tent on Sunday.', 'tent', 'Quartzotter has a dog.'],
    ['夸兹', '夸兹是新来的邻居。', '她周日要借我的帐篷。', '帐篷', '夸兹养了一条狗。'],
  ] as const) {
    let answer = (_: string) => {}
    const asked: string[] = [], slow: Ask = ({ user }) => { asked.push(user); return new Promise((resolve) => { answer = resolve }) }
    const memory = memoryOf(t, { ask: slow }), said = JSON.stringify({ subjects: [name, own] })
    const write = async (content: string, reply = said, before = async () => {}) => { const written = memory.remember({ ...home, content }); while (asked.length === 0) await new Promise((go) => setImmediate(go)); asked.length = 0; await before(); answer(reply); return written }
    const finds = async (query: string) => (await memory.recall({ taskKey: 'me', query })).items.filter((i) => !i.reach).map((i) => i.id)
    const { id } = await write(first)
    const late = await write(later, said, async () => { await memory.forget('me', [id]) })
    assert.equal(late.annotated, false, 'it may be asked again')
    assert.deepEqual([await finds(name), await finds(own)], [[], [late.id]], 'what the entry says itself is kept')
    let shown = ''
    const next = memory.remember({ ...home, content: 'Where are the keys?' })
    shown = asked.at(-1)!
    answer('{"subjects":[]}')
    await next
    assert.equal(shown.toLowerCase().includes(name), false, 'nor is it told to a model again')

    // and so with what was said of it before, unless somebody says it still
    const other = (await write(others)).id, again = (await write(`${later} ${others.length}`)).id
    assert.deepEqual((await finds(name)).sort(), [other, again].sort())
    const third = (await write(first)).id
    await memory.forget('me', [other])
    assert.ok((await finds(name)).includes(again), 'the third says it')
    await memory.forget('me', [third])
    assert.deepEqual([await finds(name), (await memory.count('me')).subjects], [[], 1])
    asked.length = 0
  }
})

test('what is over by now, or is not to be shown, takes the place of nothing that is found', async (t) => {
  const near = (order: (text: string) => number): Embedder => ({ model: 'near', embed: async (texts, role) => texts.map((text) => { const at = role === 'query' ? 0 : order(text); return [Math.cos(at), Math.sin(at)] }) })
  for (const [current, over, query, words] of [
    ['My automobile is in the garage.', (i: number) => `The old vehicle was in stall ${i}.`, 'car', 'vehicle'], ['我的汽车在车库里。', (i: number) => `旧车子停在第${i}个车位。`, '座驾', '车子'],
  ] as const) {
    const memory = memoryOf(t, { embedder: near((text) => (text === current ? 0.5 : 0.01)), ask: async () => '{"relevant":[1]}' }), { id } = await memory.remember({ ...home, content: current })
    for (let i = 0; i < 90; i++) await memory.end((await memory.remember({ ...home, content: over(i) })).id, { taskKey: 'me', reason: 'sold' })
    for (const lens of ['lookup', 'wander', undefined] as const) for (const ranking of ['even', 'words', 'meaning', 'model'] as const) for (const limit of [1, 10]) {
      assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens, ranking, limit })).items.map((i) => i.id), [id], `${lens} ${ranking} ${limit}`)
    }
    assert.deepEqual((await memory.findUpdates({ ...home, content: current.slice(0, -1) })).map((c) => c.item.id), [id])
    // and so by words, where very many are over
    const last = (await memory.remember({ ...home, content: `${words} ${'x'.repeat(200)}` })).id
    assert.ok((await memory.recall({ taskKey: 'me', query: words, limit: 2 })).items.some((i) => i.id === last))
  }
  // of a subject, too, and of what stands beside
  const memory = memoryOf(t, { ask: async () => '{"subjects":["mei"]}', beside: { feeling: 1 } }), tea = await memory.remember({ ...home, content: 'She takes no sugar.' }), glad = await memory.remember({ ...home, content: 'The harbour made me glad.', kind: 'feeling', from: [tea.id] })
  for (let i = 0; i < 12; i++) {
    await memory.end((await memory.remember({ ...home, content: `She was out, time ${i}.` })).id, { taskKey: 'me', reason: 'over' })
    await memory.end((await memory.remember({ ...home, content: `The harbour, glad, harbour ${i}.`, kind: 'feeling', from: [tea.id] })).id, { taskKey: 'me', reason: 'over' })
  }
  assert.ok((await memory.recall({ taskKey: 'me', query: 'Mei' })).items.some((i) => i.id === tea.id))
  const aside = memoryOf(t, { beside: { feeling: 1 } }), sea = await aside.remember({ ...home, content: 'The harbour made me glad.', kind: 'feeling' })
  await aside.end((await aside.remember({ ...home, content: 'Blue lantern festival, harbour, evening.', kind: 'feeling' })).id, { taskKey: 'me', reason: 'over' })
  assert.deepEqual((await aside.recall({ taskKey: 'me', query: 'blue lantern festival harbour evening' })).beside.map((i) => i.id), [sea.id], 'what is over sets no measure')
  for (const query of ['the harbour', 'sugar']) assert.deepEqual((await memory.recall({ taskKey: 'me', query })).beside.map((i) => i.id), [glad.id], query)
})

test('what is not to be shown bars no way, by whatever it was found', async (t) => {
  const memory = memoryOf(t, { embedder }), hidden = await memory.remember({ ...home, content: 'The car.', kind: 'hidden' }), keys = await memory.remember({ taskKey: 'me', scope: 'keys', content: 'They hang downstairs.' })
  await memory.link(hidden.id, keys.id, { kind: 'opens' })
  for (const query of ['car', 'automobile']) {
    const asked = { taskKey: 'me', scope: 'home', query, where: (e: { kind?: string }) => e.kind !== 'hidden' }, met: number[] = []
    assert.deepEqual((await memory.recall(asked)).items.map((i) => i.id), [keys.id], query)
    for await (const step of memory.walk({ ...asked, lens: 'wander' })) met.push(...step.newItems.map((i) => i.id))
    assert.deepEqual(met, [keys.id], query)
  }
})

test('however many there are that are not to be shown, what is tied to any of them is reached', async (t) => {
  const seen = (e: { kind?: string }) => e.kind !== 'hidden', like: Embedder = { model: 'like', embed: async (texts) => texts.map((text) => (/orchard|果园|trees|果树/.test(text) ? [1, 0] : /^The/.test(text) ? [0.5, -0.9] : [0, 1])) }
  for (const [word, sense, answer] of [['orchard', 'trees', 'Towels are dry.'], ['果园', '果树', '毛巾干了。']] as const) {
    for (const embedder of [undefined, like]) {
      const memory = memoryOf(t, { embedder, ask: async ({ user }) => JSON.stringify({ subjects: user.includes(`Fact:\n${word}`) ? ['picking'] : [] }) }), first = await memory.remember({ ...home, content: `${word} 1001`, kind: 'hidden' }), found = await memory.remember({ ...home, content: answer }), last = await memory.remember({ ...home, content: 'The end.' })
      await memory.link(first.id, found.id, { kind: 'clue' })
      for (let i = 2; i <= 170; i++) await memory.remember({ ...home, content: `${word} ${1000 + i}`, kind: 'hidden' })
      const { id } = await memory.remember({ ...home, content: 'The start.' }), asked = async (query: string, limit: number) => (await memory.recall({ taskKey: 'me', query, limit, ranking: { nearest: 1 }, where: seen })).items.map((i) => i.id)
      // by its words and by what it is about, or by its meaning: everything is near to some degree, so there others come before the answer
      if (embedder) assert.ok((await asked(sense, 10)).includes(found.id), sense)
      else for (const query of [word, 'picking']) for (const limit of [1, 10]) assert.deepEqual(await asked(query, limit), [found.id], `${query} ${limit}`)
      // and as many as there may be between one that is opened and what is to be shown
      await memory.link(id, last.id, { kind: 'next' })
      for (let i = 0; i < 90; i++) await memory.link(id, last.id + 1 + i, { kind: i % 3 ? 'next' : 'beside' })
      for (const lens of ['wander', undefined] as const) assert.ok((await memory.expand(id, { lens, where: (e) => e.id === last.id })).items.some((i) => i.id === last.id), lens)
    }
  }
})

test('a word counts for how many hold it that are told, and an entry once however many wordings find it', async (t) => {
  for (const [line, over, asked] of [['I use Go for services.', 'Go out today', ['Go', 'what is Go?', 'Go 怎么样']], ['王五的猫不吃鱼。', '猫在门外', ['猫', 'What of 猫?', '猫 の']]] as const) {
    const memory = memoryOf(t, {}), { id } = await memory.remember({ ...home, content: line }), other = await memory.remember({ ...home, content: 'What a day, and a Saturday.' })
    for (let i = 0; i < 14; i++) await memory.end((await memory.remember({ ...home, content: `${over} ${i}.` })).id, { taskKey: 'me', reason: 'over' })
    for (const query of asked) assert.ok((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.some((i) => i.id === id), query)
    // where they are only not to be shown, it is what is left to go by
    for (let i = 0; i < 14; i++) await memory.remember({ ...home, content: `${over} again ${i}.` })
    for (const query of asked) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup', where: (e) => e.id === id || (e.id === other.id && !/what/i.test(query)) })).items.map((i) => i.id), [id], query)
  }
  const memory = memoryOf(t, {}), { id } = await memory.remember({ ...home, content: 'The answer.', foundBy: ['blueprint for the proposed new development, 蓝图'] })
  for (let i = 0; i < 20; i++) await memory.end((await memory.remember({ ...home, content: `Old item ${i}.`, foundBy: ['blueprint x 蓝图', 'blueprint y 蓝图', 'blueprint z 蓝图'] })).id, { taskKey: 'me', reason: 'over' })
  for (const query of ['blueprint', '蓝图']) for (const limit of [1, 10, 20]) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup', limit })).items.map((i) => i.id), [id], `${query} ${limit}`)
})

test('a sentence may begin with a little word that has a capital', async (t) => {
  const memory = memoryOf(t, {}), plants = await memory.remember({ ...home, content: 'The plants want water.' })
  for (let i = 0; i < 9; i++) await memory.remember({ ...home, content: `Oh, he said so, we did it: ${i}.` })
  for (const query of ['Oh, what of the plants?', 'He asks: the plants?', 'We talked of it. Is it the plants?']) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.id), [plants.id], query)
  const bo = await memory.remember({ ...home, content: 'I met Bo.' })
  for (const query of ['Bo where?', 'BO', 'Who is Bo']) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.id), [bo.id], query)
})

test('but within one it is a name, and so it is where it is all that is asked', async (t) => {
  const memory = memoryOf(t, {}), said = ['Dr He handles payroll.', 'Mr An handles sales.', 'The plants want water.'], ids: number[] = []
  for (const content of said) ids.push((await memory.remember({ ...home, content })).id)
  const finds = async (query: string) => { let seen: string[] = []; const { items } = await memory.recall({ taskKey: 'me', query, lens: 'lookup', ranking: ({ found }) => { seen = found.map((e) => e.headline); return [] } }); assert.deepEqual(items.map((i) => i.headline), seen); return items.map((i) => ids.indexOf(i.id)) }
  for (const [query, first] of [['Who is He?', 0], ['Is it He?', 0], ['Who is Dr. He?', 0], ['Ask "He"', 0], ['He', 0], ['HE', 0], ['Who is An?', 1], ['An?', 1], ['An 是谁', 1]] as const) assert.equal((await finds(query))[0], first, query)
  for (const query of ['He wants what?', 'Yes. He wants what?', 'Tell me: An wants what?', 'So... "He wants what?"', 'You said "He wants what?"', '\nHe wants what?', '好。\n']) assert.deepEqual((await finds(query)).filter((i) => i < 2), [], query)
})

test('a title with a point ends no sentence before the name', async (t) => {
  const memory = memoryOf(t, {}), { id } = await memory.remember({ ...home, content: 'He Wei handles payroll.' })
  await memory.remember({ ...home, content: 'The plants want water.' })
  for (const query of ['Where is Dr. He?', 'Where is J. He?']) assert.deepEqual((await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.id), [id], query)
})

test('what is over takes no place among what an entry is tied to, however many there are', async (t) => {
  for (const many of [4, 12, 40]) {
    const memory = memoryOf(t, {}), root = (await memory.remember({ ...home, content: 'orchard 果园' })).id, answer = (await memory.remember({ ...home, content: 'The visible answer.' })).id
    await memory.link(root, answer, { kind: 'see' })
    for (let i = 0; i < many; i++) { const { id } = await memory.remember({ ...home, content: `Later ${i}.` }); await memory.link(root, id, { kind: 'see' }); await memory.end(id, { taskKey: 'me', reason: 'over' }) }
    for (const query of ['orchard', '果园']) assert.deepEqual((await memory.recall({ taskKey: 'me', query, limit: 1, where: (e) => e.id !== root })).items.map((i) => i.id), [answer], `${query} ${many}`)
    for (const where of [undefined, (e: { id: number }) => e.id !== root]) assert.ok((await memory.expand(root, { kinds: ['see'], lens: 'wander', where })).items.some((i) => i.id === answer), String(many))
    assert.equal((await memory.expand(root, { kinds: ['see'], lens: 'wander', validity: 'history' })).items.length, Math.min(many + 1, 10) + 1, 'and history tells as many as ever')
  }
})

test('a short word is found in a whole question, and shown to whoever decides', async (t) => {
  const memory = memoryOf(t, {}), said = ['I use Go every week.', '用Go写的服务很快。', 'That is fine.', 'What about Saturday?', 'I am going to the harbour.', '王五的猫叫黑豆。', '猫の名前はタマです。', 'Mei drew it with AI.', '今天很热。', 'Room 42 is free.'], ids = new Map<string, number>()
  for (const content of said) ids.set(content, (await memory.remember({ ...home, content })).id)
  const finds = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup' })).items.map((i) => i.headline)
  const go = said.slice(0, 2)
  for (const query of ['Go', 'Go?', 'Go 怎么用', 'go 怎么用', 'ＧＯ 怎么用']) assert.deepEqual((await finds(query)).toSorted(), go.toSorted(), query)
  for (const query of ['what is Go?', 'what is Go']) assert.deepEqual((await finds(query)).toSorted(), [...go, said[3]!].toSorted(), query)
  assert.deepEqual([await finds('AI 画的'), await finds('is room 42 free'), await finds('猫？'), await finds('Mei 猫')].map((all) => all.toSorted()), [[said[7]!], [said[9]!], [said[6]!, said[5]!].toSorted(), [said[5]!, said[6]!, said[7]!].toSorted()])
  // of a little word that most of them have nothing is made
  for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: `It Is so on day ${i}.` })
  assert.deepEqual((await finds('Is Saturday near?')), [said[3]])
  for (let i = 0; i < 20; i++) await memory.remember({ ...home, content: `Go out, day ${i}.` })
  assert.deepEqual((await finds('Go on Saturday?')), [said[3]])

  for (const [query, content] of [['Go', 'Go is for tools.'], ['go', 'There we go.'], ['猫の話', '猫の名前はタマです。'], ['what is Go?', 'We use Go.'], ['猫', '我家的猫叫小黑。'], ['猫の', '猫の名前はタマです。'], ['Go 怎么用', '用Go写的。'], ['readme.md 在哪', '看README.md就行。'], ['ISSUE-42 怎么样', '修了ISSUE-42。']] as const) {
    const long = memoryOf(t, {}), { id } = await long.remember({ ...home, content: `${'rain. 下雨。'.repeat(80)}${content}` })
    let seen = ''
    const { items, named } = await long.recall({ taskKey: 'me', query, detail: 'matching', lens: 'lookup', ranking: ({ found }) => { seen = found[0]!.passage; return [found[0]!.id] } })
    assert.deepEqual([items[0]?.id, named, seen.includes(content), items[0]?.passage?.text.includes(content)], [id, [id], true, true], query)
  }
})

test('whoever decides is shown nothing that is hidden, and judges what it was shown', async (t) => {
  const name = 'file:it-judges?mode=memory&cache=shared', [here, there] = [openMemory(name), openMemory(name)], failed: string[] = []
  t.after(() => { here.close(); there.close() })
  const [a, b] = [(await here.remember({ ...home, content: 'Meet in Paris.', by: 'May', source: 'private', note: 'told in secret' })).id, (await here.remember({ ...home, content: 'Meet on Monday.', by: 'May', source: 'public' })).id]
  const { entries: [whole] } = await here.acceptDream({ id: 'd', taskKey: 'me', direction: 'd', found: [{ what: 'entry', text: 'Meet in Paris on Monday.', from: [a, b] }], read: [], unread: 0 }, { originals: 'replace' })
  let seen: RankedEntry[] = []
  await here.recall({ taskKey: 'me', query: 'Paris', lens: 'lookup', validity: 'history', where: (e) => e.source !== 'private', ranking: ({ found }) => { seen = found; return [] } })
  assert.deepEqual(seen.map((e) => [e.id, e.parts]), [[whole, [{ id: b, source: 'public' }]]])
  await here.recall({ taskKey: 'me', query: 'Monday', lens: 'lookup', validity: 'history', where: (e) => !e.dream, ranking: ({ found }) => { seen = found; return [] } })
  assert.deepEqual(seen.map((e) => [e.id, e.validity?.supersededBy]), [[b, undefined]])

  // an entry that is said otherwise while it looks was not judged as it is, and others are
  const [boiler, kettle] = [(await here.remember({ ...home, content: 'The boiler is loud.', by: 'Alice' })).id, (await here.remember({ ...home, content: 'The boiler is new.', by: 'Alice' })).id]
  const judged = async (verdict: 'first' | 'only', change: () => Promise<unknown>, names: number[]) => { const { items, named } = await here.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup', ranking: { verdict, by: async () => { await change(); return names } } }); return [items.map((i) => i.id), named] }
  const rule = (await here.recall({ taskKey: 'me', query: 'boiler', lens: 'lookup' })).items.map((i) => i.id)
  assert.deepEqual(await judged('only', () => there.remember({ taskKey: 'other', scope: 's', content: 'No matter.' }), [boiler]), [[boiler], [boiler]])
  assert.deepEqual(await judged('only', () => there.amend(boiler, { taskKey: 'me', by: 'Bob' }), [boiler, kettle]), [[kettle], [kettle]])
  assert.deepEqual(await judged('only', () => there.amend(kettle, { taskKey: 'me', by: 'Bob' }), [kettle]), [rule, undefined], 'then nobody has decided')

  let at = new Date('2026-05-01')
  const passing = memoryOf(t, { now: () => at }), [soon, later] = [(await passing.remember({ ...home, content: 'The ferry leaves today.', validTo: new Date('2026-05-02') })).id, (await passing.remember({ ...home, content: 'The ferry is white.' })).id]
  assert.deepEqual((await passing.recall({ taskKey: 'me', query: 'ferry', ranking: () => { at = new Date('2026-05-03'); return [soon, later] } })).named, [later], 'and what was over before it had judged is not told')

  // that none answers, that nobody has decided, and that one has no place on the page are three things
  const memory = memoryOf(t, { embedder: nearBy(['1 harbour', '2 pier', '3 stone', '4 sand', '5 lighthouse'], 'lighthouse'), onModelError: (_, during) => failed.push(during) })
  for (const content of ['5 lighthouse', '1 harbour', '2 pier', '3 stone', '4 sand', '6 lighthouse at noon in another place']) await memory.remember({ ...home, content })
  const ask = async (ranking: Ranking) => { const { items, named } = await memory.recall({ taskKey: 'me', query: 'lighthouse', lens: 'lookup', limit: 1, ranking }); return [items.map((i) => i.headline), named] }, [even] = await ask('even')
  assert.deepEqual(even, ['1 harbour'], 'which another has where more are looked at')
  for (const ranking of [{ by: 'model', ask: async () => 'bad' }, { by: 'model', ask: async () => '{"relevant":[true]}', verdict: 'only' }, { by: 'model', ask: async () => '{"relevant":[0, 1.5, null]}' }, { by: () => [9999], verdict: 'only' }, () => ['1'] as unknown as number[], { by: () => undefined as unknown as number[], verdict: 'only' }] as Ranking[]) assert.deepEqual(await ask(ranking), [even, undefined])
  assert.deepEqual(failed.splice(0), Array(6).fill('rank'))
  assert.deepEqual([await ask(() => []), await ask({ by: 'model', ask: async () => '{"relevant":[]}' })], [[even, []], [even, []]])
  const [first, named] = await ask({ by: ({ found }) => { seen = found; return [found.at(-1)!.id] }, verdict: 'vote', words: 9, meaning: 9 })
  assert.deepEqual([named, (first as string[]).includes(seen.at(-1)!.headline), failed], [[seen.at(-1)!.id], false, []], 'it is named, though there is no place for it')
  assert.deepEqual(await ask({ by: 'model', ask: async () => '{"relevant":["1", true]}' }), [['5 lighthouse'], [1]], 'a number in quotes is one')
})

test('of few that a condition leaves none is missed, they are in the order they have among all, and each entry is looked at once', async (t) => {
  for (const [line, query, other] of [
    [(i: number) => `The ferry ${'was late, '.repeat(i % 7)}trip ${i}.`, 'the ferry was late', 'sailing schedule'], [(i: number) => `第${i}趟渡轮，${'又晚点了，'.repeat(i % 7)}就这样。`, '渡轮晚点', '船几点开'],
  ] as const) {
    const embed: Embedder = { model: 'len', embed: async (texts) => texts.map((text) => [1, (text.length % 13) / 13]) }
    for (const embedder of [undefined, embed]) {
      const memory = memoryOf(t, { embedder }), few = (e: { metadata?: Record<string, string> }) => e.metadata?.project === 'p7'
      for (let i = 0; i < 260; i++) await memory.remember({
        // two of them are found by other words alone
        ...home, ...(i % 40 === 7 && i > 200 ? { content: `${i} zzz`, foundBy: [other, query] } : { content: line(i) }), metadata: { project: `p${i % 40}` }, ...(i % 40 === 7 && i < 50 || i % 40 === 9 ? { grade: 'authoritative' as const } : {}),
      })
      for (const lens of ['lookup', 'wander'] as const) for (const asked of [query, other, undefined]) for (const limit of [3, 10]) {
        const seen = new Map<number, number>(), where = (e: { id: number; metadata?: Record<string, string> }) => { seen.set(e.id, (seen.get(e.id) ?? 0) + 1); return few(e) }
        const { items } = await memory.recall({ taskKey: 'me', query: asked, lens, limit, where }), told = items.map((i) => i.id), what = `${asked} ${lens} ${limit}${embedder ? ', by meaning too' : ''}`
        assert.ok([...seen.values()].every((times) => times === 1), what)
        assert.ok(items.every(few), what)
        assert.equal(told.length, asked === other && !embedder ? Math.min(limit, 4) : Math.min(limit, 7), what)
        if (!embedder && lens === 'lookup' && asked !== undefined && limit === 10) assert.deepEqual(told, (await memory.recall({ taskKey: 'me', query: asked, lens, limit: 1000 })).items.filter(few).map((i) => i.id), what)
      }
    }
  }
})
