import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  askAnnotation, askVerification, graphMemory, memoryGraph, noOpinion, scoringVerification, verificationCandidate,
  type Ask, type PolicyAsk, type Prompt, type Score,
} from '../../../src/index.ts'
import { heard, writeOf } from './helpers.ts'

const request = { query: 'q', candidates: [verificationCandidate('one', 'a headline')] }
const entry = { write: writeOf(), recent: [], known: [] }

test('a handwritten candidate defaults to zero relevance and leaves missing content absent', () => {
  const [note] = request.candidates
  assert.equal(note!.relevance, 0)
  assert.equal(note!.content, undefined)
  assert.equal(verificationCandidate('two', 'a headline', 0, '').content, '')
})

test('annotation and verification label memory calls, request direct answers and pass the chosen model', async () => {
  const sent: Prompt[] = []
  const ask: Ask = async prompt => { sent.push(prompt); return '{"relevant":[],"subjects":[]}' }
  await askVerification({ ask, model: 'judge' })(request)
  await askAnnotation({ ask, model: 'label' })(entry)
  assert.deepEqual(sent.map(p => [p.consumer, p.reasoning, p.model]), [['memory', 'suppress', 'judge'], ['memory', 'suppress', 'label']])
  for (const prompt of sent) assert.ok(prompt.system && prompt.user)
})

test('a refusal carrying valid JSON supplies neither subjects nor a verdict', async () => {
  const ask: PolicyAsk = async () => ({ failure: 'Refused', text: '{"subjects":["spouse"],"relevant":[1]}' })
  const { log } = heard()
  assert.deepEqual(await askAnnotation({ ask, log })(entry), { subjects: [], answered: false })
  assert.deepEqual(await askVerification({ ask, log })(request), noOpinion)
})

test('a context limit warns and a transient verdict leaves only a diagnostic', async () => {
  const { log, notices } = heard()
  for (const failure of ['ContextWindowExceeded', 'Timeout', 'Failed', 'RateLimited']) {
    assert.deepEqual(await askVerification({ ask: async () => ({ failure }), log })(request), noOpinion)
  }
  assert.deepEqual(notices.map(n => n.level), ['warning', 'info', 'info', 'info'])
})

function named() {
  const calls: string[] = []
  const score = ['fast', 'Accurate'].map(id => ({ id, score: async () => { calls.push(id); return [1] } }))
  return { score, calls }
}

test('a named scorer wins over the first one regardless of case', async () => {
  const { score, calls } = named()
  await scoringVerification({ score, providerId: 'accurate' })(request)
  assert.deepEqual(calls, ['Accurate'])
})

test('without a name the first scorer is used and the next takes over on failure', async () => {
  const { score, calls } = named()
  await scoringVerification({ score })(request)
  assert.deepEqual(calls, ['fast'])
  score[0]!.score = async () => { throw new Error('connection reset') }
  await scoringVerification({ score })(request)
  assert.deepEqual(calls, ['fast', 'Accurate'])
})

test('a misspelled scorer ID names the missing and the registered providers', () => {
  assert.throws(() => scoringVerification({ score: named().score, providerId: 'acurate' }), /acurate.*Accurate/)
})

const chat = { id: 'chat', score: undefined! as Score }

test('naming a provider unable to score fails at construction', () => {
  assert.throws(() => scoringVerification({ score: [chat], providerId: 'chat' }), /chat.*score/)
})

test('without any capable scorer the verifier has no opinion', async () => {
  assert.deepEqual(await scoringVerification({ score: [chat] })(request), noOpinion)
})

test('a connection failure or malformed response does not warn on every recall', async () => {
  const { notices, log } = heard()
  for (const message of ['connection reset', 'malformed']) {
    const score: Score = async () => { throw new Error(message) }
    assert.deepEqual(await scoringVerification({ score, log })(request), noOpinion)
  }
  assert.deepEqual(notices.map(n => n.level), ['info', 'info'])
  for (const failure of [new Error('rejected', { cause: new Error('physical batch size') }), { status: 403 }]) {
    const score: Score = async () => { throw failure }
    assert.deepEqual(await scoringVerification({ score, log })(request), noOpinion)
  }
  assert.deepEqual(notices.slice(2).map(n => n.level), ['warning', 'warning'])
})

test('generic status digits and proxy wording stay informational unless the provider gives a verdict', async () => {
  for (const message of ['403 rows', '401 status code (no body)', 'content policy violation']) {
    const levels: string[] = []
    const verify = scoringVerification({ score: async () => { throw new Error(message) }, log: n => levels.push(n.level) })
    assert.deepEqual(await verify(request), noOpinion)
    assert.deepEqual(levels, ['info'])
  }
})

test('a rejected key or oversized prompt warns, a reset or rate limit stays quiet', async () => {
  for (const [message, level] of [['401 Unauthorized', 'warning'], ['Incorrect API key provided', 'warning'], ['prompt is too long', 'warning'], ['connection reset', 'info'], ['Rate limit reached', 'info']]) {
    const { log, notices } = heard()
    const error = new Error(message), ask = async () => { throw error }
    assert.deepEqual(await askVerification({ ask, log })(request), noOpinion)
    assert.deepEqual(await askAnnotation({ ask, log })(entry), { subjects: [], answered: false })
    assert.deepEqual(notices.map(n => [n.level, n.error]), [[level, error], [level, error]])
  }
})

test('a throwing host annotator and verifier warn and leave the entry readable', async () => {
  const { log, notices } = heard()
  const annotate = async () => { throw new Error('broken annotator') }
  const verify = async () => { throw new Error('broken judge') }
  const graph = graphMemory('g', memoryGraph(), {}, { log, annotate, verify })
  const { reference } = await graph.remember(writeOf('the ferry leaves at nine'))
  const page = await graph.recall({ taskKey: 't', query: 'ferry' })
  assert.deepEqual(page.items.map(item => item.reference), [reference])
  assert.deepEqual(notices.map(n => [n.level, String(n.error)]), [['warning', 'Error: broken annotator'], ['warning', 'Error: broken judge']])
})
