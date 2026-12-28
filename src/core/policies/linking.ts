// What a new entry is linked to by itself.

import { ArgumentError } from '../errors.ts'
import { onlyKnown, ranges, requireCount, requireNumber } from '../options.ts'
import type { GraphNode } from '../store.ts'
import { isBlank } from '../text/search-terms.ts'
import { linkKinds } from './contracts.ts'
import type { Linking, NewLink } from './contracts.ts'
import { bounded } from './traversal.ts'

/** The number in the ID of a vector, or `undefined` for one that something else put there. */
export function numberIn(id: string): number | undefined {
  const number = /^[\t-\r ]*[+-]?\d+[\t-\r ]*$/.test(id) ? Number(id) : NaN
  return Number.isSafeInteger(number) ? number : undefined
}

export interface SimilarityLinkingOptions {
  /** Least cosine similarity. Above 1 links nothing. Defaults to 0.6, a starting point. */
  minSimilarity?: number
  /** Most links per write, nearest first. Unset by default, for no bound of its own. */
  maxLinks?: number
  /** Whether these links help keep their entries. Defaults to true. */
  connects?: boolean
}

/** Link the nearest entries in the same scope, both ways. Needs vectors. */
export function similarityLinking(options: SimilarityLinkingOptions = {}): Linking {
  onlyKnown('similarityLinking', options, ['minSimilarity', 'maxLinks', 'connects'] satisfies (keyof SimilarityLinkingOptions)[])
  const { minSimilarity = 0.6, maxLinks, connects = true } = options
  requireNumber(minSimilarity, ranges.finite, 'similarityLinking', 'minSimilarity', 'any other value would silently link nothing or everything.')
  if (maxLinks !== undefined) requireCount(maxLinks, 0, 'similarityLinking', 'maxLinks', 'leaving it out already means no bound.')
  return {
    kinds: [linkKinds.resembles],
    links({ nearest }) {
      const links: NewLink[] = []
      for (const { id, score } of nearest) {
        if (maxLinks !== undefined && links.length >= maxLinks) break
        const to = score < minSimilarity ? undefined : numberIn(id)
        if (to !== undefined) links.push({ to, kind: linkKinds.resembles, symmetric: true, connects })
      }
      return links
    },
  }
}

export interface SubjectLinkingOptions {
  /** Entries to link for each subject, latest first. 0 links nothing, and subjects are still recorded. Defaults to 3. */
  links?: number
  /** Whether these links help keep their entries. Defaults to true. */
  connects?: boolean
}

/** Link entries about the same subject, both ways, though they share no word. Needs an `annotate`. */
export function subjectLinking(options: SubjectLinkingOptions = {}): Linking {
  onlyKnown('subjectLinking', options, ['links', 'connects'] satisfies (keyof SubjectLinkingOptions)[])
  const { links: most = 3, connects = true } = options
  requireCount(most, 0, 'subjectLinking', 'links', 'zero already links nothing.')
  return {
    kinds: [linkKinds.sharesSubject],
    async links({ id, subjects, reader }, cancel) {
      if (most === 0) return []
      const linked = new Set<number>()
      for (const subject of subjects) {
        cancel?.signal?.throwIfAborted()
        // One more than asked for, since the entry itself is among the latest. One that is written again may not be
        for (const other of (await reader.bySubject(subject, bounded(most + 1))).filter((other) => other !== id).slice(0, most)) linked.add(other)
      }
      return [...linked].map((to) => ({ to, kind: linkKinds.sharesSubject, symmetric: true, connects }))
    },
  }
}

/** The entry before leads to this one, and this one back to it. */
const between = (preceding: GraphNode | undefined, back: string, forth: string, connects: boolean): NewLink[] =>
  (preceding === undefined ? [] : [{ to: preceding.id, kind: back, connects }, { to: preceding.id, kind: forth, connects, inbound: true }])

export interface SequenceLinkingOptions {
  /** Whether these links help keep their entries. Defaults to false, since almost every entry has them. */
  connects?: boolean
}

/** Link the entry written just before in the same scope. */
export function sequenceLinking(options: SequenceLinkingOptions = {}): Linking {
  onlyKnown('sequenceLinking', options, ['connects'] satisfies (keyof SequenceLinkingOptions)[])
  const { connects = false } = options
  return {
    kinds: [linkKinds.precedes, linkKinds.follows],
    async links({ id, write, reader }, cancel) {
      cancel?.signal?.throwIfAborted()
      return between(await reader.preceding({ beforeId: id, scope: write.scope }), linkKinds.follows, linkKinds.precedes, connects)
    },
  }
}

export interface ThreadLinkingOptions {
  /** Metadata key whose value names the thread of an entry, such as the ID of a conversation. Unset by default, which links nothing. */
  key?: string
  /** Whether these links help keep their entries. Defaults to false. */
  connects?: boolean
}

/** Link the entry written just before in the same thread, whatever was written in between. */
export function threadLinking(options: ThreadLinkingOptions = {}): Linking {
  onlyKnown('threadLinking', options, ['key', 'connects'] satisfies (keyof ThreadLinkingOptions)[])
  const { key, connects = false } = options
  if (key !== undefined && isBlank(key)) throw new ArgumentError('threadLinking.key must not be blank. Leave it out for no threads.')
  return {
    kinds: [linkKinds.precedesInThread, linkKinds.followsInThread],
    async links({ id, write: { metadata }, reader }, cancel) {
      const thread = key !== undefined && metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined
      if (!thread) return []
      cancel?.signal?.throwIfAborted()
      return between(await reader.preceding({ beforeId: id, metadataKey: key, metadataValue: thread }), linkKinds.followsInThread, linkKinds.precedesInThread, connects)
    },
  }
}

/** The default: by similarity, by subject, in the order of writing, and by thread once it has a key. */
export const defaultLinking = (): Linking[] => [similarityLinking(), subjectLinking(), sequenceLinking(), threadLinking()]
