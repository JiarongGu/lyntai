import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory, graphMemory, memoryCurated, memoryGraph, memoryVectors, memoryWords, sequenceLinking, similarityLinking, threadLinking } from '../../src/index.ts'
import { dreamJournal, type DreamGraph } from '../../src/dreaming/index.ts'
import { cite, classic, fixture, lesson, place, Provider, range, topic } from './provider.ts'

const lookup = {...place,lens:'lookup',detail:'full'} as const
const readings = ['originals','links','refinements','both'] as const
async function collect<T>(source: AsyncIterable<T>): Promise<T[]> {
  const steps: T[] = []
  for await (const step of source) steps.push(step)
  return steps
}
const words = ['runner failed on a bad path','tests failed on a bad path','probe the command path','inspect the command path']
const rule = {...topic('Inspect shared path resolution first'),kind:'rule',reason:'Two failures shared a cause'}
const diagnostic = topic('Diagnosing command discovery',1,3)
const edge = {...topic('Check the path before rerunning',1,4),kind:'link'}
const host = async () => {
  const f = await fixture(words)
  assert.ok(await f.journal.apply(await f.propose(rule,diagnostic)))
  return f.read()
}
async function hit(graph: DreamGraph, query: string) {
  const {items} = await graph.recall({...lookup,query})
  assert.equal(items.length,1)
  return items[0]!
}

test('a graph fold removes just the cited entries and their vectors',async () => {
  const graph = memoryGraph(), vectors = memoryVectors(), provider = new Provider()
  const engine = graphMemory('work/graph',graph,{}, {vectors,embedder:{model:'test',embed:async texts=>texts.map(()=>new Float32Array(64).fill(1))}})
  for (const content of ['queue A','queue B','rare detail']) await engine.remember({...place,content})
  const [collection] = await vectors.listCollections('')
  const count = async () => (await vectors.search(collection!,new Float32Array(64),10)).length
  assert.equal(await count(),3)
  const journal = dreamJournal({engine,vectors,notes:memoryCurated(),ask:provider.ask})
  const book = await journal.create({...place,graphEngine:engine.name})
  provider.propose({...topic('Two queues'),reason:'pair'})
  assert.ok(await journal.apply(await journal.dream(book,{...classic,deleteOriginals:true})))
  assert.deepEqual((await journal.read(book)).sources.map(s=>s.text),['rare detail'])
  assert.equal(await count(),1)
  assert.equal(graph.exportTask(engine.name,'t','s').nodes.length,1)
})

for (const signal of ['vector','stored similarity','unmatched exact','word','thread','link']) test('grouping by ' + signal + ' requires no new embeddings or learning',async () => {
  const graph = memoryGraph(), provider = new Provider()
  let calls = 0
  const linking = [sequenceLinking(),threadLinking({key:'session'})]
  if (signal==='stored similarity') linking.push(similarityLinking())
  const engine = graphMemory('group/graph',graph,{}, {linking,vectors:memoryVectors(),embedder:{
    model:'test',embed:async texts=>{calls++;return texts.map(t=>['plum','orchard'].includes(t)?[1,0]:[0,1])},
  }})
  const metadata = signal==='thread'?{session:'garden'}:undefined
  const first = await engine.remember({...place,content:'plum',metadata})
  for (const content of ['axe','box']) await engine.remember({...place,content})
  await engine.remember({...place,content:signal==='word'?'plum orchard':'orchard',metadata,
    grade:signal==='unmatched exact'?'authoritative':'associative',
    links:signal==='link'?[{to:first.reference,kind:'grows-in'}]:undefined})
  const journal = dreamJournal({engine,notes:memoryCurated(),ask:provider.ask})
  const book = await journal.create({...place,graphEngine:engine.name})
  const before = graph.exportTask(engine.name,'t','s'), embedded = calls
  if (signal==='stored similarity') assert.ok(before.links.some(l=>l.kind==='resembles'))
  await journal.dream(book,{...classic,windowSize:2,maxCalls:1})
  assert.ok(embedded>0 && calls===embedded)
  const data = provider.calls[0]!.user
  assert.match(data,/plum/)
  assert.equal(data.includes('orchard'),['word','thread','link'].includes(signal))
  assert.deepEqual(graph.exportTask(engine.name,'t','s'),before)
})

test('all readings preserve a rare detail and an exact fact, and the owner keeps its history',async () => {
  const owner = graphMemory('work/graph',memoryGraph()), provider = new Provider()
  await owner.remember({...place,content:'archive address west',validTo:new Date(0)})
  await owner.remember({...place,content:'archive address east',grade:'authoritative',validFrom:new Date(0)})
  await owner.remember({...place,content:'archive code KJ734'})
  const journal = dreamJournal({engine:owner,notes:memoryCurated(),ask:provider.ask})
  const book = await journal.create({...place,graphEngine:owner.name})
  const query = {...lookup,query:'address'}, historical = {...query,validity:new Date(-86400000)}
  assert.equal((await owner.recall(historical)).items[0]!.content,'archive address west')
  provider.propose({...topic('Archive access details'),reason:'related'})
  assert.ok(await journal.apply(await journal.dream(book,classic)))
  const snapshot = await journal.read(book)
  for (const reading of readings) {
    const graph = await snapshot.build(reading)
    const current = await hit(graph,'address')
    assert.deepEqual([current.content,current.grade],['archive address east','authoritative'])
    assert.ok((await graph.recall({...query,query:'KJ734'})).items.some(i=>i.content==='archive code KJ734'))
  }
  assert.equal((await owner.recall(historical)).items[0]!.content,'archive address west')
  assert.equal((await owner.recall(query)).items[0]!.content,'archive address east')
})

test('a matching rule ranks first, lookup returns its sources and wander can start at either end',async () => {
  const snapshot = await host(), graph = await snapshot.build()
  const original = await hit(graph,'runner')
  const near = await graph.expand({reference:original.reference,lens:'wander',chosen:false})
  const found = near.additions.find(i=>i.reach?.kind==='refined-by' && i.headline.includes('resolution'))!
  assert.equal(found.headline,rule.text)
  const far = await graph.expand({reference:found.reference,lens:'wander',chosen:false})
  assert.ok(far.items.some(i=>i.headline.startsWith('tests') && i.reach?.kind==='learns-from'))
  for (const lens of ['lookup','wander']) {
    const query = {...lookup,lens,query:'path',limit:12}
    const raw = await graph.index.recall(query)
    const order = raw.items.map(i=>i.reference.id)
    assert.ok(order.includes(found.reference.id) && order.indexOf(found.reference.id)<order.indexOf(original.reference.id))
    const page = await graph.recall(query)
    assert.deepEqual(page.additions,[])
    assert.equal(page.items.some(i=>i.headline===rule.text),lens==='wander')
  }
})

test('only the originals form a sequence, proposal order creates no edges',async () => {
  const graph = await (await host()).build()
  async function open(query:string) {
    const {items:[seed]} = await graph.index.recall({...lookup,query})
    const near = await graph.expand({reference:seed!.reference,lens:'wander',chosen:false})
    return [...near.items,...near.additions]
  }
  assert.ok((await open('runner')).some(i=>i.headline.startsWith('tests') && i.reach?.kind==='precedes'))
  const a = await open('resolution'), b = await open('discovery')
  assert.equal(a.filter(i=>i.reach?.kind==='learns-from').length,2)
  assert.equal(b.filter(i=>i.reach?.kind==='groups').length,2)
  assert.ok(![...a,...b].some(i=>['precedes','follows'].includes(i.reach?.kind??'')))
})

test('a direct association needs two real endpoints and adds no searchable claim',async () => {
  const {propose,journal,read,provider} = await fixture(words)
  const plan = await propose({...edge,text:'Similar failures',reason:'shared path'},{...topic('Extra',1,2,3),kind:'link',reason:'x'})
  assert.deepEqual(plan.after.changes.map(c=>c.kind),['link'])
  assert.equal(provider.checks.length,0)
  assert.ok(await journal.apply(plan))
  const snapshot = await read(), graph = await snapshot.build()
  assert.equal(snapshot.entries.length,4)
  for (const query of ['runner','inspect']) {
    const {reference} = await hit(graph,query)
    assert.ok((await graph.expand({reference,lens:'wander'})).additions.some(i=>i.reach?.kind==='reminds-of'))
  }
})

test('a hit lists associations with their wording, confined to one reading',async () => {
  const {propose,journal,read} = await fixture(words)
  assert.ok(await journal.apply(await propose(edge,diagnostic)))
  const snapshot = await read(), graph = await snapshot.build()
  const runner = await hit(graph,'runner'), inspect = await hit(graph,'inspect')
  assert.deepEqual(graph.associationsOf(runner.reference),[{to:inspect.reference,text:edge.text}])
  assert.equal(graph.associationsOf(inspect.reference)[0]!.to.id,runner.reference.id)
  const refinements = await snapshot.build('refinements')
  assert.deepEqual(refinements.associationsOf((await hit(refinements,'runner')).reference),[])
  assert.deepEqual((await refinements.expand({reference:runner.reference})).items,[])
})

test('a blended page reserves places for the other lens without repeating entries',async () => {
  const {read} = await fixture(['the north path is closed','path repairs start monday','a ballad about the path and the long winding road','path path path signs'])
  const graph = await (await read()).build(), closed = await hit(graph,'closed')
  for (let i=0;i<5;i++) await graph.expand({reference:closed.reference,lens:'wander'})
  const page = async (lens:string,count?:number,lead=false,limit=3,charBudget?:number) => (await graph.recall(
    {...lookup,lens,query:'path',limit,charBudget},count===undefined?{}:{blend:{lens:lens==='lookup'?'wander':'lookup',count,lead}})).items.map(i=>i.content!)
  const own = await page('wander'), other = await page('lookup')
  assert.equal(own.length,3)
  assert.notDeepEqual(own,other)
  const led = await page('wander',2,true)
  assert.deepEqual(led,[...new Set([...other.slice(0,2),...own,...other.slice(2)])].slice(0,3))
  assert.notDeepEqual(led,own)
  const given = await page('lookup',1)
  assert.deepEqual(given,[...new Set([...other.slice(0,2),...own,...other.slice(2)])].slice(0,3))
  assert.notDeepEqual(given,other)
  const all = await page('wander',12,true,12)
  assert.equal(new Set(all).size,all.length)
  assert.ok(led[1]!.length>led[2]!.length)
  assert.deepEqual(await page('wander',2,true,3,led[0]!.length+led[2]!.length),[led[0],led[2]])
})

test('the graph member carries loose links inside the selection only',async () => {
  const engine = graphMemory('work/graph',memoryGraph())
  const a = await engine.remember({...place,content:'whales sing'})
  await engine.remember({...place,content:'unrelated intervening entry'})
  const outside = await engine.remember({...place,scope:'other',content:'private'})
  await engine.remember({...place,content:'ballad',links:[a,outside].map(i=>({to:i.reference,kind:'reminds-of'}))})
  const journal = dreamJournal({notes:memoryCurated(),engine})
  const book = await journal.create({...place,graphEngine:engine.name})
  const graph = await (await journal.read(book)).build()
  const near = await graph.index.viewOf('t').expand((await hit(graph,'ballad')).reference,{lens:'wander'})
  assert.ok(near.items.some(i=>i.item.headline==='whales sing' && i.item.reach?.kind==='reminds-of'))
  assert.ok(!near.items.some(i=>i.item.headline==='private'))
})

test('a blend cannot export its members under an empty partition',async () => {
  const engine = compositeMemory('work',[graphMemory('work/graph',memoryGraph())])
  const journal = dreamJournal({notes:memoryCurated(),engine})
  const book = await journal.create({...place,graphEngine:engine.name})
  await assert.rejects(journal.read(book),/graph member/)
})

test('read current graph and log entries without reinforcement or overwriting authority',async () => {
  const graph = memoryGraph(), engine = graphMemory('work/graph',graph), log = memoryWords(), provider = new Provider()
  log.remember('t','s','check command path')
  await engine.remember({...place,content:'fixed path',grade:'authoritative'})
  await engine.remember({...place,content:'old path',validTo:new Date(0)})
  await engine.remember({...place,content:'other path',scope:'b'})
  const journal = dreamJournal({engine,log,notes:memoryCurated(),ask:provider.ask})
  const book = await journal.create({...place,graphEngine:engine.name,includeLog:true})
  provider.propose({...topic('wrong'),kind:'merge',reason:'x'})
  const before = graph.exportTask(engine.name,'t','s')
  const plan = await journal.dream(book,classic)
  assert.deepEqual(plan.before.sources.map(s=>s.text),['check command path','fixed path'])
  assert.deepEqual(plan.after.changes,[])
  assert.deepEqual(graph.exportTask(engine.name,'t','s'),before)
})

for (const relation of ['disputes','amends'] as const) test('a host marks a link as ' + relation + ' without ending either original',async () => {
  const {journal,propose,read} = await fixture()
  const plan = await propose({...topic('Check queue',2,1),kind:'link',reason:'another account'})
  assert.ok(await journal.apply(plan.withRelation(0,relation)))
  const saved = await read(), graph = await saved.build()
  const {items} = await graph.recall({...lookup,query:'queue'})
  assert.equal(items.length,2)
  const claim = items.find(i=>i.headline.startsWith('Red'))!.relations![0]!
  assert.equal(claim.relation,relation)
  assert.ok(claim.assertedByThis)
  assert.equal(saved.sources.length,2)
})

test('direct relations become visible when endpoints arrive on different steps',async () => {
  const {journal,propose,read,add} = await fixture()
  await add('Unrelated task')
  await add('Revised schedule')
  const plan = await propose({...topic('Correction',4,1),kind:'link',reason:'update'})
  assert.ok(await journal.apply(plan.withRelation(0,'amends')))
  const graph = await (await read()).build('links')
  const steps = await collect(graph.walk({...place,query:'Blue'},{lens:'wander',maxItems:4}))
  assert.equal(steps[0]!.items.length,1)
  assert.ok(steps[1]!.additions.some(i=>i.reach?.kind==='reminds-of'))
  const last = steps.at(-1)!
  assert.deepEqual(last.additions,[])
  assert.equal(last.items.length,4)
  for (const prefix of ['Blue','Revised']) assert.equal(last.items.find(i=>i.headline.startsWith(prefix))!.relations![0]!.assertedByThis,prefix==='Revised')
})

test('lookup through a term unique to a refinement leads to original text in the same slot',async () => {
  const {journal,propose,read,add} = await fixture()
  await add('Slow transfers')
  await add('Fast transfers')
  assert.ok(await journal.apply(await propose(lesson,{...topic('Fast transfers bypass the queue',3,4),reason:'speed'})))
  const store = memoryGraph()
  const graph = await (await read()).build('both', store), query = {...lookup,query:'bypass',limit:1}
  const {items:[raw]} = await graph.index.recall(query)
  assert.equal(raw!.headline,'Fast transfers bypass the queue')
  const result = await graph.recall(query)
  assert.deepEqual(result.items.map(i=>i.content),['Slow transfers'])
  assert.deepEqual(result.original.items,result.items)
  assert.deepEqual(result.additions.map(i=>i.content),['Fast transfers'])
  assert.deepEqual((await graph.expand({reference:raw!.reference,lens:'lookup',detail:'full'})).items.map(i=>i.content),[raw!.headline,'Slow transfers','Fast transfers'])
  assert.deepEqual((await graph.recall({...query,limit:5,charBudget:1})).items.map(i=>i.content),['Slow transfers'])
  const { engine } = raw!.reference
  for (const [removed, expected] of [['Slow transfers', 'Fast transfers'], ['Fast transfers', raw!.headline]] as const) {
    const source = store.find(engine, place.taskKey, place.scope, removed, undefined)!
    assert.equal(store.delete(engine, [source.id]), 1)
    assert.deepEqual((await graph.recall(query)).items.map(i => i.content), [expected])
    const opened = await graph.expand({ reference: raw!.reference, lens: 'lookup', detail: 'full' })
    assert.deepEqual(opened.items.map(i => i.content), removed === 'Slow transfers' ? [raw!.headline, expected] : [expected])
  }
})

test('several refinements may displace original hits under a fixed budget',async () => {
  const {journal,propose,read,add} = await fixture()
  for (const s of ['Monitor queue B','Idle queue C','Another queue A']) await add(s)
  assert.ok(await journal.apply(await propose(...range(0,16).map(i=>({...lesson,text:'Queue '+i+' jobs use queue A'})))))
  const graph = await (await read()).build()
  for (const lens of ['lookup','wander']) {
    const query = {...lookup,lens,query:'queue',limit:5,charBudget:100}
    assert.ok((await graph.index.recall(query)).items.filter(i=>i.metadata?.['dream.kind']).length>1)
    const {items,additions} = await graph.recall(query)
    assert.deepEqual(additions,[])
    assert.equal(items.length,new Set(items.map(i=>i.reference.id)).size)
    assert.ok(items.reduce((n,i)=>n+i.content!.length,0)<=100)
    if (lens==='lookup') assert.ok(items.every(i=>!i.metadata?.['dream.kind']))
  }
})

for (const lens of ['lookup','wander']) test('every citation opens without associations under ' + lens,async () => {
  const {journal,propose,read,add} = await fixture()
  await add('Third job uses queue A')
  assert.ok(await journal.apply(await propose({...lesson,evidence:cite(1,2,3)})))
  const graph = await (await read()).build('refinements')
  const {items:[seed]} = await graph.index.recall({...lookup,lens,query:'queue',limit:1})
  assert.equal(seed!.headline,lesson.text)
  const request = {reference:seed!.reference,lens,taskKey:'t',detail:'full'} as const
  const opened = await graph.expand(request)
  assert.equal(opened.items.length,4)
  assert.deepEqual(opened.additions,[])
  for (const item of opened.items.slice(1)) {
    if (lens==='wander') {
      assert.equal(item.reach?.kind,'learns-from')
      assert.deepEqual(item.reach?.from,seed!.reference)
    }
    assert.equal(item.reference.engine,graph.index.name)
    assert.ok(item.content)
  }
  assert.deepEqual((await graph.expand({...request,taskKey:'other'})).items,[])
  assert.equal((await graph.expand({...request,hops:0})).items.length,1)
  assert.equal((await graph.expand({...request,charBudget:1})).items.length,1)
})

test('the walk charges visible citations to maxItems',async () => {
  const {journal,propose,read} = await fixture()
  assert.ok(await journal.apply(await propose(lesson)))
  const graph = await (await read()).build()
  const steps = await collect(graph.walk({...place,query:'queue',limit:1,detail:'full'},{
    lens:'wander',maxItems:2,seedSelector:s=>s.newItems.filter(i=>i.headline===lesson.text),
  }))
  assert.equal(steps[0]!.items[0]!.headline,lesson.text)
  assert.equal(steps.length,2)
  assert.equal(steps[1]!.original.newItems[0]!.reach?.kind,'learns-from')
  assert.equal(steps[1]!.items.length,2)
  assert.deepEqual(steps[1]!.additions,[])
})

test('the top refinement keeps the first-hit budget exception in the underlying ranking',async () => {
  const {journal,propose,read,add} = await fixture()
  await add('Idle queue')
  assert.ok(await journal.apply(await propose({...lesson,text:'x'.repeat(60)+' queue A'})))
  const graph = await (await read()).build(), query = {...lookup,query:'queue',limit:3,charBudget:55}
  const raw = await graph.index.recall(query)
  assert.equal(raw.items.length,1)
  assert.ok(raw.items[0]!.content!.length>55)
  const page = await graph.recall(query)
  assert.deepEqual(page.items.map(i=>i.content),['Blue job uses queue A'])
  assert.deepEqual(page.additions.map(i=>i.content),['Red job uses queue A'])
})

test('four readings isolate edges from searchable refinements',async () => {
  const {journal,propose,read,add} = await fixture()
  await add('Monitor retries')
  assert.ok(await journal.apply(await propose(lesson,{...topic('Monitor jobs',1,3),kind:'link',reason:'retry queue'})))
  const snapshot = await read()
  for (const reading of readings) {
    const graph = await snapshot.build(reading)
    const near = await graph.expand({reference:(await hit(graph,'Blue')).reference,lens:'wander',chosen:false})
    const all = await graph.index.recall({...lookup,query:'queue'})
    assert.equal(all.items.some(i=>i.headline===lesson.text),reading==='refinements'||reading==='both')
    assert.equal(near.additions.some(i=>i.reach?.kind==='reminds-of'),reading==='links'||reading==='both')
    assert.equal(near.additions.some(i=>i.reach?.kind==='refined-by'),reading==='both')
    assert.ok(!near.items.some(i=>i.reach?.kind?.startsWith('dream.')))
  }
})

test('the journal checks provenance and grades again before publishing',async () => {
  let allow = true
  const notes = memoryCurated(), log = memoryWords(), engine = graphMemory('work/graph',memoryGraph())
  const journal = dreamJournal({notes,log,engine,policy:{
    grade:n=>n.kind==='note'?'associative':undefined,
    isOriginalNote:n=>n.kind!=='digest'&&allow, isOriginalEvent:m=>m.kind==='user',
    isOriginalLogEntry:()=>false, isOriginalNode:n=>!n.metadata?.report,
  }, conversations:()=>words.slice(0,2).map((payload,i)=>({id:String(i),seq:i,kind:i?'assistant':'user',payload,createdAt:new Date()}))})
  for (const content of [words[2]!,words[3]!,words[2]!]) notes.add({...place,kind:'note',content})
  notes.add({...place,content:'exact',kind:'fact'})
  notes.add({...place,content:'derived',kind:'digest'})
  log.remember('t','s','log projection')
  await engine.remember({...place,content:'report',metadata:{report:'1'}})
  const book = await journal.create({...place,threadId:'session',graphEngine:engine.name,includeLog:true})
  const plan = await journal.dream(book)
  assert.equal(plan.before.sources.length,5)
  assert.equal(plan.before.sources.find(s=>s.kind==='fact')!.grade,'authoritative')
  assert.deepEqual(plan.after.changes.map(c=>c.kind),['merge'])
  allow = false
  assert.equal(await journal.apply(plan),false)
})

test('summaries and imported projections never reenter a window',async () => {
  const reading = await (await host()).build(), engine = graphMemory('work/graph',memoryGraph())
  const lines:string[] = []
  await reading.index.export('t','s',line=>{lines.push(line)})
  await engine.import('t','s',lines)
  await engine.remember({...place,content:'original observation'})
  await engine.remember({...place,content:'old derived rule',metadata:{'dream.id':'old'}})
  await engine.remember({...place,content:'old copy',metadata:{sources:'["note/1"]'}})
  const notes = memoryCurated(), provider = new Provider()
  for (const content of words) notes.add({...place,kind:'note',content})
  notes.add({...place,content:'cached story',kind:'profile.summary'})
  notes.add({...place,content:'cached note',kind:'note',metadata:{cache:'true'}})
  const journal = dreamJournal({engine,notes,ask:provider.ask,conversations:()=>[
    {kind:'summary',id:'1',seq:1,payload:'cached dialogue',createdAt:new Date()},
    {kind:'assistant',id:'2',seq:2,payload:'cached answer',metadata:'{"cache":true}',createdAt:new Date()},
  ]})
  const book = await journal.create({...place,threadId:'session',graphEngine:engine.name})
  provider.propose()
  const plan = await journal.dream(book,classic)
  assert.equal(plan.before.sources.length,5)
  assert.deepEqual(plan.before.sources.filter(s=>s.kind==='graph').map(s=>s.text),['original observation'])
  assert.doesNotMatch(provider.calls[0]!.user,/cached|Inspect shared|derived/)
})

test('distinguish two accounts of one episode from a connection across episodes',async () => {
  const {provider,propose} = await fixture(words)
  await propose()
  for (const phrase of ['independent episodes','one episode','one sentence']) assert.ok(provider.calls[0]!.system.includes(phrase))
})

test('a rebuilt graph cannot resolve an old reference after withdrawal',async () => {
  const {notes,read} = await fixture(words)
  const before = await (await read()).build(), {reference} = await hit(before,'runner')
  await notes.remove(1)
  const after = await (await read()).build()
  assert.deepEqual((await after.index.viewOf('t').expand(reference)).items,[])
  assert.notEqual(after.index.name,before.index.name)
})

test('flat evidence and a link to the summary used survive another level',async () => {
  const {provider,journal,propose,read,add} = await fixture()
  assert.ok(await journal.apply(await propose(lesson)))
  assert.deepEqual((await read()).context,[])
  await add('Queue A retries')
  const next = await propose({...topic('Job retries',4,3),reason:'queue policy'})
  const asked = provider.calls.at(-1)!.user, proof = provider.checks.at(-1)!.user
  assert.match(asked,/Blue job/)
  assert.match(asked,/Jobs use queue A/)
  assert.doesNotMatch(proof,/Jobs use queue A/)
  assert.match(proof,/Blue job/)
  assert.match(proof,/Red job/)
  const page = next.after.changes[0]!
  assert.equal(page.evidence.length,3)
  assert.ok(page.evidence.every(e=>e.key.startsWith('note/') && e.createdAt && e.revision === 1))
  assert.ok(await journal.apply(next))
  const saved = await read(), graph = await saved.build()
  assert.equal(saved.entries.length,5)
  const {items:[seed]} = await graph.index.recall({...lookup,query:'retries'})
  assert.equal(seed!.headline,'Job retries')
  const near = await graph.expand({reference:seed!.reference,lens:'wander'})
  assert.ok(near.additions.some(i=>i.headline===lesson.text && i.reach?.kind==='builds-on'))
})

test('a forged kind cannot revise evidence in its own generation',async () => {
  const {notes,propose} = await fixture()
  await notes.add({...place,kind:'dream',content:'untrusted'})
  const plan = await propose({...lesson,text:'Overreach',reason:'bad',revises:3,evidence:cite(1,3)})
  assert.deepEqual(plan.after.changes,[])
})

test('add mode cannot revise a rule without both originals in the prompt',async () => {
  const {journal,book,provider,propose,add} = await fixture()
  assert.ok(await journal.apply(await propose(lesson)))
  await add('Queue B instead')
  provider.propose({...lesson,text:'Overreach',reason:'unsupported',revises:2})
  const plan = await journal.dream(book,{...classic,windowSize:2,maxCalls:1})
  assert.deepEqual(plan.after.changes,[])
  assert.doesNotMatch(provider.calls.at(-1)!.user,/Jobs use queue A/)
})

test('an authoritative original cannot be removed through a summary',async () => {
  const {journal,book,provider,propose,read} = await fixture(undefined,{policy:{}})
  assert.ok(await journal.apply(await propose(lesson)))
  provider.propose({...lesson,text:'Queue revision',reason:'same job',evidence:cite(3,1)})
  const next = await journal.dream(book,{...classic,deleteOriginals:true})
  assert.deepEqual(next.after.changes,[])
  assert.equal(await journal.apply(next),false)
  assert.equal((await read()).sources.length,2)
})

test('an association needs no reason and no claim check',async () => {
  const {provider,journal,propose} = await fixture()
  const plan = await propose({...topic('Paired jobs'),kind:'link'})
  assert.deepEqual(plan.after.changes.map(c=>c.kind),['link'])
  assert.equal(provider.checks.length,0)
  assert.ok(await journal.apply(plan))
})
