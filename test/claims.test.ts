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

/**
 * Lives in which words hold for a time, are said again of another, and what a dream replaced is deleted for it. After every step no word is lost that
 * holds in the life without dreams, and none is told by a dream that is over there, but by an entry that says it only stays.
 */
async function folded(seed: number): Promise<{ deleted: number; stays: number }> {
  let state = (seed * 2654435761) % 2147483647 || 1, clock = Date.UTC(2026, 5, 1)
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n, chance = (percent: number) => next(100) < percent, day = 864e5
  const pick = <T>(all: T[]): T | undefined => all[next(all.length || 1)]
  const some = <T>(all: T[], n: number) => { const left = [...all], out: T[] = []; while (out.length < n && left.length > 0) out.push(...left.splice(next(left.length), 1)); return out }
  const [memory, control] = [0, 1].map(() => openMemory(':memory:', { now: () => new Date(clock) })) as [Memory, Memory]
  interface Word { test?: number; control: number; content: string; by?: string }
  const words: Word[] = [], made = new Map<number, Set<Word>>(), dreams = new Map<number, number[]>(), counted = { deleted: 0, stays: 0 }
  const told = async (m: Memory) => (await m.recall({ taskKey: 'me', limit: Infinity, lens: 'lookup' })).items
  const say = async (word: { content: string; by?: string }, more: Partial<MemoryWrite> = {}, over?: Word) => {
    const write = { taskKey: 'me', scope: 'home', ...word, ...more }
    const [here, there] = [await memory.remember({ ...write, ...(over ? { supersedes: [over.test!] } : {}) }), await control.remember({ ...write, ...(over ? { supersedes: [over.control] } : {}) })]
    const known = words.find((w) => w.control === there.id)
    // words that were deleted are an entry of their own when they are said again
    if (known && known.test === undefined) words.splice(words.indexOf(known), 1)
    else if (known) return assert.equal(known.test, here.id, `seed ${seed}: ${word.content} is another entry than in the other life`)
    words.push({ test: here.id, control: there.id, ...word })
  }
  const times = (): Partial<MemoryWrite> => { const from = chance(35) ? clock + (next(16) - 9) * day / 2 : undefined; return { ...(from ? { validFrom: new Date(from) } : {}), ...(chance(35) ? { validTo: new Date((from ?? clock) + (1 + next(8)) * day / 2) } : {}) } }
  for (let step = 0; step < 24; step++) {
    clock += [36e5, day / 2, day, 2 * day][next(4)]!
    const dice = step < 5 ? 0 : next(100), items = await told(memory), here = words.filter((w) => items.some((i) => i.id === w.test))
    if (dice < 16) await say({ content: `w${step}`, ...(chance(30) ? { by: 'Otto' } : {}) }, chance(40) ? times() : {})
    else if (dice < 28) { const w = pick(words.filter((x) => x.test !== undefined)); if (w) await say({ content: w.content, ...(w.by ? { by: w.by } : {}) }, chance(60) ? times() : {}) }
    else if (dice < 36) { const w = pick(here); if (w) await (chance(50) ? say({ content: `w${step}` }, {}, w) : Promise.all([memory.end(w.test!, { taskKey: 'me', reason: 'over' }), control.end(w.control, { taskKey: 'me', reason: 'over' })])) }
    else if (dice < 78) {
      const sources = items.filter((i) => i.kind === undefined).map((i) => i.id), found: DreamFinding[] = []
      for (let k = 0; k <= next(3); k++) {
        const from = some(sources, 2 + next(3)), pair = some(sources, 2).sort((a, b) => a - b)
        if (from.length > 1) found.push(chance(75) ? { what: 'entry', text: `d${step}.${k}`, from } : { what: 'correction', text: `d${step}.${k}`, from: pair })
      }
      const of = (id: number) => made.get(id) ?? new Set(words.filter((w) => w.test === id)), { id, entries, replaced } = await memory.acceptDream({ id: `${seed}/${step}`, taskKey: 'me', direction: 'default', found, read: [], unread: 0 }, { originals: 'replace' })
      dreams.set(id, entries)
      for (const entry of entries) { const { headline, dream } = (await memory.expand(entry)).items[0]!; if (dream?.what === 'entry') made.set(entry, new Set(found.find((f) => f.text === headline)!.from.flatMap((s) => [...of(s)]))) }
      if (chance(70)) { counted.deleted += await memory.forget('me', replaced); for (const w of words) if (replaced.includes(w.test!)) w.test = undefined }
    } else { const id = pick([...dreams.keys()]); if (id !== undefined) { const answer = await memory.undoDream(id, { taskKey: 'me' }); if (!answer || !answer.kept.some((e) => dreams.get(id)!.includes(e))) dreams.delete(id) } }

    const [left, right] = [await told(memory), new Set((await told(control)).map((i) => i.id))]
    /** Whether an entry is told, or what holds instead of it is, or people said that this is over. */
    const leads = async (id: number): Promise<boolean> => {
      if (left.some((i) => i.id === id)) return true
      const { validity } = (await memory.expand(id, { lens: 'lookup' })).items[0] ?? {}
      return validity?.supersededBy !== undefined ? leads(validity.supersededBy) : validity !== undefined && !validity.endedReason?.startsWith('what it was built on')
    }
    for (const w of words.filter((x) => right.has(x.control))) {
      const ways = await Promise.all([...(w.test === undefined ? [] : [w.test]), ...[...made].filter(([, all]) => all.has(w)).map(([id]) => id)].map(leads))
      assert.ok(ways.includes(true), `seed ${seed}, step ${step}: ${w.content} is lost`)
    }
    for (const i of left.filter((x) => x.dream)) {
      const over = [...made.get(i.id) ?? []].filter((w) => words.includes(w) && !right.has(w.control))
      if (i.dream!.stays) counted.stays++
      else if (over.length > 0) assert.ok(i.from?.some((s) => left.find((x) => x.id === s)?.dream) || i.from!.every((s) => !over.some((w) => w.test === s)), `seed ${seed}, step ${step}: ${i.headline} tells ${over.map((w) => w.content)}, which is over`)
    }
  }
  memory.close()
  control.close()
  return counted
}

test('no word is lost where what was replaced is deleted, and none is told past its time', async () => {
  let deleted = 0, stays = 0
  for (let seed = 1; seed <= 25; seed++) { const counted = await folded(seed); deleted += counted.deleted, stays += counted.stays }
  assert.ok(deleted > 60 && stays > 10, `${deleted} deleted, ${stays} times one only stayed`)
})

test('when all dreams are taken back, in whatever order, the memory is that of a life without them', async () => {
  let accepted = 0, undone = 0
  for (let seed = 1; seed <= 40; seed++) { const counted = await live(seed); accepted += counted.accepted, undone += counted.undone }
  assert.ok(accepted > 200 && undone > accepted, `${accepted} accepted, ${undone} taken back`)
})
