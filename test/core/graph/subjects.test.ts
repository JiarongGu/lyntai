// Entries that are about the same and share no word: once somebody says what each is about, one leads to the others.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { graphMemory, type GraphMemory } from '../../../src/core/graph/engine.ts'
import { dsr, noAnnotation, perWrite, rankFusion, type Annotate } from '../../../src/core/policies/index.ts'
import type { Grade, MemoryRecall } from '../../../src/core/records.ts'
import type { GraphStore } from '../../../src/core/store.ts'
import { say } from '../engine-fakes.ts'
import { idOf, only, refOf, sqliteGraph } from '../recall/helpers.ts'
import { noSubjects } from './helpers.ts'

const [introduces, pronoun, shared] = ['my spouse is Alice', 'she works as an anaesthetist at a hospital', 'we met on a trip to Kyoto'], cluster = { [introduces]: ['spouse'], [pronoun]: ['spouse'], [shared]: ['spouse'] }
/** An annotator with a table of subjects by content, which keeps how many recent entries it was shown each time. */
function annotatorOf(subjects: Record<string, string[]>, grade?: Grade): { annotate: Annotate; shown: number[] } {
  const shown: number[] = []
  return {
    shown,
    async annotate({ write: { content }, recent }) {
      shown.push(recent.length)
      return Object.hasOwn(subjects, content) ? { subjects: subjects[content]!, ...(grade && { grade }) } : noAnnotation
    },
  }
}
const engineWith = (annotate?: Annotate, store: GraphStore = sqliteGraph()): GraphMemory => graphMemory('subjects', store, undefined, { aging: [perWrite()], forgetting: dsr(), ranking: rankFusion(), annotate, log: () => {} })
async function written(engine: GraphMemory, ...texts: string[]): Promise<GraphMemory> {
  for (const text of texts.length > 0 ? texts : [introduces, pronoun, shared]) await engine.remember(say(text))
  return engine
}
const found = (engine: GraphMemory, query = 'my spouse'): Promise<MemoryRecall> => engine.recall({ taskKey: 't', scope: 's', query, limit: 10 })
const textsOf = ({ items }: MemoryRecall): string[] => items.map((item) => item.content ?? item.headline)
const has = (recall: MemoryRecall, part: string): boolean => textsOf(recall).some((text) => text.includes(part))

test('entries that were annotated are reached by a query for their subject', async () => {
  const recall = await found(await written(engineWith(annotatorOf(cluster).annotate)))
  assert.ok(has(recall, 'anaesthetist'))
  assert.ok(has(recall, 'Kyoto'))
})

test('without an annotator the same query reaches only the one with its words', async () => {
  const recall = await found(await written(engineWith()))
  assert.ok(has(recall, 'Alice'))
  assert.ok(!has(recall, 'anaesthetist'))
  assert.ok(!has(recall, 'Kyoto'))
})

test('the annotator is shown recent entries', async () => {
  const annotator = annotatorOf(cluster)
  await written(engineWith(annotator.annotate))
  assert.equal(annotator.shown.length, 3)
  assert.equal(annotator.shown[0], 0)
  assert.ok(annotator.shown[2]! >= 2)
})

test('one that fails leaves the entry stored', async () => {
  assert.ok(has(await found(await written(engineWith(async () => { throw new Error('the model is down') }), introduces), 'spouse'), 'Alice'))
})

test('a store that can\'t keep subjects costs the links and not the entry', async () => {
  assert.ok(has(await found(await written(engineWith(annotatorOf(cluster).annotate, noSubjects()), introduces), 'spouse'), 'Alice'))
})

test('a grade that the annotator suggests counts only where the writer states none', async () => {
  const engine = engineWith(annotatorOf(cluster, 'authoritative').annotate)
  await engine.remember(say(introduces))
  await engine.remember(say(pronoun, { grade: 'associative' }))
  const { items } = await found(engine, 'spouse'), gradeOf = (part: string) => only(items.filter((item) => (item.content ?? item.headline).includes(part))).grade
  assert.equal(gradeOf('Alice'), 'authoritative')
  assert.equal(gradeOf('anaesthetist'), 'associative')
})

test('an annotator without an opinion changes nothing', async () => {
  const recall = await found(await written(engineWith(annotatorOf({}).annotate)))
  assert.ok(has(recall, 'Alice'))
  assert.ok(!has(recall, 'Kyoto'))
  assert.deepEqual(textsOf(recall), textsOf(await found(await written(engineWith()))))
})

test('a shared subject links entries even if none of them names it', async () => {
  const [spouse, key] = ['the spouse is Alice', 'the deploy key is in the vault'], recall = await found(await written(engineWith(annotatorOf({ [spouse]: ['owner'], [key]: ['owner'] }).annotate), spouse, key), 'spouse')
  assert.ok(has(recall, 'Alice'))
  assert.ok(has(recall, 'vault'))
})

test('it works the same in Chinese', async () => {
  const [introduces, pronoun] = ['我的配偶是爱丽丝', '她在一家医院做麻醉师']
  assert.ok(has(await found(await written(engineWith(annotatorOf({ [introduces]: ['配偶'], [pronoun]: ['配偶'] }).annotate), introduces, pronoun), '我的配偶'), '麻醉师'))
})

test('of the known subjects the least used go first, so that one of many entries stays', async () => {
  const store = sqliteGraph(), engine = engineWith(undefined, store), limit = 5
  const about = async (content: string, subject: string) => store.recordSubjects('subjects', idOf(await refOf(engine, content)), [subject])
  for (let i = 0; i < 6; i++) await about(`hub fact number ${i}`, 'hub')
  for (let i = 0; i < limit + 3; i++) await about(`lone fact number ${i}`, `singleton${i}`)
  const known = await store.knownSubjects('subjects', 't', undefined, limit)
  assert.equal(known.length, limit)
  assert.ok(known.includes('hub'))
  assert.equal(known.filter((subject) => subject.startsWith('singleton')).length, limit - 1)
})
