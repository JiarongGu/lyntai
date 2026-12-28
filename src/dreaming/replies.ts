// Asking the model, and reading what it says. A reply that can't be used is noted of the call and stops nothing.

import type { Cancel } from '../core/models.ts'
import { flag, listOf, objectOf, orNull, parsed, text, whole, type Parsed } from './json.ts'
import type { DreamAsk, DreamCall, DreamJobs, PlanOptions } from './records.ts'
import type { Asked } from './words.ts'

/** Who is asked. */
export interface Model {
  ask?: DreamAsk
  client?: string
}
/** Who shortens, who proposes, who checks and who reviews. */
export type Models = Readonly<Record<keyof DreamJobs, Model>>

export const citation = objectOf<{ source: number; quote: string | null }>({ source: whole, quote: text })
export const candidate = objectOf<{ kind: string | null; text: string | null; reason: string | null; evidence: (ReturnType<typeof citation> | null)[] | null; revises: number | null; promote: boolean; use: string | null }>({
  kind: text, text, reason: text, evidence: orNull(listOf(orNull(citation))), revises: orNull(whole), promote: flag, use: text,
})
export type Candidate = ReturnType<typeof candidate>
export const verdict = objectOf<{ id: number; support: (number[] | null)[] | null; contradicts: boolean | null; kept: number[] | null; wrongSpeaker: boolean; misattributed: boolean }>({
  id: whole, support: orNull(listOf(orNull(listOf(whole)))), contradicts: orNull(flag), kept: orNull(listOf(whole)), wrongSpeaker: flag, misattributed: flag,
})
export type Verdict = ReturnType<typeof verdict>
export const shortened = objectOf<{ id: number; passages: (string | null)[] }>({ id: whole, passages: listOf(text) })
export const review = objectOf<{ target: number; source: number; outcome: string | null }>({ target: whole, source: whole, outcome: text })

/** Charge both attempts. Only describe errors we recognized, never interpolate a reply into instructions. */
export async function asked(model: Model, words: Asked, field: 'lines' | 'changes' | 'checks' | 'reviews', data: string, options: PlanOptions, calls: DreamCall[], cancel?: Cancel, problem?: (rows: Parsed[]) => string | undefined) {
  let prompt = words
  for (let attempt = 0; ; attempt++) {
    cancel?.signal?.throwIfAborted()
    const { call, rows, hint } = await once(model, field === 'checks' || field === 'reviews', prompt, field, data, options, cancel)
    const index = calls.push(call) - 1
    if (!options.retryInvalid || call.status === 'failed') return { call, rows, index }
    const issue = call.status === 'invalid-response' ? call.issue : problem?.(rows)
    if (!issue) return { call, rows, index }
    call.status = 'invalid-response'
    call.issue = issue
    const correction = hint ?? issue
    prompt = { ...words, instructions: words.instructions + `\nThe previous response was invalid. ${correction} Return only the corrected JSON object with a "${field}" array, without a code fence.` }
    if (attempt || calls.length >= options.maxCalls || options.room.sizeOf(data) > options.room.beside(prompt) + 2) return { call, rows, index }
  }
}

async function once(model: Model, isChecking: boolean, { instructions, schema }: Asked, field: string, data: string, { maxTokens }: Pick<PlanOptions, 'maxTokens'>, cancel?: Cancel): Promise<{ call: DreamCall; rows: Parsed[]; hint?: string }> {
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
    const position = /at position (\d+)/.exec(error.message)?.[1]
    const hint = error.message.startsWith('JSON is nested') ? 'JSON nesting exceeds 64 levels.'
      : `Invalid JSON${position ? ' at position ' + position : ''}. Check quotes, commas and closing brackets.`
    return { ...said('invalid-response', [], error.name), hint }
  }
}
