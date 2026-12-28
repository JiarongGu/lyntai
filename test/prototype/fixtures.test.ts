import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { memoryCurated } from '../../src/index.ts'
import { eachStore, type Profile } from './catalog.ts'
import { identity, overCurated, task, type Authority } from './profile.ts'

type Cell = { field: string; scope?: string; value?: string | null }
interface Probe extends Cell {
  read: 'current' | 'asOf' | 'history' | 'snapshot'
  at: string
  authority?: Authority
  rivals?: string[]
  outranked?: string[]
  values?: string[]
  cells?: Cell[]
}
interface Step {
  id: string; op: string; field: string; scope?: string; value: string; at: string; source: string; authority?: Authority
  replaces: string; outcome?: string; from: string; to: string; moved?: number; file: string; count?: number; imported?: number; then?: Probe[]
}
interface Fixture {
  name: string; kind: string; subject: string
  schema: { id: string; shape?: string; scoped?: boolean; mayState?: Authority[] }[]
  steps: Step[]
}
const required: Record<string, string[]> = {
  set: ['field', 'value', 'source', 'at'], correct: ['field', 'value', 'source', 'at', 'replaces'],
  rename: ['from', 'to'], forget: [], export: ['file'], import: ['file'],
}
const needs = { current: ['field', 'at'], asOf: ['field', 'at'], history: ['field', 'values'], snapshot: ['at', 'cells'] }
function validate(row: object, names: string, keys: string[] = []) {
  for (const key of Object.keys(row)) assert.ok(names.split(' ').includes(key), 'unknown key ' + key)
  for (const key of keys) assert.ok(Reflect.get(row, key) != null, 'needs ' + key)
}
function parse(json: string): Fixture {
  const f = JSON.parse(json) as Fixture
  validate(f, 'name kind subject schema steps')
  assert.ok(f.name.trim() && f.subject.trim())
  assert.equal(new Set(f.schema.map(s => s.id)).size, f.schema.length)
  const authority = (a: string) => a === 'user' || a === 'hypothesis'
  for (const field of f.schema) {
    validate(field, 'id scoped shape mayState')
    assert.ok(['single', 'list', 'prose'].includes(field.shape ?? 'single'), "shape '" + field.shape + "'")
    assert.ok(!field.mayState || field.mayState.every(authority))
  }
  assert.equal(new Set(f.steps.map(s => s.id)).size, f.steps.length, 'step IDs are used once')
  const earlier = new Set<string>()
  for (const s of f.steps) {
    assert.ok(s.id && Object.hasOwn(required, s.op), 'none of the known operations')
    validate(s, 'id op field scope value at source authority replaces outcome from to moved file count imported then', required[s.op])
    assert.ok(!s.authority || authority(s.authority))
    assert.ok(!s.replaces || earlier.has(s.replaces), 'replaces names no earlier assertion')
    if (s.op === 'set' || s.op === 'correct') earlier.add(s.id)
    for (const r of s.then ?? []) {
      assert.ok(Object.hasOwn(needs, r.read))
      validate(r, 'read field scope at value authority rivals outranked values cells', needs[r.read])
      for (const c of r.cells ?? []) validate(c, 'field scope value')
    }
  }
  return f
}

const slot = (cell: Cell) => cell.field + (cell.scope ? '@' + cell.scope : '')
const show = (v: unknown) => v == null ? '(none)' : JSON.stringify(v)
async function replay(p: Profile, { subject, schema, steps }: Fixture) {
  const files = new Map<string, string[]>(), stated = new Map<string, string>()
  const unfit = schema.filter(s => s.shape && s.shape !== 'single').map(s => s.id)
  const mismatches: string[] = []
  let replayed = 0, reads = 0
  for (const s of steps) {
    const compare = (where: string, what: string, expected: unknown, actual: unknown) => {
      if (show(expected) !== show(actual)) mismatches.push(`step ${s.id}, ${where}: ${what}: expected ${show(expected)}, got ${show(actual)}`)
    }
    const auth = s.authority ?? 'user', at = Date.parse(s.at)
    const f = { subject, field: s.field, scope: s.scope }
    if (s.op === 'set' || s.op === 'correct') {
      const declared = schema.find(d => d.id === f.field)
      if (unfit.includes(f.field)) continue
      if (!declared || f.scope && !declared.scoped || declared.mayState && !declared.mayState.includes(auth)) {
        compare(f.field, 'schema', true, false)
        continue
      }
      if (s.op === 'set') stated.set(s.id, (await p.set(f, s.value, at, s.source, auth)).handle)
      else {
        const handle = stated.get(s.replaces)
        if (!handle) { compare(f.field, 'replaces', s.replaces, undefined); continue }
        const result = await p.correct(f, s.value, at, s.source, handle, auth)
        compare(f.field, 'outcome', s.outcome ?? 'applied', result)
        if (result === 'applied') {
          const claim = identity(f, s.value, at, s.source, auth)
          stated.set(s.id, (await p.history(f)).find(c => c.claim === claim)!.handle)
        }
      }
    } else if (s.op === 'rename') {
      if ([s.from, s.to].some(name => !schema.some(d => d.id === name))) { compare(s.to, 'schema', true, false); continue }
      if ([s.from, s.to].some(name => unfit.includes(name))) continue
      const count = await p.rename(subject, s.from, s.to)
      if (s.moved !== undefined) compare(s.to, 'moved', s.moved, count)
    } else if (s.op === 'forget') await p.forget(subject)
    else if (s.op === 'export') {
      const lines = await p.export(subject)
      files.set(s.file, lines)
      if (s.count !== undefined) compare(subject, 'exported', s.count, lines.length)
    } else {
      const report = await p.import(subject, files.get(s.file)!)
      if (s.imported !== undefined) compare(subject, 'imported', s.imported, report.imported)
    }
    replayed++
    for (const r of s.then ?? []) {
      if (unfit.includes(r.field)) continue
      const key = { subject, field: r.field, scope: r.scope }, when = Date.parse(r.at)
      reads++
      if (r.read === 'current') {
        const actual = await p.read(key, when)
        compare(slot(r), 'current value', r.value, actual.current?.value)
        if (r.authority) compare(slot(r), 'authority', r.authority, actual.current?.auth)
        if (r.rivals) compare(slot(r), 'rivals', r.rivals, actual.rivals.map(c => c.value))
        if (r.outranked) compare(slot(r), 'outranked', r.outranked, actual.outranked.map(c => c.value))
      } else if (r.read === 'asOf') compare(slot(r), 'as of', r.value, (await p.asOf(key, when))?.value)
      else if (r.read === 'history') compare(slot(r), 'history', r.values, (await p.history(key)).map(c => c.value))
      else {
        const snapshot = await p.snapshot(subject, when)
        compare(subject, 'slots', r.cells!.map(c => [slot(c), c.value]), snapshot.fields.map(v => [slot(v), v.read.current?.value]))
      }
    }
  }
  return { mismatches, replayed, reads, unfit }
}

const folder = new URL('./fixtures/', import.meta.url)
const load = (name: string) => parse(readFileSync(new URL(name + '.profile.json', folder), 'utf8'))
test('both original profile fixtures are present', () => {
  assert.deepEqual(readdirSync(folder).sort(), ['not-fitting.profile.json', 'person-reference.profile.json'])
})
for (const name of ['person-reference', 'not-fitting']) eachStore('replays the ' + name + ' fixture', async p => {
  const result = await replay(p, load(name))
  assert.deepEqual(result.mismatches, [])
  assert.ok(result.replayed > 0 && result.reads > 0)
})
eachStore('replays all thirteen steps and fifteen reads', async p => {
  assert.deepEqual(await replay(p, load('person-reference')), { replayed: 13, reads: 15, mismatches: [], unfit: [] })
})
eachStore('identifies a changed expectation by step, field and both values', async p => {
  const f = load('person-reference')
  f.steps.find(s => s.id === 's5')!.then![0]!.value = 'Paris'
  assert.deepEqual((await replay(p, f)).mismatches, ['step s5, address.city@home: current value: expected "Paris", got "Berlin"'])
})
eachStore('reports list and prose fields without writing them', async (p, raw) => {
  const result = await replay(p, load('not-fitting'))
  assert.deepEqual(result.unfit, ['lanes', 'decision.storage'])
  assert.deepEqual(result.mismatches, [])
  assert.deepEqual((await raw.list({ taskKey: task('x1'), enabledOnly: false })).map(r => r.kind), ['stack.language', 'stack.language'])
})
test('four operations outside the declared schema write nothing', async () => {
  const raw = memoryCurated()
  const result = await replay(overCurated(raw), parse(`{ "name": "t", "kind": "k", "subject": "x1",
              "schema": [ { "id": "a", "mayState": ["user"] }, { "id": "b", "scoped": false } ],
              "steps": [
                { "id": "s1", "op": "set", "field": "undeclared", "value": "v", "at": "2026-01-01T00:00:00Z", "source": "c:1" },
                { "id": "s2", "op": "set", "field": "b", "scope": "home", "value": "v", "at": "2026-01-01T00:00:00Z", "source": "c:1" },
                { "id": "s3", "op": "set", "field": "a", "value": "v", "at": "2026-01-01T00:00:00Z", "source": "m:1", "authority": "hypothesis" },
                { "id": "s4", "op": "rename", "from": "a", "to": "undeclared" }
              ] }`))
  assert.deepEqual(result.mismatches.map(m => m.slice(5, 7)), ['s1', 's2', 's3', 's4'])
  assert.ok(result.mismatches.every(m => m.includes('schema')))
  assert.deepEqual(raw.list(), [])
})
for (const [json, error] of [
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [], "steps": [ { "id": "s1", "op": "mutate" } ] }`, /none of/],
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [], "steps": [ { "id": "s1", "op": "forget" }, { "id": "s1", "op": "forget" } ] }`, /used once/],
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [], "steps": [ { "id": "s1", "op": "set", "field": "a", "value": "v", "source": "c" } ] }`, /needs at/],
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [], "steps": [ { "id": "s1", "op": "correct", "field": "a", "value": "v", "at": "2026-01-01T00:00:00Z", "source": "c", "replaces": "s9" } ] }`, /replaces names no earlier/],
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [ { "id": "a", "shape": "table" } ], "steps": [] }`, /shape 'table'/],
  [`{ "name": "t", "kind": "k", "subject": "x", "schema": [], "steps": [ { "id": "s1", "op": "forget", "then": [ { "read": "current", "field": "a" } ] } ] }`, /needs at/],
] as const) test('malformed fixture ' + error, () => assert.throws(() => parse(json), error))
test('a misspelt key fails validation', () => {
  assert.throws(() => parse('{"name":"t","kind":"k","subject":"x","schema":[],"steps":[{"id":"s1","op":"forget","thne":[]}]}'))
})
