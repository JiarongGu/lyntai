// Facts that change over time, some learned late and some disputed by another source, and how an application can tell from the
// metadata of its entries which one held when. The memory itself keeps the metadata as it is and gives it no meaning.

import type { MemoryWrite } from '../../src/core/records.ts'
import type { GraphNode } from '../../src/core/store.ts'
import { seededRandom } from './random.ts'

export interface Claim {
  /** What it is about, such as `slot:3`. */
  slot: string
  content: string
  validFrom: Date
  /** Later than `validFrom` for one that was learned late. */
  recordedAt: Date
  source: string
}

export interface ClaimCorpus {
  /** In no order. */
  claims: readonly Claim[]
  slots: readonly string[]
  disputed: ReadonlySet<string>
}

const day = 86_400_000
export const epoch = new Date(Date.UTC(2026, 0, 1))
export const monthsLater = (months: number, days = 0): Date => new Date(Date.UTC(2026, months, 1 + days))

export function generateClaims(seed: number): ClaimCorpus {
  const random = seededRandom(seed), claims: Claim[] = [], disputed = new Set<string>(), slots = Array.from({ length: 8 }, (_, i) => `slot:${i}`)
  const add = (slot: string, content: string, validFrom: Date, daysLate: number, source: string): void => void claims.push({ slot, content, validFrom, recordedAt: new Date(validFrom.getTime() + daysLate * day), source })
  for (const [i, slot] of slots.entries()) {
    const versions = 1 + random.below(4)
    for (let v = 0; v < versions; v++) add(slot, `${slot} version ${v} says value-${seed}-${i}-${v}`, monthsLater(v * 3), random.below(3) === 0 ? random.between(1, 400) : 0, 'primary')
    if (random.below(4) !== 0) continue
    add(slot, `${slot} rival says other-${seed}-${i}`, monthsLater((versions - 1) * 3), random.below(30), 'rival')
    disputed.add(slot)
  }
  for (let i = claims.length - 1; i > 0; i--) {
    const j = random.below(i + 1), one = claims[i]!
    claims[i] = claims[j]!
    claims[j] = one
  }
  return { claims, slots, disputed }
}

export const writeOf = ({ slot, content, validFrom, recordedAt, source }: Claim): MemoryWrite =>
  ({ taskKey: 't', scope: 's', content, metadata: { slot, validFrom: validFrom.toISOString(), recordedAt: recordedAt.toISOString(), source } })

/** What a perfect memory would say held at that time. More than one if sources dispute it. */
export function expectedAt({ claims }: ClaimCorpus, slot: string, at: Date): string[] {
  const begun = claims.filter((claim) => claim.slot === slot && claim.validFrom <= at), latest = Math.max(...begun.map(({ validFrom }) => validFrom.getTime()))
  return begun.filter(({ validFrom }) => validFrom.getTime() === latest).map(({ content }) => content).sort()
}

export interface ResolvedClaim extends Claim {
  state: 'active' | 'superseded' | 'pending' | 'disputed'
}

/** Every claim on a slot among these entries, oldest first, and where each stood at that time. The next one that begins later ends it. */
export function resolveClaims(nodes: readonly GraphNode[], slot: string, at: Date): ResolvedClaim[] {
  const claims = nodes.filter(({ metadata }) => metadata?.slot === slot && metadata.validFrom !== undefined)
    .map(({ id, content, createdAt, metadata: { validFrom, recordedAt, source } = {} }) => ({ id, slot, content, validFrom: new Date(validFrom!), recordedAt: recordedAt === undefined ? createdAt : new Date(recordedAt), source: source ?? '' }))
    .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime() || a.id - b.id)
  return claims.map(({ id: _, ...claim }) => {
    const from = claim.validFrom.getTime(), next = claims.find(({ validFrom }) => validFrom.getTime() > from)
    const isDisputed = claims.some((other) => other.validFrom.getTime() === from && other.source !== claim.source)
    return { ...claim, state: claim.validFrom > at ? 'pending' : next && next.validFrom <= at ? 'superseded' : isDisputed ? 'disputed' : 'active' }
  })
}

export const currentOf = (claims: readonly ResolvedClaim[]): ResolvedClaim[] => claims.filter(({ state }) => state === 'active' || state === 'disputed')
