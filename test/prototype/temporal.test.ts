// The .NET experiment resolves a timeline from ordinary metadata. It belongs to the tests.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, memoryGraph, perWrite, type GraphNode } from '../../src/index.ts'
import { seededRandom } from '../corpus/random.ts'
import { say } from '../core/engine-fakes.ts'

const day = 86_400_000
const date = (month: number, d = 1) => Date.UTC(2026, month - 1, d)
const iso = (at: number) => new Date(at).toISOString().replace('.000Z', 'Z')
const canonical = 'lyntai.canonical_key', valid = 'lyntai.valid_from', recorded = 'lyntai.recorded_at', origin = 'lyntai.source_ref'
const all = 2_147_483_647
type Claim = { key: string; content: string; from: number; at: number; source: string }

function resolve(nodes: GraphNode[], key: string, asOf: number) {
  const claims = nodes.filter(n => n.metadata?.[canonical] === key).map(node => ({
    id: node.id, content: node.content, from: Date.parse(node.metadata![valid]!), source: node.metadata![origin],
    at: Date.parse(node.metadata![recorded]!) || node.createdAt.getTime(),
  })).filter(c => Number.isFinite(c.from)).sort((a, b) => a.from - b.from || a.id - b.id)
  return claims.map(c => {
    const until = claims.find(other => other.from > c.from)?.from
    const contested = claims.some(other => other.id !== c.id && other.from === c.from && other.source !== c.source)
    const state = c.from > asOf ? 'pending' : until !== undefined && asOf >= until ? 'superseded' : contested ? 'disputed' : 'active'
    return { ...c, until, state }
  })
}
const current = (rows: ReturnType<typeof resolve>) => rows.filter(r => r.state === 'active' || r.state === 'disputed')
const contents = (rows: { content: string }[]) => rows.map(r => r.content).sort()

async function ledger(name: string, claims: Claim[]) {
  const store = memoryGraph()
  const engine = graphMemory(name, store, {}, { aging: [perWrite()] })
  for (const c of claims) await engine.remember(say(c.content, {
    metadata: { [canonical]: c.key, [valid]: iso(c.from), [recorded]: iso(c.at), [origin]: c.source },
  }))
  const seed = (query?: string, limit = all) => store.seed(name, 't', 's', query, limit)
  return { engine, seed, history: (key: string, asOf: number) => resolve(seed(), key, asOf) }
}

const key = 'project:phoenix:production-database'
const claim = (v: number, from: number, at = from, source = 'runbook') =>
  ({ key, content: 'the production database is db-prod-' + v, from, at, source })
const first = claim(1, date(7)), second = claim(2, date(8))
const versions = () => ledger('ledger', [first, second])
const july = date(7, 15), august = date(8, 15)

test('a successor leaves the old assertion in history', async () => {
  const history = (await versions()).history(key, august)
  assert.equal(history.length, 2)
  assert.deepEqual(contents(current(history)), [second.content])
  assert.equal(history[0]!.state, 'superseded')
})

test('a historical query gives the assertion in force that day', async () => {
  assert.deepEqual(contents(current((await versions()).history(key, july))), [first.content])
})

test('a late assertion can hold before it is recorded', async () => {
  const late = claim(1, date(7), date(8, 26), 'imported-doc')
  const rows = current((await ledger('ledger', [late])).history(key, july))
  assert.deepEqual(contents(rows), [first.content])
  assert.deepEqual([rows[0]!.from, rows[0]!.at], [late.from, late.at])
})

for (const d of [2, 20]) test('a dispute stays open when the other source was recorded on August ' + d, async () => {
  const { history } = await ledger('ledger', [second, claim(3, date(8), date(8, d), 'handover-note')])
  const rows = current(history(key, august))
  assert.deepEqual(rows.map(r => r.state), ['disputed', 'disputed'])
  assert.deepEqual(rows.map(r => r.source), ['runbook', 'handover-note'])
})

test('the July version is absent in August and still current in July', async () => {
  const { history } = await versions()
  assert.ok(!contents(current(history(key, august))).includes(first.content))
  assert.ok(contents(current(history(key, july))).includes(first.content))
})

test('the end of the interval comes from the next assertion', async () => {
  const { history } = await versions()
  assert.deepEqual(history(key, august).map(r => r.until), [date(8), undefined])
})

test('the extra metadata leaves ordinary recall unchanged', async () => {
  const plain = await ledger('ledger', []), tagged = await ledger('ledger', [claim(1, date(7), date(8, 26), 'imported-doc')])
  await plain.engine.remember(say(first.content))
  const read = async ({ engine }: typeof plain) => (await engine.recall({ taskKey: 't', scope: 's', query: 'production database' })).items.map(i => [i.headline, i.grade])
  assert.deepEqual(await read(plain), await read(tagged))
})

const seeds = Array.from({ length: 12 }, (_, i) => 9000 + i)
const keys = Array.from({ length: 8 }, (_, i) => 'slot:' + i)
const later = date(61)
function corpus(seed: number) {
  const random = seededRandom(seed), claims: Claim[] = [], disputed = new Set<string>()
  for (const [k, key] of keys.entries()) {
    const versions = 1 + random.below(4)
    for (let v = 0; v < versions; v++) {
      const from = date(1 + v * 3), at = from + (random.below(3) === 0 ? random.between(1, 400) : 0) * day
      claims.push({ key, content: `${key} version ${v} says value-${seed}-${k}-${v}`, from, at, source: 'primary' })
    }
    if (random.below(4) === 0) {
      const from = date(1 + (versions - 1) * 3)
      claims.push({ key, content: `${key} rival says other-${seed}-${k}`, from, at: from + random.below(30) * day, source: 'rival' })
      disputed.add(key)
    }
  }
  for (let i = claims.length - 1; i > 0; i--) {
    const j = random.below(i + 1), old = claims[i]!
    claims[i] = claims[j]!
    claims[j] = old
  }
  const expected = (key: string, at: number) => {
    const eligible = claims.filter(c => c.key === key && c.from <= at)
    const latest = Math.max(...eligible.map(c => c.from))
    return contents(eligible.filter(c => c.from === latest))
  }
  return { claims, disputed, expected }
}

for (const seed of seeds) {
  const { claims, disputed, expected } = corpus(seed)
  test('all eight probes return the exact current assertions for seed ' + seed, async () => {
    const { history } = await ledger('temporal', claims)
    for (const key of keys) for (const at of [date(1) - day, ...[1, 3, 5, 7, 9, 11, 13].map(m => date(m, 16))]) {
      assert.deepEqual(contents(current(history(key, at))), expected(key, at))
    }
  })
  test('no version is lost behind a successor for seed ' + seed, async () => {
    const { history } = await ledger('temporal', claims)
    for (const key of keys) assert.deepEqual(contents(history(key, later)), contents(claims.filter(c => c.key === key)))
  })
  test('all conflicts and only conflicts are reported for seed ' + seed, async () => {
    const { history } = await ledger('temporal', claims)
    for (const key of keys) {
      const rows = current(history(key, later))
      if (disputed.has(key)) {
        assert.ok(rows.length > 1 && rows.every(c => c.state === 'disputed'))
        assert.equal(new Set(rows.map(c => c.source)).size, 2)
      } else assert.deepEqual(rows.map(c => c.state), ['active'])
    }
  })
  test('every answer carries a source and recording time for seed ' + seed, async () => {
    const { history } = await ledger('temporal', claims)
    for (const key of keys) {
      const rows = history(key, later)
      assert.ok(rows.length && rows.every(c => c.source && c.at))
    }
  })
}

test('the temporal corpus has disputes, multiple versions and late arrivals', async () => {
  let disputes = 0, multiple = 0
  for (const seed of seeds) {
    const { claims, disputed } = corpus(seed)
    const store = await ledger('temporal', claims)
    disputes += disputed.size
    multiple += keys.filter(k => claims.filter(c => c.key === k).length > 1).length
    assert.equal(store.seed().length, claims.length)
    assert.ok(claims.some(c => c.at > c.from))
  }
  assert.ok(disputes && multiple)
})

test('a bound smaller than the version count can silently return stale claims', async () => {
  for (const budget of [1, 2, 3, 5, 10, all]) {
    const cells = [{ stale: 0, empty: 0 }, { stale: 0, empty: 0 }]
    for (const s of seeds) {
      const { claims, expected } = corpus(s)
      const { seed } = await ledger('bounded', claims)
      for (const key of keys) for (const at of [later, date(2, 16), date(5, 16), date(8, 16)]) {
        const actual = contents(current(resolve(seed(key, budget), key, at)))
        const cell = cells[at === later ? 0 : 1]!
        if (!actual.length) cell.empty++
        else if (JSON.stringify(actual) !== JSON.stringify(expected(key, at))) cell.stale++
      }
    }
    if (budget >= 5) assert.ok(cells.every(c => !c.stale && !c.empty))
    if (budget === 1) {
      assert.equal(cells[0]!.empty, 0)
      assert.ok(cells[0]!.stale > 0 && cells[1]!.empty > 0)
    }
  }
})
