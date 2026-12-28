// Coverage checks for the shared store and policy contracts. Use the actual exported types to
// detect a new adapter or policy, then check the registrations in the test files.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import * as core from '../../src/index.ts'
import * as postgres from '../../src/postgres.ts'
import * as policies from '../../src/core/policies/index.ts'
import * as contracts from './policies/contracts.ts'
import { graphFacts } from '../stores/graph-contract.ts'

type Factories<T, Result> = {
  [K in keyof T]: T[K] extends (...args: never[]) => infer R ? R extends Result ? K : never : never
}[keyof T & string]
type Backend = core.GraphStore | { graph: core.GraphStore }
type GraphFactories = Factories<typeof core, Backend> | Factories<typeof postgres, Backend>
const suites = {
  memoryGraph: 'memory', fileGraph: 'files', sqliteStores: 'sqlite', postgresStores: 'PostgreSQL',
} satisfies Record<GraphFactories, string>
const sources = (folder: string) => readdirSync(folder).filter(f => f.endsWith('.test.ts')).map(f => readFileSync(join(folder, f), 'utf8')).join('\n')
const stores = resolve(import.meta.dirname, '../stores')
const suitesText = sources(stores)

test('knownSubjects is required for every graph store', () => {
  const required: Partial<Pick<core.GraphStore, 'knownSubjects'>> extends Pick<core.GraphStore, 'knownSubjects'> ? false : true = true
  assert.equal(required, true)
  assert.equal(typeof core.memoryGraph().knownSubjects, 'function')
})

test('each declared graph fact has a unique place in the shared suite', () => {
  const source = readFileSync(join(stores, 'graph-contract.ts'), 'utf8')
  const declarations = [...source.matchAll(/^(?:timed|fact)\(/gm)]
  assert.equal(graphFacts.length, declarations.length)
  assert.equal(new Set(graphFacts.map(f => f.title)).size, declarations.length)
})

test('every graph fact has an executable body and declares its clock', () => {
  assert.deepEqual(new Set(graphFacts.map(f => f.isTimed)), new Set([true, false]))
  for (const { title, run } of graphFacts) {
    assert.ok(title.trim())
    assert.equal(typeof run, 'function')
    assert.equal(run.length, 1, title)
  }
})

test('each graph backend runs the same contract once', () => {
  const registered = [...suitesText.matchAll(/^graphStoreContract\('([^']+)'/gm)].map(m => m[1])
  assert.deepEqual(registered.sort(), Object.values(suites).sort())
})

test('the suite list names every shipped graph factory', () => {
  const factories = { ...core, ...postgres }
  for (const name of Object.keys(suites) as GraphFactories[]) assert.equal(typeof factories[name], 'function')
})

test('no backend pins a local copy of the shared fact count', () => {
  assert.doesNotMatch(suitesText, /graphFacts\.length|graphStoreContract\([^\n]*,\s*\d+\s*\)/)
})

type PolicyTypes = {
  forgetting: core.Forgetting, retention: core.Retention, aging: core.Aging, salience: core.Salience,
  ranking: core.Ranking, annotate: core.Annotate, verify: core.Verify,
}
type Coverage = { [K in keyof PolicyTypes]: Record<Factories<typeof policies, PolicyTypes[K]>, true> }
const coverage = {
  forgetting: { dsr: true, modulated: true }, retention: { salienceRetention: true },
  aging: { perWrite: true, contentSize: true, elapsed: true, burstDampened: true },
  salience: { neutralSalience: true, structuralSalience: true },
  ranking: { rankFusion: true, multiplicative: true, compositeRanking: true },
  annotate: { askAnnotation: true }, verify: { askVerification: true, scoringVerification: true },
} satisfies Coverage

test('every policy with a shared contract has a registered suite', () => {
  const text = sources(join(import.meta.dirname, 'policies'))
  for (const [part, factories] of Object.entries(coverage)) {
    for (const name of Object.keys(factories)) assert.ok(text.includes(part + "Contract('" + name + "'"), name)
  }
})

test('every policy suite maps to an existing contract', () => {
  const names = Object.keys(contracts).filter(name => name.endsWith('Contract'))
  assert.deepEqual(names.sort(), Object.keys(coverage).map(k => k + 'Contract').sort())
})
