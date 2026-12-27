// Format recalled items for a prompt. Keep each entry on one line so its text cannot add a heading.

import { dayOf, oneLine } from './entries.ts'
import type { MemoryItem } from './types.ts'

export interface TellOptions {
  /** Budget for entry lines, excluding headings and overflow notices. Defaults to 4,000 characters. */
  characters?: number
  /** Maximum characters for authoritative lines. Defaults to 1,000. Other lines can use unspent space. */
  exact?: number
  /** Override either section heading. */
  headings?: { exact?: string; recalled?: string }
  /** Include entry IDs for citations and follow-up reads. Defaults to true. */
  numbers?: boolean
  /** Append a comment to an item, for example a warning about a hunch. */
  remark?: (item: MemoryItem) => string | undefined
}

export interface Telling {
  /** Prompt text. Empty when there is nothing to show. */
  text: string
  /** Skipped items. `'room'` means the line exceeded its budget. `'there'` marks a duplicate. */
  left: { id: number; why: 'room' | 'there' }[]
}

/**
 * Format one line per item, authoritative entries first. Uses full content, then a matching passage, then the
 * headline. Returns the text and reasons for omissions.
 */
export function tellItems(items: MemoryItem[], { characters = 4000, exact = 1000, headings = {}, numbers = true, remark }: TellOptions = {}): Telling {
  const left: Telling['left'] = [], told = new Set<string>()
  function lines(own: MemoryItem[], room: number): { text: string; missing: number } {
    let text = '', missing = 0
    for (const item of own) {
      const said = lineOf(item, numbers, remark?.(item)), line = `- ${numbers ? `[${item.id}] ` : ''}${said}\n`
      if (told.has(said)) left.push({ id: item.id, why: 'there' })
      else if (text.length + line.length > room) left.push({ id: item.id, why: 'room' }), missing++
      else text += line, told.add(said)
    }
    return { text, missing }
  }
  const isExact = (i: MemoryItem) => i.grade === 'authoritative', rules = lines(items.filter(isExact), Math.min(exact, characters)), others = lines(items.filter((i) => !isExact(i)), characters - rules.text.length)
  const parts = [
    ...(rules.text || rules.missing > 0 ? [`${headings.exact ?? '## Known facts (authoritative)'}\n${rules.text}${rules.missing > 0 ? `… ${rules.missing} more of these had no room here\n` : ''}`] : []),
    ...(others.text ? [`${headings.recalled ?? '## Recalled context (associative — may be stale or partial)'}\n${others.text}`] : []),
  ]
  return { text: parts.join('\n').trimEnd(), left }
}

/** One entry on one line, with what is known of it. */
function lineOf(item: MemoryItem, numbers: boolean, remark: string | undefined): string {
  const { by, at, validity, earlier: [before] = [], links = [], linkedBy = [], reach, from = [], changed, note } = item, other = (id: number | undefined) => (numbers && id !== undefined ? `[${id}]` : 'another'), others = (ids: number[]) => (numbers && ids.length > 0 ? ids.map(other).join(', ') : 'others')
  const who = [by, at && dayOf(at)].filter(Boolean).join(', '), why = (text: string | undefined) => (text ? `: ${text}` : '')
  const notes = [
    note,
    reach && `by way of ${other(reach.from)}: ${reach.note ?? reach.kind}`,
    item.derived && `made of ${others(from)}, and nobody's own words`,
    validity?.end && `${validity.from ? `valid from ${dayOf(validity.from)} until` : 'valid until'} ${dayOf(validity.end)}${validity.supersededBy === undefined ? '' : ', then replaced'}${why(validity.endedReason)}`,
    before && `until ${dayOf(before.end)} it was "${before.content ?? before.headline}"${why(before.reason)}`,
    // as the word of whoever wrote it, for which of the two is right is not known
    ...links.map((l) => `it ${l.kind} ${other(l.to)}${why(l.note)}`), ...linkedBy.map((l) => `${other(l.from)} ${l.kind} it${why(l.note)}`),
    changed && `rests on ${others(changed)}, which is no longer as it was`,
    remark,
  ].filter((n): n is string => typeof n === 'string' && n !== '')
  return oneLine(`${who ? `${who}: ` : ''}${item.content ?? item.passage?.text ?? item.headline}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`)
}
