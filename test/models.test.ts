import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { openMemory, type Ask, type Embedder, type MemoryOptions } from '../src/index.ts'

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
  for (const ranking of [{ words: -1 }, { k: NaN }, { nearest: 0 }, { nearest: 2.5 }, { wanderFrom: 'there' as 'best' }]) assert.throws(() => openMemory(':memory:', { ranking }), /ranking\.\w+/)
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
