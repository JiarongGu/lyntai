import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dreamJournal, dreamRecipes, keyOf, outputsOf, type DreamOptions, type DreamPlan } from '../../src/dreaming/index.ts'
import { memoryCurated } from '../../src/stores/memory.ts'
import { fixture, hunch, link, range, topic } from './provider.ts'

const both = { recipe: { ...dreamRecipes.incremental, bothEnds: true }, windowSize: 4, maxCalls: 4 }
const one = { ...both, maxCalls: 2 }
const day = (text: string) => Number(text.split(' ')[1])
const unread = ({before,after}: DreamPlan) => before.sources.filter(s => after.deferred.includes(s.key)).map(s => day(s.text))

async function life(days: number) {
  let time = Date.parse('2026-01-01T09:00Z'), lived = 0, dreams = 0
  const now = () => new Date(time)
  const {provider, settings, book, add, notes} = await fixture([], { notes: memoryCurated({now}), now })
  const live = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await add('day ' + ++lived + ' walked')
      time += 86_400_000
    }
  }
  await live(days)
  const journal = () => dreamJournal(settings)
  const read = () => journal().read(book)
  const dream = async (options: DreamOptions = both, count = 2) => {
    for (let i = 0; i < count; i++) provider.propose(topic('Walks ' + ++dreams))
    const since = provider.calls.length, plan = await journal().dream(book,options)
    provider.replies.length = 0
    const windows = provider.calls.slice(since).map(p => (JSON.parse(p.user).rows as {text:string}[]).flatMap(r => r.text.startsWith('day ') ? [day(r.text)] : []))
    return { plan, windows }
  }
  return { provider, notes, add, book, journal, read, live, dream, later: () => { time += 9*86_400_000 } }
}

test('one dream reads today and the oldest backlog', async () => {
  const {dream} = await life(40)
  const oldest = await dream({...both,recipe:dreamRecipes.incremental})
  assert.deepEqual(unread(oldest.plan),range(9,32))
  const {plan,windows} = await dream()
  assert.deepEqual(windows,[[37,38,39,40],[1,2,3,4]])
  assert.deepEqual(unread(plan),range(5,32))
  assert.equal(plan.after.calls.length,4)
})

test('each night catches up and still sees the new day after restarting', async () => {
  const {journal,dream,live} = await life(30)
  const seen = new Set<number>()
  let oldest = 0
  for (let night = 1; ; night++) {
    assert.ok(night <= 30)
    const {plan} = await dream(), left = unread(plan), today = 29 + night
    assert.ok(!left.includes(today) && !left.some(d => seen.has(d)))
    for (const d of range(1,today)) if (!left.includes(d)) seen.add(d)
    assert.ok(!left.length || left[0]! > oldest)
    oldest = left[0] ?? 0
    assert.ok(await journal().apply(plan))
    if (!left.length) break
    await live(1)
  }
  assert.deepEqual([...seen].sort((a,b) => a-b),range(1,seen.size))
})

test('a new entry keeps its nearest read neighbour and cites the dated original', async () => {
  const {provider,dream,journal,add,later} = await life(30)
  await add('day 31 lantern mended')
  assert.ok(await journal().apply((await dream({...both,windowSize:40})).plan))
  later()
  await add('day 32 lantern broke')
  provider.propose(link)
  const {plan,windows} = await dream({...both,windowSize:2},0)
  assert.deepEqual(windows,[[31,32]])
  const cited = plan.after.changes[0]!.evidence
  assert.deepEqual(cited.map(c => c.quote),['day 31 lantern mended','day 32 lantern broke'])
  for (const c of cited) {
    const s = plan.before.sources.find(s => s.key === c.key)!
    assert.deepEqual([c.quote,c.createdAt,c.revision],[s.text,s.createdAt,s.revision])
  }
  assert.equal(+cited[1]!.createdAt! - +cited[0]!.createdAt!,9*86_400_000)
  assert.ok(await journal().apply(plan))
})

test('one window alternates across restart and undo', async () => {
  const {dream,journal,live,book,read} = await life(40)
  const first = await dream(one)
  assert.deepEqual(first.windows,[[37,38,39,40]])
  assert.ok(await journal().apply(first.plan))
  await live(1)
  const second = await dream(one)
  assert.equal(second.windows[0]![0],1)
  assert.ok(unread(second.plan).includes(41))
  assert.ok(await journal().apply(second.plan))
  assert.ok((await dream(one)).windows[0]!.includes(41))
  assert.ok(await journal().undo(book,second.plan.after.id,(await read()).revision))
  assert.deepEqual((await dream(one)).windows,second.windows)
})

test('a window cut short by the call limit goes first next time', async () => {
  const {dream,journal} = await life(40), three = {...both,maxCalls:3}
  const {plan,windows} = await dream(three)
  assert.equal(windows.length,2)
  assert.ok(unread(plan).includes(1))
  assert.ok(await journal().apply(plan))
  assert.equal((await dream(three)).windows[0]![0],1)
})

test('one end that never answers cannot hold the other back', async () => {
  const {dream,journal} = await life(40)
  const {plan} = await dream({...one,maxCalls:1},0)
  assert.equal(plan.after.skippedSources,40)
  assert.equal(await journal().apply(plan),false)
  assert.ok(await journal().keepProgress(plan))
  const next = await dream(one)
  assert.equal(next.windows[0]![0],1)
  assert.ok(unread(next.plan).includes(40))
})

for (const bothEnds of [false,true]) test('an empty dream keeps progress only on request, bothEnds=' + bothEnds, async () => {
  const {dream,journal,read,provider,book} = await life(20), options = {...one,recipe:{...one.recipe,bothEnds}}
  assert.ok(await journal().apply((await dream(options)).plan))
  const before = await read()
  async function idle() { provider.propose(); provider.propose(); return dream(options,0) }
  const {plan,windows} = await idle()
  assert.equal(await journal().apply(plan),false)
  assert.deepEqual((await idle()).windows,windows)
  assert.ok(await journal().keepProgress(plan))
  assert.equal(await journal().keepProgress(plan),false)
  const kept = await read()
  assert.deepEqual(kept.entries.map(e => e.text),before.entries.map(e => e.text))
  assert.deepEqual(outputsOf(kept.active!).map(keyOf),outputsOf(before.active!).map(keyOf))
  const next = await idle()
  assert.notDeepEqual(next.windows[0],windows[0])
  assert.ok(unread(next.plan).length < kept.active!.deferred.length)
  assert.ok(next.plan.after.deferred.every(k => kept.active!.deferred.includes(k)))
  assert.ok(await journal().undo(book,plan.after.id,kept.revision))
  assert.equal((await read()).active!.id,before.active!.id)
})

test('a declined dream keeps its progress and none of its proposals', async () => {
  const {dream,journal,notes,read,book} = await life(12)
  const {plan} = await dream()
  assert.equal(plan.after.changes.length,2)
  const first = Number(plan.before.sources[0]!.key.slice('note/'.length))
  await notes.update(first,{content:'day 1 rode'})
  assert.equal(await journal().keepProgress(plan),false)
  await notes.update(first,{content:'day 1 walked'})
  assert.ok(await journal().keepProgress((await dream()).plan))
  const {active} = await read()
  assert.deepEqual(outputsOf(active!),[])
  assert.equal(active!.deferred.length,4)
  assert.equal(await journal().keepProgress(await journal().dream(book)),false)
})

test('a pass without a model leaves the backlog and turn to the next dream', async () => {
  const {dream,journal,book,add} = await life(20)
  await add('day 21 walked')
  await add('day 21 walked')
  assert.ok(await journal().apply((await dream(one)).plan))
  const merges = await journal().dream(book)
  assert.deepEqual(merges.after.changes.map(c => c.kind),['merge'])
  assert.equal(merges.after.skippedSources,18)
  assert.ok(await journal().apply(merges))
  assert.equal((await dream(one)).windows[0]![0],1)
})

test('a verdict between dreams keeps the turn', async () => {
  const {dream,journal,provider,read} = await life(20)
  provider.check(hunch)
  assert.ok(await journal().apply((await dream(one)).plan))
  const snapshot = await read()
  assert.ok(await journal().apply(snapshot.review(keyOf(snapshot.intuitions[0]!.claim),'confirmed','Seen')))
  assert.equal((await dream(one)).windows[0]![0],1)
})
