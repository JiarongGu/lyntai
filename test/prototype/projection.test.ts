import assert from 'node:assert/strict'
import { memoryCurated, type CuratedStore } from '../../src/index.ts'
import { apr, city, eachStore, feb, field, jan, jun, mar, now, paris, recording, zip, type Profile } from './catalog.ts'
import { identity, overCurated, summary, task } from './profile.ts'

async function crash(raw: CuratedStore, handle: string) {
  const interrupted = overCurated({ ...raw, add() { throw new Error('injected crash') } })
  await assert.rejects(interrupted.correct(city, 'Berlin', mar, 'chat:2', handle), /injected crash/)
  return overCurated(raw)
}

eachStore('reports the missing successor after a crash and keeps the past', async (p, raw) => {
  const later = await crash(raw, (await paris(p)).handle)
  const read = await later.read(city, now)
  assert.equal(read.current, undefined)
  assert.deepEqual(read.interrupted, [identity(city, 'Berlin', mar, 'chat:2')])
  assert.equal((await later.asOf(city, feb))?.value, 'Paris')
  assert.equal(await later.asOf(city, apr), undefined)
  assert.equal((await later.history(city)).length, 1)
})

eachStore('completes the interrupted event once on redelivery', async (p, raw) => {
  const { handle } = await paris(p)
  const later = await crash(raw, handle)
  for (let i = 0; i < 2; i++) assert.equal(await later.correct(city, 'Berlin', mar, 'chat:2', handle), 'applied')
  const read = await later.read(city, now)
  assert.equal(read.current?.value, 'Berlin')
  assert.deepEqual(read.interrupted, [])
  assert.deepEqual(read.rivals, [])
  assert.deepEqual((await later.history(city)).map(c => c.value), ['Paris', 'Berlin'])
})

eachStore('keeps a hypothesis out of a gap after a crash', async (p, raw) => {
  const { handle } = await paris(p)
  await p.set(city, 'Oslo', feb, 'model:1', 'hypothesis')
  const read = await (await crash(raw, handle)).read(city, now)
  assert.equal(read.current, undefined)
  assert.deepEqual(read.outranked.map(c => c.value), ['Oslo'])
})

eachStore('refuses a different correction after a crash', async (p, raw) => {
  const { handle } = await paris(p)
  await crash(raw, handle)
  const before = await p.fingerprint('u1')
  assert.equal(await p.correct(city, 'Lyon', apr, 'chat:3', handle), 'stale')
  assert.equal(await p.fingerprint('u1'), before)
})

eachStore('reports content edited in place and reads other fields normally', async (p, raw) => {
  const original = await paris(p)
  await p.set(zip, '75001', jan, 'chat:1')
  assert.equal(await raw.update(original.order, { content: 'Atlantis' }), 'updated')
  const later = overCurated(raw), read = await later.read(city, now)
  assert.equal(read.current, undefined)
  assert.deepEqual(read.edited.map(c => [c.status, c.claim]), [['edited', original.claim]])
  assert.deepEqual((await later.history(city)).map(c => c.status), ['edited'])
  assert.equal(await later.asOf(city, feb), undefined)
  assert.equal((await later.read(zip, now)).current?.value, '75001')
})

eachStore('detects edits to a claim start, source, authority or scope', async (p, raw) => {
  for (const name of ['start', 'source', 'authority', 'scope'] as const) {
    const f = field('f.' + name)
    const claim = await p.set(f, 'value', jan, 'chat:1', name === 'authority' ? 'hypothesis' : 'user')
    const row = (await raw.get(claim.order))!
    const change = name === 'scope' ? { scope: 'elsewhere' } : { metadata: {
      ...row.metadata, ...{ start: { from: new Date(feb).toISOString() }, source: { src: 'chat:forged' }, authority: { auth: 'user' } }[name],
    } }
    assert.equal(await raw.update(row.id, change), 'updated')
    const view = (await p.snapshot('u1', now, ['elsewhere'])).find(f.field, change.scope)!
    assert.ok(!view.read.current && view.read.edited.length === 1)
  }
})

eachStore('refuses a correction of an edited claim without writing', async (p, raw) => {
  const c = await paris(p)
  await raw.update(c.order, { content: 'Atlantis' })
  const before = await p.fingerprint('u1')
  assert.equal(await p.correct(city, 'Berlin', mar, 'chat:2', c.handle), 'edited')
  assert.equal(await p.fingerprint('u1'), before)
})

eachStore('does not treat a manually inserted catalog row as a claim', async (p, raw) => {
  await paris(p)
  await raw.add({ taskKey: task('u1'), kind: city.field, content: 'Atlantis' })
  const read = await p.read(city, now)
  assert.equal(read.current?.value, 'Paris')
  assert.deepEqual(read.rivals, [])
  assert.deepEqual(read.edited.map(c => c.value), ['Atlantis'])
})

eachStore('refuses the edited line of a file and imports the other one', async p => {
  const source = overCurated(memoryCurated())
  await paris(source)
  await source.set(zip, '75001', jan, 'chat:1')
  const lines = (await source.export('u1')).map(line => line.replace('Paris', 'Atlantis'))
  assert.deepEqual(await p.import('u1', lines), { imported: 1, present: 0, rejected: 1 })
  assert.equal((await p.read(city, now)).current, undefined)
  assert.equal((await p.read(zip, now)).current?.value, '75001')
})

eachStore('honors a catalog disable and survives a fresh projection', async (p, raw) => {
  const before = await paris(p), code = await p.set(zip, '75001', jan, 'chat:1')
  await raw.update(code.order, { enabled: false })
  const later = overCurated(raw)
  assert.equal((await later.read(city, now)).current?.value, 'Paris')
  assert.equal((await later.read(zip, now)).current, undefined)
  assert.deepEqual((await later.history(zip)).map(c => c.status), ['disabled'])
  assert.equal((await later.read(city, now)).current?.claim, before.claim)
})

eachStore('amends one of four fields and preserves the others down to the revision', async p => {
  const fields = ['address.street', 'address.city', 'address.zip', 'address.country']
  for (const f of fields) await p.set(field(f), 'first ' + f, jan, 'record')
  const before = await p.snapshot('u1', now)
  await p.correct(city, 'second address.city', mar, 'change', before.find(city.field)!.read.current!.handle)
  const after = await p.snapshot('u1', now)
  for (const f of fields) if (f !== city.field) assert.deepEqual(before.find(f)?.read.current, after.find(f)?.read.current)
  assert.equal(after.find(city.field)?.read.current?.value, 'second address.city')
  assert.notEqual(before.version, after.version)
})

eachStore('reads the scope, source, status and revision of each claim through composition', async (p, raw) => {
  const home = { ...city, scope: 'home' }, work = { ...city, scope: 'work' }
  await p.set(home, 'Paris', jan, 'chat:1')
  const lyon = await p.set(work, 'Lyon', jan, 'chat:2')
  await p.correct(work, 'Nice', mar, 'chat:3', lyon.handle)
  await p.set(field('name'), 'Ada', jan, 'chat:1')
  await p.set(field('name', 'u2'), 'Bo', jan, 'chat:9')
  await raw.add({ kind: 'persona', content: 'A global entry with no task' })
  const views = await p.snapshot('u1', now, ['home', 'work'])
  assert.deepEqual(views.fields.map(v => [v.field, v.scope]), [[city.field, 'home'], [city.field, 'work'], ['name', undefined]])
  const nice = views.find(city.field, 'work')!, c = nice.read.current!
  assert.deepEqual([nice.subject, c.value, c.source, c.scope, c.status, c.revision], ['u1', 'Nice', 'chat:3', 'work', 'holding', 1])
  assert.deepEqual(nice.read.rivals, [])
  const ended = (await p.history(work))[0]!
  assert.deepEqual([ended.status, ended.revision], ['ended', 2])
  assert.deepEqual((await p.snapshot('u1', now, ['home'])).fields.map(v => v.field), [city.field, 'name'])
})

eachStore('asks only exact store operations for summaries and snapshots', async (_, raw) => {
  const { verbs, profile: p } = recording(raw)
  await paris(p)
  await p.putSummary('u1', 'Lives in Paris.', now)
  const before = await p.fingerprint('u1')
  verbs.length = 0
  await p.snapshot('u1', now)
  await p.getSummary('u1', now)
  assert.ok(verbs.length && verbs.every(v => ['list', 'get', 'forComposition'].includes(v)))
  assert.equal(await p.fingerprint('u1'), before)
})

eachStore('keeps a later hypothesis below a user claim', async p => {
  await paris(p)
  await p.set(city, 'Oslo', mar, 'model:1', 'hypothesis')
  const read = await p.read(city, now)
  assert.equal(read.current?.value, 'Paris')
  assert.deepEqual(read.rivals, [])
  assert.deepEqual(read.outranked.map(c => [c.value, c.auth]), [['Oslo', 'hypothesis']])
})

eachStore('lets a user correct a hypothesis and refuses the reverse', async p => {
  const c = await paris(p), name = field('name')
  const before = await p.fingerprint('u1')
  assert.equal(await p.correct(city, 'Oslo', mar, 'model:1', c.handle, 'hypothesis'), 'outranked')
  assert.equal(await p.fingerprint('u1'), before)
  const guess = await p.set(name, 'Al', jan, 'model:1', 'hypothesis')
  assert.equal(await p.correct(name, 'Ada', feb, 'chat:2', guess.handle), 'applied')
  const read = await p.read(name, now)
  assert.deepEqual([read.current?.value, read.current?.auth, read.outranked], ['Ada', 'user', []])
})

eachStore('keeps a hypothesis until the user speaks and accepts a replay once', async p => {
  const guess = () => p.set(city, 'Oslo', jan, 'model:1', 'hypothesis')
  await guess()
  const before = await p.fingerprint('u1')
  await guess()
  assert.equal(await p.fingerprint('u1'), before)
  assert.equal((await p.read(city, now)).current?.auth, 'hypothesis')
  await p.set(city, 'Paris', feb, 'chat:2')
  assert.equal((await p.read(city, now)).current?.value, 'Paris')
})

eachStore('uses the summary as a cache and flags it when a claim moves', async p => {
  const c = await paris(p), text = 'The user lives in Atlantis.'
  await p.putSummary('u1', text, now)
  assert.ok((await p.getSummary('u1', now))?.fresh)
  assert.equal((await p.read(city, now)).current?.value, 'Paris')
  assert.ok(!(await p.history(city)).some(c => c.value.includes('Atlantis')))
  assert.ok(!(await p.snapshot('u1', now)).find(summary))
  await p.correct(city, 'Berlin', mar, 'chat:2', c.handle)
  assert.deepEqual(await p.getSummary('u1', now), { text, fresh: false })
  await p.putSummary('u1', 'The user lives in Berlin.', now)
  assert.ok((await p.getSummary('u1', now))?.fresh)
})

eachStore('omits summaries from export and forgets them with the owner', async p => {
  await paris(p)
  await p.putSummary('u1', 'Lives in Paris.', now)
  const lines = await p.export('u1')
  assert.equal(lines.length, 1)
  assert.ok(!lines.join('').includes('Lives in Paris'))
  await assert.rejects(p.set(field(summary), 'x', jan, 'chat:1'))
  await p.forget('u1')
  assert.equal(await p.getSummary('u1', now), undefined)
})

async function returning(p: Profile) {
  const before = await paris(p)
  await p.correct(city, 'Berlin', mar, 'chat:2', before.handle)
  await p.correct(city, 'Paris', jun, 'chat:3', (await p.read(city, now)).current!.handle)
  return p.export('u1')
}

eachStore('imports the same file concurrently from four writers ten times', async p => {
  const lines = await returning(overCurated(memoryCurated()))
  for (let i = 0; i < 10; i++) {
    await Promise.all(Array.from({ length: 4 }, () => p.import('u1', lines)))
    assert.deepEqual((await p.history(city)).map(c => c.value), ['Paris', 'Berlin', 'Paris'])
    await p.forget('u1')
  }
})
