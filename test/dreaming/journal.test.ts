import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dreamJournal, keyOf, outputsOf } from '../../src/dreaming/index.ts'
import { memoryCurated } from '../../src/stores/memory.ts'
import { cite, classic, fixture, lesson, place, range, topic } from './provider.ts'

const fold = { ...classic, deleteOriginals:true }
const later = {...lesson,text:'Later rule',evidence:cite(1,3)}

test('notes default to authoritative and cannot be merged or deleted',async () => {
  const {provider,book,journal,propose,read} = await fixture(undefined,{policy:{}})
  assert.deepEqual((await propose({...lesson,kind:'merge'})).after.changes,[])
  provider.propose(lesson)
  assert.deepEqual((await journal.dream(book,fold)).after.changes,[])
  assert.equal((await read()).sources.length,2)
})

test('withdraw context without removing the searchable rule',async () => {
  const {journal,book,read,propose} = await fixture()
  const plan = await propose(lesson)
  assert.ok(await journal.apply(plan.select([0],[0])))
  const saved = await read()
  assert.deepEqual(saved.context,[lesson.text])
  assert.equal(await journal.setContext(book,plan.before.revision,[]),false)
  assert.ok(await journal.setContext(book,saved.revision,[]))
  const current = await read()
  assert.deepEqual(current.context,[])
  assert.ok(current.entries.some(e=>e.text===lesson.text))
  assert.ok(await journal.setContext(book,current.revision,[keyOf(lesson)]))
  assert.deepEqual((await read()).context,[lesson.text])
})

test('the context budget holds across generations',async () => {
  const {journal,propose,read} = await fixture()
  const plan = await propose(...range(0,4).map(i=>({...lesson,text:'Jobs '+i+' use queue A'})))
  await assert.rejects(journal.apply(plan.select([0,1,2,3],[0,1,2,3])))
  assert.equal((await read()).active,undefined)
  assert.ok(await journal.apply(plan.select([0,1,2],[0,1,2])))
  await assert.rejects(journal.apply((await propose(lesson)).select([0],[0])))
  assert.equal((await read()).context.length,3)
})

test('only a reviewed rule enters context and its correction needs new acceptance',async () => {
  const {journal,propose,read,add} = await fixture()
  const first = await propose(lesson,{...lesson,text:'Other jobs'})
  assert.ok(await journal.apply(first.select([0],[0])))
  assert.deepEqual((await read()).context,[lesson.text])
  await add('Blue now uses B')
  const next = await propose({...lesson,text:'Blue now uses B instead',reason:'move',revises:4,evidence:cite(4,3)},{...lesson,text:'Erase original',revises:1,evidence:cite(1,3)})
  assert.equal(next.after.changes.length,1)
  assert.ok(await journal.apply(next))
  const saved = await read()
  assert.deepEqual(saved.context,[])
  assert.ok(!saved.entries.some(e=>e.text===lesson.text||e.text==='Other jobs'))
  assert.equal(saved.sources.length,3)
  assert.equal(saved.history.length,2)
})

test('a changed uncited note leaves a supported rule active',async () => {
  const {notes,add,propose,journal,read} = await fixture()
  const unrelated = await add('Holiday list')
  assert.ok(await journal.apply(await propose(lesson)))
  await notes.update(unrelated,{content:'New holiday list'})
  const saved = await read()
  assert.ok(!saved.stale)
  assert.equal(outputsOf(saved.active!).length,1)
  assert.ok(saved.entries.some(e=>e.text==='New holiday list'))
})

test('a later generation cannot be undone by an old handle',async () => {
  const {journal,provider,book,propose,read} = await fixture()
  const first = await propose(lesson), competing = await propose({...lesson,text:'Verify shared path'})
  assert.ok(await journal.apply(first))
  assert.equal(await journal.apply(competing),false)
  const next = await propose({...lesson,text:'Review shared path'})
  assert.equal(next.before.active!.id,first.after.id)
  assert.match(provider.calls.at(-1)!.user,/Jobs use queue A/)
  assert.ok(await journal.apply(next))
  const saved = await read()
  assert.deepEqual(saved.history.map(g=>g.id),[first.after.id,next.after.id])
  assert.equal(await journal.undo(book,first.after.id,saved.revision),false)
  assert.equal(await journal.clear(book,next.before.revision),false)
  assert.ok(await journal.undo(book,next.after.id,saved.revision))
  assert.equal((await read()).active!.id,first.after.id)
  assert.equal(await journal.undo(book,first.after.id,next.before.revision),false)
})

for (const edit of [true,false]) test('undo recovers a valid predecessor when the head loses evidence, edit=' + edit,async () => {
  const {journal,book,propose,add,notes,read} = await fixture()
  const first = await propose(lesson)
  assert.ok(await journal.apply(first))
  const id = await add('temporary observation'), second = await propose(later)
  assert.ok(await journal.apply(second))
  if (edit) await notes.update(id,{content:'revised observation'})
  else await notes.remove(id)
  const changed = await read()
  assert.ok(changed.stale && !changed.active)
  assert.ok(!changed.entries.some(e=>e.text===later.text))
  assert.equal(changed.headId,second.after.id)
  assert.deepEqual(changed.history.map(g=>g.id),[first.after.id])
  assert.equal(await journal.undo(book,first.after.id,changed.revision),false)
  assert.equal(await journal.undo(book,second.after.id,second.before.revision),false)
  assert.ok(await journal.undo(book,second.after.id,changed.revision))
  const restored = await read()
  assert.ok(!restored.stale)
  assert.equal(restored.active!.id,first.after.id)
  assert.doesNotMatch((await notes.get(book))!.content,/temporary observation/)
})

for (const old of [true,false]) test('a new source collides only with an active claim, older generation=' + old,async () => {
  const {journal,book,propose,read,add} = await fixture()
  assert.ok(await journal.apply(await propose(lesson)))
  if (old) {
    await add('Blue moved')
    assert.ok(await journal.apply(await propose({...later,revises:4,evidence:cite(4,3)})))
  }
  await add(lesson.text)
  const saved = await read()
  assert.equal(saved.stale,!old)
  if (!old) return assert.equal(saved.active,undefined)
  assert.ok(await journal.undo(book,saved.headId!,saved.revision))
  assert.deepEqual((await read()).history,[])
  assert.equal((await read()).stale,false)
})

for (const undo of [false,true]) test('two writers cannot publish the same revision, undo=' + undo,async () => {
  const {settings,journal,book,propose,read} = await fixture()
  const first = await propose(lesson)
  assert.ok(await journal.apply(first))
  const left = await propose({...lesson,text:'Verify'}), right = await propose({...lesson,text:'Review'})
  const writer = dreamJournal(settings)
  const [a,b] = await Promise.all([journal.apply(left),undo ? writer.undo(book,first.after.id,right.before.revision) : writer.apply(right)])
  assert.notEqual(a,b)
  const saved = await read()
  assert.equal(saved.revision,left.before.revision+1)
  assert.deepEqual(saved.history.map(g=>g.id),!a && undo ? [] : [first.after.id,a?left.after.id:right.after.id])
})

test('a cancelled generation returns no partial proposal',async () => {
  const controller = new AbortController()
  const {journal,book,read} = await fixture(undefined,{ask:async()=>{controller.abort();return JSON.stringify({changes:[lesson]})}})
  await assert.rejects(journal.dream(book,classic,{signal:controller.signal}),{name:'AbortError'})
  assert.equal((await read()).active,undefined)
})

test('clearing cancels and drains an outstanding call before a second window can open',async () => {
  const start = Promise.withResolvers<void>(), stop = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  const windows:string[] = []
  const {journal,book,notes,read} = await fixture(['one','two','three','four'],{ask:async(prompt,cancel)=>{
    windows.push(prompt.user)
    cancel!.signal!.addEventListener('abort',()=>stop.resolve(),{once:true})
    start.resolve()
    await resume.promise
    return '{"changes":[]}'
  }})
  const pending = assert.rejects(journal.dream(book,{...classic,windowSize:2}),{name:'AbortError'})
  await start.promise
  await notes.remove(4)
  let done = false
  const clearing = journal.clear(book,(await read()).revision).then(ok=>{done=true;return ok})
  await stop.promise
  assert.ok(!done)
  await assert.rejects(journal.dream(book),/cleared/)
  resume.resolve()
  assert.ok(await clearing)
  await pending
  assert.equal(windows.length,1)
  assert.doesNotMatch(windows[0]!,/four/)
  assert.deepEqual((await read()).history,[])
})

test('a fold refuses an unsupported source before removing anything',async () => {
  const {provider,journal} = await fixture(['Red job uses queue A'],{conversations:()=>[{payload:'Blue job uses queue A',id:'1',seq:1,kind:'user',createdAt:new Date(0)}]})
  const book = await journal.create({...place,threadId:'jobs'})
  provider.propose(lesson)
  await assert.rejects(journal.apply(await journal.dream(book,fold)),/removeOriginal/)
  const saved = await journal.read(book)
  assert.equal(saved.sources.length,2)
  assert.equal(saved.active,undefined)
})

for (const edited of [false,true]) test('resume an interrupted fold, source edited=' + edited,async () => {
  let interrupt = true
  const notes = memoryCurated()
  const {provider,journal,settings,book,read} = await fixture(undefined,{notes,policy:{
    grade:()=> 'associative', removeOriginal:async s=>{
      if (interrupt && (edited || s.text.startsWith('Red'))) throw new Error('offline')
      notes.remove(Number(s.key.split('/')[1]))
    },
  }})
  provider.propose(lesson)
  const plan = await journal.dream(book,fold)
  await assert.rejects(journal.apply(plan),/offline/)
  await assert.rejects(read(),/Resume/)
  interrupt = false
  const reopened = dreamJournal(settings)
  if (edited) {
    notes.update(1,{content:'New evidence'})
    await assert.rejects(reopened.resumeDeletion(book,plan.after.id),/changed/)
    assert.equal(notes.get(1)!.content,'New evidence')
    assert.equal(notes.list({enabledOnly:true}).length,2)
  } else {
    assert.equal(notes.list({enabledOnly:true}).length,1)
    assert.ok(await reopened.resumeDeletion(book,plan.after.id))
    assert.deepEqual(notes.list({enabledOnly:true}),[])
    assert.deepEqual((await read()).entries.map(e=>e.text),[lesson.text])
  }
})

test('only folded rows disappear, leaving dates and keys without the original text',async () => {
  const {provider,journal,book,notes,add,read} = await fixture()
  const kept = await add('Rare detail')
  provider.propose(lesson)
  const plan = await journal.dream(book,fold)
  assert.equal((await read()).sources.length,3)
  assert.ok(await journal.apply(plan))
  assert.deepEqual((await notes.list({enabledOnly:true})).map(n=>n.id),[kept])
  assert.doesNotMatch((await notes.get(book))!.content,/Blue job/)
  const saved = await read()
  assert.ok(!saved.stale)
  assert.equal(await journal.undo(book,saved.headId!,saved.revision),false)
  const evidence = saved.entries.find(e=>e.change)!.change!.evidence
  assert.equal(evidence.length,2)
  assert.ok(evidence.every(e=>e.createdAt && !e.quote))
  const graph = await saved.build()
  assert.deepEqual((await graph.recall({...place,query:'queue',lens:'lookup'})).items.map(i=>i.headline),[lesson.text])
  provider.propose({...topic('Combined jobs'),reason:'next level'})
  const higher = await journal.dream(book,fold)
  assert.match(provider.calls.at(-1)!.user,/Jobs use queue A/)
  assert.doesNotMatch(provider.calls.at(-1)!.user,/Blue job/)
  assert.ok(await journal.apply(higher))
  assert.deepEqual((await read()).entries.map(e=>e.sources.length),[3])
  assert.doesNotMatch((await notes.get(book))!.content,/Jobs use queue A/)
})

test('two compacted pages suffice for another level',async () => {
  const {journal,provider,book,add,read} = await fixture()
  await add('Black job uses queue B')
  await add('Green job uses queue B')
  provider.propose(lesson,{...lesson,text:'Jobs use queue B',evidence:cite(3,4)})
  assert.ok(await journal.apply(await journal.dream(book,fold)))
  assert.deepEqual((await read()).sources,[])
  provider.propose({...lesson,text:'Two queues'})
  const second = await journal.dream(book,fold), top = second.after.changes[0]!
  assert.equal(top.evidence.length,4)
  assert.equal(top.parents.length,2)
  for (const key of top.parents) assert.deepEqual(top.parentDates[key],second.before.active!.proposedAt)
  assert.ok(await journal.apply(second))
  assert.deepEqual((await read()).entries.map(e=>e.text),['Two queues'])
})

test('a bounded followup visits older skipped originals first',async () => {
  const {provider,journal,book,add} = await fixture()
  await add('Green job paused')
  await add('Black job paused')
  const options = {...classic,windowSize:2,maxCalls:2}
  provider.propose(lesson)
  const first = await journal.dream(book,options)
  assert.equal(first.after.skippedSources,2)
  assert.ok(await journal.apply(first))
  await journal.dream(book,options)
  assert.match(provider.calls[1]!.user,/Black job/)
  assert.match(provider.calls[1]!.user,/Green job/)
})

for (const limit of [false,true]) test('unsuccessful windows stay unread despite an exact merge, limit=' + limit,async () => {
  const {provider,journal,book,add} = await fixture()
  await add('Same line')
  await add('Same line')
  const options = {maxCalls:limit?1:8}
  if (limit) provider.propose(lesson)
  const plan = await journal.dream(book,options)
  assert.deepEqual(plan.after.changes.map(c=>c.kind),['merge'])
  assert.deepEqual([...plan.after.deferred].sort(),plan.before.sources.map(s=>s.key).sort())
  assert.ok(await journal.apply(plan))
  provider.propose()
  await journal.dream(book,options)
  assert.match(provider.calls.at(-1)!.user,/Blue job/)
})
