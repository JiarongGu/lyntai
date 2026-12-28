// One invented night, two fresh journals. No accounts or prompts from the application are needed.
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import { memoryCurated } from '../src/index.ts'
import { dreamJournal, type DreamAsk, type DreamMessage, type DreamUsage } from '../src/dreaming/index.ts'

const lines = [
  '乔：周六的木偶戏暂定在三号厅。上周那场有人把幕布落在车上了。',
  'Nell: I can pick up the curtain on Friday. I only have the van that afternoon.',
  '阿青：乔，你付了场租吗？我上次付的是排练室的押金。',
  '乔：我先垫，今晚去交。上回刷卡机坏了，我带现金。',
  'Nell: I left the blue case with Lin at reception. It holds the spare strings.',
  '阿青：小林说灯架领回来了，装在蓝箱里。她是灯光师。',
  '乔：更正，周六换到二号厅，三号厅漏水。彩排还是在老地方。',
  'Nell: My Lin is the new receptionist. Do you mean the same person?',
  '阿青：上次到场才发现线断了。这周六请你们提前检查，别等开演。',
  '乔：场租交了，收据交给阿青了。今天刷的卡。',
  'Nell: The curtain is still in the car. Friday is tomorrow.',
  '阿青：收据拿到了。剧场那边说周六可以提前一小时进。',
]
const messages: DreamMessage[] = lines.map((payload, seq) => ({
  payload, seq, id: String(seq), kind: 'user', createdAt: new Date(Date.UTC(2026, 6, 9, 15, seq * 4)),
}))

const gap = /\b(?:no (?:record|mention|evidence|confirmation)|not (?:said|stated|named|specified|mentioned|recorded|confirmed)|unspecified|unclear whether)\b|(?:没[有说]?|未)(?:提到|提及|说明|指出|说|明确|确认|交代|记录)|没有记录/i
const number = /(?:\b(?:passages?|records?|sources?|rows?)\s*#?\s*\d+|[（(【\[]\s*\d+(?:\s*[,、，-]\s*\d+)*\s*[)）】\]]|(?:记录|来源|段落|编号|出处)\s*[:：#]?\s*\d+)/i

export async function night(ask: DreamAsk, standalone: boolean, retryInvalid: boolean) {
  const attempts: { phase: string; retry: boolean; bytes: number; reply?: string; requestedChecks?: number }[] = []
  const journal = dreamJournal({
    notes: memoryCurated(), conversations: () => messages, now: () => new Date('2026-07-09T21:00:00Z'),
    ask: async (prompt, cancel) => {
      const entry: typeof attempts[number] = {
        phase: prompt.schema?.includes('"checks"') ? 'check' : 'proposal',
        retry: prompt.system.includes('The previous response was invalid.'),
        bytes: Buffer.byteLength(prompt.system + (prompt.schema ?? '') + prompt.user),
      }
      if (entry.phase === 'check') entry.requestedChecks = (JSON.parse(prompt.user) as unknown[]).length
      attempts.push(entry)
      const answer = await ask(prompt, cancel)
      entry.reply = typeof answer === 'string' ? answer : answer.text
      return answer
    },
  })
  const book = await journal.create({ taskKey: 'theatre', scope: 'weekend', threadId: 'planning' })
  const plan = await journal.dream(book, { instructions: standalone ? 'standalone' : 'current', retryInvalid, explainRejections: true })
  const { changes, calls, deferred } = plan.after
  const texts = changes.map(c => c.text)
  const total = (key: keyof DreamUsage) => calls.every(c => c.usage?.[key] !== undefined)
    ? calls.reduce((n, c) => n + c.usage![key]!, 0) : null
  const attemptsIn = (phase: string) => {
    const selected = attempts.map((a, i) => ({ ...a, ...calls[i] })).filter(a => a.phase === phase)
    return {
      calls: selected.length, invalid: selected.filter(a => a.status === 'invalid-response').length,
      invalidJson: selected.filter(a => a.status === 'invalid-response' && a.issue === 'SyntaxError').length,
      failed: selected.filter(a => a.status === 'failed').length, retries: selected.filter(a => a.retry).length,
      recovered: selected.filter(a => a.retry && a.status === 'readable').length,
    }
  }
  const checked = plan.rejected!.filter(r => r.why === 'check')
  const refused = checked.filter(r => r.judgment === 'refused').length
  return {
    standalone, retryInvalid, proposals: attemptsIn('proposal'),
    checks: { ...attemptsIn('check'), requested: attempts.reduce((n, a) => n + (a.requestedChecks ?? 0), 0) },
    accepted: texts.length, links: changes.filter(c => c.kind === 'link').length,
    gapFlags: texts.filter(t => gap.test(t)).length, numberFlags: texts.filter(t => number.test(t)).length,
    rejectedByCheck: refused, unverified: checked.length - refused, deferred,
    usage: { input: total('inputTokens'), output: total('outputTokens'), cached: total('cacheReadTokens'), usd: total('costUsd') },
    texts, changes, rejected: plan.rejected, attempts: attempts.map((item, i) => ({ ...item, ...calls[i] })),
  }
}

function chat(): DreamAsk {
  const { NIGHT_URL: url, NIGHT_MODEL: model, NIGHT_KEY: key } = process.env
  if (!url || !model) throw new Error('Supply NIGHT_URL and NIGHT_MODEL or pass a module exporting ask.')
  return async (prompt, cancel) => {
    const response = await fetch(url, {
      method: 'POST', signal: cancel?.signal, redirect: 'error',
      headers: { 'content-type': 'application/json', ...(key && { authorization: 'Bearer ' + key }) },
      body: JSON.stringify({
        model, temperature: prompt.temperature, max_tokens: prompt.maxTokens,
        messages: [{ role: 'system', content: prompt.system + '\nJSON schema:\n' + prompt.schema }, { role: 'user', content: prompt.user }],
      }),
    })
    if (!response.ok) return { failure: 'HTTP ' + response.status, provider: 'chat', model }
    const reply = await response.json() as {
      model?: string; choices?: { message?: { content?: string; refusal?: string } }[]
      usage?: { prompt_tokens: number; completion_tokens: number; prompt_tokens_details?: { cached_tokens?: number } }
    }
    const message = reply.choices?.[0]?.message, counts = reply.usage
    return {
      provider: 'chat', model: reply.model ?? model,
      ...(message?.refusal || typeof message?.content !== 'string' ? { failure: 'No assistant text' } : { text: message.content }),
      usage: counts && { inputTokens: counts.prompt_tokens, outputTokens: counts.completion_tokens, cacheReadTokens: counts.prompt_tokens_details?.cached_tokens ?? 0 },
    }
  }
}

if (import.meta.main) {
  const adapter = process.argv[2]
  const ask: DreamAsk = adapter ? (await import(pathToFileURL(resolve(adapter)).href)).ask : chat()
  if (typeof ask !== 'function') throw new Error('The adapter must export ask.')
  const results = [await night(ask, false, false), await night(ask, true, true)]
  if (process.env.NIGHT_MATRIX === '1') results.push(await night(ask, true, false), await night(ask, false, true))
  console.log(JSON.stringify({ lines, results }, null, 2))
  if (results.some(r => r.attempts.some(a => a.status === 'failed'))) process.exitCode = 1
}
