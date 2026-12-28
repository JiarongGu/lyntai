import { contentKey } from '../core/keys.ts'
import type { Metadata } from '../core/records.ts'

const noted = (metadata: Metadata | undefined, key: string): string | undefined => (metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined)

/**
 * What tells an entry from the others in its scope: its exact words and which occurrence of them it is. Entries of `openMemory` note
 * a kind in their metadata, and whether they were derived, and these count too: the same words in a dream are another entry.
 */
export function identityOf({ content, occurrence, metadata }: { content: string; occurrence?: string; metadata?: Metadata }): string {
  const kind = noted(metadata, 'said.kind')
  const derived = noted(metadata, 'said.derived')
  if (kind === undefined && derived === undefined) return contentKey(content, occurrence)
  // databases of earlier versions have it in this form, so it can't change
  return `${contentKey(content)}:${occurrence === undefined ? '' : contentKey(occurrence)}:${contentKey(kind ?? '')}${derived === '1' ? ':derived' : ''}`
}
