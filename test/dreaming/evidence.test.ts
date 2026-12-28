import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture, hunch, link, place, row, topic } from './provider.ts'

const Held = '港口那边说有人建议用二维码验票，等我确认再改，先别把这个方案发出去。'
const Final = 'One last change for the harbour club. Open at 19:10. Keep the cobalt list on paper. No QR codes.'
const Cable = 'The hall manager says the spare cable reaches the screening on Friday.'
const Chart = 'A screening in the chart room is set for Friday.'
const Pier = 'A screening on the pier is set for Friday.'
const suggestion = {...link,text:'Both concern Friday.',use:'Ask which screening the cable is for.'}
const screening = topic('A cable and a screening on Friday.')

for (const check of ['soft','hard'] as const) test(check + ' keeps an occasion as a topic and refuses it as a rule',async () => {
  const {provider,journal,book,read} = await fixture([Held,Final])
  const text = 'For the harbour club, QR ticket checks were suggested and held for confirmation. The last change was no QR codes.'
  provider.propose({...topic('Hold any event change until it is confirmed.'),kind:'rule',promote:true},topic(text))
  provider.check({...row,support:[[1,2]],misattributed:true},{...row,id:2,support:[[1],[2]]})
  const plan = await journal.dream(book,{check})
  assert.deepEqual(plan.after.changes.map(c=>c.text),[text])
  assert.match(provider.calls[0]!.system,/no wider than its sources/)
  assert.match(provider.checks[0]!.system,/asked, approved or decided for one/)
  assert.match(provider.checks[0]!.schema!,/"misattributed"/)
  assert.ok(provider.checks[0]!.user.includes(Held))
  assert.ok(await journal.apply(plan))
  assert.deepEqual((await read()).context,[])
})

test('the link is a suggestion beside untouched sources',async () => {
  const {provider,journal,book,read} = await fixture([Cable,Pier])
  provider.propose(suggestion)
  assert.ok(await journal.apply(await journal.dream(book,{})))
  const graph = await (await read()).build()
  const {items} = await graph.recall({...place,query:'cable',detail:'full',lens:'lookup'})
  assert.deepEqual(items.map(i=>i.content),[Cable])
  assert.deepEqual(graph.associationsOf(items[0]!.reference).map(a=>a.text),['Both concern Friday. Suggested by the dream: Ask which screening the cable is for.'])
  assert.match(provider.calls[0]!.system,/your suggestion, never a fact/)
})

test('the check of a topic also rejects a link that confuses events and keeps a hunch',async () => {
  const {provider,journal,book} = await fixture([Cable,Chart,Pier])
  provider.propose({...link,text:'The cable is for Friday.',use:'Send the cable to the chart room.'},
    {...topic('The cable may be for this one.',1,3),kind:'link',use:suggestion.use},topic('Two screenings are set for Friday.',2,3))
  provider.check({...row,support:[[1,2]]},{...hunch,id:2,misattributed:true},{...hunch,id:3})
  const {after} = await journal.dream(book,{})
  assert.equal(after.calls.length,2)
  assert.equal(after.calls[0]!.rejected,1)
  assert.deepEqual(after.changes.map(c=>c.text),['The cable may be for this one. Suggested by the dream: Ask which screening the cable is for.','Two screenings are set for Friday.'])
  assert.ok(after.changes.every(c=>!c.intuitionAt))
  const rows = JSON.parse(provider.checks[0]!.user)
  assert.equal(rows[1].link,true)
  assert.deepEqual(rows[1].sources,[Cable,Chart])
  assert.ok(!('link' in rows[0]))
})

for (const mode of ['alone','failed','silent','too large']) test('a link costs no additional check and survives an absent verdict, ' + mode,async () => {
  const large = mode === 'too large'
  const {provider,journal,book} = await fixture(large ? [Cable+'x'.repeat(2000),Pier+'y'.repeat(2000)] : [Cable,Pier])
  provider.propose(suggestion,...mode === 'alone' ? [] : [screening])
  if (mode === 'failed') provider.judgments.push('')
  if (mode === 'silent') provider.check({...row,support:[[1,2]]})
  const {after} = await journal.dream(book,large ? {maxPromptBytes:8500} : {})
  assert.equal(provider.checks.length,mode === 'alone'?0:1)
  if (large) assert.equal(JSON.parse(provider.checks[0]!.user).length,1)
  assert.deepEqual(after.changes.map(c=>c.kind),mode === 'silent' || large ? ['link','topic'] : ['link'])
})
