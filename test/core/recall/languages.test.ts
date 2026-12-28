// A question that names whom it is about and not the answer, in Chinese, Japanese, Korean and English.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { GraphMemory } from '../../../src/core/graph/engine.ts'
import type { Grade } from '../../../src/core/records.ts'
import { extractTerms } from '../../../src/core/text/search-terms.ts'
import { ask, engineOver, say, sqliteGraph } from './helpers.ts'

interface Scenario {
  subject: string
  cue: string
  /** Facts about the subject. Only the first names it. */
  cluster: string[]
  /** A word of each fact that no question has. */
  answers: string[]
  decoys: string[]
  chatter: string[]
}

const scenarios: Record<'chinese' | 'japanese' | 'korean' | 'english', Scenario> = {
  chinese: {
    subject: '配偶', cue: '我的配偶',
    cluster: ['我的配偶是爱丽丝', '她在一家医院做麻醉师', '我们是在京都的一次旅行中认识的', '结婚纪念日是十月十七号'],
    answers: ['爱丽丝', '麻醉师', '京都', '十月十七号'],
    decoys: ['部署密钥存放在保险库的第二层', '主要客户是北方物流公司'],
    chatter: ['今天的会议改到下午三点', '部署管道需要人工审批', '回滚必须通知值班人员', '季度报告已经提交给财务', '新的缓存策略下周上线', '测试环境的数据每晚重置', '监控告警的阈值调高了一点', '文档站点换了新的搜索后端'],
  },
  japanese: {
    subject: '配偶者', cue: '私の配偶者',
    cluster: ['私の配偶者はアリスです', '彼女は病院で麻酔科医として働いている', '私たちは京都への旅行で出会った', '結婚記念日は十月十七日です'],
    answers: ['アリス', '麻酔科医', '京都', '十月十七日'],
    decoys: ['デプロイ鍵は金庫の第二層に保管されている', '主要な取引先は北方物流会社です'],
    chatter: [
      '本日の会議は午後三時に変更された', 'デプロイ管道は手動承認が必要だ', '巻き戻しは当番者に通知しなければならない', '四半期報告書は経理に提出済みだ', '新しいキャッシュ戦略は来週稼働する', '試験環境のデータは毎晩初期化される', '監視警報の閾値を少し上げた', '文書サイトの検索基盤を入れ替えた',
    ],
  },
  korean: {
    subject: '배우자', cue: '나의 배우자는',
    cluster: ['나의 배우자는 앨리스이다', '그녀는 병원에서 마취과의사로 일한다', '우리는 교토 여행에서 만났다', '결혼기념일은 십월 십칠일이다'],
    answers: ['앨리스', '마취과의사', '교토', '십칠일'],
    decoys: ['배포키는 금고 second 계층에 보관되어 있다', '주요 고객사는 북방 물류회사이다'],
    chatter: [
      '오늘 회의는 오후 세시로 변경되었다', '배포 파이프라인은 수동 승인이 필요하다', '롤백은 당직자에게 알려야 한다', '분기 보고서는 재무팀에 제출되었다', '새로운 캐시 전략은 다음 주에 배포된다', '테스트 환경 데이터는 매일 밤 초기화된다', '모니터링 경보 임계값을 조금 올렸다', '문서 사이트의 검색 엔진을 교체했다',
    ],
  },
  english: {
    subject: 'spouse', cue: 'my spouse',
    cluster: ['my spouse is Alice', 'she works as an anaesthetist at a hospital', 'we met on a trip to Kyoto', 'our anniversary is the seventeenth of October'],
    answers: ['Alice', 'anaesthetist', 'Kyoto', 'seventeenth'],
    decoys: ['the deploy key lives on the second tier of the vault', 'the main client is a northern logistics firm'],
    chatter: [
      'the meeting moved to three in the afternoon', 'the deploy pipeline needs manual approval', 'rollbacks must page the on-call', 'the quarterly report went to finance', 'the new caching strategy ships next week', 'the test environment resets nightly', 'the monitoring alert threshold went up a little',
      'the docs site changed search backend',
    ],
  },
}

const textsFor = async (engine: GraphMemory, query: string): Promise<string[]> => (await engine.recall(ask(query, { limit: 10 }))).items.map((item) => item.content ?? item.headline)
/** What the cue brings, after the facts, the decoys and twelve rounds of chatter. */
async function recalled({ cue, cluster, decoys, chatter }: Scenario, grade: Grade = 'associative'): Promise<string[]> {
  const engine = engineOver(sqliteGraph())
  for (const fact of cluster) await engine.remember(say(fact, { grade }))
  for (const decoy of decoys) await engine.remember(say(decoy))
  for (let round = 0; round < 12; round++) for (const line of chatter) await engine.remember(say(`${line}${round}`))
  return textsFor(engine, cue)
}
const countIn = (texts: readonly string[], parts: readonly string[]): number => parts.filter((part) => texts.some((text) => text.includes(part))).length

test('a long Chinese question reaches an entry through its last words', async () => {
  const engine = engineOver(sqliteGraph()), descaling = '咖啡机的除垢要用柠檬酸，每月一次'
  await engine.remember(say(descaling))
  await engine.remember(say('周末去超市买了牛奶和面包'))
  assert.ok((await textsFor(engine, '上个星期我和几个老朋友一起去郊外爬山，路上聊了很多关于工作和生活的事情，最后有人问起那台旧咖啡机怎么修')).includes(descaling))
})

for (const [language, scenario] of Object.entries(scenarios)) {
  const { subject, cue, cluster, answers, decoys, chatter } = scenario

  test(`${language}: naming the subject finds the answer that the question didn't have`, async () => {
    assert.equal(countIn(await recalled(scenario), answers.slice(0, 1)), 1)
  })

  test(`${language}: of associative facts only the one with the words of the question comes`, async () => {
    assert.equal(countIn(await recalled(scenario), answers), 1)
  })

  test(`${language}: authoritative facts all come`, async () => {
    assert.equal(countIn(await recalled(scenario, 'authoritative'), answers), answers.length)
  })

  test(`${language}: more comes of the subject than of others`, async () => {
    const texts = await recalled(scenario)
    assert.ok(countIn(texts, answers) > countIn(texts, decoys))
  })

  test(`${language}: the question never has an answer in it`, () => {
    assert.ok(cue.includes(subject))
    assert.equal(answers.length, cluster.length)
    for (const answer of answers) {
      assert.ok(cluster.some((fact) => fact.includes(answer)))
      assert.ok(!cue.includes(answer))
      assert.ok([...chatter, ...decoys].every((line) => !line.includes(answer)))
    }
  })
}

for (const language of ['chinese', 'japanese'] as const) {
  test(`${language}: the texts have no spaces`, () => {
    const { cue, cluster, decoys, chatter } = scenarios[language]
    assert.ok([cue, ...cluster, ...decoys, ...chatter].every((text) => !text.includes(' ')))
  })
}

test('a Korean question is still read in groups of three', () => {
  assert.ok(extractTerms(scenarios.korean.cue).some((term) => /^[가-힯]{3}$/.test(term)))
})
