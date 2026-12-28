// The original live tests opt in to real model calls. A local ES module supplies the functions,
// so no model client or credentials are part of the repository.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  askAnnotation, askVerification, dsr, graphMemory, lexicalSeeds, memoryGraph, memoryVectors, perWrite, semanticSeeds,
  multiplicative, rankFusion, type Ask, type Embedder, type Ranking, type Verify,
} from '../../src/index.ts'
import { say } from '../core/engine-fakes.ts'
import { generateCorpus, lexicons } from './corpus.ts'
import { replay } from './replay.ts'

const path = process.env.LYNTAI_TEST_MODELS
const live: { ask?: Ask; embedder?: Embedder } = path ? await import(pathToFileURL(resolve(path)).href) : {}
const text = { skip: live.ask ? false : 'requires a live ask function' }
const vector = { skip: live.embedder ? false : 'requires a live embedder' }

for (const [language, ...facts] of [
  ["english", "my spouse is Alice", "she works as an anaesthetist at a hospital", "we met on a trip to Kyoto"],
  ["chinese", "我的配偶是爱丽丝", "她在一家医院做麻醉师", "我们是在京都的一次旅行中认识的"],
] as const) test(language + ' annotations share a subject for one person', text, async () => {
  const annotate = askAnnotation({ ask: live.ask! })
  const recent: string[] = [], known = new Map<string, string>()
  let shared = false
  for (const fact of facts) {
    const { subjects } = await annotate({ write: say(fact), recent: [...recent], known: [...known.values()] })
    assert.ok(subjects.length)
    if (subjects.some(s => known.has(s.trim().toLowerCase()))) shared = true
    for (const s of subjects) if (!known.has(s.trim().toLowerCase())) known.set(s.trim().toLowerCase(), s)
    recent.push(fact)
  }
  assert.ok(shared)
})

test('the model annotates a Chinese fact in Chinese', text, async () => {
  const { subjects } = await askAnnotation({ ask: live.ask! })({ write: say('我的配偶是爱丽丝'), recent: [], known: [] })
  assert.ok(subjects.some(subject => /[一-鿿]/.test(subject)))
})

for (const [language, query, answer, related, opinion, trivia] of [
  ["english", "where did the team agree to hold the review?", "the review will be held in the small meeting room on level three", "the review covers last quarter's numbers", "the team agreed the review was useful", "the small meeting room was repainted last year"],
  ["chinese", "团队决定在哪里开评审会?", "评审会将在三楼的小会议室举行", "评审会讨论上个季度的数据", "团队认为这次评审很有用", "三楼的小会议室去年重新粉刷过"],
  ["japanese", "チームはどこでレビューを行うと決めましたか?", "レビューは三階の小会議室で行われます", "レビューは前四半期の数字を扱います", "チームはレビューが有益だと考えました", "三階の小会議室は昨年塗り替えられました"],
  ["korean", "팀은 어디에서 검토 회의를 열기로 했습니까?", "검토 회의는 삼층 소회의실에서 열립니다", "검토 회의는 지난 분기 수치를 다룹니다", "팀은 이번 검토가 유익했다고 보았습니다", "삼층 소회의실은 작년에 다시 칠했습니다"],
] as const) test(language + ' verification picks the answer to the meeting question', text, async t => {
  const candidates = [related, opinion, answer, trivia].map((headline, i) => ({ id: String(i + 1), headline, relevance: 0 }))
  const verdict = await askVerification({ ask: live.ask! })({ query, candidates })
  assert.ok(verdict.judged)
  assert.ok(verdict.relevantIds.includes('3'))
  t.diagnostic('Selected distractor ' + verdict.relevantIds.includes('4'))
})

async function arm(judge?: Verify | 'oracle') {
  let judged = 0, noOpinion = 0
  const truth = new Map<string, Set<string>>()
  const verify: Verify | undefined = !judge ? undefined : async (request, cancel) => {
    const relevant = truth.get(request.query)
    const verdict = judge === 'oracle' ? {
      judged: relevant !== undefined, relevantIds: request.candidates.map(c => c.id).filter(id => relevant?.has(id)),
    } : await judge(request, cancel)
    if (verdict.judged) judged++
    else noOpinion++
    return verdict
  }
  const engine = graphMemory('e', memoryGraph(), {}, { forgetting: dsr({ reinforceGain: 0 }), aging: [perWrite()], verify })
  const quality = await replay(engine, generateCorpus({}, 4242), {
    limit: 10,
    beforeQuery(step, written) {
      truth.set(step.text, new Set(step.relevantIds.map(id => written.get(id)!.id)))
    },
  })
  return { ...quality, judged, noOpinion }
}

test('the reference verifier has room to improve recall on seed 4242', async () => {
  assert.ok((await arm()).miss - (await arm('oracle')).miss > 0.15)
})

test('live verification captures over a quarter of the reference improvement', text, async t => {
  const none = await arm(), oracle = await arm('oracle'), model = await arm(askVerification({ ask: live.ask! }))
  const headroom = none.miss - oracle.miss
  const share = headroom <= 0 ? 0 : (none.miss - model.miss) / headroom
  t.diagnostic(JSON.stringify({ none, model, oracle, share }))
  assert.ok(model.judged > 0 && headroom > 0.15)
  assert.ok(model.miss <= none.miss && share > 0.25)
  assert.ok(model.noOpinion <= model.judged / 10)
})

async function hits(embedder?: Embedder, k = 0, limit = 5) {
  const { paraphrases, noiseWords } = lexicons.english
  const vectors = embedder ? memoryVectors() : undefined
  const seeds = [lexicalSeeds(), ...(embedder && vectors && k ? [semanticSeeds({ embedder, vectors, k })] : [])]
  const engine = graphMemory('e', memoryGraph(), {}, { forgetting: dsr(), aging: [perWrite()], embedder, vectors, seeds })
  const targets: string[] = []
  for (const [statement] of paraphrases) targets.push((await engine.remember(say(statement))).reference.id)
  for (const word of noiseWords.slice(0, 20)) await engine.remember(say('unrelated note about ' + word + ' and nothing else'))
  let n = 0
  for (const [i, [, query]] of paraphrases.entries()) {
    const { items } = await engine.recall({ taskKey: 't', scope: 's', query, limit })
    if (items.some(item => item.reference.id === targets[i])) n++
  }
  return n
}

test('the lexical channel alone reaches none of these paraphrases', async () => assert.equal(await hits(), 0))
test('a live vector index alone still reaches none of these paraphrases', vector, async () => {
  assert.equal(await hits(), 0)
  assert.equal(await hits(live.embedder), 0)
})
test('a semantic seed of five makes a paraphrase reachable', vector, async () => {
  assert.equal(await hits(live.embedder, 0, 500), 0)
  assert.ok(await hits(live.embedder, 5, 500) > 0)
})

async function semanticProbe(ranking?: Ranking) {
  const embedder = live.embedder!, vectors = memoryVectors(), warnings: string[] = []
  const log = ({ message }: { message: string }) => { warnings.push(message) }
  const engine = graphMemory('e', memoryGraph(), {}, {
    aging: [perWrite()], embedder, vectors, ranking, log,
    seeds: [lexicalSeeds(), semanticSeeds({ embedder, vectors, k: 5, log })],
  })
  const target = await engine.remember(say('the meeting was postponed until next week'))
  for (let i = 0; i < 20; i++) await engine.remember(say('unrelated note about item ' + i))
  const found = async (limit: number) => (await engine.recall({ taskKey: 't', scope: 's', query: 'conference delayed', limit }))
    .items.some(item => item.reference.id === target.reference.id)
  return { found, warnings }
}

test('a live semantic seed reaches the paraphrase but the default top five lose it', vector, async () => {
  const { found, warnings } = await semanticProbe()
  assert.equal(await found(5), false)
  assert.equal(await found(500), true)
  assert.deepEqual(warnings, [])
})

test('none of the five measured rankings promotes the live paraphrase to the first five', vector, async () => {
  for (const ranking of [rankFusion(), rankFusion({ relevanceWeight: 8 }), rankFusion({ k: 1 }),
    rankFusion({ k: 1, relevanceWeight: 8 }), multiplicative()]) {
    const { found, warnings } = await semanticProbe(ranking)
    assert.equal(await found(5), false)
    assert.deepEqual(warnings, [])
  }
})
