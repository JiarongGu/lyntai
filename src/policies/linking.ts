// Automatic linking policies own distinct tie kinds. Explicit links are handled separately.

import type { MemoryEntry, MemoryTie } from '../types.ts'

export interface Linking {
  /** Tie kinds owned by this policy. Other policies and explicit links must use different names. */
  kinds: string[]
  /** Wait for model results before linking to receive vector neighbors and subjects. Defaults to false. */
  waits?: boolean
  links(written: Written, read: LinkingReader): NewLink[]
}

export interface Written {
  entry: MemoryEntry
  /** Nearest entries in the same scope, sorted by cosine similarity. */
  nearest: { id: number; score: number }[]
  subjects: string[]
}

export interface NewLink {
  to: number
  /** Tie kind from this entry to the target. Omit for a reverse-only tie. */
  kind?: string
  /** Reverse tie kind. Omit for a forward-only tie. */
  back?: string
  weight?: number
  /** Let this connection slow fading. Defaults to true for new ties. */
  connects?: boolean
}

/** Synchronous lookups available to an automatic linking policy. */
export interface LinkingReader {
  /** Find the previous entry in this scope or with this metadata value. */
  before(by: { scope: string } | { key: string; value: string }): number | undefined
  /** Find recent entries about a subject in this scope. */
  about(subject: string, limit: number): number[]
  /** Read an entry from this task by ID. */
  entry(id: number): MemoryEntry | undefined
  /** Read inbound and outbound ties. */
  ties(ids: number[], kinds?: string[]): MemoryTie[]
  /** Find the nearest vectors in the entry's scope. Empty if it lacks a vector. */
  near(id: number, limit: number): { id: number; score: number }[]
}

/** Control whether ties help retain the connected entries. */
export interface Connecting { connects?: boolean }

/** The order of writing says nothing of what two entries have in common, so it does not keep them remembered, and only `wander` follows it. */
export const orderKinds = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread']

/** Connect consecutive writes in a scope. Defaults to `connects: false`. */
export const bySequence = ({ connects = false }: Connecting = {}): Linking => ({
  kinds: ['precedes', 'follows'],
  links({ entry }, read) {
    const to = read.before({ scope: entry.scope })
    return to === undefined ? [] : [{ to, kind: 'follows', back: 'precedes', connects }]
  },
})

/** Connect consecutive writes with the same metadata value across scopes. Defaults to `connects: false`. */
export const byThread = (key: string, { connects = false }: Connecting = {}): Linking => ({
  kinds: ['precedes-in-thread', 'follows-in-thread'],
  links({ entry }, read) {
    const value = entry.metadata?.[key], to = value === undefined ? undefined : read.before({ key, value })
    return to === undefined ? [] : [{ to, kind: 'follows-in-thread', back: 'precedes-in-thread', connects }]
  },
})

/** Connect similar vectors. Defaults to `least: 0.6`, `most: 5` and `connects: true`. */
export const bySimilarity = ({ least = 0.6, most = 5, connects = true }: Connecting & { least?: number; most?: number } = {}): Linking => ({
  kinds: ['resembles'],
  waits: true,
  links: ({ nearest }) => nearest.filter((n) => n.score >= least).slice(0, most).map(({ id }) => ({ to: id, kind: 'resembles', back: 'resembles', connects })),
})

/** Connect recent entries sharing a subject. Defaults to 3 per subject and `connects: true`. */
export const bySubject = ({ most = 3, connects = true }: Connecting & { most?: number } = {}): Linking => ({
  kinds: ['shares-subject'],
  waits: true,
  links: ({ subjects }, read) => [...new Set(subjects.flatMap((subject) => read.about(subject, most)))].map((to) => ({ to, kind: 'shares-subject', back: 'shares-subject', connects })),
})

/** Link by sequence, similarity and subject. Include thread links when a metadata key is supplied. */
export const usualLinking = (threadKey?: string): Linking[] => [bySequence(), ...(threadKey === undefined ? [] : [byThread(threadKey)]), bySimilarity(), bySubject()]
