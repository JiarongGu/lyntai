import { propagateStop } from './models.ts'
import { onlyKnown, requireCount } from './options.ts'
import type { Cancel, Log } from './models.ts'

const contextLimit = /context[\s_-]?(?:window|length)|max(?:imum)?\s+context|context_length_exceeded|prompt\s+is\s+too\s+long|input\s+is\s+too\s+long|too\s+many\s+(?:input\s+)?tokens|exceeds\s+the\s+.{0,20}token|physical\s+batch\s+size/i
const authentication = /(?:invalid|incorrect|missing|expired)\s+(?:api[\s_-]?key|token|credential)|api[\s_-]?key\s+(?:not\s+)?(?:valid|found|provided)|authentication\s+(?:failed|error|required)|401\s+unauthorized|(?:api[\s_-]?key|token|credential|access|auth\w*)[\s\S]{0,40}unauthorized|unauthorized[\s\S]{0,40}(?:api[\s_-]?key|token|credential|access|client)|(?:http|status(?:\s+code)?|error|code)\s*[:=]?\s*40[13]\b|refresh\s+token\s+(?:has\s+expired|was\s+(?:already\s+used|revoked))|access\s+token\s+could\s+not\s+be\s+refreshed/i

const rateLimit = /can['’]t\s+use\s+your\s+claude\s+subscription|rate[\s_-]?limit|too\s+many\s+requests|quota\s+exceeded|resource[\s_-]?exhausted|out\s+of\s+credits|usage\s+limit|spend\s+cap|hit\s+your\s+(?:[\w'’]+\s+){0,2}(?:limit|budget)|(?:http|status(?:\s+code)?|error|code)\s*[:=]?\s*429\b/i
const verdicts = ['Failed', 'Timeout', 'RateLimited', 'AuthFailed', 'ContextWindowExceeded', 'NotConfigured', 'Refused', 'Unsupported'] as const
export type ProviderVerdict = typeof verdicts[number]

/** Providers may throw an error with an explicit verdict. Otherwise classify the status and cause chain. */
export function verdictOf(error: unknown): ProviderVerdict {
  const seen = new Set<unknown>()
  while (error && !seen.has(error)) {
    seen.add(error)
    if (typeof error === 'object') {
      if ('verdict' in error && verdicts.includes(error.verdict as ProviderVerdict)) return error.verdict as ProviderVerdict
      if ('status' in error) {
        if (error.status === 429) return 'RateLimited'
        if (error.status === 401 || error.status === 403) return 'AuthFailed'
      }
    }
    // A proxy error mentioning a content policy is not a provider refusal.
    const text = error instanceof Error ? error.message : String(error)
    if (rateLimit.test(text)) return 'RateLimited'
    if (contextLimit.test(text)) return 'ContextWindowExceeded'
    if (authentication.test(text)) return 'AuthFailed'
    error = error instanceof Error ? error.cause : undefined
  }
  return 'Failed'
}

/** An unclassified exception from a text client may be a broken callback. Only known transient failures are quiet. */
export function askFailureLevel(error: unknown): 'info' | 'warning' {
  const verdict = verdictOf(error)
  if (verdict === 'Timeout' || verdict === 'RateLimited') return 'info'
  if (verdict !== 'Failed') return 'warning'
  if (error && typeof error === 'object' && 'verdict' in error && error.verdict === 'Failed') return 'info'
  if (error instanceof Error && (error.name === 'TimeoutError' || /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|connection (?:reset|refused)|timed out)\b/i.test(error.message))) return 'info'
  return 'warning'
}

export interface RoutingOptions {
  /** Consecutive failures before a provider rests. Defaults to 3. */
  threshold?: number
  /** Milliseconds to skip a failed provider. Defaults to 30 seconds. Zero disables cooldown. */
  cooldown?: number
}

/** Share failure counts across reads and writes using the same provider collection. */
const history = new WeakMap<object, Map<object, { failures: number; until: number }>>()

export function routeOver<T extends object>(owner: object, options: RoutingOptions = {}) {
  onlyKnown('routing', options, ['threshold', 'cooldown'] satisfies (keyof RoutingOptions)[])
  const { threshold = 3, cooldown = 30_000 } = options
  requireCount(threshold, 1, 'routing', 'threshold', 'count consecutive failures')
  requireCount(cooldown, 0, 'routing', 'cooldown', 'cooldown is in milliseconds')
  if (!history.has(owner)) history.set(owner, new Map())
  const states = history.get(owner)!
  return async function route<R>(providers: readonly T[], call: (provider: T) => Promise<R>, name: (provider: T) => string, cancel: Cancel | undefined, log?: Log): Promise<R> {
    let last: unknown, unconfigured: unknown, benched = 0
    for (const provider of providers) {
      cancel?.signal?.throwIfAborted()
      const state = states.get(provider) ?? { failures: 0, until: 0 }
      if (providers.length > 1 && cooldown > 0 && state.until > Date.now()) { benched++; continue }
      try {
        const result = await call(provider)
        cancel?.signal?.throwIfAborted()
        states.delete(provider)
        return result
      } catch (error) {
        propagateStop(error, cancel)
        const verdict = verdictOf(error)
        if (verdict === 'Refused' || verdict === 'Unsupported') throw error
        if (verdict === 'NotConfigured') unconfigured = error
        else {
          last = error
          if (verdict !== 'ContextWindowExceeded') {
            if (++state.failures >= threshold || verdict === 'AuthFailed' || verdict === 'RateLimited') {
              state.until = Date.now() + cooldown
              state.failures = threshold - 1
            }
            states.set(provider, state)
          }
        }
        if (providers.length > 1) log?.({ level: 'warning', message: `router: ${name(provider)} threw; classifying and advancing`, error })
      }
    }
    throw last ?? unconfigured ?? new Error(benched ? `every capable backend is on dead-host cooldown (${benched} benched)` : 'no registered backend serves this call')
  }
}
