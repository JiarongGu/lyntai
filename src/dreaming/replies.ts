// Asking the model, and reading what it says. A reply that can't be used is noted of the call and stops nothing.

import type { Cancel } from '../core/models.ts'
import { flag, listOf, objectOf, orNull, parsed, text, whole, type Parsed } from './json.ts'
import type { DreamAsk, DreamCall, PlanOptions } from './records.ts'
import type { Asked } from './words.ts'

/** Who proposes, and who checks and reviews. */
export interface Model {
  ask?: DreamAsk
  client?: string
}

export const citation = objectOf<{ source: number; quote: string | null }>({ source: whole, quote: text })
export const candidate = objectOf<{ kind: string | null; text: string | null; reason: string | null; evidence: (ReturnType<typeof citation> | null)[] | null; revises: number | null; promote: boolean; use: string | null }>({
  kind: text, text, reason: text, evidence: orNull(listOf(orNull(citation))), revises: orNull(whole), promote: flag, use: text,
})
export type Candidate = ReturnType<typeof candidate>
export const verdict = objectOf<{ id: number; support: (number[] | null)[] | null; contradicts: boolean | null; kept: number[] | null; wrongSpeaker: boolean; misattributed: boolean }>({
  id: whole, support: orNull(listOf(orNull(listOf(whole)))), contradicts: orNull(flag), kept: orNull(listOf(whole)), wrongSpeaker: flag, misattributed: flag,
})
export type Verdict = ReturnType<typeof verdict>
export const review = objectOf<{ target: number; source: number; outcome: string | null }>({ target: whole, source: whole, outcome: text })

/** The list named `field` in the reply, unread, or an empty one if there is none. */
export async function asked(model: Model, isChecking: boolean, { instructions, schema }: Asked, field: string, data: string, { maxTokens }: Pick<PlanOptions, 'maxTokens'>, cancel?: Cancel): Promise<{ call: DreamCall; rows: Parsed[] }> {
  const { ask, client = 'ask' } = model
  let attempt: Pick<DreamCall, 'provider' | 'model' | 'usage'> = {}
  const said = (status: DreamCall['status'], rows: Parsed[] = [], issue?: string) => ({ call: { client, ...attempt, status, ...(issue !== undefined && { issue }), rejected: 0, checking: isChecking }, rows })
  let reply: string
  try {
    if (!ask) return said('failed', [], 'Unknown dream client.')
    const answer = await ask({ consumer: 'memory', system: instructions, user: data, schema, maxTokens, temperature: 0 }, cancel)
    cancel?.signal?.throwIfAborted()
    if (typeof answer === 'string') reply = answer
    else {
      const { provider, model, usage, failure, text } = answer
      attempt = { provider, model, usage }
      if (failure !== undefined) return said('failed', [], failure)
      reply = text ?? ''
    }
  } catch (error) {
    cancel?.signal?.throwIfAborted()
    const name = error !== null && typeof error === 'object' && 'name' in error ? error.name : undefined
    return said('failed', [], typeof name === 'string' && name ? name : 'Error')
  }
  try {
    const answer = parsed(reply), [first, ...more] = answer !== null && typeof answer === 'object' && 'members' in answer ? answer.members : []
    return first && more.length === 0 && first[0] === field && Array.isArray(first[1]) ? said('readable', first[1], attempt.provider ? undefined : 'No provider attempt observed (possibly cached).') : said('invalid-response', [], `Expected a ${field} array.`)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return said('invalid-response', [], error.name)
  }
}
