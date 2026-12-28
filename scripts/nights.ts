// Three invented days, dreamt over one after another. Each night reads the messages so far and applies what it proposes.
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { memoryCurated } from '../src/index.ts'
import { dreamJournal, type DreamAsk, type DreamMessage, type DreamOptions } from '../src/dreaming/index.ts'

/** Day by day. Later days answer, change or finish what the earlier ones left open. */
export const days = [
  ['2026-08-03', [
    '阿禾：旧书市集定在周日，摆在小学操场。雨棚还没人去借。',
    'Mira: I can ask my neighbour about the tent. She lent us one in spring.',
    '老周：三号桌的桌腿松了，上次压坏了两本画册。谁有空修？',
    '田田：我可以周三下班去修，工具在我妈家。',
    'Mira: My neighbour is away until Wednesday, so I haven\'t asked her yet.',
    '阿禾：海报我印了四十张，钱是我垫的，六十块。',
    '老周：我下午去贴了菜场那边的十二张。河边那边还没贴。',
    '田田：小周说她想来帮忙收钱。她在读高二。',
    'Mira: Is 小周 your daughter, 老周?',
    '阿禾：春天那次是下雨改的期，临时通知，来的人少了一半。',
    '田田：我对花生过敏，点心别买带花生的。',
    '老周：点心我来订，想订花生酥，上回卖得最好。',
  ]],
  ['2026-08-05', [
    '老周：小周不是我女儿，是我侄女。',
    'Mira: My neighbour is back. She said yes to the tent, but it has a tear on one side.',
    '田田：桌子今天没修成，锤子我妈借给楼下了。改周五。',
    '阿禾：钱老周今天还我了，六十块，海报的事就清了。',
    '老周：点心改成芝麻饼了，田田吃不了花生。',
    'Mira: I can sew the tear on Friday evening if somebody lends me a strong needle.',
    '田田：针我有，周五修桌子的时候带给你。',
    '阿禾：学校说周日操场要让给足球队，我们挪到图书馆门口。',
    'Mira: Then we have steps there. My uncle uses a wheelchair and wants to come.',
    '老周：图书馆侧门有坡道，我上个月推书走过。',
    '田田：小周这周日要补课，只能来上午。',
    '阿禾：菜场那十二张海报写的还是操场，得改。',
  ]],
  ['2026-08-07', [
    '田田：三号桌修好了，换了两颗螺丝。',
    'Mira: The tear is sewn. I tested it with a bucket of water and it holds.',
    '老周：菜场的海报我改了十张，还有两张被人撕了。',
    '阿禾：天气预报说周日下午有雨。要不我们只开上午？',
    'Mira: Morning only works for me. My uncle comes at ten.',
    '老周：我不赞成只开上午，芝麻饼订的是下午两点送。',
    '田田：饼店我去过，可以改时间，打电话就行。',
    '老周：打过了，饼店改成九点送。那就只开上午吧。',
    '阿禾：那就定了，周日九点半到十二点，图书馆门口。',
    'Mira: I found one of the spring tent pegs, so we are one peg short, not two.',
    '田田：小周说她补课取消了，整天都行。',
    '阿禾：上次剩下的书在我家，一共五箱，周六晚上我搬过去。',
  ]],
] as const

const messages: (DreamMessage & { day: number })[] = days.flatMap(([date, lines], day) => lines.map((payload, i) => ({
  day, payload, seq: day * 12 + i, id: String(day * 12 + i), kind: 'user', createdAt: new Date(Date.parse(`${date}T10:00:00Z`) + i * 240_000),
})))

export async function nights(ask: DreamAsk, options: DreamOptions = {}) {
  let day = 0
  const replies: string[] = [], told = []
  const journal = dreamJournal({
    notes: memoryCurated(), conversations: () => messages.filter(m => m.day <= day), now: () => new Date(`${days[day]![0]}T21:00:00Z`),
    ask: async (prompt, cancel) => {
      const answer = await ask(prompt, cancel)
      replies.push(typeof answer === 'string' ? answer : answer.text ?? '')
      return answer
    },
  })
  const book = await journal.create({ taskKey: 'fair', scope: 'sunday', threadId: 'planning' })
  for (; day < days.length; day++) {
    const plan = await journal.dream(book, { explainRejections: true, ...options }), { changes, calls, deferred } = plan.after
    const saved = changes.length ? await journal.apply(plan) : await journal.keepProgress(plan)
    if (!saved) throw new Error(`Night ${day + 1} was not saved.`)
    told.push({ day: day + 1, changes, rejected: plan.rejected, deferred, calls: calls.map((call, i) => ({ ...call, reply: replies[replies.length - calls.length + i] })) })
  }
  const { entries, intuitions } = await journal.read(book)
  return { nights: told, standing: entries, intuitions }
}

if (import.meta.main) {
  const [adapter, choices = '{}'] = process.argv.slice(2)
  if (!adapter) throw new Error('Pass a module that exports ask, and optionally the dream options as JSON.')
  const { ask } = await import(pathToFileURL(resolve(adapter)).href) as { ask: DreamAsk }
  console.log(JSON.stringify(await nights(ask, JSON.parse(choices) as DreamOptions), null, 2))
}
