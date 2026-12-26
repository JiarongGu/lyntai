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
  assert.deepEqual((await memory.recall({ taskKey: 'mei', query: 'play' })).beside.map((i) => i.dream?.direction), ['mei'])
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

test('a small tool without any model finds how an error was solved', async () => {
  const fixes = openMemory(':memory:')
  await fixes.remember({ taskKey: 'build', scope: 'errors', content: 'TS5055: cannot write file. Delete dist and build again.' })
  const { items } = await fixes.recall({ taskKey: 'build', query: 'error TS5055', detail: 'full' })

  assert.equal(items[0]?.content, 'TS5055: cannot write file. Delete dist and build again.')
  fixes.close()
})
