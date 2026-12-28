import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dreamPresets, dreamRecipes, type DreamRecipe } from '../../src/dreaming/index.ts'
import { planOptions } from '../../src/dreaming/records.ts'
import { classic, fixture, hunch, lesson, link, row, topic } from './provider.ts'

test('the default is incremental with a soft check, v2 and v7 read full rows', async () => {
  const {journal,book,provider} = await fixture()
  assert.equal(typeof journal.dream,'function')
  assert.equal('propose' in journal,false)
  const {recipe, check} = planOptions({})
  assert.deepEqual(recipe,{...dreamRecipes.incremental,bothEnds:false,throughDreams:false,characterRuns:false})
  assert.equal(check,'soft')
  for (const preset of ['v2','v7'] as const) {
    provider.propose(lesson)
    const plan = await journal.dream(book,{preset})
    assert.equal(plan.after.calls.length,preset === 'v2' ? 1 : 2)
    assert.equal(plan.after.changes.length,1)
    assert.equal(provider.calls.at(-1)!.maxTokens,4096)
    assert.ok(Array.isArray(JSON.parse(provider.calls.at(-1)!.user)))
    assert.deepEqual(dreamPresets[preset],{windowSize:200,maxTokens:4096,maxPromptBytes:240000,maxCalls:80,recipe:{},check:preset==='v2'?false:'hard',instructions:preset})
  }
  assert.notEqual(provider.calls[0]!.system,provider.calls[1]!.system)
})

for (const recipe of [{linkedRows:true},{nearestOnly:true},{bothEnds:true},{throughDreams:true},{unknown:true}]) test('refuse an invalid switch ' + JSON.stringify(recipe), async () => {
  const {journal,book,provider} = await fixture()
  await assert.rejects(journal.dream(book,{recipe:recipe as DreamRecipe}))
  assert.equal(provider.calls.length,0)
})

test('deleting sources always requires checking every fact and reason',async () => {
  const {journal,book,provider} = await fixture()
  await assert.rejects(journal.dream(book,{deleteOriginals:true,check:false}))
  assert.equal(provider.calls.length,0)
  provider.propose(lesson)
  await journal.dream(book,{...classic,deleteOriginals:true})
  assert.match(provider.checks[0]!.system,/fact AND all reasons/)
  assert.match(provider.checks[0]!.system,/misattributed/)
})

const choices = ['Blue chose A because B timed out.','Red chose A because B lost writes.']
for (const [check,kind,deleteOriginals,offered,calls] of [
  ['hard','merge',false,0,1], ['hard','rule',true,0,1], ['hard','topic',true,0,1],
  ['soft','merge',false,1,1], [false,'merge',false,1,0], ['soft','rule',true,0,1],
] as const) test('a lost deciding reason with ' + [check,kind,deleteOriginals],async () => {
  const {provider,book,journal,read} = await fixture(choices)
  provider.propose({kind,text:'Blue chose A because B timed out. Red also chose A.',reason:'shared choice',evidence:[{source:1},{source:2,quote:'Red chose A'}]})
  provider.check({...row,support:[[1],[2],[1,2]],kept:[1]})
  const plan = await journal.dream(book,{...classic,check,deleteOriginals})
  assert.equal(plan.after.changes.length,offered)
  assert.equal(provider.checks.length,calls)
  if (check === 'hard') {
    assert.match(provider.checks[0]!.user,/lost writes/)
    assert.equal(await journal.apply(plan),false)
    assert.equal((await read()).sources.length,2)
  }
})

test('the text left by a merge keeps both reasons',async () => {
  const {provider,journal,book,read} = await fixture(choices)
  const text = 'Blue chose A due to timeouts on B. Red chose A due to lost writes on B.'
  provider.propose({...topic(text),kind:'merge',reason:'same decision'})
  provider.check({...row,support:[[1],[2],[1,2]],kept:[2,1]})
  assert.ok(await journal.apply(await journal.dream(book,{...classic,deleteOriginals:true})))
  const saved = await read()
  assert.deepEqual(saved.sources,[])
  assert.deepEqual(saved.entries.map(e => e.text),[text])
})

for (const response of ['malformed',
  '{"checks":[]}',
  '{"checks":[{"id":1,"support":[[1],[1]],"kept":[]}]}',
  '{"checks":[{"id":1,"support":[[1]],"contradicts":false,"kept":[]}]}',
  '{"checks":[{"id":1,"support":[[1,3],[1]],"contradicts":false,"kept":[]}]}'
]) test('no claim passes an invalid check ' + response,async () => {
  const {provider,journal,propose} = await fixture()
  provider.judgments.push(response)
  const plan = await propose(lesson)
  assert.deepEqual(plan.after.changes,[])
  assert.equal(await journal.apply(plan),false)
})

for (const response of ['not JSON',
  '{"changes":[{"kind":"rule","text":"fake","reason":"x","evidence":[{"source":1,"quote":"path"},{"source":9,"quote":"path"}]}]}',
  '{"changes":[{"kind":"topic","text":"fake","reason":"x","evidence":[{"source":1,"quote":"path"},{"source":2,"quote":"invented"}]}]}',
  '{"changes":[{"kind":"rule","text":"fake","reason":"x","evidence":[{"source":1,"quote":"path"},{"source":1,"quote":"path"}]}]}',
  '{"changes":[{"kind":"delete","text":"fake","reason":"x","evidence":[{"source":1,"quote":"path"},{"source":2,"quote":"path"}]}]}'
]) test('untrusted proposal ' + response, async () => {
  const {provider,journal,book} = await fixture(['runner failed on a bad path','tests failed on a bad path'])
  provider.replies.push(response)
  const plan = await journal.dream(book,classic)
  assert.deepEqual(plan.after.changes,[])
  assert.ok(plan.after.calls[0]!.issue)
  assert.equal(await journal.apply(plan),false)
})

test('an exhausted budget never publishes an unchecked rule',async () => {
  const {journal,book,provider} = await fixture()
  provider.propose(lesson)
  const {after} = await journal.dream(book,{...classic,maxCalls:1})
  assert.deepEqual(after.changes,[])
  assert.equal(after.calls.length,1)
})

test('failure of the checker keeps the link and records the attempt',async () => {
  const {provider,propose,journal,read} = await fixture()
  provider.judgments.push({failure:'Refused'})
  const plan = await propose(lesson,{...link,use:undefined}), {after} = plan
  assert.deepEqual(after.changes.map(c=>c.kind),['link'])
  assert.deepEqual(after.calls.filter(c=>c.checking).map(c=>[c.status,c.issue]),[['failed','Refused']])
  assert.equal(after.deferred.length,2)
  assert.equal(await journal.apply(plan),true)
  assert.deepEqual((await read()).context,[])
})

test('only the cited texts reach the checker, and one invented claim leaves the next one alone',async () => {
  const {provider,propose,journal,add,read} = await fixture()
  await add('Uncited queue C')
  provider.check({...row,support:[[1],[],[1,2]],contradicts:true},{...row,id:2,support:[[1,2],[1,2]]})
  const plan = await propose(...['Blue uses A. Red uses C.','Blue and Red use A'].map(text=>({...topic(text),reason:'jobs'})))
  assert.deepEqual(plan.after.changes.map(c=>c.text),['Blue and Red use A'])
  assert.doesNotMatch(provider.checks[0]!.user,/Uncited queue C/)
  assert.ok(await journal.apply(plan))
  assert.ok(!(await read()).entries.some(e=>e.text.includes('Red uses C')))
})

for (const check of ['hard','soft'] as const) test(check + ' rejects misattribution and distinguishes a hunch',async () => {
  const {provider,book,journal} = await fixture(['Blue: I drink tea on Sundays','Red: Is it easy to brew?'])
  const hard = check === 'hard', valid = hard ? 'Red may want to learn about tea' : 'Blue drinks tea and Red asked about brewing'
  provider.propose(topic('Red drinks tea on Sundays'),topic(valid))
  provider.check(hard ? {...hunch,wrongSpeaker:true} : {...row,misattributed:true},{...row,id:2,support:hard ? [[]] : [[1,2]]})
  const {after} = await journal.dream(book,{...classic,check})
  assert.deepEqual(after.changes.map(c=>c.text),[valid])
  assert.equal(!!after.changes[0]!.intuitionAt,hard)
  assert.match(provider.checks[0]!.system,hard ? /wrongSpeaker/ : /misattributed/)
  if (!hard) assert.doesNotMatch(provider.checks[0]!.system,/speaker/)
})

test('the intuition mark counts towards the limit on promoted rules',async () => {
  const {provider,journal,propose} = await fixture()
  provider.check({...row,support:[[],[1]]})
  const plan = await propose({...lesson,text:'x'.repeat(235)})
  assert.equal(plan.after.changes[0]!.promote,false)
  assert.throws(()=>plan.select([0],[0]))
  assert.ok(await journal.apply(plan))
})

test('an unsubstantiated reason marks the whole entry',async () => {
  const {provider,journal,propose,read} = await fixture()
  provider.check({...row,support:[[1,2],[]]})
  assert.ok(await journal.apply(await propose(lesson)))
  assert.match((await read()).entries.at(-1)!.text,/^\[intuition\] /)
})
