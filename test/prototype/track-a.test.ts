import assert from 'node:assert/strict'
import { test } from 'node:test'
import { memoryCurated, type CuratedStore } from '../../src/index.ts'
import { apr, city, eachStore, feb, field, jan, jun, mar, may, now, paris, recording, street, zip, type Profile } from './catalog.ts'
import { metadata, overCurated, task, type Field } from './profile.ts'

// ProfileTrackA. Each probe starts with a new catalog. The deliberately flawed projections below
// must fail the probe for the property they violate.
type Check = (profile: Profile, store: CuratedStore, verbs: string[]) => Promise<void>
const questions = new Set<string>(), buckets = new Set<string>()
const checks = new Map<string, Check>()
function probe(group: string, question: string, check: Check) {
  assert.ok(!questions.has(question))
  buckets.add(group)
  questions.add(question)
  checks.set(question, check)
  eachStore(group + ' ' + question.replaceAll('-', ' '), async (_, store) => {
    const { profile, verbs } = recording(store)
    await check(profile, store, verbs)
  })
}

const read = async (o: Profile, f = city, at = now) => (await o.read(f, at)).current
const value = async (o: Profile, f = city, at = now) => (await read(o, f, at))?.value
const history = async (o: Profile, f = city) => (await o.history(f)).map(c => c.value)
const archive = () => overCurated(memoryCurated())
const old = field('home_city'), u2 = field(city.field, 'u2')
const name = (i: number) => 'f.' + String(i).padStart(2, '0')
const range = (n: number) => Array.from({ length: n }, (_, i) => i)
async function move(o: Profile, f = city) {
  const before = await o.set(f, 'Paris', jan, 'chat:1')
  assert.equal(await o.correct(f, 'Berlin', mar, 'chat:2', before.handle), 'applied')
  return before
}
async function next(o: Profile, text = 'Lyon', at = may) {
  assert.equal(await o.correct(city, text, at, 'chat:3', (await read(o))!.handle), 'applied')
}
async function unchanged(o: Profile, work: () => Promise<unknown>, subject = 'u1') {
  const before = await o.fingerprint(subject)
  await work()
  assert.equal(await o.fingerprint(subject), before)
}
async function race(o: Profile, f: Field, values: string[]) {
  const { handle } = await o.set(f, 'Paris', jan, 'chat:1')
  const results = await Promise.all(values.map((v, i) => o.correct(f, v, mar, 'chat:' + (values.length === 2 ? i + 2 : i), handle)))
  assert.equal(results.filter(r => r === 'applied').length, 1)
  assert.equal(results.filter(r => r === 'stale').length, values.length - 1)
  const after = await o.read(f, now)
  assert.equal(after.current?.value, values[results.indexOf('applied')])
  assert.deepEqual(after.rivals, [])
  assert.equal((await o.history(f)).length, 2)
}

probe('exact-reads', 'set-then-read', async (o) => {
  await paris(o)
  await o.set(zip, '75001', jan, 'chat:1')
  const { current, rivals } = await o.read(city, now)
  assert.deepEqual([current?.value, current?.source, current?.from, current?.end, rivals], ['Paris', 'chat:1', jan, undefined, []])
  assert.equal(await value(o, zip), '75001')
})

probe('exact-reads', 'an-unset-field-reads-nothing', async (o) => {
  await paris(o)
  const never = field('address.country')
  assert.equal(await read(o, never), undefined)
  assert.equal(await o.asOf(never, now), undefined)
  assert.deepEqual(await o.history(never), [])
  assert.equal(await read(o, city, jan - 86_400_000), undefined)
})

probe('exact-reads', 'neighbouring-field-ids-do-not-bleed', async (o) => {
  const ids = ['address', 'address.city', 'address.cit', 'address.city.old', 'Address.City', 'address.city ']
  for (const id of ids) await o.set(field(id), 'value ' + id, jan, 'chat:1')
  for (const id of ids) assert.equal(await value(o, field(id)), 'value ' + id)
})

probe('exact-reads', 'sixty-fields-all-read-exactly', async (o) => {
  for (const i of range(60)) await o.set(field(name(i)), 'value ' + i, jan, 'chat:1')
  for (const i of range(60)) assert.equal(await value(o, field(name(i))), 'value ' + i)
})

probe('exact-reads', 'awkward-values-round-trip', async (o) => {
  const values = ['Zürich — 東京', 'line one\nline two', 'a|b;c:d', 'x'.repeat(5000), '  padded  ', '"quoted" {json}']
  for (const [i, v] of values.entries()) await o.set(field('v.' + i), v, jan, 'chat:1')
  for (const [i, v] of values.entries()) assert.equal(await value(o, field('v.' + i)), v)
})

probe('exact-reads', 'a-later-session-reads-what-an-earlier-one-wrote', async (o, store) => {
  await move(o)
  const later = overCurated(store)
  assert.equal(await value(later), 'Berlin')
  assert.deepEqual(await later.history(city), await o.history(city))
})

probe('zero-model-read', 'the-profile-holds-no-model-seam', async (o) => {
  assert.equal(overCurated.length, 1)
  assert.ok(!Object.keys(o).some(key => /model|embed|provider|ask/i.test(key)))
})

probe('zero-model-read', 'a-read-asks-the-store-only-exact-verbs', async (o, _store, verbs) => {
  await move(o)
  verbs.length = 0
  await o.read(city, now)
  await o.history(city)
  await o.asOf(city, feb)
  assert.ok(verbs.length && verbs.every(v => ['list', 'get', 'forComposition'].includes(v)))
})

probe('zero-model-read', 'a-read-changes-nothing-it-stores', async (o) => {
  await move(o)
  await unchanged(o, async () => {
    for (let i = 0; i < 3; i++) {
      await o.read(city, now)
      await o.asOf(city, feb)
      await o.history(city)
    }
  })
})

probe('zero-model-read', 'the-current-value-is-validity-not-relevance', async (o) => {
  const before = await o.set(city, 'Paris Paris Paris, the city of Paris', jan, 'chat:1')
  await o.correct(city, 'Berlin', mar, 'chat:2', before.handle)
  assert.equal(await value(o), 'Berlin')
  assert.deepEqual((await o.read(city, now)).rivals, [])
})

probe('corrections-history', 'a-correction-replaces-the-current-claim-and-history-keeps-the-old-one', async (o) => {
  await move(o)
  assert.equal(await value(o), 'Berlin')
  assert.equal((await o.asOf(city, feb))?.value, 'Paris')
  assert.equal(await o.asOf(city, jan - 86_400_000), undefined)
  assert.deepEqual((await o.history(city)).map(c => [c.value, c.end, c.source]), [['Paris', mar, 'chat:1'], ['Berlin', undefined, 'chat:2']])
})

probe('corrections-history', 'a-second-correction-and-every-past-value', async (o) => {
  await move(o)
  await next(o)
  assert.equal(await value(o), 'Lyon')
  for (const [at, expected] of [[feb, 'Paris'], [apr, 'Berlin'], [may, 'Lyon']] as const) assert.equal((await o.asOf(city, at))?.value, expected)
  assert.deepEqual(await history(o), ['Paris', 'Berlin', 'Lyon'])
})

probe('corrections-history', 'a-value-that-returns-is-a-new-claim', async (o) => {
  await move(o)
  await next(o, 'Paris', jun)
  assert.deepEqual(await history(o), ['Paris', 'Berlin', 'Paris'])
  assert.equal(new Set((await o.history(city)).map(c => c.claim)).size, 3)
  assert.equal(await value(o), 'Paris')
  assert.equal((await o.asOf(city, apr))?.value, 'Berlin')
})

probe('corrections-history', 'a-correction-naming-no-claim-is-missing-and-writes-nothing', async (o) => {
  await paris(o)
  await unchanged(o, async () => assert.equal(await o.correct(city, 'Berlin', mar, 'chat:2', '999999:1'), 'missing'))
})

probe('corrections-history', 'a-correction-from-a-stale-read-is-refused', async (o) => {
  const before = await move(o)
  await unchanged(o, async () => assert.equal(await o.correct(city, 'Lyon', apr, 'chat:3', before.handle), 'stale'))
  assert.equal(await value(o), 'Berlin')
})

probe('corrections-history', 'a-correction-cannot-begin-before-the-claim-it-replaces', async (o) => {
  const before = await o.set(city, 'Paris', mar, 'chat:1')
  await unchanged(o, () => assert.rejects(o.correct(city, 'Berlin', jan, 'chat:2', before.handle)))
})

probe('corrections-history', 'a-capacity-sweep-removes-no-claim', async (o) => {
  await move(o)
  for (const i of range(30)) await o.set(field('filler.' + i), 'value ' + i, jan, 'chat:1')
  assert.equal(await o.prune('u1'), 0)
  assert.equal((await o.history(city)).length, 2)
})

probe('isolation', 'reads-do-not-cross-subjects', async (o) => {
  await paris(o)
  await o.set(u2, 'Oslo', jan, 'chat:2')
  assert.equal(await value(o), 'Paris')
  assert.equal(await value(o, u2), 'Oslo')
  assert.equal((await o.asOf(u2, feb))?.value, 'Oslo')
  assert.equal((await o.history(city)).length, 1)
  assert.equal(await value(o, field(city.field, 'u3')), undefined)
})

probe('isolation', 'a-subject-name-is-not-a-prefix-match', async (o) => {
  const near = field(city.field, 'u10')
  await paris(o)
  await o.set(near, 'Rome', jan, 'chat:2')
  await o.forget('u1')
  assert.equal(await value(o, near), 'Rome')
  assert.ok(!(await o.export('u10')).join('').includes('Paris'))
})

probe('isolation', 'a-forget-removes-the-subject-everywhere-and-touches-no-other', async (o) => {
  await move(o)
  await o.set(u2, 'Oslo', jan, 'chat:2')
  await unchanged(o, () => o.forget('u1'), 'u2')
  assert.equal(await read(o), undefined)
  assert.equal(await o.asOf(city, feb), undefined)
  assert.deepEqual(await o.history(city), [])
  assert.deepEqual(await o.export('u1'), [])
})

probe('isolation', 'an-export-holds-only-its-subject', async (o) => {
  await paris(o)
  await o.set(u2, 'Oslo', jan, 'chat:2')
  const lines = await o.export('u1'), target = archive()
  assert.equal(lines.length, 1)
  await target.import('u1', lines)
  assert.equal(await value(target), 'Paris')
  assert.equal(await value(target, u2), undefined)
})

probe('isolation', 'one-subjects-correction-leaves-another-untouched', async (o) => {
  await o.set(u2, 'Oslo', jan, 'chat:9')
  await unchanged(o, () => move(o), 'u2')
})

probe('isolation', 'a-handle-from-another-subject-corrects-nothing', async (o) => {
  const before = await paris(o)
  await o.set(u2, 'Oslo', jan, 'chat:2')
  await unchanged(o, async () => assert.notEqual(await o.correct(u2, 'Rome', mar, 'chat:3', before.handle), 'applied'))
  assert.deepEqual((await o.history(city)).map(c => c.end), [undefined])
  assert.equal((await o.history(u2)).length, 1)
})

probe('concurrent-writes', 'two-writers-correct-one-claim-and-one-wins', async (o) => {
  for (const t of range(20)) await race(o, field(city.field, 'race-' + t), ['Berlin', 'Lyon'])
})

probe('concurrent-writes', 'eight-writers-correct-one-claim-and-one-wins', async (o) => {
  await race(o, city, range(8).map(i => 'city ' + i))
})

probe('concurrent-writes', 'writes-to-different-fields-all-land', async (o) => {
  const fields = range(16).map(i => field(name(i)))
  const before = await Promise.all(fields.map(f => o.set(f, 'first ' + f.field, jan, 'chat:1')))
  const outcomes = await Promise.all(fields.map((f, i) => o.correct(f, 'second ' + f.field, mar, 'chat:2', before[i]!.handle)))
  assert.ok(outcomes.every(x => x === 'applied'))
  for (const f of fields) {
    assert.equal(await value(o, f), 'second ' + f.field)
    assert.deepEqual((await o.read(f, now)).rivals, [])
    assert.equal((await history(o, f)).length, 2)
  }
})

probe('concurrent-writes', 'one-event-delivered-to-four-writers-at-once-is-one-claim', async (o, store) => {
  for (const t of range(20)) {
    const f = field(city.field, 'replay-' + t)
    const count = async () => (await store.list({ taskKey: task(f.subject), kind: f.field, enabledOnly: false })).length
    await Promise.all(range(4).map(() => o.set(f, 'Paris', jan, 'chat:1')))
    assert.deepEqual(await history(o, f), ['Paris'])
    assert.equal(await count(), 1)
    const { handle } = (await read(o, f))!
    await Promise.all(range(4).map(() => o.correct(f, 'Berlin', mar, 'chat:2', handle)))
    assert.equal(await value(o, f), 'Berlin')
    assert.deepEqual((await o.read(f, now)).rivals, [])
    assert.deepEqual(await history(o, f), ['Paris', 'Berlin'])
    assert.equal(await count(), 2)
  }
})

probe('replayed-event', 'a-replayed-set-writes-nothing', async (o) => {
  await paris(o)
  await unchanged(o, () => paris(o))
  assert.deepEqual(await history(o), ['Paris'])
})

probe('replayed-event', 'a-replayed-correction-writes-nothing', async (o) => {
  const old = await move(o)
  await unchanged(o, () => o.correct(city, 'Berlin', mar, 'chat:2', old.handle))
  assert.deepEqual(await history(o), ['Paris', 'Berlin'])
})

probe('replayed-event', 'an-old-event-replayed-after-the-field-moved-on', async (o) => {
  const old = await move(o)
  await next(o)
  await unchanged(o, async () => {
    await paris(o)
    await o.correct(city, 'Berlin', mar, 'chat:2', old.handle)
  })
  assert.equal(await value(o), 'Lyon')
})

probe('replayed-event', 'an-export-imported-twice-adds-nothing', async (o) => {
  const original = archive()
  await move(original)
  const lines = await original.export('u1')
  assert.equal((await o.import('u1', lines)).imported, 2)
  await unchanged(o, async () => assert.equal((await o.import('u1', lines)).imported, 0))
})

probe('partial-amendment', 'one-field-changes-and-the-others-stand', async (o) => {
  const before = await paris(o)
  await o.set(street, '1 Rue Lafayette', jan, 'chat:1')
  await o.set(zip, '75001', jan, 'chat:1')
  await o.correct(city, 'Lyon', mar, 'chat:2', before.handle)
  assert.equal(await value(o), 'Lyon')
  assert.equal(await value(o, street), '1 Rue Lafayette')
  assert.equal(await value(o, zip), '75001')
  for (const f of [street, zip]) assert.equal((await history(o, f)).length, 1)
  assert.equal((await o.asOf(city, feb))?.value, 'Paris')
})

probe('partial-amendment', 'a-correction-writes-one-field-and-no-other', async (o, store) => {
  const c = await paris(o)
  await o.set(street, '1 Rue Lafayette', jan, 'chat:1')
  await o.set(zip, '75001', jan, 'chat:1')
  const other = async () => (await store.list({ enabledOnly: false })).filter(r => r.kind !== city.field)
  const before = await other()
  await o.correct(city, 'Lyon', mar, 'chat:2', c.handle)
  assert.deepEqual(await other(), before)
})

probe('partial-amendment', 'a-record-of-many-fields-amended-in-turn', async (o) => {
  const fields = range(8).map(i => field('section.' + i, 'd1'))
  for (const f of fields) await o.set(f, 'original ' + f.field, jan, 'record')
  for (const [i, text, at] of [[2, 'second 2', feb], [5, 'second 5', mar], [2, 'third 2', apr], [7, 'second 7', may]] as const) {
    const f = fields[i]!
    assert.equal(await o.correct(f, text, at, 'note', (await read(o, f))!.handle), 'applied')
  }
  assert.deepEqual(await Promise.all(fields.map(f => value(o, f))), [
    'original section.0', 'original section.1', 'third 2', 'original section.3', 'original section.4', 'second 5', 'original section.6', 'second 7',
  ])
  assert.equal((await history(o, fields[2])).length, 3)
  assert.equal((await history(o, fields[5])).length, 2)
})

probe('partial-amendment', 'one-claim-per-field-because-a-bundle-makes-the-second-writer-stale', async (o) => {
  const bundle = field('address')
  const before = await o.set(bundle, '1 Rue Lafayette|Paris', jan, 'chat:1')
  assert.equal(await o.correct(bundle, '2 Rue Lafayette|Paris', mar, 'chat:2', before.handle), 'applied')
  assert.equal(await o.correct(bundle, '1 Rue Lafayette|Lyon', mar, 'chat:3', before.handle), 'stale')
  assert.equal(await value(o, bundle), '2 Rue Lafayette|Paris')
})

probe('schema-rename', 'a-rename-moves-every-claim-with-its-history', async (o) => {
  await move(o, old)
  const before = await o.history(old)
  assert.equal(await o.rename('u1', old.field, city.field), 2)
  assert.equal(await value(o), 'Berlin')
  assert.equal(await read(o, old), undefined)
  assert.deepEqual(await o.history(old), [])
  const shape = (rows: typeof before) => rows.map(c => [c.claim, c.value, c.from, c.end, c.source])
  assert.deepEqual(shape(await o.history(city)), shape(before))
  await next(o, 'Lyon', jun)
})

probe('schema-rename', 'a-rename-touches-no-other-field-and-no-other-subject', async (o) => {
  const other = field(old.field, 'u2')
  await o.set(old, 'Paris', jan, 'chat:1')
  await o.set(other, 'Oslo', jan, 'chat:2')
  await o.set(zip, '75001', jan, 'chat:1')
  const before = await o.history(zip)
  await unchanged(o, () => o.rename('u1', old.field, city.field), 'u2')
  assert.equal(await value(o, other), 'Oslo')
  assert.deepEqual(await o.history(zip), before)
})

probe('schema-rename', 'an-export-from-before-a-rename-brings-the-old-id-back-and-renaming-again-merges', async (o) => {
  const c = await o.set(old, 'Paris', jan, 'chat:1')
  const lines = await o.export('u1')
  await o.correct(old, 'Berlin', mar, 'chat:2', c.handle)
  await o.rename('u1', old.field, city.field)
  await o.import('u1', lines)
  assert.deepEqual(await history(o, old), ['Paris'])
  assert.equal(await value(o), 'Berlin')
  await o.rename('u1', old.field, city.field)
  assert.deepEqual(await history(o, old), [])
  assert.deepEqual((await history(o)).sort(), ['Berlin', 'Paris'])
  assert.equal(await value(o), 'Berlin')
})

probe('export-import', 'an-export-imported-elsewhere-reads-and-remembers-alike', async (o) => {
  const source = archive()
  await move(source)
  await source.set(zip, '10115', mar, 'chat:2')
  const lines = await source.export('u1')
  assert.equal(lines.length, 3)
  assert.equal((await o.import('u1', lines)).imported, 3)
  const shape = async (p: Profile) => (await p.history(city)).map(c => [c.claim, c.value, c.source, c.from, c.end])
  assert.deepEqual(await shape(o), await shape(source))
  assert.equal(await value(o), 'Berlin')
  assert.equal((await o.asOf(city, feb))?.value, 'Paris')
})

probe('export-import', 'a-value-that-returns-survives-an-export', async (o) => {
  const source = archive()
  await move(source)
  await next(source, 'Paris', jun)
  await o.import('u1', await source.export('u1'))
  assert.deepEqual(await history(o), ['Paris', 'Berlin', 'Paris'])
  assert.equal(await value(o), 'Paris')
})

probe('export-import', 'an-older-export-over-newer-state-is-a-dispute-and-never-wins', async (o) => {
  const source = archive()
  await paris(source)
  await o.set(city, 'Berlin', may, 'chat:2')
  assert.equal((await o.import('u1', await source.export('u1'))).imported, 1)
  assert.equal(await value(o), 'Berlin')
  assert.deepEqual((await o.read(city, now)).rivals.map(c => c.value), ['Paris'])
  assert.deepEqual(await history(o), ['Paris', 'Berlin'])
})

probe('export-import', 'an-older-export-never-rewrites-or-reopens-what-the-target-holds', async (o) => {
  const source = archive()
  await move(source)
  await move(o)
  await next(o, 'Lyon', jun)
  const lines = await source.export('u1')
  await unchanged(o, () => o.import('u1', lines))
  assert.equal(await value(o), 'Lyon')
  assert.deepEqual((await o.read(city, now)).rivals, [])
})

test('the 42 questions cover all nine declared categories', () => {
  assert.equal(questions.size, 42)
  assert.deepEqual([...buckets], ['exact-reads','zero-model-read','corrections-history','isolation','concurrent-writes','replayed-event','partial-amendment','schema-rename','export-import'])
})

const flawed = [
  ['in-place correction', 'a-correction-replaces-the-current-claim-and-history-keeps-the-old-one'],
  ['ranked read', 'a-read-asks-the-store-only-exact-verbs'],
  ['unchecked correction', 'two-writers-correct-one-claim-and-one-wins'],
  ['duplicate replay', 'a-replayed-set-writes-nothing'],
  ['shared subjects', 'reads-do-not-cross-subjects'],
] as const

for (const [flaw, question] of flawed) test('the experiment detects ' + flaw, async () => {
  const store = memoryCurated()
  const { profile: good, verbs } = recording(store)
  const bad = { ...good }
  if (flaw === 'shared subjects') {
    bad.set = (f, ...rest) => good.set({ ...f, subject: 'shared' }, ...rest)
    bad.read = (f, at) => good.read({ ...f, subject: 'shared' }, at)
  } else if (flaw === 'ranked read') {
    bad.read = async (f, at) => {
      const rows = await good.history(f)
      verbs.push('search')
      await store.search(rows.map(c => c.value).join(' '), { kind: f.field, taskKey: task(f.subject), limit: 1 })
      return good.read(f, at)
    }
  } else if (flaw === 'duplicate replay') {
    bad.set = async (f, content, at, source) => {
      await store.add({ taskKey: task(f.subject), kind: f.field, content, metadata: metadata(f, content, at, source) })
      return (await good.read(f, now)).current!
    }
  } else {
    bad.correct = async (f, content, at, src, handle) => {
      const [id, revision] = handle.split(':').map(Number)
      const row = await store.get(id!)
      if (!row) return 'missing'
      const m = metadata(f, content, at, src)
      if (flaw === 'in-place correction') {
        return await store.update(id!, { content, metadata: m }, revision) === 'updated' ? 'applied' : 'stale'
      }
      await store.update(id!, { enabled: false, metadata: { ...row.metadata, ended: m.from, by: m.claim } })
      await store.add({ taskKey: task(f.subject), kind: f.field, content, metadata: m })
      return 'applied'
    }
  }
  await assert.rejects(checks.get(question)!(bad, store, verbs), assert.AssertionError)
})
