// Records of a project read from Markdown, and the questions made of them.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chunksOf, outcomeOf, overlapOf, questionsOf, type RecordQuestion } from './record-questions.ts'
import { archiveOf, decisionOf, decisionsOf, fixesOf, isAmendment, leadsAsFields, namesIn, type ProjectRecord } from './records.ts'

const decisionOne = `## D7 — The ledger rotates nightly (2026-03-01)

**Decision.** The ledger file rotates at midnight so no reader holds a day-old handle.

**Why.** A long-lived handle pinned the disk.

**Rejected.** Rotating by size, because sizes differ per host.

**Amended 2026-04-02 (ROT2): the rotation also compresses the closed file.** Compression runs after the swap.

## Note, 2026-05-01 (ROT3): the compressed file keeps its mtime

Tools that sort by age keep working.`
const decisionTwo = `## D9 — Compression is off for small ledgers (2026-06-01)

**Decision.** A ledger under a megabyte is left uncompressed.

**This amends:** D7 (the rotation compresses only a ledger over a megabyte).`
const fixLog = `# Fix log

## 2026-06-10 - The nightly job hung on a locked file (LOCK1)

- **Symptom:** the nightly rotation never finished and the process sat idle for hours.
- **Root cause:** the rotate step waited on a handle a reader never released.
- **Fix:** the reader releases the handle before the swap.
- **Verify:** the job finished in two seconds.

## 2026-06-11 - A second entry (TWO2)

- **Symptom:** an entirely different failure with enough words to count here.
- **Fix:** changed it.`
const archive = `# Archive

## ROT1 — rotate the ledger at midnight every day (2026-03-02, D7)

Shipped the nightly rotation.

## Retired the old exporter (2026-03-03)

Removed it.`
const labels = ({ sections }: ProjectRecord): string[] => sections.map(({ label }) => label)
const recordOf = (record: Partial<ProjectRecord>): ProjectRecord => ({ key: 'A0001', kind: 'archive', title: 't', cites: [], amends: [], sections: [], ...record })

test('a decision is read in labelled sections, with what amends it apart', () => {
  const { key, title, date, sections } = decisionOf(decisionOne)!
  assert.deepEqual([key, title, date], ['D7', 'The ledger rotates nightly', '2026-03-01'])
  assert.deepEqual(sections.map(({ label }) => label), ['decision', 'why', 'rejected', 'amended', 'note'])
  assert.deepEqual([sections[3]!.tag, sections[3]!.headline], ['Amended 2026-04-02 (ROT2)', 'the rotation also compresses the closed file'])
  assert.ok(isAmendment(sections[4]!))
  assert.equal(sections[4]!.headline, 'the compressed file keeps its mtime')
})

test('a decision that amends another one names it', () => assert.deepEqual(decisionOf(decisionTwo)!.amends, ['D7']))
test('a text without the heading of a decision is none', () => assert.equal(decisionOf('just prose\n\n## Not a decision\n\nbody'), undefined))

test('a log of fixes is read entry by entry with its fields', () => {
  const fixes = fixesOf(fixLog)
  assert.equal(fixes.length, 2)
  assert.equal(fixes[0]!.title, 'The nightly job hung on a locked file')
  assert.deepEqual(labels(fixes[0]!), ['symptom', 'root', 'fix', 'verify'])
})

test('the other two forms of a heading for a fix are read too', () => {
  const fixes = fixesOf('## STUCK1 (open): a job that stalls under load (since 2026-09-25)\n\n- **Symptom:** it stalls.\n\n## A retry left a quest parked a second time (2026-10-05)\n\n- **Symptom:** parked twice.\n\n## Undated heading\n\n- **Symptom:** ignored.')
  assert.deepEqual(fixes.map(({ title }) => title), ['STUCK1 (open): a job that stalls under load', 'A retry left a quest parked a second time'])
  assert.equal(fixes[0]!.date, '2026-09-25')
})

test('an archive names the decisions beside its dates, without the IDs of the tasks', () => {
  const [first, second, ...more] = archiveOf(archive)
  assert.deepEqual(more, [])
  assert.equal(first!.title, 'rotate the ledger at midnight every day')
  assert.deepEqual([first!.cites, second!.cites], [['D7'], []])
})

test('all decisions in one file are read as from a file each', () => {
  const all = decisionsOf(`# Decisions\n\n## Index\n\nD7, D9\n\n${decisionOne}\n\n${decisionTwo}`)
  assert.deepEqual(all, [decisionOf(decisionOne), decisionOf(decisionTwo)])
})

test('a log of fixes in bold paragraphs is read by its fields', () => {
  const fixes = fixesOf(leadsAsFields('## 2026-06-10 — The nightly job hung\n\n**Symptom.** The nightly rotation never finished.\n\n**Root cause.** The rotate step waited on a handle.\n\n**Fix.** The reader releases the handle.'))
  assert.deepEqual(fixes.map(labels), [['symptom', 'root', 'fix']])
})

test('a record names every decision in its text and never itself', () => {
  assert.deepEqual(namesIn(recordOf({ key: 'F0001', kind: 'fix', sections: [{ label: 'fix', tag: 'fix', headline: '', body: 'As **D7** says, not D7x; see D9.' }] })), ['D7', 'D9'])
  assert.deepEqual(namesIn(decisionOf(decisionTwo)!), ['D7'])
  assert.deepEqual(namesIn(archiveOf(archive)[0]!), ['D7'])
})

test('what questions quote is held back from what can be found', () => {
  const texts = chunksOf(fixesOf(fixLog)).map(({ text }) => text), decided = chunksOf([decisionOf(decisionOne)!]).map(({ text }) => text)
  assert.ok(!texts.some((text) => text.includes('sat idle for hours') || text.includes('hung on a locked file')))
  assert.ok(texts.some((text) => text.includes('never released')))
  assert.ok(decided.length > 0)
  assert.ok(!decided.some((text) => text.includes('also compresses the closed file')))
})

test('a chunk stays within its record and below the limit, and the oldest come first', () => {
  const long = recordOf({ date: '2026-02-01', sections: [{ label: 'body', tag: '', headline: '', body: Array(120).fill('alpha beta gamma delta').join(' ') }] }), older = recordOf({ key: 'A0002', date: '2026-01-01', sections: [{ label: 'body', tag: '', headline: '', body: 'short' }] })
  const chunks = chunksOf([long, older], { maxChars: 300, minChars: 100 })
  assert.equal(chunks[0]!.recordKey, 'A0002')
  assert.ok(chunks.every(({ text }) => text.length <= 300))
  assert.ok(chunks.filter(({ recordKey }) => recordKey === 'A0001').length > 1)
})

test('questions are made of how the records are built, and the same ones every time', () => {
  const records = [...decisionsOf(`${decisionOne}\n\n${decisionTwo}`), ...fixesOf(fixLog), ...archiveOf(archive)], questions = questionsOf(records, 10, 1), of = (kind: RecordQuestion['kind']) => questions.filter((question) => question.kind === kind)
  assert.deepEqual(questionsOf(records, 10, 1), questions)
  assert.ok(of('fix-symptom').some(({ text }) => text.startsWith('the nightly rotation never finished')))
  assert.ok(of('decision-rejected').some(({ gold }) => gold[0]!.label === 'rejected'))
  assert.ok(of('amendment-change').some(({ text }) => text === 'the rotation also compresses the closed file'))
  assert.deepEqual(of('amender-of-decision').map(({ gold }) => gold.map(({ recordKey }) => recordKey)), [['D9', 'D7']])
  assert.ok(of('archive-delivered').some(({ gold }) => gold[0]!.recordKey === 'A0001'))
})

test('a ranking is scored by rank, precision and recall, and by a stale answer', () => {
  const decision = decisionOf(decisionOne)!, chunks = chunksOf([decision], { maxChars: 120, minChars: 1 }), withLabel = (label: string) => chunks.find(({ labels: all }) => all.includes(label))!
  const question: RecordQuestion = { id: 0, kind: 'amendment-change', text: 'x', gold: [{ role: 'amendment', recordKey: 'D7', section: labels(decision).indexOf('amended') }, { role: 'stale', recordKey: 'D7', label: 'amended', isOther: true }] }
  const staleFirst = outcomeOf(question, [withLabel('decision'), withLabel('amended')]), amendedFirst = outcomeOf(question, [withLabel('amended'), withLabel('decision')])
  assert.deepEqual(staleFirst.firstRank, { amendment: 2, stale: 1 })
  assert.deepEqual([staleFirst.hit(1), staleFirst.hit(2)], [false, true])
  assert.equal(staleFirst.reciprocal, 0.5)
  assert.equal(staleFirst.precision(2), 0.5)
  assert.equal(amendedFirst.firstRank.amendment, 1)
  assert.equal(amendedFirst.recall(1, 1), 1)
  assert.deepEqual(outcomeOf(question, []).primaryAtRank, [])
})

test('the overlap is how much of a question a search by words can use', () => {
  assert.equal(overlapOf('rotation compresses ledger', ['The ledger rotation compresses files']), 1)
  assert.equal(overlapOf('handle pinned disk', ['completely unrelated words here']), 0)
  assert.equal(overlapOf('the and for', ['the and for']), 0)
})
