// What every store of rules and facts that somebody wrote down has to do. A test file calls `curatedStoreContract` once for each.

import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { test } from 'node:test'
import type { Awaitable } from '../../src/core/models.ts'
import type { CuratedEntry, CuratedStore } from '../../src/core/stores.ts'

interface Fact {
  title: string
  run: (store: CuratedStore) => Promise<void>
}
const facts: Fact[] = []
const fact = (title: string, run: Fact['run']): void => void facts.push({ title, run })

/** Register one test for each fact. `open` returns an empty store. */
export function curatedStoreContract(name: string, open: () => Awaitable<CuratedStore>): void {
  for (const { title, run } of facts) test(`${name}: ${title}`, async () => {
    const store = await open()
    try {
      await run(store)
    } finally {
      await store.close?.()
    }
  })
}

async function held(store: CuratedStore, id: number): Promise<CuratedEntry> {
  const entry = await store.get(id)
  assert.ok(entry, `the store no longer has ${id}`)
  return entry
}
const idsOf = (entries: readonly CuratedEntry[]): number[] => entries.map((e) => e.id)
const sorted = (entries: readonly CuratedEntry[]): number[] => idsOf(entries).sort((a, b) => a - b)
const times = <T>(count: number, call: (i: number) => Awaitable<T>): Promise<T[]> => Promise.all(Array.from({ length: count }, async (_, i) => call(i)))

fact('what was added is read back and listed', async (store) => {
  const id = await store.add({ kind: 'persona', content: 'You are terse.', metadata: { source: 'handbook' } })
  const entry = await held(store, id)
  assert.deepEqual([entry.kind, entry.content, entry.metadata?.source, entry.enabled], ['persona', 'You are terse.', 'handbook', true])
  assert.ok(idsOf(await store.list()).includes(id))
  assert.equal(await store.get(-1), undefined)
})

// ——— text that no backend can hold ———

fact('a lone surrogate is stored as U+FFFD', async (store) => {
  const entry = await held(store, await store.add({ kind: 'persona', content: 'cut \uD83D', metadata: { note: 'half \uDE00' } }))
  assert.equal(entry.content, 'cut \uFFFD')
  assert.equal(entry.metadata?.note, 'half \uFFFD')
})

fact('a NUL is stored as U+FFFD, and a filter with one finds the entry', async (store) => {
  const id = await store.add({ kind: 'persona\0', content: 'nul \0 fact', taskKey: 'task\0', scope: 'scope\0', metadata: { 'note\0': 'nul \0' } })
  let entry = await held(store, id)
  assert.deepEqual([entry.kind, entry.content, entry.taskKey, entry.scope], ['persona\uFFFD', 'nul \uFFFD fact', 'task\uFFFD', 'scope\uFFFD'])
  assert.equal(entry.metadata?.['note\uFFFD'], 'nul \uFFFD')
  assert.deepEqual(idsOf(await store.list({ kind: 'persona\0', taskKey: 'task\0', scope: 'scope\0', metadata: { 'note\0': 'nul \0' } })), [id])
  assert.deepEqual(idsOf(await store.search('fact', { kind: 'persona\0', taskKey: 'task\0', scope: 'scope\0' })), [id])
  assert.ok(idsOf(await store.forComposition('task\0', ['scope\0'])).includes(id))
  assert.equal(await store.update(id, { content: 'edited \0', metadata: { k: 'v\0' } }), 'updated')
  entry = await held(store, id)
  assert.deepEqual([entry.content, entry.metadata?.k], ['edited \uFFFD', 'v\uFFFD'])
})

fact('a large metadata value is stored and matched', async (store) => {
  const random = (bytes: number) => randomBytes(bytes).toString('hex').toUpperCase()
  const large = random(5 * 1024)
  // An index may hold no more than the start of a value, and these two start alike.
  const sibling = large.slice(0, 256) + random(5 * 1024 - 128)
  const id = await store.add({ kind: 'persona', content: 'large', metadata: { blob: large } })
  const other = await store.add({ kind: 'persona', content: 'sibling', metadata: { blob: sibling } })
  assert.equal((await held(store, id)).metadata?.blob, large)
  assert.deepEqual(idsOf(await store.list({ kind: 'persona', metadata: { blob: large } })), [id])
  assert.deepEqual(idsOf(await store.list({ kind: 'persona', metadata: { blob: sibling } })), [other])
})

// ——— changing an entry ———

fact('an update changes only the given fields', async (store) => {
  const id = await store.add({ kind: 'style', content: 'original' })
  assert.equal(await store.update(id, { enabled: false }), 'updated')
  let entry = await held(store, id)
  assert.deepEqual([entry.enabled, entry.content], [false, 'original'])
  assert.equal(await store.update(id, { content: 'revised' }), 'updated')
  entry = await held(store, id)
  assert.deepEqual([entry.enabled, entry.content], [false, 'revised'])
  assert.equal(await store.update(-1, { content: 'x' }), 'not-found')
})

fact('an update can change the kind in place', async (store) => {
  const id = await store.add({ kind: 'inbox', content: 'a fact worth keeping', metadata: { source: 'import', title: 'the label' } })
  const { createdAt } = await held(store, id)
  assert.equal(await store.update(id, { kind: 'glossary' }), 'updated')
  const moved = await held(store, id)
  assert.deepEqual([moved.kind, moved.content, moved.metadata?.source, moved.metadata?.title, moved.createdAt], ['glossary', 'a fact worth keeping', 'import', 'the label', createdAt])
  assert.equal(await store.update(id, { content: 'revised fact' }), 'updated')
  assert.equal((await held(store, id)).kind, 'glossary')
  assert.ok(idsOf(await store.list({ kind: 'glossary' })).includes(id))
  assert.ok(!idsOf(await store.list({ kind: 'inbox' })).includes(id))
})

fact('an update can move an entry to another task and scope, and an empty one clears them', async (store) => {
  const [from, to] = ['rescope-from', 'rescope-to']
  const content = `a term worth moving [${from}]`
  const id = await store.add({ kind: 'glossary', content, taskKey: from, scope: 'lang:zh', metadata: { source: 'import' } })
  const { createdAt } = await held(store, id)
  assert.equal(await store.update(id, { taskKey: to }), 'updated')
  let moved = await held(store, id)
  assert.deepEqual([moved.taskKey, moved.scope, moved.content, moved.metadata?.source, moved.createdAt], [to, 'lang:zh', content, 'import', createdAt])
  assert.ok(idsOf(await store.list({ taskKey: to })).includes(id))
  assert.ok(!idsOf(await store.list({ taskKey: from })).includes(id))

  assert.equal(await store.update(id, { scope: 'lang:ja' }), 'updated')
  moved = await held(store, id)
  assert.deepEqual([moved.taskKey, moved.scope], [to, 'lang:ja'])
  assert.equal(await store.update(id, { content: `${content} (edited)` }), 'updated')
  moved = await held(store, id)
  assert.deepEqual([moved.taskKey, moved.scope], [to, 'lang:ja'])

  assert.equal(await store.update(id, { scope: '' }), 'updated')
  assert.equal((await held(store, id)).scope, undefined)
  assert.ok(idsOf(await store.forComposition(to, ['lang:de'])).includes(id))
  assert.equal(await store.update(id, { taskKey: '' }), 'updated')
  assert.equal((await held(store, id)).taskKey, undefined)
  assert.ok(idsOf(await store.forComposition(from, [])).includes(id))
  assert.ok(!idsOf(await store.list({ taskKey: to })).includes(id))
})

fact('an update that would make an entry say the same as another is refused', async (store) => {
  const [task, kind, otherKind, content] = ['collide', 'confirmed', 'pitfall', 'the selector is .price']
  const atZh = await store.add({ kind, content, taskKey: task, scope: 'site:zh' })
  const atJa = await store.add({ kind, content, taskKey: task, scope: 'site:ja' })
  assert.equal(await store.update(atJa, { scope: 'site:zh' }), 'refused')
  assert.equal((await held(store, atJa)).scope, 'site:ja')
  assert.equal((await store.list({ kind, taskKey: task })).length, 2)

  const elsewhere = await store.add({ kind, content, taskKey: `${task}-b`, scope: 'site:zh' })
  assert.equal(await store.update(elsewhere, { taskKey: task }), 'refused')
  assert.equal((await held(store, elsewhere)).taskKey, `${task}-b`)
  const miscategorised = await store.add({ kind: otherKind, content, taskKey: task, scope: 'site:zh' })
  assert.equal(await store.update(miscategorised, { kind }), 'refused')
  assert.equal((await held(store, miscategorised)).kind, otherKind)
  const otherBody = await store.add({ kind, content: 'the selector is .sku', taskKey: task, scope: 'site:zh' })
  assert.equal(await store.update(otherBody, { content }), 'refused')
  assert.equal((await held(store, otherBody)).content, 'the selector is .sku')

  assert.equal(await store.update(atJa, { scope: 'site:zh', enabled: false, metadata: { x: '1' } }), 'refused')
  const untouched = await held(store, atJa)
  assert.deepEqual([untouched.enabled, untouched.metadata], [true, undefined], 'nothing of the change was written')
  assert.equal(await store.add({ kind, content, taskKey: task, scope: 'site:zh', dedup: true }), atZh)
  assert.equal(await store.update(atJa, { scope: 'site:de' }), 'updated')
  assert.equal((await held(store, atJa)).scope, 'site:de')

  // Two that were added alike on purpose can still be changed.
  const twin = await store.add({ kind, content, taskKey: task, scope: 'site:zh' })
  assert.notEqual(twin, atZh)
  assert.equal(await store.update(twin, { enabled: false }), 'updated')
  assert.equal((await held(store, twin)).enabled, false)
  assert.equal(await store.update(twin, { scope: 'site:zh', content }), 'updated')
})

// ——— revisions ———

fact('the revision starts at one and moves on with every write', async (store) => {
  const kind = 'revision'
  const id = await store.add({ kind, content: 'a fact that will be edited' })
  assert.equal((await held(store, id)).revision, 1)
  assert.deepEqual((await store.list({ kind })).map((e) => e.revision), [1])
  assert.equal(await store.update(id, { enabled: false }), 'updated')
  assert.equal((await held(store, id)).revision, 2)
  assert.equal(await store.update(id, { content: 'edited' }, 2), 'updated')
  const edited = await held(store, id)
  assert.deepEqual([edited.revision, edited.content, edited.enabled], [3, 'edited', false])
  assert.equal(await store.add({ kind, content: 'edited', dedup: true }), id)
  assert.equal((await held(store, id)).revision, 3)

  const other = await store.add({ kind, content: 'the other fact' })
  assert.equal(await store.update(other, { content: 'edited' }), 'refused')
  assert.equal(await store.update(other, { content: 'edited' }, 1), 'refused')
  const untouched = await held(store, other)
  assert.deepEqual([untouched.revision, untouched.content], [1, 'the other fact'])
  assert.equal(await store.update(-1, { content: 'x' }, 1), 'not-found')
})

fact('an update on an old revision is stale and writes nothing', async (store) => {
  const kind = 'stale'
  const id = await store.add({ kind, content: 'first draft', metadata: { by: 'a' } })
  assert.equal(await store.update(id, { content: 'second draft' }), 'updated')
  assert.equal(await store.update(id, { content: 'my draft', enabled: false, kind: `${kind}-moved`, taskKey: 't', scope: 's', metadata: { by: 'b' } }, 1), 'stale')
  const kept = await held(store, id)
  assert.deepEqual([kept.revision, kept.content, kept.enabled, kept.kind, kept.taskKey, kept.scope, kept.metadata?.by], [2, 'second draft', true, kind, undefined, undefined, 'a'])
  assert.equal(await store.update(id, { content: 'x' }, 3), 'stale', 'one ahead of the entry is as stale')
  await store.add({ kind, content: 'taken' })
  assert.equal(await store.update(id, { content: 'taken' }, 1), 'stale', 'and that comes before what it would collide with')
  assert.equal(await store.update(id, { content: 'my draft' }, 2), 'updated')
  const entry = await held(store, id)
  assert.deepEqual([entry.revision, entry.content], [3, 'my draft'])
})

fact('of writers that race on one revision, exactly one wins', async (store) => {
  const id = await store.add({ kind: 'race', content: 'contested' })
  const outcomes = await times(8, (i) => store.update(id, { content: `writer ${i}` }, 1))
  assert.deepEqual([...outcomes].sort(), [...Array(7).fill('stale'), 'updated'])
  const entry = await held(store, id)
  assert.deepEqual([entry.revision, entry.content], [2, `writer ${outcomes.indexOf('updated')}`])
})

// ——— listing and searching ———

fact('a list is narrowed by kind and to what is enabled', async (store) => {
  const a = await store.add({ kind: 'glossary', content: 'term A', enabled: true })
  await store.add({ kind: 'glossary', content: 'term B', enabled: false })
  const b = await store.add({ kind: 'persona', content: 'be kind', enabled: true })
  assert.equal((await store.list({ kind: 'glossary' })).length, 2)
  assert.deepEqual(idsOf(await store.list({ kind: 'glossary', enabledOnly: true })), [a])
  const enabled = await store.list({ enabledOnly: true })
  assert.ok(idsOf(enabled).includes(a) && idsOf(enabled).includes(b))
  assert.ok(!enabled.some((e) => e.content === 'term B'))
})

fact('a list and a composition order kinds by UTF-8 byte', async (store) => {
  // In UTF-16 units the second of these comes first.
  const [bmp, astral] = ['Ａ', '\u{1F600}']
  const astralId = await store.add({ kind: astral, content: 'from beyond the plane', taskKey: 'order' })
  const bmpId = await store.add({ kind: bmp, content: 'inside the plane', taskKey: 'order' })
  assert.deepEqual(idsOf(await store.list({ taskKey: 'order' })), [bmpId, astralId])
  assert.deepEqual(idsOf(await store.forComposition('order', [])), [bmpId, astralId])
})

fact('a search of short words finds an entry holding one as well as the one with the phrase', async (store) => {
  const taskKey = 'short-words'
  await store.add({ kind: 'glossary', content: '配偶 客户 备注', taskKey })
  await store.add({ kind: 'glossary', content: '客户资料', taskKey })
  assert.equal((await store.search('配偶 客户', { taskKey })).length, 2)
})

fact('a short search folds case beyond ASCII', async (store) => {
  const taskKey = 'fold-case'
  await store.add({ kind: 'glossary', content: 'да, конечно', taskKey })
  await store.add({ kind: 'glossary', content: 'unrelated entry', taskKey })
  assert.deepEqual((await store.search('Да', { taskKey })).map((e) => e.content), ['да, конечно'])
})

fact('a search ignores punctuation at the edge of a word', async (store) => {
  const taskKey = 'edge-punctuation'
  await store.add({ kind: 'glossary', content: 'my spouse is Alice', taskKey })
  await store.add({ kind: 'glossary', content: 'rollbacks must page the on-call', taskKey })
  assert.ok((await store.search('Who is the spouse?', { taskKey })).some((e) => e.content === 'my spouse is Alice'))
})

fact('a composition takes more scopes than a statement has parameters', async (store) => {
  const taskKey = 'wide'
  const id = await store.add({ kind: 'note', content: 'applies to the last scope', taskKey, scope: 'scope-39999' })
  const elsewhere = await store.add({ kind: 'note', content: 'applies to another scope', taskKey, scope: 'elsewhere' })
  const composed = idsOf(await store.forComposition(taskKey, Array.from({ length: 40_000 }, (_, i) => `scope-${i}`)))
  assert.ok(composed.includes(id))
  assert.ok(!composed.includes(elsewhere))
})

// ——— the same thing said again ———

fact('adding the same again returns the entry there is, if that was asked for', async (store) => {
  const [taskKey, scope] = ['source-study', 'site:1']
  const same = { kind: 'confirmed', content: 'the price selector is .price', taskKey, scope }
  const first = await store.add({ ...same, dedup: true })
  assert.equal(await store.add({ ...same, dedup: true }), first)
  assert.equal((await store.list({ kind: 'confirmed', taskKey, scope })).length, 1)
  assert.notEqual(await store.add({ ...same, scope: `${scope}-b`, dedup: true }), first)
  assert.notEqual(await store.add({ ...same, kind: 'pitfall', dedup: true }), first)
  assert.notEqual(await store.add(same), first)
  assert.equal((await store.list({ kind: 'confirmed', taskKey, scope })).length, 2)
})

fact('a list is narrowed by scope', async (store) => {
  const taskKey = 'opt'
  const zh = await store.add({ kind: 'glossary', content: 'zh term', taskKey, scope: 'site:zh' })
  await store.add({ kind: 'glossary', content: 'ja term', taskKey, scope: 'site:ja' })
  await store.add({ kind: 'glossary', content: 'any lang', taskKey })
  const offZh = await store.add({ kind: 'glossary', content: 'off', enabled: false, taskKey, scope: 'site:zh' })
  assert.deepEqual(sorted(await store.list({ taskKey, scope: 'site:zh' })), [zh, offZh], 'without what holds in every scope')
  assert.equal((await store.list({ taskKey, scope: 'site:zh', enabledOnly: true })).length, 1)
  assert.equal((await store.list({ taskKey })).length, 4)
})

fact('what is the same is told by case', async (store) => {
  const taskKey = 'dedup-case'
  const same = { kind: 'confirmed', content: 'the selector is .price', taskKey, dedup: true }
  const exact = await store.add(same)
  assert.notEqual(await store.add({ ...same, content: 'The Selector is .price' }), exact)
  assert.notEqual(await store.add({ ...same, kind: 'Confirmed' }), exact)
  assert.notEqual(await store.add({ ...same, taskKey: taskKey.toUpperCase() }), exact)
  assert.equal(await store.add(same), exact)
})

fact('adding the same several times at once settles on one entry', async (store) => {
  const same = { kind: 'confirmed', content: 'raced fact', taskKey: 'dedup-race', dedup: true }
  const ids = await times(8, () => store.add(same))
  const settled = await store.add(same)
  assert.equal(await store.add(same), settled)
  assert.equal(settled, Math.min(...ids))
  const { length } = await store.list({ kind: 'confirmed', taskKey: same.taskKey })
  assert.ok(length >= 1 && length <= ids.length)
})

// ——— metadata ———

fact('metadata round trips, is replaced as a whole and is cleared by an empty one', async (store) => {
  const kind = 'meta'
  const withMeta = await store.add({ kind, content: 'body one', metadata: { author: 'jo', lang: 'zh' } })
  const noMeta = await store.add({ kind, content: 'body two' })
  const metadataOf = async (id: number) => (await held(store, id)).metadata
  assert.deepEqual({ ...await metadataOf(withMeta) }, { author: 'jo', lang: 'zh' })
  assert.equal(await metadataOf(noMeta), undefined)
  const tricky = await store.add({ kind, content: 'body three', metadata: { note: 'say "灵台" — ok' } })
  assert.equal((await metadataOf(tricky))?.note, 'say "灵台" — ok')

  assert.equal(await store.update(withMeta, { metadata: { lang: 'ja', region: 'jp' } }), 'updated')
  assert.deepEqual({ ...await metadataOf(withMeta) }, { lang: 'ja', region: 'jp' })
  assert.equal((await held(store, withMeta)).content, 'body one')
  assert.equal(await store.update(withMeta, { content: 'body one edited' }), 'updated')
  assert.equal((await metadataOf(withMeta))?.lang, 'ja')
  assert.equal(await store.update(withMeta, { metadata: {} }), 'updated')
  assert.equal(await metadataOf(withMeta), undefined)

  const fact = { kind: 'confirmed', content: 'fact body', taskKey: kind, dedup: true }
  const first = await store.add({ ...fact, metadata: { a: '1' } })
  assert.equal(await store.add({ ...fact, metadata: { a: '2' } }), first, 'it is no part of what makes two the same')
  assert.equal((await metadataOf(first))?.a, '1')
})

fact('a filter by metadata matches every pair', async (store) => {
  const taskKey = 'mfilter'
  const add = (content: string, metadata?: Record<string, string>) => store.add({ kind: 'glossary', content: `the encryption key ${content}`, taskKey, ...(metadata && { metadata }) })
  const zhTerm = await add('alpha', { lang: 'zh', role: 'term' })
  const zhOnly = await add('beta', { lang: 'zh' })
  const jaTerm = await add('gamma', { lang: 'ja', role: 'term' })
  await add('delta')
  assert.deepEqual(idsOf(await store.list({ taskKey, metadata: { lang: 'zh', role: 'term' } })), [zhTerm])
  assert.deepEqual(sorted(await store.list({ taskKey, metadata: { lang: 'zh' } })), [zhTerm, zhOnly])
  assert.deepEqual(await store.list({ taskKey, metadata: { lang: 'de' } }), [])
  assert.deepEqual(sorted(await store.search('encryption', { taskKey, metadata: { role: 'term' } })), [zhTerm, jaTerm])
  assert.equal((await store.list({ taskKey })).length, 4)
  assert.equal((await store.list({ taskKey, metadata: {} })).length, 4)
})

fact('a search matches the content, together with the filters', async (store) => {
  const taskKey = 'search'
  const byContent = await store.add({ kind: 'glossary', content: 'the data encryption key wraps secrets', taskKey })
  const inNotes = await store.add({ kind: 'notes', content: 'rotate the encryption schedule quarterly', taskKey })
  const disabled = await store.add({ kind: 'glossary', content: 'legacy encryption note', enabled: false, taskKey })
  const scoped = await store.add({ kind: 'glossary', content: 'scoped encryption fact', taskKey, scope: 'site:a' })
  await store.add({ kind: 'glossary', content: 'unrelated parsing fact', taskKey })
  await store.add({ kind: 'glossary', content: 'encryption fact of another task', taskKey: `${taskKey}-other` })
  assert.deepEqual(sorted(await store.search('encryption', { taskKey })), [byContent, inNotes, disabled, scoped])
  assert.deepEqual(sorted(await store.search('encryption', { taskKey, enabledOnly: true })), [byContent, inNotes, scoped])
  assert.deepEqual(sorted(await store.search('encryption', { kind: 'glossary', taskKey })), [byContent, disabled, scoped])
  assert.deepEqual(idsOf(await store.search('encryption', { taskKey, scope: 'site:a' })), [scoped])
  assert.equal((await store.search('encryption', { taskKey, limit: 1 })).length, 1)
  assert.deepEqual(await store.search('   ', { taskKey }), [])
  assert.deepEqual(await store.search('zzz-not-there', { taskKey }), [])
})

fact('a search matches any term of a query of several words', async (store) => {
  const taskKey = 'search-multi'
  const shared = await store.add({ kind: 'glossary', content: 'rotate the encryption schedule quarterly', taskKey })
  await store.add({ kind: 'glossary', content: 'an unrelated note about parsing', taskKey })
  assert.deepEqual(idsOf(await store.search('encryption cadence', { taskKey })), [shared])
  assert.deepEqual(await store.search('zzz nothing', { taskKey }), [])
})

fact('a search matches a Chinese query without spaces', async (store) => {
  const taskKey = 'search-zh'
  const spouse = await store.add({ kind: 'glossary', content: '用户的配偶是爱丽丝', taskKey })
  await store.add({ kind: 'glossary', content: '回滚必须通知值班人员', taskKey })
  assert.deepEqual(idsOf(await store.search('爱丽丝是谁', { taskKey })), [spouse])
})

fact('a search finds a Chinese entry by a part of it, down to two characters', async (store) => {
  const taskKey = 'search-cjk'
  const id = await store.add({ kind: 'glossary', content: '灵台是数据加密密钥的管理平台', taskKey })
  assert.ok(idsOf(await store.search('加密密钥', { taskKey })).includes(id))
  assert.ok(idsOf(await store.search('平台', { taskKey })).includes(id))
})

fact('a limit of zero or less returns nothing', async (store) => {
  const taskKey = 'limit'
  await store.add({ kind: 'glossary', content: 'an ab entry worth finding', taskKey })
  for (const limit of [0, -1]) {
    assert.deepEqual(await store.list({ taskKey, limit }), [])
    assert.deepEqual(await store.search('finding', { taskKey, limit }), [])
    assert.deepEqual(await store.search('ab', { taskKey, limit }), [])
  }
  assert.equal((await store.list({ taskKey, limit: undefined })).length, 1)
})

fact('a removed entry is gone', async (store) => {
  const id = await store.add({ kind: 'k', content: 'gone soon', metadata: { a: '1' } })
  assert.equal(await store.remove(id), true)
  assert.equal(await store.get(id), undefined)
  assert.equal(await store.remove(id), false)
})

fact('a composition has what holds in a task and its scopes, and what holds everywhere', async (store) => {
  const [translation, other] = ['translation', 'metadata']
  const zh = await store.add({ kind: 'glossary', content: 'zh term', taskKey: translation, scope: 'lang:zh' })
  const anywhere = await store.add({ kind: 'glossary', content: 'any lang', taskKey: translation })
  const meta = await store.add({ kind: 'rules', content: 'meta rule', taskKey: other })
  const disabled = await store.add({ kind: 'glossary', content: 'off', enabled: false, taskKey: translation, scope: 'lang:zh' })
  const universal = await store.add({ kind: 'persona', content: 'be terse' })
  assert.deepEqual(sorted(await store.forComposition(translation, ['lang:zh'])), [zh, anywhere, universal])
  assert.deepEqual(sorted(await store.forComposition(translation, [])), [zh, anywhere, universal], 'no scope is no filter')
  assert.deepEqual(sorted(await store.forComposition(translation, ['lang:ja'])), [anywhere, universal])
  assert.deepEqual(sorted(await store.forComposition(other, [])), [meta, universal])
  assert.ok(idsOf(await store.forComposition(translation, ['lang:zh'], false)).includes(disabled))
  assert.deepEqual(sorted(await store.list({ taskKey: translation })), [zh, anywhere, disabled], 'where a list has only the task itself')
})
