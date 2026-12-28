import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as m from '../../src/index.ts'
import { nodeOf, writeOf } from './policies/helpers.ts'

const place = { taskKey: 't', scope: 's' }
const entry = (id: number, kind: string, content: string, extra: Partial<m.CuratedEntry> = {}): m.CuratedEntry =>
  ({ id, kind, content, enabled: true, revision: 1, createdAt: new Date(id), updatedAt: new Date(id), ...extra })

test('catalog sections group enabled entries by kind and order by time', () => {
  const first = entry(1, 'persona', 'be terse'), last = entry(3, 'persona', 'cite sources')
  const term = entry(2, 'glossary', 'DEK = data encryption key')
  const hidden = { ...first, enabled: false }
  assert.equal(m.composeCurated([last, hidden, term, first]), '## glossary\n- DEK = data encryption key\n\n## persona\n- be terse\n- cite sources')
  assert.equal(m.composeCurated([hidden]), '')
  assert.equal(m.composeCurated([]), '')
  assert.equal(m.composeCurated([first], { header: kind => '### ' + kind.toUpperCase(), bullet: '* ' }), '### PERSONA\n* be terse')
})

test('catalog sections take global, task and scoped entries and contain forged headings', () => {
  const text = m.composeCurated([
    entry(1, 'glossary', 'zh term', place), entry(2, 'glossary', 'any lang', { taskKey: 't' }),
    entry(3, 'rules', 'meta rule', { taskKey: 'metadata' }), entry(4, 'persona', 'be terse'),
    entry(5, 'glossary', 'ja term', { ...place, scope: 'ja' }),
  ], { taskKey: 't', scopes: ['s'] })
  assert.equal(text, '## glossary\n- zh term\n- any lang\n\n## persona\n- be terse')
  assert.equal(m.composeCurated([entry(1, 'a\n## injected', 'b\r\n## injected')]).split('\n').length, 2)
})

test('catalog metadata distinguishes present, absent and inherited keys and survives storage', () => {
  const row = { metadata: { Color: 'green' } }
  assert.equal(m.metadataValue(row, 'Color'), 'green')
  for (const key of ['color', 'unknown', 'constructor']) assert.equal(m.metadataValue(row, key), undefined)
  assert.equal(m.metadataValue({}, 'Color'), undefined)
  const store = m.memoryCurated(), id = store.add({ ...row, kind: 'tea', content: 'green tea' })
  assert.equal(m.metadataValue(store.get(id)!, 'Color'), 'green')
})

test('an invalid metadata object fails while a blank or non-object cell has no values', () => {
  assert.throws(() => m.metadataFromJson('{"role":'))
  for (const text of ['', '[]', 'null']) assert.equal(m.metadataFromJson(text), undefined)
})

test('memory environment settings override only the corresponding bounds, mode and duration', () => {
  const base = { maxEntriesPerScope: 42, defaultTtl: 100 }
  assert.deepEqual(m.evictionFromEnv({}, base), base)
  assert.deepEqual(m.evictionFromEnv({ LYNTAI_MEMORY_TTL_SECONDS: '1e20', LYNTAI_MEMORY_MAX_ENTRIES: 'no' }, base), base)
  assert.deepEqual(m.evictionFromEnv({ LYNTAI_MEMORY_MAX_ENTRIES: '3', LYNTAI_MEMORY_MAX_CHARS: '500', LYNTAI_MEMORY_EVICTION: 'LRU', LYNTAI_MEMORY_TTL_SECONDS: '1.25' }, base),
    { maxEntriesPerScope: 3, maxCharsPerScope: 500, mode: 'least-used', defaultTtl: 1250 })
  assert.equal(m.evictionOf(m.evictionFromEnv({})).maxEntriesPerScope, 500)
})

test('a broken embedding service rests after three failures, warns and preserves the role', async () => {
  let attempts = 0
  const roles: string[] = [], warnings: string[] = []
  const embedder: m.Embedder[] = [
    { model: 'chat' } as m.Embedder,
    { model: 'off', available: false, async embed() { assert.fail() } },
    { model: 'broken', async embed() { attempts++; throw new Error('offline') } },
    { model: 'working', async embed(texts, role) { roles.push(role); return texts.map(() => [1, 2]) } },
  ]
  const store = m.semanticStore({ vectors: m.memoryVectors(), embedder, log: n => warnings.push(n.level) })
  for (let i = 0; i < 8; i++) await store.remember('t', 's', 'entry ' + i)
  assert.equal((await store.recall('t', 's', 'entry')).length, 5)
  assert.deepEqual(roles, [...Array(8).fill('document'), 'query'])
  assert.equal(attempts, 3)
  assert.deepEqual(warnings, Array(3).fill('warning'))
})

test('a refusal or caller cancellation stops embedding before the next provider', async () => {
  for (const why of ['Refused', 'cancel', 'transport']) {
    const c = new AbortController()
    let next = 0
    const store = m.semanticStore({ vectors: m.memoryVectors(), embedder: [
      { model: 'first', async embed() {
        if (why === 'Refused') throw Object.assign(new Error('denied'), { verdict: why })
        c.abort()
        if (why === 'transport') throw new Error('socket closed')
        return [[1]]
      } },
      { model: 'next', async embed() { next++; return [[1]] } },
    ] })
    await assert.rejects(store.remember('t', 's', 'tea', { signal: c.signal }), why === 'Refused' ? /denied/ : { name: 'AbortError' })
    assert.equal(next, 0)
  }
})

test('embedding errors identify missing capability, mismatched counts and the last failure', async () => {
  const write = (embedder: m.Embedder[]) => m.semanticStore({ vectors: m.memoryVectors(), embedder, log() {} }).remember('t', 's', 'tea')
  await assert.rejects(write([]), /embed/)
  await assert.rejects(write([{ model: 'short', async embed() { return [] } }]), /short.*0 vectors/)
  await assert.rejects(write(['a', 'b'].map(model => ({ model, async embed() { throw new Error(model + ' failed') } }))), /b failed/)
})

test('custom matches receive descending relevance ranks when matched is omitted', async () => {
  const nodes = [nodeOf(1, { relevance: 0.2 }), nodeOf(2, { relevance: 0.9 })]
  for (const node of nodes) delete node.matched
  const ranks = new Map<number, number | undefined>()
  const engine = m.graphMemory('e', m.memoryGraph(), {}, {
    seeds: [{ name: 'custom', async seed() { return nodes } }],
    ranking(candidates, context) {
      for (const c of candidates) ranks.set(c.node.id, m.rankIn(c.ranks, 'custom'))
      return m.rankFusion()(candidates, context)
    },
  })
  await engine.recall({ ...place, query: 'tea' })
  assert.deepEqual([ranks.get(2), ranks.get(1)], [1, 2])
})

test('a wrong vector count ends routing for both graph and semantic writes', async () => {
  const calls: string[] = [], vectors = m.memoryVectors()
  const embedder = [
    { model: 'bad', async embed() { calls.push('bad'); return [[1], [2]] } },
    { model: 'next', async embed() { calls.push('next'); return [[1]] } },
  ]
  const engine = m.graphMemory('g', m.memoryGraph(), {}, { embedder, vectors, log() {} })
  const { ran } = await engine.remember(writeOf('tea'))
  assert.deepEqual(ran, ['graph'])
  assert.ok(await engine.find('t', 's', 'tea'))
  assert.deepEqual(await vectors.listCollections(''), [])
  const store = m.semanticStore({ embedder, vectors })
  await assert.rejects(store.remember('t', 's', 'tea'), /2 vectors for 1 text/)
  assert.deepEqual(calls, ['bad', 'bad'])
})

test('a malformed vector fails reindex and an unavailable service answers the write tool', async () => {
  let bad = false
  const embedder: m.Embedder = { model: 'bad', async embed() { return [[bad ? NaN : 1]] } }
  const engine = m.graphMemory('e', m.memoryGraph(), {}, { embedder, vectors: m.memoryVectors() })
  await engine.remember(writeOf('tea'))
  bad = true
  await assert.rejects(engine.reindex('t'), /finite/)
  const semantic = m.semanticMemory('s', m.semanticStore({ vectors: m.memoryVectors(), embedder: { model: 'offline', async embed() { throw new Error('offline') } } }))
  const [remember] = m.engineWriteTools(semantic, place)
  assert.match(JSON.parse(await remember!.run({ content: 'tea' })).error, /offline/)
})

test('the write tool accepts invariant calendar dates and propagates cancellation', async () => {
  const engine = m.graphMemory('g', m.memoryGraph())
  const [write] = m.engineWriteTools(engine, { ...place, modelMayStateValidity: true })
  for (const validFrom of ['2026/01/01', 'January 2, 2026', '2026年1月1日']) {
    assert.ok(JSON.parse(await write!.run({ content: validFrom, validFrom })).ref)
  }
  const history = await engine.recall({ ...place, validity: 'history', detail: 'full' })
  assert.deepEqual(history.items.map(i => i.validity!.from!.getUTCDate()).sort(), [1, 1, 2])
  await assert.rejects(write!.run({ content: 'tea' }, { signal: AbortSignal.abort() }), { name: 'AbortError' })
})

test('the graph keeps BOMs and lone surrogates distinct and treats NEL as whitespace', async () => {
  const engine = m.graphMemory('g', m.memoryGraph())
  for (const content of ['\ufeff', '\ud800', '\ud801']) await engine.remember(writeOf(content))
  await assert.rejects(engine.remember(writeOf('\u0085')), /blank/)
  assert.equal((await engine.recall(place)).items.length, 3)
  await assert.rejects(engine.remember(writeOf('invalid', { validFrom: new Date(NaN) })))
})

test('all engines reject zero span length and a composite rejects a negative update limit', async () => {
  const engines = [m.graphMemory('e', m.memoryGraph()), m.lexicalMemory('w', m.memoryWords()), m.curatedMemory('c', m.memoryCurated()), m.semanticMemory('s', m.semanticStore({ vectors: m.memoryVectors() }))]
  const composite = m.compositeMemory('all', engines)
  for (const engine of [...engines, composite]) await assert.rejects(engine.recall({ ...place, spanChars: 0 }))
  await assert.rejects(composite.findUpdates(writeOf('tea'), -1))
})

test('an unused pinned provider warns even when defaultMemory receives its logger through parts', () => {
  const warnings: string[] = []
  m.defaultMemory({ graph: m.memoryGraph(), options: { vectorProviderId: 'unindexed' }, parts: {
    embedder: { model: 'unindexed', async embed() { return [[1]] } },
    log: notice => warnings.push(notice.message),
  } })
  assert.ok(warnings.some(message => message.includes('vector')))
})

test('an unavailable semantic channel warns and returns no candidates', async () => {
  const warnings: string[] = []
  const seeds = [m.semanticSeeds({ vectors: m.memoryVectors(), embedder: { model: 'down', available: false, async embed() { return [] } }, log: n => warnings.push(n.level) })]
  const engine = m.graphMemory('e', m.memoryGraph(), {}, { seeds })
  assert.deepEqual((await engine.recall({ ...place, query: 'tea' })).items, [])
  assert.deepEqual(warnings, ['warning'])
})

test('the product uses relevance on handwritten matches and leaves explicit unknowns neutral', () => {
  const hit = nodeOf(1, { relevance: 0.2 })
  delete hit.matched
  const score = (node: m.GraphNode) => m.multiplicative()([m.rankingCandidate(node, 1, 0)], { limit: 1, engine: 'e' })[0]!.score
  assert.equal(score(hit), 0.2)
  assert.equal(score({ ...hit, matched: undefined }), 1)
})

test('a rejected replacement cannot end the old entry at an invalid instant', async () => {
  const graph = m.graphMemory('g', m.memoryGraph())
  const { reference } = await graph.remember(writeOf('old'))
  const original = (await graph.expand({ reference, hops: 0 })).items[0]!
  for (const date of [new Date(NaN), new Date(8.64e15)]) {
    await assert.rejects(graph.supersede({
      successor: writeOf('new', { validFrom: date }),
      predecessors: [{ entry: reference, expectedRevision: original.revision! }], reason: 'updated',
    }))
    await assert.rejects(graph.end('t', reference, { reason: 'updated', at: date }))
    assert.deepEqual((await graph.recall({ ...place, lens: 'lookup' })).items.map(i => i.headline), ['old'])
    assert.equal(await graph.find('t', 's', 'new'), undefined)
  }
})

test('an open matter accepts the same dates as a write and preserves Chinese in the reply', async () => {
  const { matterBook, openMatterTool } = await import('../../src/matters.ts')
  const tool = openMatterTool(matterBook(m.graphMemory('g', m.memoryGraph())), { name: 'open', place: () => place })
  for (const from of ['2026/01/01', 'January 2, 2026', '2026年1月1日']) {
    const reply = await tool.run({ matter: '绿茶 ' + from, from })
    assert.ok(reply.includes('绿茶'))
    assert.equal(JSON.parse(reply).from.slice(0, 10), from.startsWith('January') ? '2026-01-02' : '2026-01-01')
  }
})

test('a tool stopped during embedding propagates cancellation and never writes', async () => {
  const controller = new AbortController(), store = m.memoryGraph()
  const engine = m.graphMemory('g', store, {}, {
    embedder: { model: 'offline', async embed() { controller.abort(); throw new Error('socket closed') } },
    vectors: m.memoryVectors(),
  })
  const [write] = m.engineWriteTools(engine, place)
  await assert.rejects(write!.run({ content: 'tea' }, { signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(store.seed('g', 't', undefined, undefined, 10), [])
})

test('a rejected verification call cannot mask cancellation or reinforce a hit', async () => {
  const controller = new AbortController(), store = m.memoryGraph()
  const engine = m.graphMemory('g', store, {}, { verify: m.askVerification({ ask: async () => {
    controller.abort()
    throw new Error('offline')
  } }) })
  await engine.remember(writeOf('tea'))
  await assert.rejects(engine.recall({ ...place, query: 'tea' }, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(store.get('g', 1)!.recallCount, 0)
})

test('a task view has the fixed matching span even for an untyped query', async () => {
  const graph = m.graphMemory('g', m.memoryGraph())
  await graph.remember(writeOf('green tea'))
  const query = { query: 'green tea', detail: 'matching' as const, spanChars: -1 }
  const { items } = await graph.viewOf('t').recall(query)
  assert.equal(items[0]!.item.span!.text, 'green tea')
})

test('the default memory eviction limit is positive', () => {
  assert.ok(m.evictionOf({}).maxEntriesPerScope > 0)
})

test('out-of-range and nonfinite memory TTL overrides leave the configured TTL alone', () => {
  const base = { defaultTtl: 100 }
  for (const text of ['1e12', 'Infinity', '-Infinity', 'NaN', '1e308']) {
    assert.deepEqual(m.evictionFromEnv({ LYNTAI_MEMORY_TTL_SECONDS: text }, base), base)
  }
})

test('the memory TTL environment key sets only the default memory TTL in milliseconds', () => {
  assert.deepEqual(m.evictionFromEnv({ LYNTAI_MEMORY_TTL_SECONDS: '4242' }), { defaultTtl: 4_242_000 })
})
