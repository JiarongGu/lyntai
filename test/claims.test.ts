import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openMemory, type Dream, type DreamFinding, type Memory, type MemoryWrite } from '../src/index.ts'

// Many short lives, each lived twice: once with dreams that lean on one another, are taken back whole or in part and come in any order, once
// without any. The people in them write, correct, end, forget and repeat themselves meanwhile. Taking all dreams back leaves the second life.

interface Said { test: number; control: number; content: string; over?: true }

/** All that is told of every entry, by its words, since the two lives number theirs differently. */
async function told(memory: Memory): Promise<Map<string, string>> {
  const { items, beside } = await memory.recall({ taskKey: 'me', limit: Infinity, detail: 'full', lens: 'lookup', validity: 'history' })
  assert.deepEqual(beside, [])
  const words = new Map(items.map((i) => [i.id, i.content!])), all = new Map<string, string>()
  for (const { id, content, kind, note, metadata, days, validity, from, links, earlier } of items) {
    const before = (await memory.expand(id, { kinds: ['follows', 'follows-in-thread'], validity: 'history', lens: 'wander' })).items.slice(1).map((i) => [i.reach!.kind, i.content ?? i.headline])
    all.set(content!, JSON.stringify([kind, note, metadata, days, validity && { ...validity, supersededBy: words.get(validity.supersededBy!) }, from?.map((f) => words.get(f)),
      links?.map((l) => [l.kind, words.get(l.to)]), earlier?.map((e) => e.headline), before]))
  }
  return all
}

async function live(seed: number): Promise<{ accepted: number; undone: number }> {
  let state = (seed * 2654435761) % 2147483647 || 1
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n, chance = (percent: number) => next(100) < percent
  const pick = <T>(all: T[]): T | undefined => all[next(all.length || 1)]
  const some = <T>(all: T[], n: number) => { const left = [...all], out: T[] = []; while (out.length < n && left.length > 0) out.push(...left.splice(next(left.length), 1)); return out }
  let clock = Date.UTC(2026, 5, 1)
  const [memory, control] = [0, 1].map(() => openMemory(':memory:', { now: () => new Date(clock), threadKey: 'chat' })) as [Memory, Memory]
  const all: Said[] = [], standing = new Map<number, number[]>(), counted = { accepted: 0, undone: 0 }
  const holds = async (id: number) => { const [item] = (await memory.expand(id, { lens: 'lookup' })).items; return item && !item.validity?.end ? item : undefined }
  const both = async (write: (id: (of: Said) => number) => Partial<MemoryWrite>) => {
    const entry = { taskKey: 'me', scope: chance(80) ? 'home' : 'work', content: `said ${all.length}`, metadata: chance(50) ? { chat: 'one' } : undefined, note: chance(20) ? `noted ${all.length}` : undefined }
    all.push({ content: entry.content, test: (await memory.remember({ ...entry, ...write((of) => of.test) })).id, control: (await control.remember({ ...entry, ...write((of) => of.control) })).id })
  }
  const back = async (id: number, only?: number[]) => {
    const answer = await memory.undoDream(id, { taskKey: 'me', ...(only ? { only } : {}) })
    if (answer) counted.undone++, assert.ok(only || answer.whole, `seed ${seed}: ${JSON.stringify(answer)}`)
    if (!only) standing.delete(id)
  }
  for (let i = 0; i < 5; i++) { clock += 60_000; await both(() => ({})) }
  for (let step = 0; step < 18; step++) {
    clock += 60_000
    const dice = next(100), spoken = all.filter((s) => !s.over), one = pick(spoken)!
    if (dice < 20) { const from = some(spoken, next(3)); await both((id) => ({ from: from.map(id), links: from.slice(1).map((s) => ({ to: id(s), kind: 'reminds-of' })) })) }
    else if (dice < 26 && await holds(one.test)) { await both((id) => ({ supersedes: [id(one)] })); one.over = true }
    else if (dice < 30 && await holds(one.test)) { for (const [m, id] of [[memory, one.test], [control, one.control]] as const) await m.end(id, { taskKey: 'me', reason: 'over' }); one.over = true }
    else if (dice < 36) {
      // whether or not a dream has put it away
      const { scope } = (await control.expand(one.control)).items[0]!, again = { taskKey: 'me', scope, content: one.content, note: `again ${step}` }
      assert.deepEqual([(await memory.remember(again)).id, (await control.remember(again)).id], [one.test, one.control], `seed ${seed}: told again it is another`)
      assert.ok(await holds(one.test), `seed ${seed}: told again it does not hold`)
    } else if (dice < 42 && standing.size > 0) await back(pick([...standing.keys()])!)
    else if (dice < 50 && standing.size > 0) { const [id, entries] = pick([...standing])!, entry = pick(entries); if (entry !== undefined) await back(id, [entry]) }
    else {
      const { items } = await memory.recall({ taskKey: 'me', limit: Infinity, lens: 'lookup' }), made = items.filter((i) => i.kind === 'dream'), sources = items.filter((i) => i.kind !== 'dream'), found: DreamFinding[] = []
      for (let k = 0; k <= next(4); k++) {
        const text = `dream ${step}.${k}`, what = next(10), pair = some(sources, 2).map((i) => i.id).sort((a, b) => a - b), parent = chance(50) ? pick(made) : undefined
        const from = new Set([...some(sources, 2 + next(3)).map((i) => i.id), ...(parent?.from ?? []).filter((id) => sources.some((s) => s.id === id))])
        if (what < 6) found.push({ what: 'entry', text, from: [...from], ...(parent ? (chance(50) ? { replaces: parent.id } : { builtOn: [parent.id] }) : {}) })
        else if (pair.length === 2) found.push({ what: what < 9 ? 'correction' : 'link', text, from: pair })
      }
      const dream: Dream = { id: `${seed}/${step}`, taskKey: 'me', direction: 'default', found, read: [], unread: 0 }, { id, entries } = await memory.acceptDream(dream, { originals: chance(60) ? 'replace' : 'keep' })
      standing.set(id, entries), counted.accepted++
    }
  }
  for (const id of some([...standing.keys()], standing.size)) await back(id)
  const [left, right] = [await told(memory), await told(control)]
  assert.deepEqual(left, right, `seed ${seed}`)
  memory.close()
  control.close()
  return counted
}

test('when all dreams are taken back, in whatever order, the memory is that of a life without them', async () => {
  let accepted = 0, undone = 0
  for (let seed = 1; seed <= 60; seed++) { const counted = await live(seed); accepted += counted.accepted, undone += counted.undone }
  assert.ok(accepted > 300 && undone > accepted, `${accepted} accepted, ${undone} taken back`)
})
