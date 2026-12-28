// Which texts of a scope a word store keeps. Every store asks here, so that all of them keep the same.

import { ArgumentError } from './errors.ts'
import { onlyKnown, ranges, requireNumber } from './options.ts'
import type { Awaitable, Cancel } from './models.ts'
import type { Eviction } from './stores.ts'

/** An `Eviction` with its defaults filled in. A bound that isn't there is `Infinity`. */
export interface EvictionRules {
  maxEntriesPerScope: number
  maxCharsPerScope: number
  mode: 'oldest' | 'least-used'
  defaultTtl?: number
  /** Whether a write can push others out. If not, texts only expire. */
  hasSizeBound: boolean
  /** Whether a recall with a query has to note when it read a text. A recall of everything never counts as use. */
  tracksAccess: boolean
}

/** What eviction goes by. `length` is in code points, as SQL counts them. */
export interface EvictionRow {
  id: number
  createdAt: Date
  lastAccessedAt: Date
  expiresAt?: Date
  length: number
}

const why = 'it would decide by chance what a scope keeps; Infinity, 0 or less is no bound'
/** 0 or less is no bound. */
const boundOf = (value: number, name: string): number => (value === Infinity || requireNumber(value, ranges.finite, 'eviction', name, why) <= 0 ? Infinity : value)

/** Fill in the defaults: the 500 newest texts of a scope, with no end of their own. */
export function evictionOf(policy: Eviction = {}): EvictionRules {
  onlyKnown('eviction', policy, ['maxEntriesPerScope', 'mode', 'defaultTtl', 'maxCharsPerScope'])
  const { mode = 'oldest', defaultTtl } = policy
  if (mode !== 'oldest' && mode !== 'least-used') throw new ArgumentError(`eviction.mode is 'oldest' or 'least-used' (got ${String(mode)})`)
  const maxEntriesPerScope = boundOf(policy.maxEntriesPerScope ?? 500, 'maxEntriesPerScope')
  const maxCharsPerScope = boundOf(policy.maxCharsPerScope ?? Infinity, 'maxCharsPerScope')
  return { maxEntriesPerScope, maxCharsPerScope, mode, ...(defaultTtl !== undefined && { defaultTtl }), hasSizeBound: maxEntriesPerScope < Infinity || maxCharsPerScope < Infinity, tracksAccess: mode === 'least-used' }
}

/**
 * IDs to keep of one scope. Texts that haven't expired come first, then the newest or latest read, then the bounds cut. One text is
 * kept in any case. `writtenId` is the text a write just stored, which never goes, not even if the clock ran backwards.
 */
export function survivors({ maxEntriesPerScope, maxCharsPerScope, mode, hasSizeBound }: EvictionRules, rows: readonly EvictionRow[], now: Date, writtenId?: number): Set<number> {
  if (!hasSizeBound) return new Set(rows.map((row) => row.id))
  const isLive = ({ expiresAt }: EvictionRow): boolean => !expiresAt || expiresAt > now
  const used = (row: EvictionRow): number => (mode === 'least-used' ? row.lastAccessedAt : row.createdAt).getTime()
  const kept = rows.toSorted((a, b) => Number(b.id === writtenId) - Number(a.id === writtenId) || Number(isLive(b)) - Number(isLive(a)) || used(b) - used(a) || b.id - a.id).slice(0, maxEntriesPerScope)
  let chars = 0
  const cut = kept.findIndex((row, i) => (chars += row.length) > maxCharsPerScope && i > 0)
  return new Set((cut < 0 ? kept : kept.slice(0, cut)).map((row) => row.id))
}

/** IDs that have to go. */
export function evicted(rules: EvictionRules, rows: readonly EvictionRow[], now: Date, writtenId?: number): number[] {
  const kept = survivors(rules, rows, now, writtenId)
  return rows.filter((row) => !kept.has(row.id)).map((row) => row.id)
}

/** Fetch one scope only when it has a size bound. Delete only if at least one row fell outside it. */
export async function applyEviction(
  rules: EvictionRules, now: Date,
  fetchScoped: (cancel?: Cancel) => Awaitable<readonly EvictionRow[]>,
  deleteByIds: (ids: number[], cancel?: Cancel) => Awaitable<void>,
  writtenId?: number, cancel?: Cancel,
): Promise<void> {
  if (!rules.hasSizeBound) return
  const ids = evicted(rules, await fetchScoped(cancel), now, writtenId)
  if (ids.length > 0) await deleteByIds(ids, cancel)
}
