// Taken through a whole corpus, a memory answers every question as the .NET library does: with the same entries in the same order,
// and as well remembered. Its answers were noted there. If one of these moves, two applications that share a memory disagree.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { graphMemory } from '../../src/core/graph/engine.ts'
import { burstDampened } from '../../src/core/policies/index.ts'
import type { MemoryItem, MemoryRef } from '../../src/core/records.ts'
import { memoryGraph } from '../../src/stores/memory.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'
import { close } from '../core/policies/helpers.ts'
import { generateCorpus, idOf, type CorpusLanguage } from './corpus.ts'

/** The answers one after another, the number of items in all of them, and the sums of their scores and of how well they are remembered. */
const known: [CorpusLanguage, lens: 'lookup' | 'wander' | undefined, store: 'memory' | 'sqlite', answers: string, items: number, score: number, retrievability: number][] = [
  ['english', undefined, 'memory', 'd1474726a0b80a1a', 1806, 120.5869071032172, 1727.3248051026162],
  ['english', undefined, 'sqlite', '1a7e16380391a6b6', 1845, 204.86780218782238, 1765.0731330536084],
  ['english', 'lookup', 'memory', '375b26a105556354', 1339, 123.52641427638007, 712.2252488552609],
  ['english', 'lookup', 'sqlite', 'fc8898638d232661', 1339, 211.8626503233323, 597.7335861743597],
  ['english', 'wander', 'memory', '4297b4dfa081a16b', 1379, 149.27279376163645, 880.1457686393011],
  ['english', 'wander', 'sqlite', '57df16aa0da6ea09', 1379, 182.31437917101718, 809.908134042424],
  ['chinese', undefined, 'memory', 'c846d3fb7f189697', 1837, 241.19037151127984, 1784.5497686464093],
  ['chinese', undefined, 'sqlite', '51dbc4c69c85ff32', 1856, 168.83862079646744, 1770.6041044127016],
  ['chinese', 'lookup', 'memory', '6d8e93b638f680bb', 1654, 154.7626200617255, 840.0340711719712],
  ['chinese', 'lookup', 'sqlite', '475beeaa69610871', 1335, 194.4895316209467, 597.9887106433943],
  ['chinese', 'wander', 'memory', 'f70794689edb7d81', 1694, 208.98636734932654, 1007.7135028058161],
  ['chinese', 'wander', 'sqlite', '462276e22c15597d', 1375, 207.62926877761578, 798.7879811737395],
]

for (const [language, lens, kept, answers, count, score, retrievability] of known) {
  test(`${language}, ${lens ?? 'no'} lens, ${kept}: every answer is the known one`, async () => {
    let time = Date.UTC(2026, 0, 1, 12)
    const now = () => new Date(time), store = kept === 'sqlite' ? sqliteStores(':memory:', { now }).graph : memoryGraph({ now }), engine = graphMemory('e', store, undefined, { now, aging: [burstDampened({ now })] })
    const written = new Map<string, MemoryRef>(), given: MemoryItem[][] = [], seen = lens && { lens }
    for (const [i, step] of generateCorpus({ attributeCount: 3, expandRatio: 3, authoritativeCount: 2, routineCount: 6, language }, 12345).entries()) {
      // three in quick succession, and a night after every 90
      time += i % 90 === 89 ? 41_000_000 : i % 3 === 0 ? 1000 + i * 7919 % 60_000 : 700
      if (step.kind === 'write') written.set(idOf(step.write.content), (await engine.remember(step.write)).reference)
      else if (step.kind === 'query') given.push((await engine.recall({ taskKey: 'corpus', scope: 'sim', query: step.text, limit: 10, ...seen })).items)
      else given.push((await engine.expand({ reference: written.get(step.entryId)!, ...seen })).items)
    }
    const items = given.flat(), sum = (of: (item: MemoryItem) => number): number => items.reduce((total, item) => total + of(item), 0)
    assert.equal(items.length, count)
    assert.equal(createHash('sha256').update(given.map((page) => page.map(({ reference }) => reference.id).join(' ')).join('\n')).digest('hex').slice(0, 16), answers)
    close(sum((item) => item.score ?? 0), score, 8)
    close(sum((item) => item.retrievability), retrievability, 8)
    store.close?.()
  })
}
