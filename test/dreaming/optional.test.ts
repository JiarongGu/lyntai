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

for (const backend of ['memory', 'files', 'sqlite', 'postgres']) test(backend + ' removes only stale citations and hides unsupported dreams', async t => {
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
  const before = await read()
  const [one, two] = before.sources.map(s => Number(s.key.slice(5)))
  await notes.update(one!, { content: 'Blue changed' }, before.sources[0]!.revision)
  const old = await dreamJournal({ ...settings, selectiveInvalidation: false }).read(book)
  assert.equal(old.stale, true)
  const revised = await read()
  assert.equal(revised.stale, false)
  assert.deepEqual(revised.context, [lesson.text])
  assert.deepEqual(outputsOf(revised.active!).map(d => [d.text, d.evidence.length]), [[lesson.text, 1], ['independent', 2]])
  assert.deepEqual(revised.entries.find(e => e.change?.text === lesson.text)?.sources, ['note/' + two])
  const page = await (await revised.build()).recall({ ...place, query: 'Jobs', lens: 'lookup', detail: 'full', limit: 1 })
  assert.equal(page.items[0]?.content, 'Red queue')
  const pending = await journal.dream(book)
  assert.ok(pending.after.deferred.includes('note/' + one))
  await notes.remove(two!)
  assert.equal(await journal.apply(plan), false)
  const gone = await read()
  assert.deepEqual(gone.context, [])
  assert.deepEqual(outputsOf(gone.active!).map(d => d.text), ['independent'])
  provider.propose(topic('after edit'))
  const next = await journal.dream(book, classic)
  assert.ok(await journal.apply(next))
  const saved = await read()
  assert.deepEqual(saved.active!.retained.map(d => d.text), ['independent'])
  assert.ok(await journal.undo(book, saved.headId!, saved.revision))
  assert.deepEqual(outputsOf((await read()).active!).map(d => d.text), ['independent'])
})

test('a surviving intuition is reviewable and folded sources stay folded', async () => {
  const { journal, book, notes, read, propose, provider } = await fixture(undefined, { selectiveInvalidation: true })
  provider.check(hunch)
  const claim = topic('hunch')
  assert.ok(await journal.apply(await propose(claim)))
  await notes.remove(1)
  assert.ok(await journal.apply((await read()).review(keyOf(claim), 'confirmed', 'yes')))
  assert.equal((await read()).score().confirmed, 1)
  const fold = await fixture(undefined, { selectiveInvalidation: true })
  fold.provider.propose(topic('fold'))
  assert.ok(await fold.journal.apply(await fold.journal.dream(fold.book, { ...classic, deleteOriginals: true })))
  assert.equal((await fold.read()).entries[0]?.text, 'fold')
  assert.equal(await journal.undo(book, (await read()).headId!, (await read()).revision), true)
})
