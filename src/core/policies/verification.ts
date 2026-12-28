// Whether what was found answers the query. A judge that fails has no opinion, which is not the same as nothing being relevant:
// the one leaves the order alone, the other says that the recall found nothing.

import { isStopped, warn } from '../models.ts'
import type { Ask, Log, Score } from '../models.ts'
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
  ask: Ask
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
  onlyKnown('askVerification', options, ['ask', 'contentChars', 'log'] satisfies (keyof AskVerificationOptions)[])
  const { ask, contentChars = 0, log = warn } = options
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
      const reply = await ask({ system, user: `Question:\n${query}\n\nNotes:\n${candidates.map((candidate, i) => `${i + 1}. ${note(candidate)}`).join('\n')}` }, cancel)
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
  /** A reranker, such as a cross-encoder. */
  score: Score
  /** How many of the best to endorse. Set it to the limit you recall with: more than a page takes the place of the ranking instead of refining it. 0 or less turns the judge off. Defaults to 20. */
  endorseCount?: number
  /** Defaults to a process warning. */
  log?: Log
}

/** Endorse the candidates that a scoring model puts first. */
export function scoringVerification(options: ScoringVerificationOptions): Verify {
  onlyKnown('scoringVerification', options, ['score', 'endorseCount', 'log'] satisfies (keyof ScoringVerificationOptions)[])
  const { score, endorseCount = 20, log = warn } = options, endorses = endorseCount > 0
  if (!endorses) log({ level: 'warning', message: `endorseCount is ${endorseCount}, so scoring verification endorses nothing and reports no opinion on every recall` })
  return async ({ query, candidates }, cancel) => {
    if (candidates.length === 0 || !endorses || isBlank(query)) return noOpinion
    const texts = candidates.map(({ content, headline }) => content ?? headline)
    let scores: number[]
    try {
      cancel?.signal?.throwIfAborted()
      scores = Array.from(await score(query, texts, cancel))
    } catch (error) {
      if (isStopped(cancel)) throw error
      log({ level: 'warning', message: 'scoring verification failed; reporting no opinion', error })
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
