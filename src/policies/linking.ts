// Which ties a write makes by itself. Each policy looks at one thing two entries may have in common, has kinds of tie of its own, and can be left out or
// replaced without a word about the others. What a writer states in `links` is no matter of theirs.

import type { MemoryEntry, MemoryTie } from '../types.ts'

export interface Linking {
  /** The kinds of tie it writes. No other policy may have them, and no application states one. */
  kinds: string[]
  /** Whether it waits for the models: only then is it told what is near in meaning, and what the entry is about. Else it is part of the write. */
  waits?: boolean
  links(written: Written, read: LinkingReader): NewLink[]
}

export interface Written {
  entry: MemoryEntry
  /** The nearest others in meaning, the nearest first, each with its cosine. */
  nearest: { id: number; score: number }[]
  subjects: string[]
}

export interface NewLink {
  to: number
  /** The kind of the tie from the new entry to that one. None is made when left out, and then the way leads from that one here alone. */
  kind?: string
  /** The kind of the tie back. None is made when left out. */
  back?: string
  weight?: number
  /** Whether it helps to keep the two remembered. True when left out. */
  connects?: boolean
}

/** What a policy may read, all of it in the task of the entry that was written. */
export interface LinkingReader {
  /** The entry written before this one, in its scope, or with the same value under a key of the metadata. */
  before(by: { scope: string } | { key: string; value: string }): number | undefined
  /** The others about a subject in its scope, the newest first. */
  about(subject: string, limit: number): number[]
  /** All that is known of another entry. */
  entry(id: number): MemoryEntry | undefined
  /** The ties these have, to and from. */
  ties(ids: number[], kinds?: string[]): MemoryTie[]
  /** What is nearest in meaning to another entry, in the scope of that, the nearest first. Nothing where it has no vector. */
  near(id: number, limit: number): { id: number; score: number }[]
}

/** Whether these ties help to keep what they tie remembered: what is well connected fades more slowly. */
export interface Connecting { connects?: boolean }

/** The order of writing says nothing of what two entries have in common, so it does not keep them remembered, and only `wander` follows it. */
export const orderKinds = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread']

/** Ties each entry to the one written before it in its scope. */
export const bySequence = ({ connects = false }: Connecting = {}): Linking => ({
  kinds: ['precedes', 'follows'],
  links({ entry }, read) {
    const to = read.before({ scope: entry.scope })
    return to === undefined ? [] : [{ to, kind: 'follows', back: 'precedes', connects }]
  },
})

/** Ties each entry to the one before it in its conversation, which a key of the metadata names, in whatever scope that is. */
export const byThread = (key: string, { connects = false }: Connecting = {}): Linking => ({
  kinds: ['precedes-in-thread', 'follows-in-thread'],
  links({ entry }, read) {
    const value = entry.metadata?.[key], to = value === undefined ? undefined : read.before({ key, value })
    return to === undefined ? [] : [{ to, kind: 'follows-in-thread', back: 'precedes-in-thread', connects }]
  },
})

/** Ties an entry to those it resembles, as near to it as `least` at least. */
export const bySimilarity = ({ least = 0.6, most = 5, connects = true }: Connecting & { least?: number; most?: number } = {}): Linking => ({
  kinds: ['resembles'],
  waits: true,
  links: ({ nearest }) => nearest.filter((n) => n.score >= least).slice(0, most).map(({ id }) => ({ to: id, kind: 'resembles', back: 'resembles', connects })),
})

/** Ties an entry to the latest that are about the same. */
export const bySubject = ({ most = 3, connects = true }: Connecting & { most?: number } = {}): Linking => ({
  kinds: ['shares-subject'],
  waits: true,
  links: ({ subjects }, read) => [...new Set(subjects.flatMap((subject) => read.about(subject, most)))].map((to) => ({ to, kind: 'shares-subject', back: 'shares-subject', connects })),
})

/** What a memory ties by when it is told nothing else. */
export const usualLinking = (threadKey?: string): Linking[] => [bySequence(), ...(threadKey === undefined ? [] : [byThread(threadKey)]), bySimilarity(), bySubject()]
