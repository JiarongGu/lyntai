import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { join } from 'node:path'
import { fileCurated, fileGraph, sqliteStores } from '../../src/index.ts'
import { folder } from '../help.ts'
import { ledger, overCurated, type Claim, type Field } from './profile.ts'

const [jan, feb, mar, may, jun, now] = [0, 1, 2, 4, 5, 6].map(m => Date.UTC(2026, m, 1)) as [number, number, number, number, number, number]
const field = (field: string, subject = 'u1'): Field => ({ subject, field })
const city = field('address.city'), street = field('address.street'), zip = field('address.zip'), old = field('home_city')
const values = (claims: Claim[]) => claims.map(c => c.value)
const shape = (claims: Claim[]) => claims.map(({ claim, value, from, end, source }) => [claim, value, from, end, source])

for (const backend of ['sqlite', 'files']) for (const option of ['curated', 'ledger', 'ledger-raw']) {
  const title = backend + ' ' + option + ' profile'
  function open(t: TestContext) {
    const path = folder(t)
    const db = backend === 'sqlite' ? sqliteStores(join(path, 'profile.db')) : undefined
    if (option === 'curated') {
      const store = db?.curated ?? fileCurated(path)
      return { profile: overCurated(store), close: () => db ? db.close() : store.close() }
    }
    const store = db?.graph ?? fileGraph(path)
    return { profile: ledger(store, now, option !== 'ledger-raw'), close: () => db ? db.close() : store.close() }
  }
  type Profile = ReturnType<typeof open>['profile']
  function scenario(name: string, check: (o: Profile, another: () => Profile) => Promise<void>) {
    test(title + ' ' + name, async t => {
      const opened: ReturnType<typeof open>[] = []
      function another() {
        const item = open(t)
        opened.push(item)
        return item.profile
      }
      try { await check(another(), another) }
      finally { for (const item of opened) item.close() }
    })
  }
  const paris = (o: Profile, f = city) => o.set(f, 'Paris', jan, 'chat:1')
  async function move(o: Profile, f = city) {
    const before = await paris(o, f)
    assert.equal(await o.correct(f, 'Berlin', mar, 'chat:2', before.handle), 'applied')
  }

  test(title + ' reports one winner of two concurrent corrections', async t => {
    for (let i = 0; i < 20; i++) {
      const { profile: o, close } = open(t)
      try {
        const { handle } = await paris(o)
        const outcomes = await Promise.all([o.correct(city, 'Berlin', mar, 'chat:2', handle), o.correct(city, 'Lyon', mar, 'chat:3', handle)])
        assert.equal(outcomes.filter(x => x === 'applied').length, 1)
        const read = await o.read(city, now)
        assert.ok(read.current)
        if (option !== 'ledger-raw') {
          assert.deepEqual(read.rivals, [])
          assert.equal(read.current.value, outcomes[0] === 'applied' ? 'Berlin' : 'Lyon')
        }
      } finally { close() }
    }
  })
  if (option === 'ledger-raw') continue

  scenario('reads the exact value without writing or a model', async o => {
    await paris(o)
    const before = await o.fingerprint('u1')
    const read = await o.read(city, now)
    assert.equal(read.current?.value, 'Paris')
    assert.deepEqual(read.rivals, [])
    assert.equal(await o.fingerprint('u1'), before)
  })
  scenario('keeps the old value for a historical read', async o => {
    await move(o)
    assert.equal((await o.read(city, now)).current?.value, 'Berlin')
    assert.equal((await o.asOf(city, feb))?.value, 'Paris')
    assert.equal(await o.asOf(city, jan - 86_400_000), undefined)
    const history = await o.history(city)
    assert.deepEqual(values(history), ['Paris', 'Berlin'])
    assert.deepEqual(history.map(c => c.end), [mar, undefined])
    assert.equal(history[0]!.source, 'chat:1')
  })
  scenario('preserves both claims at the strictest pruning threshold', async o => {
    await move(o)
    assert.equal(await o.prune('u1'), 0)
    assert.equal((await o.history(city)).length, 2)
    assert.equal((await o.read(city, now)).current?.value, 'Berlin')
  })
  scenario('deduplicates a replay and records a return to a previous value', async o => {
    const before = await paris(o)
    await paris(o)
    assert.equal((await o.history(city)).length, 1)
    await o.correct(city, 'Berlin', mar, 'chat:2', before.handle)
    await o.correct(city, 'Paris', jun, 'chat:3', (await o.read(city, now)).current!.handle)
    const history = await o.history(city)
    assert.deepEqual(values(history), ['Paris', 'Berlin', 'Paris'])
    assert.equal(new Set(history.map(c => c.claim)).size, 3)
    assert.deepEqual(history.map(c => c.end), [mar, jun, undefined])
    assert.equal((await o.read(city, now)).current?.value, 'Paris')
  })
  scenario('forgets one subject in reads and exports', async o => {
    const other = field(city.field, 'u2')
    await move(o)
    await o.set(other, 'Oslo', jan, 'chat:3')
    const before = await o.fingerprint('u2')
    await o.forget('u1')
    assert.equal((await o.read(city, now)).current, undefined)
    assert.deepEqual(await o.history(city), [])
    assert.deepEqual(await o.export('u1'), [])
    assert.equal((await o.read(other, now)).current?.value, 'Oslo')
    assert.equal(await o.fingerprint('u2'), before)
  })
  scenario('exports once and imports twice without duplicates', async (o, another) => {
    const target = another()
    await move(o)
    await o.set(zip, '10115', mar, 'chat:2')
    const lines = await o.export('u1')
    assert.equal(lines.filter(line => JSON.parse(line).record !== 'link').length, 3)
    assert.equal((await target.import('u1', lines)).imported, 3)
    assert.equal((await target.import('u1', lines)).imported, 0)
    assert.deepEqual(shape(await target.history(city)), shape(await o.history(city)))
    assert.equal((await target.read(city, now)).current?.value, 'Berlin')
    assert.equal((await target.asOf(city, feb))?.value, 'Paris')
  })
  scenario('amends one field and leaves the others alone', async o => {
    await o.set(street, '1 Rue Lafayette', jan, 'chat:1')
    const before = await paris(o)
    await o.set(zip, '75001', jan, 'chat:1')
    await o.correct(city, 'Lyon', mar, 'chat:2', before.handle)
    assert.equal((await o.read(city, now)).current?.value, 'Lyon')
    assert.equal((await o.read(street, now)).current?.value, '1 Rue Lafayette')
    assert.equal((await o.read(zip, now)).current?.value, '75001')
    for (const f of [street, zip]) assert.equal((await o.history(f)).length, 1)
    assert.equal((await o.asOf(city, feb))?.value, 'Paris')
  })
  scenario('separate fields admit independent corrections while a bundled claim goes stale', async o => {
    const s = await o.set(street, '1 Rue Lafayette', jan, 'chat:1'), c = await paris(o)
    assert.deepEqual(await Promise.all([
      o.correct(street, '2 Rue Lafayette', mar, 'chat:2', s.handle), o.correct(city, 'Lyon', mar, 'chat:3', c.handle),
    ]), ['applied', 'applied'])
    const bundle = field('address'), b = await o.set(bundle, '1 Rue Lafayette|Paris', jan, 'chat:1')
    assert.equal(await o.correct(bundle, '2 Rue Lafayette|Paris', mar, 'chat:2', b.handle), 'applied')
    assert.equal(await o.correct(bundle, '1 Rue Lafayette|Lyon', mar, 'chat:3', b.handle), 'stale')
    assert.equal((await o.read(bundle, now)).current?.value, '2 Rue Lafayette|Paris')
  })
  scenario('renames a field with its whole history', async o => {
    await move(o, old)
    const before = await o.history(old)
    assert.equal(await o.rename('u1', old.field, city.field), 2)
    assert.equal((await o.read(city, now)).current?.value, 'Berlin')
    assert.equal((await o.read(old, now)).current, undefined)
    assert.deepEqual(await o.history(old), [])
    const after = await o.history(city)
    assert.deepEqual(shape(after), shape(before))
    assert.equal(after[0]!.end, mar)
    assert.equal(await o.correct(city, 'Lyon', jun, 'chat:3', after[1]!.handle), 'applied')
  })
  scenario('merges a restored field with its renamed copy', async (o, another) => {
    const p = await paris(o, old), lines = await o.export('u1')
    await o.correct(old, 'Berlin', mar, 'chat:2', p.handle)
    await o.rename('u1', old.field, city.field)
    await o.import('u1', lines)
    assert.deepEqual(values(await o.history(old)), ['Paris'])
    const other = another()
    await other.set(old, 'Oslo', jan, 'chat:7')
    await o.import('u1', await other.export('u1'))
    assert.equal((await o.history(old)).length, 2)
    assert.equal((await o.read(city, now)).current?.value, 'Berlin')
    assert.equal(await o.rename('u1', old.field, city.field), 2)
    assert.deepEqual(await o.history(old), [])
    assert.deepEqual(values(await o.history(city)).sort(), ['Berlin', 'Oslo', 'Paris'])
    const read = await o.read(city, now)
    assert.equal(read.current?.value, 'Berlin')
    assert.deepEqual(values(read.rivals), ['Oslo'])
  })
  scenario('reports an older import as a dispute', async (o, another) => {
    const archive = another()
    await paris(archive)
    await o.set(city, 'Berlin', may, 'chat:2')
    assert.equal((await o.import('u1', await archive.export('u1'))).imported, 1)
    const read = await o.read(city, now)
    assert.equal(read.current?.value, 'Berlin')
    assert.deepEqual(values(read.rivals), ['Paris'])
    assert.deepEqual(values(await o.history(city)), ['Paris', 'Berlin'])
  })
}
