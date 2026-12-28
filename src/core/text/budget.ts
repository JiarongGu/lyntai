import type { MemoryItem } from '../records.ts'

/**
 * The items that fit into this many characters. One that doesn't fit is skipped, and shorter ones after it still get in. The
 * first item and authoritative ones are always kept.
 */
export function cutToBudget<T extends Pick<MemoryItem, 'content' | 'headline' | 'span' | 'grade'>>(items: readonly T[], budget: number): T[] {
  const kept: T[] = []
  let spent = 0
  for (const item of items) {
    const cost = item.content?.length ?? item.headline.length + (item.span?.text.length ?? 0)
    if (item.grade !== 'authoritative' && kept.length > 0 && spent + cost > budget) continue
    spent += cost
    kept.push(item)
  }
  return kept
}
