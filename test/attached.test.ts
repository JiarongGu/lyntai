// Something of an application's own that stands on the memory as dreams do, with what the package gives to everybody: it sorts what is said into kinds as it is written. The core knows
// nothing of it, and nothing in it had to be opened up for it.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Ask, Memory, MemoryWrite } from '../src/index.ts'
import { home, ids, memoryOf } from './help.ts'

/** What is worth keeping of what somebody says, each of one of these kinds. The words themselves are kept apart, and what was found in them stands on them. */
function sorting(memory: Memory, { kinds, ask }: { kinds: Record<string, string>; ask: Ask }) {
  const note = 'sorting/open'
  async function sort(taskKey: string, id: number): Promise<number[]> {
    const [said] = await memory.entries({ taskKey, ids: [id] })
    if (!said) return []
    const before = (await memory.recall({ taskKey, query: said.content!, lens: 'lookup', derived: 'itself', detail: 'full', where: (e) => e.kind !== undefined && e.kind in kinds })).items
    const { keep } = JSON.parse(await ask({ system: `Kinds: ${JSON.stringify(kinds)}`, user: JSON.stringify({ said: said.content, before: before.map((b) => ({ id: b.id, text: b.content })) }) })) as { keep: { kind: string; text: string; instead?: number }[] }
    return memory.change((change) => {
      // the words may have gone, or be somebody else's, while the model was thinking
      if (change.entry(id)?.revision !== said.revision) return []
      change.note(taskKey, `${note}/${id}`, undefined)
      return keep.filter((k) => k.kind in kinds).map((k) => change.remember({ taskKey, scope: said.scope, kind: k.kind, content: k.text, by: said.by, from: [id], derived: true, supersedes: before.some((b) => b.id === k.instead) ? [k.instead!] : undefined }))
    })
  }
  return {
    /** Keeps what was said, and what is found in it. A model that fails loses nothing: `later` sorts what is still open. */
    async keep(write: MemoryWrite): Promise<{ id: number; found: number[] }> {
      const id = await memory.change((change) => { const id = change.remember({ ...write, kind: 'said' }); change.note(write.taskKey, `${note}/${id}`, true); return id })
      return { id, found: await sort(write.taskKey, id).catch(() => []) }
    },
    later: async (taskKey: string): Promise<number[]> => (await Promise.all((await memory.notes(taskKey, note)).map((n) => sort(taskKey, Number(n.name.split('/').at(-1)))))).flat(),
  }
}

test('what is said can be sorted as it is written, by something that stands on the memory from outside', async (t) => {
  let isDown = false
  const ask: Ask = async ({ user }) => {
    if (isDown) throw new Error('down')
    const { said, before } = JSON.parse(user) as { said: string; before: { id: number; text: string }[] }, day = /on (\w+)s/.exec(said)?.[1]
    return JSON.stringify({ keep: day ? [{ kind: 'rule', text: `Water the plants on ${day}s.`, instead: before.find((b) => b.text.startsWith('Water'))?.id }] : /tea/.test(said) ? [{ kind: 'preference', text: 'Mei takes tea without sugar.' }, { kind: 'poem', text: 'no such kind' }] : [] })
  }
  const memory = memoryOf(t, { apart: { said: true } }), sorter = sorting(memory, { ask, kinds: { rule: 'how somebody wants something done', preference: 'what somebody likes' } })
  await sorter.keep({ ...home, by: 'Mei', content: 'Well, hello there!' })
  const tea = await sorter.keep({ ...home, by: 'Mei', content: 'No sugar in my tea, please, as ever.' }), first = await sorter.keep({ ...home, by: 'Mei', content: 'Could you water the plants on Mondays?' })
  const all = async (query: string) => (await memory.recall({ taskKey: 'me', query, lens: 'lookup', detail: 'full' })).items.map((i) => [i.kind, i.content, i.from])
  assert.deepEqual(await all('water plants tea'), [['rule', 'Water the plants on Mondays.', [first.id]], ['preference', 'Mei takes tea without sugar.', [tea.id]]].sort((a, b) => (a[0]! < b[0]! ? 1 : -1)))

  // said otherwise later, the one gives way to the other; and if that is forgotten, the first holds again
  const then = await sorter.keep({ ...home, by: 'Mei', content: 'No, make that on Fridays, the plants.' })
  assert.deepEqual((await all('water plants')).map(([, text]) => text), ['Water the plants on Fridays.'])
  assert.equal(await memory.forget('me', [then.id]), 2)
  assert.deepEqual((await all('water plants')).map(([, text]) => text), ['Water the plants on Mondays.'])

  // what a model did not answer for is sorted later
  isDown = true
  const open = await sorter.keep({ ...home, by: 'Lin', content: 'I water the plants on Sundays.' })
  assert.deepEqual([open.found, (await memory.entries({ taskKey: 'me', kind: 'said' })).length], [[], 4])
  isDown = false
  const found = await sorter.later('me')
  assert.deepEqual([found.length, await sorter.later('me'), (await memory.expand(first.found[0]!)).items[0]?.validity?.supersededBy], [1, [], found[0]])
  assert.deepEqual(ids((await memory.expand(open.id)).items), [open.id, ...found], 'and from the words it leads to what was found in them')
})
