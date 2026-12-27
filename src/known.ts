// Reject option and field names that a call doesn't know. TypeScript misses such a name inside a spread, for example `...(isOpen && { followUp: true })`, and plain JavaScript never reports it.
// Ignoring it would silently drop what the caller asked for. Each list is checked against its type, so the two can't drift apart.

import type { Ending, MemoryOptions } from './memory.ts'
import type { Learning } from './policies/lenses.ts'
import type { Amendment, AroundOptions, DueQuery, EntriesQuery, ExpandOptions, MemoryLink, MemoryQuery, MemoryWrite, WalkOptions } from './types.ts'

/** Every key of a type. A missing or extra key is a type error. */
export type Names<T> = Record<keyof Required<T>, true>

const link: Names<Omit<MemoryLink, 'to'>> = { kind: true, symmetric: true, derived: true, note: true }
const amendment: Names<Amendment> = { taskKey: true, by: true, at: true, source: true, story: true, note: true, foundBy: true, headline: true, grade: true, metadata: true }

/** Accepted names by call. */
export const names = {
  options: {
    engine: true, embedder: true, annotate: true, threadKey: true, apart: true, channels: true, ranking: true, rankings: true, traversal: true, linking: true, aging: true, forgetting: true, salience: true, reserve: true, learning: true, lenses: true, verify: true, sizes: true,
    onUsed: true, onModelError: true, now: true,
  } satisfies Names<MemoryOptions>,
  learning: { recall: true, expand: true, most: true, together: true, weight: true, walked: true } satisfies Names<Learning>,
  write: {
    ...amendment, scope: true, content: true, occurrence: true, kind: true, from: true, derived: true, recheck: true, internal: true, ifNew: true, validFrom: true, validTo: true, supersedes: true, reason: true, links: true,
  } satisfies Names<MemoryWrite>,
  ifNew: { grade: true, metadata: true, headline: true, note: true, recheck: true } satisfies Names<NonNullable<MemoryWrite['ifNew']>>,
  amendment,
  link: { ...link, weight: true },
  linkOfWrite: { ...link, to: true } satisfies Names<MemoryLink>,
  ending: { taskKey: true, reason: true, at: true, by: true } satisfies Names<Ending>,
  query: {
    taskKey: true, scope: true, query: true, kind: true, where: true, limit: true, detail: true, passageLength: true, charBudget: true, validity: true, lens: true, channels: true, ranking: true, derived: true, explain: true,
  } satisfies Names<MemoryQuery>,
  walk: { seedsPerStep: true, hops: true, maxItems: true, choose: true } satisfies Names<WalkOptions>,
  expand: { hops: true, detail: true, charBudget: true, validity: true, where: true, lens: true, kinds: true, taskKey: true, chosen: true, via: true } satisfies Names<ExpandOptions>,
  entries: { taskKey: true, ids: true, scope: true, content: true, kind: true, occurrence: true, story: true, source: true, metadata: true, where: true, validity: true } satisfies Names<EntriesQuery>,
  around: { before: true, after: true, where: true, taskKey: true } satisfies Names<AroundOptions>,
  due: { taskKey: true, scope: true, since: true, where: true, limit: true } satisfies Names<DueQuery>,
  unlink: { kind: true, symmetric: true },
  confirm: { taskKey: true, at: true },
  reopen: { taskKey: true },
  relink: { scope: true, kinds: true },
  prune: { scope: true, below: true, before: true },
}

/** Names from version 0.1 and what replaces them, for the error message. */
const replaced = new Map([
  ['openMemory: beside', 'Use `apart: { feeling: true }` to keep a kind out of searches, and `feelings` or a recall with `kind` to read it'],
  ['openMemory: fades', 'Use `forgetting: paced(powerLaw(), rate)`'],
  ['openMemory: weight', 'Use a ranking function'],
  ['openMemory: ask', 'Use `annotate: subjectsBy(ask)`, and pass `ask` to `dreaming`'],
  ['openMemory: scrubOnClose', 'Call `scrub()` before `close()`'],
  ['remember: followUp', 'Use `openMatters(memory).open(write, { from })` from lyntai/matters'],
  ['dreaming: originals', 'Dreams always keep the originals unless `fold` is set'],
])

/** Throw a `TypeError` for the first name that isn't known. Names whose value is `undefined` are allowed. */
export function onlyKnown(call: string, given: object | undefined, known: object): void {
  for (const [name, value] of Object.entries(given ?? {})) {
    if (value === undefined || Object.hasOwn(known, name)) continue
    const instead = replaced.get(`${call}: ${name}`)
    throw new TypeError(`${call}: unknown name '${name}'. ${instead ? `Version 0.1 had it. ${instead}. See docs/migration.md.` : `Known names: ${Object.keys(known).join(', ')}.`}`)
  }
}
