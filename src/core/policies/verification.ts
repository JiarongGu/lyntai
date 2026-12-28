// Whether what was found answers the query. A judge that fails has no opinion, which is not the same as nothing being relevant:
// the one leaves the order alone, the other says that the recall found nothing.

import { ArgumentError } from '../errors.ts'
import { isStopped, memoryPrompt, warn } from '../models.ts'
import type { PolicyAsk, Log, Score } from '../models.ts'
import { onlyKnown, requireCount } from '../options.ts'
import { deriveHeadline } from '../text/headline.ts'
import { flatten } from '../text/line.ts'
import { isBlank } from '../text/search-terms.ts'
import { jsonIn } from './annotation.ts'
import { noOpinion } from './contracts.ts'
import type { Verification, VerificationCandidate, Verify } from './contracts.ts'
import { compare } from './ranking.ts'

export interface AskVerificationOptions {
  /** Runs on every recall, and the answer waits for it. A weak model that endorses much of what it is shown is worse than none: give it fewer candidates with the engine's `verificationDepth`. */
  ask: PolicyAsk
  /** Requested model. Defaults to the client's choice. */
  model?: string
  /** Characters of the content to show of each candidate. Use it where headlines are labels that don't say what the entry says. Defaults to 0, which shows the headline. */
  contentChars?: number
  /** Defaults to a process warning. */
  log?: Log
}

const system = `You decide which stored notes actually answer a question.

You are given a question and a numbered list of one-line notes. Reply with ONLY a JSON object:
{"relevant":[1,4,7]}

Rules:
- List the numbers of the notes that genuinely help answer the question, best first.
- Judge the NOTE against the QUESTION only. Do not use the order they are given in — that order is
  what you are correcting.
- Be selective. A note that merely shares words with the question, or is about the same general
  area without answering it, is NOT relevant.
- Return an empty list if none of them answer the question. That is a useful answer, not a failure.
- Never invent a number that is not in the list.
- The question and the notes may be in any language, and may be in different ones. Judge meaning,
  never spelling.`

// a number written as 1.0 or 1e0 is no number of the list
const whole = (_key: string, value: unknown, context?: { source?: string }): unknown => (typeof value === 'number' && /[.eE]/.test(context?.source ?? '') ? NaN : value)

/** Ask a model which candidates answer the query. */
export function askVerification(options: AskVerificationOptions): Verify {
  onlyKnown('askVerification', options, ['ask', 'model', 'contentChars', 'log'] satisfies (keyof AskVerificationOptions)[])
  const { ask, model, contentChars = 0, log = warn } = options
  requireCount(contentChars, 0, 'askVerification', 'contentChars', 'zero already shows the headline instead.')

  // always one line each, or a line within an entry could pass for a note of its own
  const note = ({ headline, content }: VerificationCandidate): string => (contentChars > 0 ? deriveHeadline(isBlank(content) ? headline : content!, contentChars) : flatten(headline))

  const read = (reply: string, candidates: readonly VerificationCandidate[]): Verification => {
    const answer = jsonIn(reply, whole)
    if (!answer) {
      log({ level: 'info', message: 'verification reply held no JSON object; leaving the ranking alone' })
      return noOpinion
    }
    if (!Array.isArray(answer.relevant)) return noOpinion
    const said: unknown[] = answer.relevant
    // a number that isn't in the list is dropped, and the rest of the answer still counts
    const numbers = new Set(said.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= candidates.length))
    return numbers.size === 0 && said.length > 0 ? noOpinion : { relevantIds: [...numbers].map((n) => candidates[n - 1]!.id), judged: true }
  }

  return async ({ query, candidates }, cancel) => {
    if (candidates.length === 0 || isBlank(query)) return noOpinion
    try {
      cancel?.signal?.throwIfAborted()
      const user = `Question:\n${query}\n\nNotes:\n${candidates.map((candidate, i) => `${i + 1}. ${note(candidate)}`).join('\n')}`
      const reply = await ask(memoryPrompt(system, user, model), cancel)
      if (typeof reply !== 'string') {
        const transient = ['Failed', 'Timeout', 'RateLimited'].includes(reply.failure)
        log({ level: transient ? 'info' : 'warning', message: `verification returned ${reply.failure}; leaving the ranking alone` })
        return noOpinion
      }
      if (!isBlank(reply)) return read(reply, candidates)
      log({ level: 'info', message: 'verification returned nothing; leaving the ranking alone' })
      return noOpinion
    } catch (error) {
      if (isStopped(cancel)) throw error
      log({ level: 'warning', message: 'verification failed; leaving the ranking alone', error })
      return noOpinion
    }
  }
}

export interface ScoringVerificationOptions {
  /** A reranker, or named rerankers to try in order. An empty list leaves the ranking unchanged. */
  score: Score | readonly { id: string; score: Score }[]
  /** Use only the named scorer. A blank or absent ID allows fallback in order. */
  providerId?: string
  /** How many of the best to endorse. Set it to the limit you recall with: more than a page takes the place of the ranking instead of refining it. 0 or less turns the judge off. Defaults to 20. */
  endorseCount?: number
  /** Defaults to a process warning. */
  log?: Log
}

function scorers({ score, providerId }: ScoringVerificationOptions): Score[] {
  if (typeof score === 'function') {
    if (providerId?.trim()) throw new ArgumentError('Selecting a providerId requires named scorers.')
    return [score]
  }
  if (!providerId?.trim()) return score.map(p => p.score).filter(s => typeof s === 'function')
  const chosen = score.find(p => p.id.toLowerCase() === providerId.toLowerCase())
  if (!chosen) throw new ArgumentError(`Unknown providerId '${providerId}'. Available scorers include ${score.map(p => p.id).join(', ') || '(none)'}.`)
  if (typeof chosen.score !== 'function') throw new ArgumentError(`Provider '${providerId}' cannot score candidates.`)
  return [chosen.score]
}

// The reference provider classifier recognises these context and credential errors in thrown requests.
const contextLimit = /context[\s_-]?(?:window|length)|max(?:imum)?\s+context|context_length_exceeded|prompt\s+is\s+too\s+long|input\s+is\s+too\s+long|too\s+many\s+(?:input\s+)?tokens|exceeds\s+the\s+.{0,20}token|physical\s+batch\s+size/i
const authentication = /(?:invalid|incorrect|missing|expired)\s+(?:api[\s_-]?key|token|credential)|api[\s_-]?key\s+(?:not\s+)?(?:valid|found|provided)|authentication\s+(?:failed|error|required)|401\s+unauthorized|(?:api[\s_-]?key|token|credential|access|auth\w*)[\s\S]{0,40}unauthorized|unauthorized[\s\S]{0,40}(?:api[\s_-]?key|token|credential|access|client)|(?:http|status(?:\s+code)?|error|code)\s*[:=]?\s*40[13]\b|refresh\s+token\s+(?:has\s+expired|was\s+(?:already\s+used|revoked))|access\s+token\s+could\s+not\s+be\s+refreshed/i

function repeatsOnRetry(error: unknown): boolean {
  if (error && typeof error === 'object' && 'status' in error) {
    if (error.status === 429) return false
    if (error.status === 401 || error.status === 403) return true
  }
  const seen = new Set<unknown>()
  while (error && !seen.has(error)) {
    seen.add(error)
    if (contextLimit.test(String(error)) || authentication.test(String(error))) return true
    error = error instanceof Error ? error.cause : undefined
  }
  return false
}

/** Endorse the candidates that a scoring model puts first. */
export function scoringVerification(options: ScoringVerificationOptions): Verify {
  onlyKnown('scoringVerification', options, ['score', 'providerId', 'endorseCount', 'log'] satisfies (keyof ScoringVerificationOptions)[])
  const { endorseCount = 20, log = warn } = options, endorses = endorseCount > 0, providers = scorers(options)
  if (!endorses) log({ level: 'warning', message: `endorseCount is ${endorseCount}, so scoring verification endorses nothing and reports no opinion on every recall` })
  return async ({ query, candidates }, cancel) => {
    if (candidates.length === 0 || !endorses || isBlank(query)) return noOpinion
    const texts = candidates.map(({ content, headline }) => content ?? headline)
    let scores: number[] | undefined, failure: unknown
    for (const score of providers) {
      cancel?.signal?.throwIfAborted()
      try {
        scores = Array.from(await score(query, texts, cancel))
        break
      } catch (error) {
        if (isStopped(cancel)) throw error
        failure = error
      }
    }
    if (!scores) {
      // Report a repeatable request error. A transient outage would otherwise warn on every recall.
      const repeats = repeatsOnRetry(failure)
      log({ level: repeats ? 'warning' : 'info', message: 'scoring verification failed; reporting no opinion', error: failure })
      return noOpinion
    }
    if (scores.length !== texts.length) {
      log({ level: 'info', message: `the scoring model returned ${scores.length} scores for ${texts.length} texts; reporting no opinion` })
      return noOpinion
    }
    const ranked = scores.map((value, i) => ({ id: candidates[i]!.id, value })).sort((a, b) => compare(b.value, a.value))
    return { relevantIds: ranked.slice(0, endorseCount).map(({ id }) => id), judged: true, scores: Object.fromEntries(ranked.map(({ id, value }) => [id, value])) }
  }
}
