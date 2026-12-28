import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dreamJournal, outputsOf, tiersOf, type DreamMessage, type DreamSourcePolicy } from '../../src/dreaming/index.ts'
import { memoryCurated } from '../../src/stores/memory.ts'
import { bytes, classic, fixture, lesson, link, place, Provider, range, topic } from './provider.ts'

const answer = `{"changes":[
          {"kind":"rule","text":"Inspect shared path resolution first","reason":"Two failures shared a cause",
           "evidence":[{"source":1,"quote":"runner failed"},{"source":2,"quote":"tests failed"}]},
          {"kind":"topic","text":"Diagnosing command discovery","reason":"Related diagnostics",
           "evidence":[{"source":1,"quote":"path"},{"source":3,"quote":"probe"}]},
          {"kind":"merge","text":"Probe the command path","reason":"Same instruction",
           "evidence":[{"source":3,"quote":"probe"},{"source":4,"quote":"inspect"}]}
        ]}`
const task = {taskKey:'task',scope:'a'}
async function seed(policy: DreamSourcePolicy = {grade:()=> 'associative'}) {
  const now = () => new Date('2026-01-01T09:00Z')
  const notes = memoryCurated({now}), provider = new Provider()
  const events: DreamMessage[] = ['runner failed on a bad path','tests failed on a bad path'].map((payload,i)=>({
    id:String(i+1), seq:i+1, kind:i?'assistant':'user', payload, createdAt:now(),
  }))
  const settings = {notes,now,policy,conversations:()=>events,ask:provider.ask}
  const journal = dreamJournal(settings)
  const add = (content:string) => notes.add({...task,kind:'note',content})
  add('probe the command path')
  add('inspect the command path')
  notes.add({...task,kind:'note',content:'excluded disabled',enabled:false})
  notes.add({...task,scope:'b',kind:'note',content:'excluded scope'})
  notes.add({...task,taskKey:'other',kind:'note',content:'excluded task'})
  notes.add({kind:'note',content:'excluded global'})
  const book = await journal.create({...task,threadId:'session'})
  return {journal,book,notes,add,events,settings,provider}
}

test('approval publishes cited changes across restart and undo restores the previous reading',async () => {
  const {provider,book,settings} = await seed()
  provider.replies.push(answer)
  const journal = dreamJournal({...settings,ask:async (prompt,cancel)=>({
    text:String(await provider.ask(prompt,cancel)),provider:'second',model:'large',usage:{inputTokens:54,outputTokens:32,cacheReadTokens:0},
  })})
  const plan = await journal.dream(book,classic)
  assert.match(provider.calls[0]!.user,/assistant/)
  assert.doesNotMatch(provider.calls[0]!.user,/excluded/)
  assert.equal(plan.after.calls[0]!.usage!.inputTokens,54)
  assert.equal(provider.checks.length,1)
  assert.equal(plan.after.changes.length,3)
  assert.equal((await journal.read(book)).active,undefined)
  assert.ok(await journal.apply(plan))
  assert.equal(await journal.apply(plan),false)
  const reopened = dreamJournal(settings), saved = await reopened.read(book)
  assert.equal(saved.active!.id,plan.after.id)
  assert.deepEqual(tiersOf(saved.active!),['second/large'])
  assert.equal(saved.sources.length,4)
  assert.equal(saved.sources[2]!.revision,1)
  assert.equal(saved.active!.changes[0]!.evidence[1]!.quote,'tests failed')
  assert.equal(saved.entries.length,7)
  const graph = await saved.build(), query = {...task,query:'discovery',detail:'full',lens:'lookup'} as const
  const {items:[raw]} = await graph.index.recall(query)
  assert.equal(raw!.metadata!['dream.id'],plan.after.id)
  const expanded = await graph.expand({reference:raw!.reference,taskKey:'task',lens:'wander'})
  assert.ok(expanded.items.some(i=>i.headline.includes('probe') && i.reach?.kind === 'groups'))
  const page = await graph.recall(query)
  assert.deepEqual(page.items.map(i=>i.content),['runner failed on a bad path'])
  assert.deepEqual(page.additions.map(i=>i.content),['probe the command path'])
  assert.ok(await reopened.undo(book,plan.after.id,saved.revision))
  assert.equal((await reopened.read(book)).active,undefined)
})

test('a named client reports the attempt that failed and its usage',async () => {
  const {settings,book} = await seed()
  const journal = dreamJournal({...settings,clients:{reflect:async()=>({failure:'Failed',provider:'first',model:'small',usage:{inputTokens:17,outputTokens:2,cacheReadTokens:0}})}})
  const {after} = await journal.dream(book,{...classic,client:'reflect'})
  const [call] = after.calls
  assert.deepEqual([call!.client,call!.issue,call!.status,call!.usage!.inputTokens],['reflect','Failed','failed',17])
  assert.deepEqual(tiersOf(after),['first/small'])
})

test('same text at a new revision refuses the old review',async () => {
  const {journal,provider,notes,book} = await seed()
  provider.replies.push(answer)
  const plan = await journal.dream(book,classic)
  await notes.update(1,{content:notes.get(1)!.content})
  assert.equal(await journal.apply(plan),false)
})

test('whole passage citations take their exact text from the selected record',async () => {
  const {journal,provider,book} = await seed()
  provider.propose({...lesson,text:'Check the path',reason:'common failure'},{...topic('Unseen',1,5),reason:'invented'})
  const {after} = await journal.dream(book,classic)
  assert.deepEqual(after.changes.map(c=>c.kind),['rule'])
  assert.deepEqual(after.changes[0]!.evidence.map(e=>e.quote),['runner failed on a bad path','tests failed on a bad path'])
  assert.ok(after.calls[0]!.issue)
})

test('a wrong type or repeated field rejects only its own candidate',async () => {
  const {journal,provider,book} = await seed()
  provider.replies.push(`{"changes":[
              {"kind":"rule","text":"First","reason":"shared","evidence":[{"source":1},{"source":2}]},
              {"kind":"rule","text":"Invalid","reason":"type","evidence":[{"source":1},{"source":"2"}]},
              {"kind":"rule","text":"Invalid","reason":"twice","evidence":[{"source":1},{"source":1,"source":2}]},
              {"kind":"topic","text":"Last","reason":"related","evidence":[{"source":2},{"source":3}]}
            ]}`)
  const plan = await journal.dream(book,classic)
  assert.deepEqual(plan.after.changes.map(c=>c.text),['First','Last'])
  assert.ok(await journal.apply(plan))
  const [call] = (await journal.read(book)).active!.calls
  assert.deepEqual([call!.status,call!.rejected],['readable',2])
  assert.ok(call!.issue)
})

for (const [windowSize,calls] of [[1,0],[3,1]] as const) test('two witnesses are needed in a window of ' + windowSize,async () => {
  const {journal,book,provider} = await seed()
  const plan = await journal.dream(book,{...classic,windowSize})
  assert.equal(plan.after.calls.length,calls)
  assert.equal(provider.calls.length,calls)
})

test('identical witnesses need no model',async () => {
  const {journal,book,provider} = await fixture(['same','same'])
  const {after} = await journal.dream(book,classic)
  assert.deepEqual(after.changes.map(c=>c.kind),['merge'])
  assert.equal(provider.calls.length,0)
})

test('exact duplicates survive a provider failure and a withdrawal invalidates the projection',async () => {
  const {journal,book,notes,add} = await seed()
  const id = add('probe the command path')
  const plan = await journal.dream(book,classic)
  assert.deepEqual(plan.after.changes.map(c=>c.kind),['merge'])
  assert.ok(plan.after.calls[0]!.issue)
  assert.ok(await journal.apply(plan))
  const second = await journal.dream(book)
  assert.deepEqual(tiersOf(second.after),['model-free'])
  notes.remove(id)
  assert.equal(await journal.apply(second),false)
  const changed = await journal.read(book)
  assert.ok(changed.stale && !changed.active)
  assert.equal(await journal.undo(book,plan.after.id,changed.revision),false)
  assert.ok(await journal.clear(book,changed.revision))
  assert.equal((await journal.read(book)).stale,false)
})

test('the default budget bounds serialized input without cutting an original',async () => {
  const {journal,book,provider,add} = await seed()
  const huge = '海'.repeat(8000)
  add(huge)
  provider.propose()
  const plan = await journal.dream(book,classic)
  assert.ok(plan.before.sources.some(s=>s.text===huge))
  assert.equal(provider.calls.length,1)
  assert.ok(bytes(provider.calls[0]!)<=32768)
  assert.ok(!provider.calls[0]!.user.includes('\\u6D77'))
  assert.equal(provider.calls[0]!.maxTokens,1536)
  assert.equal(plan.after.skippedSources,1)
})

test('failures also spend the default call budget',async () => {
  const {journal,book,events} = await seed()
  for (let i=0;i<16;i++) events.push({...events[0]!,id:String(i+3),seq:i+3,payload:'entry '+i})
  const {after,before} = await journal.dream(book,{...classic,windowSize:2})
  assert.equal(after.calls.length,8)
  assert.equal(after.skippedSources,before.sources.length)
  assert.ok(after.calls.every(c=>c.status==='invalid-response'))
})

test('bound prompt bytes, calls and output together',async () => {
  const events = range(0,6).map(i=>({id:String(i),seq:i,kind:'user',payload:i+' '+'海'.repeat(100),createdAt:new Date()}))
  const {journal,provider} = await fixture([],{conversations:()=>events})
  const book = await journal.create({...place,threadId:'input'})
  const options = {...classic,maxTokens:89,maxPromptBytes:3646,maxCalls:2}
  provider.propose()
  provider.propose()
  const {after} = await journal.dream(book,options)
  assert.equal(after.skippedSources,2)
  for (const prompt of provider.calls) {
    assert.ok(bytes(prompt)<=3646)
    const rows = JSON.parse(prompt.user)
    assert.deepEqual([prompt.maxTokens,rows.length,rows[0].source,rows[1].text.length],[89,2,1,102])
  }
  await assert.rejects(journal.dream(book,{...options,maxCalls:0}))
  await assert.rejects(journal.dream(book,{...options,maxPromptBytes:-1}))
  assert.equal(provider.calls.length,2)
})

test('a faulty window leaves the next one its own numbering',async () => {
  const {journal,provider,book} = await seed()
  provider.replies.push('malformed')
  provider.propose({kind:'topic',text:'Command discovery',reason:'same tool',evidence:[{source:1,quote:'probe'},{source:2,quote:'inspect'}]})
  const plan = await journal.dream(book,{...classic,windowSize:2})
  assert.equal(plan.after.calls.length,3)
  assert.ok(plan.after.calls[0]!.issue)
  const [change] = plan.after.changes
  assert.equal(change!.callIndex,1)
  assert.ok(change!.evidence.every(e=>e.key.startsWith('note/')))
  assert.ok(await journal.apply(plan))
})

test('compact rows state the date once and keep text unescaped',async () => {
  const {journal,book,provider,add} = await seed()
  add('海 path')
  await journal.dream(book,{recipe:{compactRows:true}})
  const data = provider.calls[0]!.user, {same,rows} = JSON.parse(data)
  assert.match(data,/海 path/)
  assert.deepEqual(Object.keys(same),['date'])
  assert.equal(rows.length,5)
  for (const r of rows) assert.deepEqual(Object.keys(r),['source','kind','text'])
  assert.deepEqual([rows[4].kind,rows[4].source],['note',5])
})

const compact = {compactRows:true,linkedRows:true,linkUse:true}
test('linked rows show known links both ways and a link needs its use',async () => {
  const {journal,book,provider} = await seed({grade:()=> 'associative',related:s=>s.key==='note/1'?['note/2','note/elsewhere']:[]})
  provider.propose({...topic('Same path',1,4),kind:'link'},{...link,text:'Both failed on a path',use:'Check the path before rerunning a failed job'})
  const {after} = await journal.dream(book,{recipe:compact})
  assert.match(provider.calls[0]!.schema!,/"use"/)
  assert.deepEqual(JSON.parse(provider.calls[0]!.user).rows.map((r:{linked?:number[]})=>r.linked??[]),[[],[],[4],[3]])
  assert.deepEqual(after.changes.map(c=>c.text),['Both failed on a path Suggested by the dream: Check the path before rerunning a failed job'])
})

test('grouping brings a distant entry back across windows, then only the increment and its neighbours',async () => {
  const {journal,book,provider,add,read} = await fixture(['quartz archive','check bananas','buy bananas','quartz failed'])
  provider.propose({...link,text:'Quartz',use:'Check the archive when quartz fails'})
  provider.propose()
  assert.ok(await journal.apply(await journal.dream(book,{recipe:compact,windowSize:2})))
  assert.ok(provider.calls.some(c=>c.user.includes('quartz archive')&&c.user.includes('quartz failed')))
  await add('quartz restored')
  provider.propose(topic('Quartz failed, then was restored',2,3))
  const plan = await journal.dream(book,{windowSize:3,recipe:{...compact,increment:true}})
  const data = provider.calls.at(-1)!.user
  assert.match(data,/quartz restored/)
  assert.doesNotMatch(data,/bananas/)
  assert.deepEqual(JSON.parse(data).rows[0].linked,[2])
  assert.equal(plan.after.skippedSources,0)
  assert.ok(await journal.apply(plan))
  assert.deepEqual(outputsOf((await read()).active!).map(c=>c.kind),['link','topic'])
})

for (const nearestOnly of [true,false]) test('the neighbourhood of an increment with nearestOnly=' + nearestOnly,async () => {
  const {journal,book,add,provider} = await fixture(['quartz archive','plum orchard','check bananas','quartz failed','plum jam','buy bananas'])
  provider.propose(topic('Quartz archive failed',1,4))
  assert.ok(await journal.apply(await journal.dream(book,{recipe:compact,windowSize:9})))
  await add('quartz restored')
  await add('ripe bananas')
  provider.propose()
  const {after} = await journal.dream(book,{windowSize:9,recipe:{...compact,increment:true,nearestOnly}})
  const data = provider.calls[1]!.user
  for (const text of ['quartz restored','ripe bananas','quartz failed','check bananas','buy bananas']) assert.ok(data.includes(text))
  assert.equal(data.includes('plum'),!nearestOnly)
  assert.equal(after.skippedSources,0)
})

test('the default reads a base then only additions across restart and undo',async () => {
  const {settings,journal,book,provider,add} = await seed()
  provider.replies.push(answer)
  const first = await journal.dream(book,{})
  assert.equal(first.after.changes.length,3)
  assert.deepEqual(first.after.deferred,[])
  assert.ok(await journal.apply(first))
  const dreams = dreamJournal(settings)
  assert.equal((await dreams.read(book)).active!.id,first.after.id)
  assert.equal(await dreams.apply(await dreams.dream(book,{})),false)
  assert.equal(provider.calls.length,1)
  add('probe the runner path again')
  provider.propose({...link,text:'Same path',use:'Check the path before rerunning'})
  const next = await dreams.dream(book,{})
  assert.match(provider.calls[1]!.user,/probe the runner path again/)
  assert.doesNotMatch(provider.calls[1]!.user,/Diagnosing command discovery/)
  assert.deepEqual(next.after.changes.map(c=>c.kind),['link'])
  assert.deepEqual(next.after.deferred,[])
  assert.ok(await dreams.apply(next))
  const saved = await dreams.read(book)
  assert.equal(outputsOf(saved.active!).length,4)
  assert.ok(await dreams.undo(book,next.after.id,saved.revision))
  assert.equal((await dreams.read(book)).active!.id,first.after.id)
})

for (const [windowSize,reopened] of [[12,0],[12,1],[200,3]] as const) test('nearest neighbours and reopened dreams at ' + [windowSize,reopened],async () => {
  const {journal,book,provider,add} = await fixture(range(1,6).map(i=>'quartz '+i))
  provider.propose(...reopened ? range(1,5).map(i=>topic('Quartz topic '+i,i,i+1)) : [{...link,text:'Quartz',use:'Compare the two'}])
  assert.ok(await journal.apply(await journal.dream(book,{})))
  await add('quartz omega')
  provider.propose()
  await journal.dream(book,{windowSize})
  const rows = JSON.parse(provider.calls.at(-1)!.user).rows
  if (!reopened) assert.equal(rows.length,4)
  assert.ok(rows.some((r:{text:string})=>r.text==='quartz omega'))
  assert.equal(rows.filter((r:{kind:string})=>r.kind==='dream').length,reopened)
})
