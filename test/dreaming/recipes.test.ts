// Recorded from the .NET DreamJournal with its test provider and the same 40 daily notes.
// Hash the actual proposal/check prompts and the resulting texts and citations together.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { memoryCurated } from '../../src/index.ts'
import { dreamJournal, type DreamRecipe } from '../../src/dreaming/index.ts'
import { place, Provider, range, topic } from './provider.ts'

const expected = JSON.parse(readFileSync(new URL('./recipe-results.json', import.meta.url), 'utf8'))
const switches = ['compactRows', 'linkedRows', 'linkUse', 'increment', 'nearestOnly', 'bothEnds'] as const satisfies (keyof DreamRecipe)[]

for (let mask = 0; mask < 64; mask++) {
  const recipe: DreamRecipe = Object.fromEntries(switches.map((key, i) => [key, !!(mask & (1 << i))]))
  const valid = Object.hasOwn(expected, mask + '-hard')
  for (const check of valid ? ['hard', 'soft', false] as const : [false] as const) {
    const name = mask + '-' + (check || 'off')
    test('dream recipe ' + name + (valid ? ' reproduces the measured windows' : ' rejects an ineffective switch'), async () => {
      let time = Date.parse('2026-01-01T09:00:00Z')
      const now = () => new Date(time)
      const notes = memoryCurated({ now }), provider = new Provider()
      for (const i of range(1, 40)) {
        notes.add({ ...place, kind: 'note', content: 'day ' + i + ' walked' })
        time += 86_400_000
      }
      const journal = dreamJournal({ notes, ask: provider.ask, now, policy: { grade: () => 'associative' } })
      const book = await journal.create(place)
      for (const i of [1, 2, 3]) provider.propose(topic('Walks ' + i))
      const plan = journal.dream(book, { windowSize: 4, maxCalls: 3, recipe, check })
      if (!valid) {
        await assert.rejects(plan, /switch/)
        assert.equal(provider.calls.length, 0)
        return
      }
      const { after } = await plan
      const changes = after.changes.map(c => ({ text: c.text, cited: c.evidence.map(e => e.key) }))
      const prompts = [...provider.calls, ...provider.checks].map(c => [c.system, c.user, c.schema])
      const hash = createHash('sha256').update(JSON.stringify({ changes, prompts })).digest('hex')
      assert.deepEqual({ skipped: after.skippedSources, calls: after.calls.length, changes: changes.length, hash }, expected[name])
    })
  }
}
