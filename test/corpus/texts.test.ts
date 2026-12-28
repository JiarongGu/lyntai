// The texts of a corpus are character for character those that every number was measured with.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { defaultShape, generateCorpus, languages, type CorpusShape, type CorpusStep } from './corpus.ts'
import { seededRandom } from './random.ts'

test('the random numbers are those of the generator they were first made with', () => {
  const known: [seed: number, next: number[], below: number[], between: number[]][] = [
    [0, [1559595546, 1755192844, 1649316166, 1198642031, 442452829], [72, 81, 76, 55, 20], [31, 35, 33, 22, 5]],
    [12345, [143337951, 150666398, 1663795458, 1097663221, 1712597933], [6, 7, 77, 51, 79], [-2, -2, 33, 20, 34]],
    [-1, [534011718, 237820880, 1002897798, 1657007234, 1412011072], [24, 11, 46, 77, 65], [7, 0, 18, 33, 27]],
    [2_147_483_647, [1559595546, 1755192844, 1649316172, 1198642031, 442452829], [72, 81, 76, 55, 20], [31, 35, 33, 22, 5]],
    [-2_147_483_648, [1559595546, 1755192844, 1649316172, 1198642031, 442452829], [72, 81, 76, 55, 20], [31, 35, 33, 22, 5]],
  ]
  for (const [seed, next, below, between] of known) {
    const [a, b, c] = [seededRandom(seed), seededRandom(seed), seededRandom(seed)]
    assert.deepEqual([next.map(() => a.next()), below.map(() => b.below(100)), between.map(() => c.between(-5, 45))], [next, below, between], `seed ${seed}`)
  }
})

/** All that a measurement reads of a corpus. */
const textOf = (steps: readonly CorpusStep[]): string =>
  steps.map((step) => (step.kind === 'write' ? `W|${step.write.content}\n` : step.kind === 'expand' ? `E|${step.entryId}\n` : `Q|${step.text}|${step.relevantIds.join(',')}${step.supportNeeded === 0 ? '' : `|${step.supportNeeded}`}\n`)).join('')
const hashOf = (shape: Partial<CorpusShape>): string => createHash('sha256').update(textOf(generateCorpus(shape, 12345))).digest('hex')

const known: [name: string, shape: Partial<CorpusShape>, hash: string][] = [
  ['default', defaultShape, '604b02282745dc56a7d1d1286a47725043a0f694b6099046c3c5224dc5dcc60e'],
  ['attributes', { attributeCount: 3 }, 'fd577bf6cd50a7f5fb2e2b2f5f7c6bd78975991e60115fbac204b631ab9a052c'],
  ['attributes-common-cue', { attributeCount: 3, attributeCue: 'shares-common-tokens' }, '4079879638b7e1c7141723639876ebec132d274929740add2b1c22f5e4c77dc8'],
  ['expand', { expandRatio: 2 }, 'bd0d9dd9f68535ac57dc3fbe9bd1f5d97e5c9aaf5b7e4cac97fe057fa4797099'],
  ['many-candidates', { reuseRatio: 4, noiseDensity: 8, criticalRarity: 6, candidateCount: 40 }, '2f3ef4e9a5b371c1d1e5af7bf448402a794a320da2daf38cd22b727dd491e480'],
  ['routine', { routineCount: 12 }, '4790d658ed6376465a3c83ef4cedaba989e9c6319a4927b26ba1cfa2b1d1085b'],
  ['routine-standing', { routineCount: 12, routineAnswer: 'standing' }, 'c81033eb87e249b12d46d03141558b076f24bcf43d3058a8e1d1b43427af2060'],
  ['routine-settled', { routineCount: 12, routineSettleWrites: 120 }, 'af980ae4e7868220a4b9f8d57d0caf28be191b26132f638c131126ce19f0643a'],
]

for (const [name, shape, hash] of known) {
  test(`${name}: the English corpus is the known one`, () => assert.equal(hashOf(shape), hash))

  test(`${name}: every language makes another corpus of the same shape`, () => {
    const hashes = languages.map((language) => hashOf({ ...shape, language }))
    assert.equal(hashes[languages.indexOf('english')], hash)
    assert.equal(new Set(hashes).size, languages.length)
  })
}
