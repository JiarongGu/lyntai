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
  const met = await here.recall({ taskKey: 'me', query: 'ferry', ranking: async () => { await there.forget('me'); return [ferry.id] } })
  here.close()
  there.close()
  assert.deepEqual([met.items, met.named], [[], []])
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
