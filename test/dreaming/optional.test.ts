import assert from 'node:assert/strict'
import { test } from 'node:test'
import { night } from '../../scripts/night.ts'
import { days, nights } from '../../scripts/nights.ts'
import { fileCurated, memoryCurated, sqliteStores, type CuratedStore } from '../../src/index.ts'
import { postgresStores } from '../../src/postgres.ts'
import { dreamJournal, keyOf, outputsOf } from '../../src/dreaming/index.ts'
import { folder } from '../help.ts'
import { clientOf, startPostgres } from '../stores/postgres-client.ts'
import { bytes, classic, fixture, hunch, lesson, link, place, row, topic } from './provider.ts'

test('night comparison counts flags and usage including the failed attempt', async () => {
  for (const enabled of [false, true]) {
    const replies = ['bad', JSON.stringify({ changes: [topic('Not stated (record 2)'), topic('denied')] }),
      JSON.stringify({ checks: [row, { ...row, id: 2, contradicts: true }] })]
    const report = await night(async () => ({ text: replies.shift(), usage: { inputTokens: 10, outputTokens: 3, cacheReadTokens: 2 } }), enabled, enabled)
    assert.equal(report.proposals.invalid, 1)
    assert.equal(report.proposals.invalidJson, 1)
    assert.equal(report.checks.requested, enabled ? 2 : 0)
    assert.equal(report.proposals.recovered, Number(enabled))
    assert.equal(report.usage.input, enabled ? 30 : 10)
    assert.deepEqual([report.gapFlags, report.numberFlags, report.rejectedByCheck], Array(3).fill(Number(enabled)))
    assert.equal(report.usage.usd, null)
  }
})

test('night comparison distinguishes an unreadable check from a refusal', async () => {
  for (const enabled of [false, true]) {
    const replies = [JSON.stringify({ changes: [topic('a new claim')] }), '{', JSON.stringify({ checks: [row] })]
    const report = await night(async () => replies.shift()!, false, enabled)
    assert.equal(report.checks.invalidJson, 1)
    assert.equal(report.checks.recovered, Number(enabled))
    assert.equal(report.rejectedByCheck, 0)
    assert.equal(report.unverified, Number(!enabled))
  }
})

test('three nights read each day once and keep what they apply', async () => {
  const seen: string[] = []
  const report = await nights(async prompt => {
    seen.push(prompt.user)
    return JSON.stringify({ changes: seen.length === 1 ? [topic('Tent and table')] : [] })
  }, { windowSize: 60, check: false, instructions: 'standalone' })
  assert.deepEqual(report.nights.map(n => [n.day, n.changes.length, n.calls.length, n.deferred.length]), [[1, 1, 1, 0], [2, 0, 1, 0], [3, 0, 1, 0]])
  assert.equal(report.standing.length, days.flatMap(([, lines]) => lines).length + 1)
  for (const [i, [, [first]]] of days.entries()) assert.equal(seen.findIndex(user => user.includes(JSON.stringify(first))), i)
})

test('a malformed proposal and an unreadable review each get just one correction', async () => {
  const { provider, journal, add, book, read } = await fixture()
  provider.propose({ kind: 'topic', text: 'missing evidence' })
  provider.propose(topic('queue hunch'))
  provider.check(hunch)
  const guess = await journal.dream(book, { ...classic, retryInvalid: true, explainRejections: true })
  assert.equal(guess.rejected![0]!.callIndex, 0)
  assert.equal(guess.after.changes[0]!.callIndex, 1)
  assert.ok(await journal.apply(guess))
  await add('queue hunch confirmed')
  provider.propose()
  provider.verdicts.push('bad', JSON.stringify({ reviews: [{ target: 1, source: 1, outcome: 'confirmed' }] }))
  const review = await journal.dream(book, { ...classic, retryInvalid: true })
  assert.equal(provider.reviews.length, 2)
  assert.equal(review.after.changes[0]!.callIndex, 2)
  assert.ok(await journal.apply(review))
  assert.equal((await read()).score().confirmed, 1)
})

test('standalone changes only the proposal wording and uses the existing budget', async () => {
  const { provider, journal, book } = await fixture()
  for (const instructions of ['current', 'standalone'] as const) {
    provider.propose(lesson)
    await journal.dream(book, { ...classic, instructions, check: 'hard' })
  }
  const [a, b] = provider.calls
  assert.equal(a!.schema, b!.schema)
  assert.equal(a!.user, b!.user)
  assert.ok(b!.system.startsWith(a!.system))
  assert.match(b!.system, /Never write a\s+passage number/)
  assert.match(b!.system, /Never write that something is not said/)
  assert.deepEqual(provider.checks[0], provider.checks[1])
  const limited = await journal.dream(book, { ...classic, instructions: 'standalone', maxPromptBytes: bytes(a!) + 5 })
  assert.equal(limited.after.calls.length, 0)
  assert.equal(limited.after.skippedSources, 2)
})

test('retry charges both attempts, keeps the original data and corrects the right call indices', async () => {
  const { provider, journal, book, read } = await fixture()
  provider.replies.push('{')
  provider.propose(lesson)
  provider.judgments.push({ text: '{"checks":[]}', provider: 'small', usage: { inputTokens: 12, outputTokens: 3, cacheReadTokens: 2 } })
  const plan = await journal.dream(book, { retryInvalid: true })
  assert.deepEqual(plan.after.calls.map(c => c.status), ['invalid-response','readable','invalid-response','readable'])
  assert.equal(plan.after.changes[0]?.callIndex, 1)
  assert.equal(plan.after.skippedSources, 0)
  for (const [first, second] of [provider.calls, provider.checks]) {
    assert.equal(first!.user, second!.user)
    assert.equal(first!.schema, second!.schema)
    assert.match(second!.system, /previous response was invalid/)
  }
  assert.match(provider.calls[1]!.system, /Invalid JSON/)
  assert.match(provider.checks[1]!.system, /id 1.*2 support arrays/)
  assert.ok(await journal.apply(plan))
  assert.equal((await read()).active!.calls[2]!.usage!.inputTokens, 12)
})

test('a repaired check cannot overturn a refusal or lose a valid row', async () => {
  const { provider, journal, book } = await fixture()
  provider.propose(topic('first'), topic('second'), topic('third'))
  provider.check({ ...row, contradicts: true }, { ...row, id: 2 }, { ...row, id: 3 }, { ...row, id: 3 })
  provider.check(row, { ...row, id: 3 })
  const plan = await journal.dream(book, { retryInvalid: true, explainRejections: true })
  assert.deepEqual(plan.after.changes.map(c => c.text), ['second','third'])
  assert.match(plan.rejected![0]!.detail, /contradiction/)
  assert.equal(plan.after.calls.length, 3)
  assert.equal(plan.after.skippedSources, 0)
})

test('a second check is told of every claim that has none', async () => {
  const { provider, journal, book } = await fixture()
  provider.propose(topic('first'), topic('second. And more'), topic('third'))
  provider.check({ ...row, id: 2 })
  provider.check({ ...row, id: 1 }, { ...row, id: 2, support: [[1], [2]] }, { ...row, id: 3 })
  const plan = await journal.dream(book, { retryInvalid: true })
  assert.match(provider.checks[1]!.system, /id 1 with 1 support arrays using sources 1 to 2, id 2 with 2 support arrays using sources 1 to 2, id 3 with 1/)
  assert.deepEqual(plan.after.changes.map(c => c.text), ['first', 'second. And more', 'third'])
})

test('a negative check is final, and invalid fold checks cannot delete anything', async () => {
  const { provider, journal, book, read } = await fixture()
  for (const check of [{ ...row, wrongSpeaker: true }, { ...row, kept: [1] }]) {
    provider.propose(topic('claim'))
    provider.check(check)
    const plan = await journal.dream(book, { retryInvalid: true, deleteOriginals: true })
    assert.equal(plan.after.calls.length, 2)
    assert.equal(await journal.apply(plan), false)
  }
  provider.propose(topic('claim'))
  provider.check()
  provider.check()
  const failed = await journal.dream(book, { retryInvalid: true, deleteOriginals: true })
  assert.equal(failed.after.calls.length, 3)
  assert.equal(failed.after.skippedSources, 2)
  assert.equal(await journal.apply(failed), false)
  assert.equal((await read()).sources.length, 2)
})

test('retry respects maxCalls and byte limits, cancellation and provider failures', async () => {
  const { provider, book, journal, settings } = await fixture()
  provider.replies.push('bad', 'bad', 'bad', 'bad')
  const first = await journal.dream(book, { ...classic, retryInvalid: true, maxCalls: 1 })
  assert.equal(first.after.calls.length, 1)
  const second = await journal.dream(book, { ...classic, retryInvalid: true, maxPromptBytes: bytes(provider.calls[0]!) + 8 })
  assert.equal(second.after.calls.length, 1)
  const third = await journal.dream(book, { ...classic, retryInvalid: true })
  assert.equal(third.after.calls.length, 2)
  assert.equal(third.after.skippedSources, 2)
  const failure = dreamJournal({ ...settings, ask: async () => ({ failure: 'refused' }) })
  assert.equal((await failure.dream(book, { retryInvalid: true })).after.calls.length, 1)
  const stop = new AbortController()
  let calls = 0
  const cancel = dreamJournal({ ...settings, ask: async () => { calls++; stop.abort(new Error('stopped')); return 'bad' } })
  await assert.rejects(cancel.dream(book, { retryInvalid: true }, stop), /stopped/)
  assert.equal(calls, 1)
})

test('rejection details identify the original rows and stay out of stored history', async () => {
  const { provider, journal, book, notes, propose } = await fixture()
  assert.ok(!('rejected' in await propose(topic('wrong', 0))))
  const offers = [topic('wrong', 0), topic('alone', 1), topic('twice', 1, 1), topic('denied'), topic('new'), topic('new')]
  provider.propose(...offers)
  provider.check({ ...row, misattributed: true }, { ...row, id: 2 }, { ...row, id: 3 })
  const plan = await journal.dream(book, { explainRejections: true })
  assert.equal(plan.after.calls[0]!.rejected, 5)
  assert.deepEqual(plan.rejected!.map(r => r.why), ['form','evidence','evidence','check','there'])
  for (const r of plan.rejected!) {
    assert.equal(r.callIndex, 0)
    assert.deepEqual(r.proposal, offers[r.rowIndex])
  }
  assert.match(plan.rejected![1]!.detail, /two sources/)
  assert.match(plan.rejected![3]!.detail, /misattribution/)
  assert.equal(plan.select([0]).rejected, plan.rejected)
  assert.ok(await journal.apply(plan))
  assert.doesNotMatch((await notes.get(book))!.content, /denied|misattribution/)
})

for (const backend of ['memory', 'files', 'sqlite', 'postgres']) test(backend + ' puts away only the dreams over an edit and reads the rest of their sources again', async t => {
  let notes: CuratedStore
  t.after(async () => { if (sqlite) sqlite.close(); else await notes?.close?.(); await pg?.close() })
  const pg = backend === 'postgres' ? await startPostgres() : undefined
  const sqlite = backend === 'sqlite' ? sqliteStores(':memory:') : undefined
  notes = pg ? postgresStores(clientOf(pg)).curated : sqlite?.curated ?? (backend === 'files' ? fileCurated(folder(t)) : memoryCurated())
  const { provider, settings, journal, book, read } = await fixture(['Blue queue','Red queue','Third source','Fourth source'], { notes, selectiveInvalidation: true })
  provider.replies.push('bad')
  provider.propose(lesson, { ...link, use: undefined }, topic('independent', 3, 4), topic('one source', 1))
  const plan = await journal.dream(book, { ...classic, retryInvalid: true, instructions: 'standalone', explainRejections: true })
  assert.equal(plan.rejected!.length, 1)
  assert.ok(await journal.apply(plan.select([0,1,2],[0])))
  const before = await read(), [one, two] = before.sources.map(s => s.key)
  assert.deepEqual(before.context, [lesson.text])
  await notes.update(Number(one!.slice(5)), { content: 'Blue changed' }, before.sources[0]!.revision)
  assert.equal((await dreamJournal({ ...settings, selectiveInvalidation: false }).read(book)).stale, true)
  const revised = await read()
  assert.equal(revised.stale, false)
  assert.deepEqual(revised.context, [])
  assert.deepEqual(outputsOf(revised.active!).map(d => [d.text, d.evidence.length]), [['independent', 2]])
  for (const lens of ['lookup', 'wander']) {
    const page = await (await revised.build()).recall({ ...place, query: 'Jobs use queue', lens, detail: 'full' })
    assert.ok(page.items.every(i => i.content !== lesson.text))
  }
  assert.deepEqual((await journal.dream(book)).after.deferred, [one, two])
  assert.equal(await journal.apply(plan), false)
  provider.propose(topic('after edit'))
  const again = await journal.dream(book, {})
  assert.match(provider.calls.at(-1)!.user, /Blue changed.*Red queue/)
  assert.ok(await journal.apply(again))
  const saved = await read()
  assert.deepEqual(saved.active!.retained.map(d => d.text), ['independent'])
  assert.deepEqual(saved.active!.changes.map(d => d.text), ['after edit'])
  assert.deepEqual(saved.active!.deferred, [])
  assert.ok(await journal.undo(book, saved.headId!, saved.revision))
  assert.deepEqual(outputsOf((await read()).active!).map(d => d.text), ['independent'])
  assert.deepEqual((await journal.dream(book)).after.deferred, [one, two])
})

/** The numbers under which a full window shows these texts. */
async function numbers({ provider, journal, book }: Awaited<ReturnType<typeof fixture>>) {
  provider.propose()
  await journal.dream(book, classic)
  const rows = JSON.parse(provider.calls.at(-1)!.user) as { source: number; text: string }[]
  return (...texts: string[]) => texts.map(text => rows.find(r => r.text === text)!.source)
}
const selective = { selectiveInvalidation: true }

test('what was made of a dream goes with it, and what rests on other sources stays', async () => {
  const fixed = await fixture(['one', 'two', 'three', 'four'], selective), { journal, book, notes, read, add, propose } = fixed
  assert.ok(await journal.apply(await propose(topic('base'), topic('other', 3, 4))))
  const five = `note/${await add('five')}`, at = await numbers(fixed)
  assert.ok(await journal.apply(await propose(topic('child', ...at('base', 'five')), topic('cousin', ...at('other', 'five')))))
  await notes.update(1, { content: 'one, corrected' }, 1)
  const left = await read()
  assert.deepEqual(outputsOf(left.active!).map(d => d.text), ['other', 'cousin'])
  assert.deepEqual((await journal.dream(book)).after.deferred, ['note/1', 'note/2', five])
  await notes.remove(1)
  assert.deepEqual((await journal.dream(book)).after.deferred, ['note/2', five])
})

test('a guess stands without its confirmation, and after a lost correction its sources are read again', async () => {
  for (const outcome of ['confirmed', 'corrected']) {
    const { provider, journal, book, notes, read, add, propose } = await fixture(undefined, selective)
    provider.check(hunch)
    assert.ok(await journal.apply(await propose(topic('hunch'))))
    const id = await add('later')
    provider.verdicts.push(JSON.stringify({ reviews: [{ target: 1, source: 1, outcome }] }))
    assert.ok(await journal.apply(await propose()))
    assert.equal((await read()).score()[outcome as 'confirmed'], 1)
    await notes.remove(id)
    const left = await read()
    assert.equal(left.score().open, 1)
    assert.equal(outputsOf(left.active!).length, Number(outcome === 'confirmed'))
    assert.deepEqual((await journal.dream(book)).after.deferred, outcome === 'confirmed' ? [] : ['note/1', 'note/2'])
  }
})

test('a verdict of the host goes with its guess and not with an original in its words', async () => {
  const { provider, journal, notes, read, add, propose } = await fixture(undefined, selective)
  provider.check(hunch)
  const claim = topic('hunch')
  assert.ok(await journal.apply(await propose(claim)))
  assert.ok(await journal.apply((await read()).review(keyOf(claim), 'confirmed', 'yes')))
  await add('yes')
  assert.equal((await read()).score().confirmed, 1)
  await notes.remove(1)
  assert.deepEqual((await read()).score(), { confirmed: 0, corrected: 0, open: 0 })
})

test('a dream waiting to be made anew is left to its sources once one of them changed', async () => {
  const fixed = await fixture(['one', 'two', 'three'], selective), { journal, book, notes, read, add, propose } = fixed
  assert.ok(await journal.apply(await propose(topic('base'))))
  const first = await numbers(fixed)
  assert.ok(await journal.apply(await propose(topic('child', ...first('base', 'three')))))
  const four = `note/${await add('four')}`, at = await numbers(fixed), [revises] = at('base')
  assert.ok(await journal.apply(await propose({ ...topic('revision', ...at('base', 'four')), revises })))
  assert.equal((await read()).active!.rebuilds.length, 1)
  await notes.update(3, { content: 'three, corrected' }, 1)
  const left = await read()
  assert.deepEqual(outputsOf(left.active!).map(d => d.text), ['revision'])
  assert.deepEqual(left.active!.rebuilds, [])
  assert.deepEqual((await journal.dream(book)).after.deferred, ['note/1', 'note/2', 'note/3', four])
})

test('a folded dream comes back when its revision goes, for its originals are deleted', async () => {
  const fixed = await fixture(['one', 'two'], selective), { provider, journal, book, notes, read, add, propose } = fixed
  provider.propose({ ...lesson, text: 'fold' })
  const fold = await journal.dream(book, { ...classic, deleteOriginals: true })
  assert.ok(await journal.apply(fold.select([0], [0])))
  assert.deepEqual((await read()).entries.map(e => e.text), ['fold'])
  const id = await add('three'), at = await numbers(fixed), [revises] = at('fold')
  assert.ok(await journal.apply(await propose({ ...topic('revision', ...at('fold', 'three')), revises })))
  assert.deepEqual(outputsOf((await read()).active!).map(d => d.text), ['revision'])
  await notes.update(id, { content: 'three, corrected' }, 1)
  const left = await read(), [back] = outputsOf(left.active!)
  assert.deepEqual(left.entries.map(e => e.text), ['three, corrected', 'fold'])
  assert.deepEqual([left.context, back!.origin], [[], fold.after.id])
  await assert.rejects(journal.setContext(book, left.revision, [keyOf(back!)]), /proposed rules/)
  assert.ok(await journal.apply(await propose(topic('anew'))))
  const saved = await read()
  assert.deepEqual(outputsOf(saved.active!).map(d => d.text), ['fold', 'anew'])
  assert.ok(await journal.setContext(book, saved.revision, [keyOf(back!)]))
  assert.deepEqual((await read()).context, ['fold'])
})

test('an unusable verdict on a link alone asks for nothing, and none is waited for in a correction', async () => {
  const { provider, journal, book } = await fixture()
  const split = { ...row, id: 2, support: [[1], [2]] }
  provider.propose(topic('claim'), link)
  provider.check(row, split)
  const one = await journal.dream(book, { retryInvalid: true })
  assert.deepEqual(one.after.calls.map(c => c.status), ['readable', 'readable'])
  provider.propose(topic('claim'), link)
  provider.check({ ...row, support: [] }, split)
  provider.check(row, split)
  const two = await journal.dream(book, { retryInvalid: true })
  assert.deepEqual(two.after.calls.map(c => c.status), ['readable', 'invalid-response', 'readable'])
  for (const { after } of [one, two]) {
    assert.deepEqual(after.changes.map(c => c.kind), ['topic', 'link'])
    assert.equal(after.skippedSources, 0)
  }
  provider.propose(topic('claim'), link)
  provider.judgments.push('bad')
  provider.check(row, { ...split, contradicts: true })
  assert.deepEqual((await journal.dream(book, { retryInvalid: true })).after.changes.map(c => c.kind), ['topic'])
})
