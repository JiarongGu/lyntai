import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openMemory, type Dream, type Memory } from '../src/index.ts'

/**
 * One life lived twice, once with what dreams replaced deleted at once and once with it kept: by every way of reading the first tells no less than the
 * second, and what is deleted is told as what stands there. People go on writing meanwhile, also from what is gone, by the number it had.
 */
async function twice(seed: number): Promise<number> {
  let state = (seed * 2654435761) % 2147483647 || 1, clock = Date.UTC(2026, 5, 1), deleted = 0
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n, chance = (percent: number) => next(100) < percent, chinese = seed % 2 === 0
  const some = <T>(all: T[], n: number) => { const left = [...all], out: T[] = []; while (out.length < n && left.length > 0) out.push(...left.splice(next(left.length), 1)); return out }
  const [folded, kept] = [0, 1].map(() => openMemory(':memory:', { now: () => new Date(clock), threadKey: 'chat' })) as [Memory, Memory], everything = { taskKey: 'me', limit: Infinity, lens: 'lookup' } as const
  const both = async <T>(call: (m: Memory) => Promise<T>) => { const [a, b] = [await call(folded), await call(kept)]; assert.deepEqual(a, b, `seed ${seed}`); return a }
  for (let step = 0; step < 20; step++) {
    clock += 36e5
    const all = (await kept.recall({ ...everything, validity: 'history' })).items.filter((i) => !i.dream).map((i) => i.id)
    if (step < 5 || chance(45)) {
      const write = { taskKey: 'me', scope: 'home', content: chinese ? `第${step}句，护照放在书房抽屉里。` : `said ${step}`, metadata: chance(50) ? { chat: `${next(2)}` } : undefined, story: chance(25) ? 'the play' : undefined }
      const from = some(all, next(3))
      await both((m) => m.remember({ ...write, from }).then((r) => r.id))
    } else {
      const { items } = await folded.recall(everything), sources = items.filter((i) => i.kind === undefined), group = sources.filter((i) => i.story === sources[0]?.story).map((i) => i.id), from = some(group, 2 + next(2))
      if (from.length < 2) continue
      const dream: Dream = { id: `${seed}/${step}`, taskKey: 'me', direction: 'default', found: [{ what: chance(80) ? 'entry' : 'link', text: `dream ${step}`, from }], read: [], unread: 0 }
      const { replaced } = await both((m) => m.acceptDream(dream, { originals: 'replace' }))
      deleted += await folded.forget('me', replaced)
    }
    const ever = (await kept.recall({ ...everything, validity: 'history' })).items.map((i) => i.id), now = await Promise.all(ever.map(async (id) => [id, (await folded.expand(id, { lens: 'lookup' })).items[0]!.id] as const)), stands = new Map(now), as = (ids: number[] = [], but?: number) => [...new Set(ids.map((id) => stands.get(id) ?? id))].filter((id) => id !== but)
    const covers = (what: string, a: number[], b: number[]) => assert.deepEqual(b.filter((id) => !a.includes(id)), [], `seed ${seed}, step ${step}: ${what}`)
    for (const validity of ['current', 'history', new Date(clock - next(40) * 36e5)] as const) {
      const [a, b] = [(await folded.recall({ ...everything, validity })).items, (await kept.recall({ ...everything, validity })).items], of = new Map(b.map((i) => [i.id, i]))
      covers(`${validity}`, a.map((i) => i.id), as(b.map((i) => i.id)))
      if (validity === 'current') for (const i of a) covers('from', as(i.from, i.id), as(of.get(i.id)?.from, i.id)), assert.deepEqual(i.changed, of.get(i.id)?.changed, `seed ${seed}, step ${step}: changed`)
    }
    const { items } = await folded.recall(everything), at = items[next(items.length)]!.id
    for (const kinds of [['follows', 'precedes'], ['follows-in-thread', 'precedes-in-thread'], ['led-to', 'comes-from']]) {
      const [a, b] = await Promise.all([folded, kept].map(async (m) => (await m.expand(at, { lens: 'wander', kinds })).items.map((i) => i.id)))
      covers(kinds.join(), a!, as(b))
    }
    const [a, b] = await Promise.all([folded, kept].map(async (m) => (await m.retrace({ taskKey: 'me', id: at })).flatMap((s) => s.items.map((i) => i.id))))
    covers('the story', a!, as(b))
  }
  folded.close()
  kept.close()
  return deleted
}

test('what was replaced can be deleted, and nothing is told less for it, however it is read', async () => {
  let deleted = 0
  for (let seed = 1; seed <= 8; seed++) deleted += await twice(seed)
  assert.ok(deleted > 40, `${deleted}`)
})
