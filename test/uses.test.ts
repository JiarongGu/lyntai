import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openMemory, type MemoryItem } from '../src/index.ts'

// Three applications that have little in common. Each is written as its author would write it, and knows only what it uses.

const headlines = (items: MemoryItem[]) => items.map((i) => i.headline)

test('a companion remembers both sides, what it promised and how that felt', async () => {
  const ask = async ({ system }: { system: string }) => (system.includes('"checks"')
    ? '{"checks":[{"id":1,"contradicts":false,"misattributed":false,"supported":true}]}'
    : '{"entries":[{"text":"Mei is afraid before a play and calm once she went through it with Otto.","from":[1,2]}]}')
  let today = new Date('2026-03-02T20:00:00')

  const memory = openMemory(':memory:', {
    now: () => today,
    beside: { feeling: 3, trait: 0 },                          // feelings are told beside the facts; traits only when asked for
    fades: (entry) => (entry.kind === 'promise' ? 0 : 1),      // what was promised does not fade
  })
  const mei = { taskKey: 'mei', scope: 'chat', story: 'the play' }

  const said = await memory.remember({ ...mei, content: 'I am afraid I will forget my lines.', by: 'Mei', at: today, source: 'chat/41' })
  await memory.remember({ ...mei, kind: 'promise', content: 'We go through the lines on Sunday.', by: 'Otto', from: [said.id], followUp: '2026-03-08' })
  await memory.remember({ ...mei, kind: 'feeling', content: 'Her voice shook, and I wanted to stay.', by: 'Otto', from: [said.id] })
  await memory.remember({ taskKey: 'mei', scope: 'me', kind: 'trait', content: 'I promise too much when I am tired.', from: [said.id] })

  // before it speaks
  const { items, beside } = await memory.recall({ taskKey: 'mei', query: 'forget my lines' })
  const sure = await memory.recall({ taskKey: 'mei', kind: 'trait', where: (entry) => entry.days.length >= 3 })
  // on Sunday morning, one thing at a time
  today = new Date('2026-03-08T09:00:00')
  const due = await memory.followUps({ taskKey: 'mei', limit: 1, quietDays: 7 })
  await memory.raised(due[0]!.id, { taskKey: 'mei' })
  // when she asks how it was back then
  const [play] = await memory.retrace({ taskKey: 'mei', id: items[0]!.id })
  // at night
  const dream = await memory.dream({ taskKey: 'mei', ask, direction: 'mei', wants: 'What helps Mei.' })
  await memory.acceptDream(dream)

  assert.deepEqual([headlines(items).toSorted(), headlines(beside)], [['I am afraid I will forget my lines.', 'We go through the lines on Sunday.'], ['Her voice shook, and I wanted to stay.']])
  assert.deepEqual([sure.items, headlines(due), await memory.followUps({ taskKey: 'mei' })], [[], ['We go through the lines on Sunday.'], []])
  assert.deepEqual([play?.name, play?.items.map((i) => i.kind)], ['the play', [undefined, 'promise', 'feeling', 'trait']])
  assert.equal((await memory.recall({ taskKey: 'mei', query: 'afraid before a play' })).items[0]?.dream?.direction, 'mei')
  memory.close()
})

test('a notebook with a calendar pins, reminds, gathers a project and throws away', async () => {
  let today = new Date('2026-03-02T09:00:00')

  const notes = openMemory(':memory:', {
    now: () => today,
    fades: 0,                                                  // a note from last year is as good as one from today
    weight: (note) => (note.metadata?.pinned ? 2 : 1),         // what is pinned comes first
  })
  const garden = { taskKey: 'notes', scope: 'garden', story: 'the garden' }

  await notes.remember({ ...garden, content: 'Beans want sun and a pole.', at: new Date('2025-04-01') })
  await notes.remember({ ...garden, content: 'Beans: sow after the last frost.', at: new Date('2025-05-12'), metadata: { pinned: 'yes' } })
  const wrong = await notes.remember({ ...garden, content: 'Beans like shade.', at: new Date('2025-05-13') })
  await notes.remember({ taskKey: 'notes', scope: 'calendar', content: 'Dentist at nine.', followUp: '2026-03-09' })

  const found = await notes.recall({ taskKey: 'notes', query: 'beans' })
  const may = await notes.recall({ taskKey: 'notes', where: (note) => note.at?.getMonth() === 4 })
  const [project] = await notes.retrace({ taskKey: 'notes', query: 'the garden' })
  await notes.forget('notes', [wrong.id])
  today = new Date('2026-03-09T07:00:00')
  const reminders = await notes.followUps({ taskKey: 'notes', quietDays: 0 })   // every morning until it is done

  assert.equal(found.items[0]?.headline, 'Beans: sow after the last frost.')
  assert.deepEqual(headlines(may.items).toSorted(), ['Beans like shade.', 'Beans: sow after the last frost.'])
  assert.deepEqual(headlines(project!.items), ['Beans want sun and a pole.', 'Beans: sow after the last frost.', 'Beans like shade.'])
  assert.deepEqual([headlines(reminders), (await notes.recall({ taskKey: 'notes', query: 'shade' })).items], [['Dentist at nine.'], []])
  notes.close()
})

test('an assistant answers what was said, when, where, and what was said around it', async () => {
  const memory = openMemory(':memory:', { threadKey: 'chat', now: () => new Date('2026-12-26T21:00:00') })
  const day = (date: number, hour: number) => new Date(2026, 11, date, hour)
  const hear = async (content: string, at: Date, line: number, more = {}) =>
    (await memory.remember({ taskKey: 'us', scope: 'chat', content, at, source: `logs/${at.getDate()}.jsonl`, metadata: { chat: `c${at.getDate()}`, line: String(line) }, ...more })).id
  const five = await hear('We meet at five.', day(20, 9), 12)
  const six = await hear('Better at six.', day(22, 9), 3, { supersedes: [five] })
  const seven = await hear('Seven it is, for the meeting.', day(24, 10), 40, { supersedes: [six] })
  await hear('Bring the blue folder.', day(24, 11), 41)
  await hear('The lift is broken.', day(24, 12), 42)
  await hear('It was a quiet evening.', day(26, 20), 7)

  // what holds now, with what it took the place of and when; and where to read it again
  const { items: [now] } = await memory.recall({ taskKey: 'us', query: 'meeting' })
  assert.deepEqual([now?.id, now?.source, now?.metadata?.line], [seven, 'logs/24.jsonl', '40'])
  assert.deepEqual(now?.earlier?.map((e) => [e.headline, e.at, e.end]), [['Better at six.', day(22, 9), day(24, 10)], ['We meet at five.', day(20, 9), day(22, 9)]])
  // what was said on a day, and from one day to another
  const on = async (from: string, to = from) => headlines((await memory.recall({ taskKey: 'us', where: (e) => e.days.some((d) => d >= from && d <= to), validity: 'history' })).items).toSorted()
  assert.deepEqual(await on('2026-12-24'), ['Bring the blue folder.', 'Seven it is, for the meeting.', 'The lift is broken.'])
  assert.deepEqual(await on('2026-12-20', '2026-12-22'), ['Better at six.', 'We meet at five.'])
  // back to that time, with what was said around it
  assert.deepEqual(headlines(await memory.around(seven, { before: 2, after: 1 })), ['Seven it is, for the meeting.', 'Bring the blue folder.'])
  // by the words that were said, by those one has in mind, and what was said a moment ago
  await memory.remember({ taskKey: 'us', scope: 'chat', content: 'She will come after all.', foundBy: ['I was afraid she had given up on us'] })
  assert.equal((await memory.recall({ taskKey: 'us', query: 'did she give up', lens: 'wander' })).items[0]?.headline, 'She will come after all.')
  memory.close()
})

test('a small tool without any model finds how an error was solved', async () => {
  const fixes = openMemory(':memory:')
  await fixes.remember({ taskKey: 'build', scope: 'errors', content: 'TS5055: cannot write file. Delete dist and build again.' })
  const { items } = await fixes.recall({ taskKey: 'build', query: 'error TS5055', detail: 'full' })

  assert.equal(items[0]?.content, 'TS5055: cannot write file. Delete dist and build again.')
  fixes.close()
})
