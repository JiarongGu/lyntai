// What was found, as text for a prompt, over a memory and from outside of it.
//
// What was said once may have been said by anybody, so each entry is one line whatever is in it: a text with lines of its own could write a heading, and pass for a rule. What is exact stands apart
// from what only came to mind. And what is known of an entry goes with it, or a model takes what was so in March for what is so now.

import { dayOf, oneLine } from './entries.ts'
import type { MemoryItem } from './types.ts'

export interface TellOptions {
  /** The most characters of all lines together: 4000 when left out. */
  characters?: number
  /**
   * How many of these are for what is authoritative, before anything else has any: 1000 when left out. Without a share of its own, a handful of loose finds pushes the one rule out that had to be there, and the
   * page looks full all the same. What was not found cannot be kept by this.
   */
  exact?: number
  /** What stands above each of the two parts. */
  headings?: { exact?: string; recalled?: string }
  /** Whether each line begins with the number of its entry, by which it can be opened or cited. True when left out. */
  numbers?: boolean
  /** What else is to be said of an entry, after it, such as that a dream only guessed it. */
  remark?: (item: MemoryItem) => string | undefined
}

export interface Telling {
  /** Empty where there is nothing to tell. */
  text: string
  /** What is not in it: for want of `room`, or because the same line is `there` already. */
  left: { id: number; why: 'room' | 'there' }[]
}

/**
 * Items as lines under two headings, what is authoritative first and whole. Each is told by its content where it has that, else by the passage that matched or its headline; with who said it and when, whether it
 * still holds, what it took the place of and why, and the way that led to it. One that does not fit makes way for a shorter one after it.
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
  const { by, at, validity, earlier: [before] = [], links = [], linkedBy = [], reach, from = [], changed = [], note } = item, other = (id: number) => (numbers ? `[${id}]` : 'another'), others = (ids: number[]) => (numbers ? ids.map(other).join(', ') : 'others')
  const who = [by, at && dayOf(at)].filter(Boolean).join(', '), why = (text: string | undefined) => (text ? `: ${text}` : '')
  const notes = [
    note,
    reach && `by way of ${other(reach.from)}: ${reach.note ?? reach.kind}`,
    item.derived && `made of ${others(from)}, and nobody's own words`,
    validity?.end && `${validity.from ? `valid from ${dayOf(validity.from)} until` : 'valid until'} ${dayOf(validity.end)}${validity.supersededBy === undefined ? '' : ', then replaced'}${why(validity.endedReason)}`,
    before && `until ${dayOf(before.end)} it was "${before.content ?? before.headline}"${why(before.reason)}`,
    // as the word of whoever wrote it, for which of the two is right is not known
    ...links.map((l) => `it ${l.kind} ${other(l.to)}${why(l.note)}`), ...linkedBy.map((l) => `${other(l.from)} ${l.kind} it${why(l.note)}`),
    changed.length > 0 && `rests on ${others(changed)}, which is no longer as it was`,
    remark,
  ].filter((n): n is string => typeof n === 'string' && n !== '')
  return oneLine(`${who ? `${who}: ` : ''}${item.content ?? item.passage?.text ?? item.headline}${notes.length > 0 ? ` (${notes.join('; ')})` : ''}`)
}
