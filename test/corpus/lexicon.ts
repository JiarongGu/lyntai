// Every text of a corpus, by language, and how to read it back. What a corpus promises is checked by reading its texts, so each
// language brings its own readers.

import { extractTerms } from '../../src/core/text/search-terms.ts'

/**
 * Chinese and Japanese are written without spaces, so only runs of three characters can find anything. Korean has spaces but its
 * particles are written onto the word. `chinese-mixed` has English terms within the Chinese, as in technical writing.
 */
export type CorpusLanguage = 'english' | 'chinese' | 'japanese' | 'korean' | 'chinese-mixed'
export const languages: readonly CorpusLanguage[] = ['english', 'chinese', 'japanese', 'korean', 'chinese-mixed']

export interface Lexicon {
  /** Whether the texts have spaces between words. Without them a text is one run after its ID. */
  hasSpaces: boolean
  /** Starts every entry that is asked for, so that they compete for a place. */
  itemToken: string
  /** One of them is drawn for every entry. Nothing else in a text depends on the seed. As many in every language, so that the draws stay in step. */
  fillers: readonly string[]
  attributeSubjects: readonly string[]
  attributeValues: readonly string[]
  /** Words without a relation to each other or to anything else here. */
  noiseWords: readonly string[]

  attribute(id: string, subject: string, value: string, filler: string): string
  /** Shares no telling word with `unrelatedProbe`, so only its grade can bring it back for that. */
  authoritative(id: string, filler: string): string
  critical(id: string, filler: string): string
  topical(id: string, filler: string): string
  hot(id: string, filler: string, round: number): string
  noise(id: string, filler: string): string
  /** Lets other entries grow old, and must not match any query. */
  padding(id: string, filler: string): string
  routine(id: string, regime: 0 | 1, filler: string): string
  /** The word that tells one routine from the other. */
  routineTokens: readonly [string, string]

  topicalRepeat(id: string, k: number): string
  hotRepeat(id: string, k: number): string
  hotStale(id: string): string
  criticalLookup(id: string): string
  criticalRecall(id: string): string
  /** Names what is done and neither of the routines. */
  routineQuery: string
  unrelatedProbe: string
  /** Is in the headlines of some entries and in no other text. */
  headlineMarker: string
  /** Matches one attribute by its subject and nothing else. */
  discriminativeCue(subject: string): string
  /** Has ordinary words too, which other entries also have. */
  commonTokenCue(subject: string): string
  /** What both kinds of cue end with. */
  cueEnd: string
  attributeValueOf(content: string): string
  /** Pairs that mean the same and share no search term. */
  paraphrases: readonly (readonly [statement: string, cue: string])[]
}

/** Noise without a common pattern. */
export const diverseNoise = ({ hasSpaces }: Lexicon, id: string, words: readonly string[]): string => (hasSpaces ? [id, ...words].join(' ') : id + words.join(''))
export const isAttributeCue = ({ cueEnd }: Lexicon, query: string): boolean => query.endsWith(cueEnd)
/** What a store looks for when it is asked this. */
export const liveTermsOf = (query: string): string[] => extractTerms(query)

const splitWords = (text: string): string[] => text.trim().split(/\s+/)

const english: Lexicon = {
  hasSpaces: true,
  itemToken: 'item',
  fillers: ['quietly', 'eventually', 'briefly', 'plainly', 'somehow', 'apparently', 'unusually', 'notably', 'curiously', 'obviously'],
  attributeSubjects: ['spouse', 'deploykey', 'client'],
  attributeValues: ['alpha', 'beta', 'gamma'],
  noiseWords: splitWords(`
    harbour lantern vellum basalt monsoon tessera quarry orchid kettle granite meadow cobalt trellis saffron pumice anvil
    willow cinder marlin juniper flint cypress amber thistle quartz bramble heron opal sable fennel birch coral
    gypsum linnet myrrh onyx pewter ripple sorrel tundra umber verbena walnut xenon yarrow zephyr alcove bellows
    cistern dovetail ember furrow gantry hollow ingot jetty kiln lintel mortise nutmeg`),
  attribute: (id, subject, value, filler) => `item ${id} the ${subject} is ${value} ${filler} stated once and never restated`,
  authoritative: (id, filler) => `item ${id} the passport number is ${filler} XK4419 and must survive everything`,
  critical: (id, filler) => `item ${id} is a fact ${filler} mentioned exactly once and must never be lost`,
  topical: (id, filler) => `item ${id} covers ${filler} ordinary material queried on its own terms`,
  hot: (id, filler, round) => `item ${id} is the ${filler} current focus of round ${round}`,
  noise: (id, filler) => `item ${id} was ${filler} mentioned once and never again`,
  padding: (id, filler) => `padding ${id} was ${filler} written only to interpose age and is never queried`,
  routine: (id, regime, filler) => (regime === 0 ? `item ${id} had noodles for lunch again, ${filler}` : `item ${id} had a salad for lunch again, ${filler}`),
  routineTokens: ['noodles', 'salad'],
  topicalRepeat: (id, k) => `item ${id} repeat${k}`,
  hotRepeat: (id, k) => `item ${id} focus repeat${k}`,
  hotStale: (id) => `item ${id} focus stale`,
  criticalLookup: (id) => `item ${id} lookup`,
  criticalRecall: (id) => `what happened to ${id}`,
  routineQuery: 'what do I usually have for lunch',
  unrelatedProbe: 'item repeat focus material',
  headlineMarker: 'beacon',
  discriminativeCue: (subject) => `${subject} recallcue`,
  commonTokenCue: (subject) => `remind me about the ${subject} recallcue`,
  cueEnd: ' recallcue',
  attributeValueOf(content) {
    const words = content.split(' ')
    return words[words.indexOf('is') + 1]!
  },
  paraphrases: [
    ['the meeting was postponed until next week', 'conference delayed'],
    ['the server crashed during the night', 'machine failed overnight'],
    ['the budget was approved by the committee', 'funding authorised council'],
  ],
}

/** The value stands before the filler, between two words of the pattern. */
function valueBetween(content: string, before: string, after: string, fillers: readonly string[]): string {
  const body = content.split(' ')[2]!, span = body.slice(body.indexOf(before) + before.length, body.indexOf(after))
  return withoutFiller(span, fillers)
}

function withoutFiller(span: string, fillers: readonly string[]): string {
  const filler = fillers.find((one) => span.endsWith(one))
  return filler ? span.slice(0, -filler.length) : span
}

const chinese: Lexicon = {
  hasSpaces: false,
  itemToken: '记录条目',
  fillers: ['悄悄地', '最终', '简短地', '明确地', '不知怎么', '显然', '异常', '特别', '奇怪地', '当然'],
  attributeSubjects: ['配偶', '部署密钥', '客户'],
  attributeValues: ['爱丽丝', '贝拉', '卡罗尔'],
  noiseWords: splitWords(`
    港湾 灯笼 羊皮 玄武 季风 镶嵌 采石 兰花 水壶 花岗 草甸 钴蓝 棚架 藏红 浮石 铁砧
    柳树 煤渣 旗鱼 杜松 燧石 柏木 琥珀 蓟草 石英 荆棘 苍鹭 蛋白 貂皮 茴香 桦木 珊瑚
    石膏 红雀 没药 缟玛 白镴 涟漪 酸模 苔原 赭色 马鞭 胡桃 氙气 蓍草 西风 壁龛 风箱
    水槽 鸠尾 余烬 犁沟 构台 凹陷 锭铁 浮桥 窑炉 过梁 榫眼 肉豆`),
  attribute: (id, subject, value, filler) => `记录条目 ${id} 我的${subject}是${value}${filler}只说过一次而且从未重复`,
  authoritative: (id, filler) => `记录条目 ${id} 护照号码是${filler}XK4419必须永远保留`,
  critical: (id, filler) => `记录条目 ${id} 这是一个${filler}只提到过一次的事实绝对不能丢失`,
  topical: (id, filler) => `记录条目 ${id} 涵盖了${filler}按自身主题被查询的日常材料`,
  hot: (id, filler, round) => `记录条目 ${id} 是第${round}轮${filler}当前的关注重点`,
  noise: (id, filler) => `记录条目 ${id} 曾${filler}被提到一次此后再也没有出现`,
  padding: (id, filler) => `填充 ${id} 仅${filler}用于插入间隔从来不会被查询`,
  routine: (id, regime, filler) => `记录条目 ${id} 又${filler}吃了${regime === 0 ? '面条' : '沙拉'}当作午餐`,
  routineTokens: ['面条', '沙拉'],
  topicalRepeat: (id, k) => `记录条目 ${id} 重复${k}`,
  hotRepeat: (id, k) => `记录条目 ${id} 关注重复${k}`,
  hotStale: (id) => `记录条目 ${id} 关注已过期`,
  criticalLookup: (id) => `记录条目 ${id} 查询`,
  criticalRecall: (id) => `${id} 后来怎么样了`,
  routineQuery: '我通常午餐吃什么',
  unrelatedProbe: '记录条目 重复 关注材料',
  headlineMarker: '灯塔',
  discriminativeCue: (subject) => `我的${subject}回忆线索`,
  commonTokenCue: (subject) => `关于我的${subject}我记得提到过一次回忆线索`,
  cueEnd: '回忆线索',
  attributeValueOf: (content) => valueBetween(content, '是', '只说过一次', chinese.fillers),
  paraphrases: [
    ['会议被推迟到下个星期', '研讨延后'],
    ['服务器在夜里崩溃了', '主机凌晨故障'],
    ['预算已经通过委员批准', '经费获得理事同意'],
  ],
}

const chineseMixed: Lexicon = {
  ...chinese,
  attributeSubjects: ['配偶', 'deploy密钥', 'client客户'],
  attributeValues: ['爱丽丝', 'beta版本', 'gamma集群'],
  noiseWords: splitWords(`
    港湾dock 灯笼lamp 羊皮skin 玄武rock 季风wind 镶嵌tile 采石pit 兰花bloom 水壶pot 花岗stone 草甸field 钴蓝blue 棚架rack 藏红dye 浮石foam 铁砧iron
    柳树tree 煤渣ash 旗鱼fish 杜松cone 燧石spark 柏木wood 琥珀resin 蓟草weed 石英glass 荆棘thorn 苍鹭bird 蛋白white 貂皮fur 茴香seed 桦木bark 珊瑚reef
    石膏chalk 红雀finch 没药balm 缟玛band 白镴alloy 涟漪wave 酸模herb 苔原plain 赭色ochre 马鞭vine 胡桃shell 氙气gas 蓍草stalk 西风gale 壁龛nook 风箱pump
    水槽basin 鸠尾joint 余烬coal 犁沟groove 构台frame 凹陷dent 锭铁bar 浮桥span 窑炉oven 过梁beam 榫眼slot 肉豆spice`),
  authoritative: (id, filler) => `记录条目 ${id} passport号码是${filler}XK4419必须永远保留`,
  critical: (id, filler) => `记录条目 ${id} 这是一个${filler}只提到过一次的critical事实绝对不能丢失`,
  topical: (id, filler) => `记录条目 ${id} 涵盖了${filler}按自身主题被查询的pipeline日常材料`,
  hot: (id, filler, round) => `记录条目 ${id} 是第${round}轮${filler}当前的focus关注重点`,
  noise: (id, filler) => `记录条目 ${id} 曾${filler}被提到一次此后再也没有出现在log里`,
  routine: (id, regime, filler) => `记录条目 ${id} 又${filler}吃了${regime === 0 ? 'noodles' : 'salad'}当作lunch`,
  routineTokens: ['noodles', 'salad'],
  routineQuery: '我通常lunch吃什么',
  headlineMarker: '灯塔beacon',
  paraphrases: [
    ['会议被推迟到下个星期meeting', '研讨延后'],
    ['服务器在夜里崩溃了server', '主机凌晨故障'],
    ['预算已经通过委员批准budget', '经费获得理事同意'],
  ],
}

const japanese: Lexicon = {
  hasSpaces: false,
  itemToken: '記録項目',
  fillers: ['そっと', '最終的に', '手短に', 'はっきりと', 'どうやら', '明らかに', '異常に', 'とりわけ', '不思議にも', 'もちろん'],
  attributeSubjects: ['配偶者', 'デプロイ鍵', '取引先'],
  attributeValues: ['アリス', 'ベラ', 'キャロル'],
  noiseWords: splitWords(`
    港湾 灯籠 羊皮 玄武 季節 象嵌 採石 蘭花 水壺 花崗 草原 紺青 棚架 紅花 軽石 鉄床
    柳樹 石炭 旗魚 杜松 燧石 檜木 琥珀 薊草 石英 茨木 蒼鷺 卵白 貂皮 茴香 樺木 珊瑚
    石膏 紅雀 没薬 縞瑪 白鑞 漣漪 酸模 凍土 赭色 馬鞭 胡桃 硝子 蓍草 西風 壁龕 風箱
    水槽 鳩尾 余燼 犂溝 構台 凹陷 錠鉄 浮橋 窯炉 過梁 枘穴 肉荳`),
  attribute: (id, subject, value, filler) => `記録項目 ${id} 私の${subject}は${value}${filler}一度だけ述べられ二度と繰り返されない`,
  authoritative: (id, filler) => `記録項目 ${id} 旅券番号は${filler}XK4419であり永久に保持されねばならない`,
  critical: (id, filler) => `記録項目 ${id} これは${filler}一度だけ言及された事実で決して失われてはならない`,
  topical: (id, filler) => `記録項目 ${id} は${filler}それ自体の主題で照会される通常の資料を扱う`,
  hot: (id, filler, round) => `記録項目 ${id} は第${round}巡の${filler}現在の関心事である`,
  noise: (id, filler) => `記録項目 ${id} は${filler}一度だけ言及されその後二度と現れない`,
  padding: (id, filler) => `詰め物 ${id} は${filler}間隔を挿入するためだけに書かれ照会されない`,
  routine: (id, regime, filler) => `記録項目 ${id} は${filler}昼食に${regime === 0 ? '蕎麦' : 'サラダ'}を食べた`,
  routineTokens: ['蕎麦', 'サラダ'],
  topicalRepeat: (id, k) => `記録項目 ${id} 反復${k}`,
  hotRepeat: (id, k) => `記録項目 ${id} 関心反復${k}`,
  hotStale: (id) => `記録項目 ${id} 関心期限切れ`,
  criticalLookup: (id) => `記録項目 ${id} 照会`,
  criticalRecall: (id) => `${id} はその後どうなったか`,
  routineQuery: '私はいつも昼食に何を食べますか',
  unrelatedProbe: '記録項目 反復 関心資料',
  headlineMarker: '灯台標識',
  discriminativeCue: (subject) => `私の${subject}想起手掛かり`,
  commonTokenCue: (subject) => `私の${subject}について一度だけ言及されたのを覚えている想起手掛かり`,
  cueEnd: '想起手掛かり',
  attributeValueOf: (content) => valueBetween(content, 'は', '一度だけ述べられ', japanese.fillers),
  paraphrases: [
    ['会議は来週まで延期された', '研討先送り'],
    ['夜中にサーバが停止した', '主機早朝故障'],
    ['予算は委員会で承認された', '経費理事同意'],
  ],
}

const korean: Lexicon = {
  hasSpaces: true,
  itemToken: '기록항목',
  fillers: ['조용히', '결국', '간단히', '분명히', '어쩐지', '확실히', '이례적으로', '특히', '이상하게', '물론'],
  attributeSubjects: ['배우자', '배포키', '고객사'],
  attributeValues: ['앨리스', '벨라', '캐럴'],
  noiseWords: splitWords(`
    항구 등불 양피 현무 계절 상감 채석 난초 주전 화강 초원 감청 선반 홍화 경석 모루
    버들 숯재 청새 노간 부싯 편백 호박 엉겅 석영 가시 왜가 달걀 담비 회향 자작 산호
    석고 홍방 몰약 마노 백랍 잔물 수영 동토 황토 마편 호두 유리 톱풀 서풍 벽감 풀무
    물통 비둘 잉걸 고랑 구조 함몰 주철 부교 가마 인방 장부 육두`),
  attribute: (id, subject, value, filler) => `기록항목 ${id} 나의 ${subject}는 ${value}${filler} 한 번만 언급되고 다시 반복되지 않는다`,
  authoritative: (id, filler) => `기록항목 ${id} 여권번호는 ${filler} XK4419이며 영구히 보존되어야 한다`,
  critical: (id, filler) => `기록항목 ${id} 이것은 ${filler} 한 번만 언급된 사실이며 절대 잃어버려서는 안 된다`,
  topical: (id, filler) => `기록항목 ${id} 는 ${filler} 자체 주제로 조회되는 일상적인 자료를 다룬다`,
  hot: (id, filler, round) => `기록항목 ${id} 는 제${round}회차의 ${filler} 현재 관심사이다`,
  noise: (id, filler) => `기록항목 ${id} 는 ${filler} 한 번만 언급되고 그 후 다시 나타나지 않는다`,
  padding: (id, filler) => `채움 ${id} 는 ${filler} 간격을 넣기 위해서만 기록되며 조회되지 않는다`,
  routine: (id, regime, filler) => `기록항목 ${id} 는 ${filler} 또 점심으로 ${regime === 0 ? '국수를' : '샐러드를'} 먹었다`,
  routineTokens: ['국수', '샐러드'],
  topicalRepeat: (id, k) => `기록항목 ${id} 반복${k}`,
  hotRepeat: (id, k) => `기록항목 ${id} 관심반복${k}`,
  hotStale: (id) => `기록항목 ${id} 관심만료`,
  criticalLookup: (id) => `기록항목 ${id} 조회`,
  criticalRecall: (id) => `${id} 는 그 후 어떻게 되었나`,
  routineQuery: '나는 점심에 보통 무엇을 먹나요',
  unrelatedProbe: '기록항목 반복 관심자료',
  headlineMarker: '등대표지',
  discriminativeCue: (subject) => `나의 ${subject}는 회상단서`,
  commonTokenCue: (subject) => `나의 ${subject}는 한 번만 언급된 것으로 기억한다 회상단서`,
  cueEnd: '회상단서',
  attributeValueOf: (content) => withoutFiller(content.split(' ')[4]!, korean.fillers),
  paraphrases: [
    ['회의가 다음 주까지 연기되었다', '토론 미뤄짐'],
    ['서버가 밤사이 멈추었다', '야간 장비 정지됨'],
    ['예산이 위원회에서 승인되었다', '경비 이사회 동의'],
  ],
}

export const lexicons: Readonly<Record<CorpusLanguage, Lexicon>> = { english, chinese, japanese, korean, 'chinese-mixed': chineseMixed }
