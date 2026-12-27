// What follows from a write and from an entry by itself: which happening it is, when it holds, and whether what something was written from is still as it was.

import { createHash } from 'node:crypto'
import type { MemoryEntry, MemoryItem, MemoryWrite, Reading, Validity } from './types.ts'

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

/** Format a date as YYYY-MM-DD in local time, as used by `MemoryEntry.days`. */
export const dayOf = (at: Date): string => [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((n) => String(n).padStart(2, '0')).join('-')

/** Return the event time or fall back to the original insertion time. */
export const whenOf = ({ at, written }: Pick<MemoryEntry, 'at' | 'written'>): Date => at ?? written

/** Return a copy sorted by event time, then by ID. */
export const inTime = <T extends Pick<MemoryEntry, 'id' | 'at' | 'written'>>(entries: T[]): T[] => [...entries].sort((a, b) => whenOf(a).getTime() - whenOf(b).getTime() || a.id - b.id)

/**
 * Which happening a write is, where it does not say so itself. The same words by somebody else, at another time or in another story are another one.
 */
export function occurrenceOf({ occurrence, by, at, story, source = '' }: Pick<MemoryWrite, 'occurrence' | 'by' | 'at' | 'story' | 'source'>): string | undefined {
  if (occurrence !== undefined || (by === undefined && !at && story === undefined)) return occurrence
  // as the .NET library's sample made it, so that a happening it kept is the same one when it is told again
  const ticks = at && (BigInt(at.getTime()) + 62135596800000n) * 10000n
  return sha256(`${ticks ?? ''}:${source.length}:${source}${story ?? ''}${by === undefined ? '' : `\n${by}`}`)
}

/** The days an entry came up, this write included: the one it says, else those of the entries it came from, else today. */
export function daysWith({ at }: Pick<MemoryWrite, 'at'>, sources: MemoryEntry[], held: MemoryEntry | undefined, now: Date): string[] {
  const said = at ? [dayOf(at)] : sources.length > 0 ? [] : [dayOf(now)]
  return [...new Set([...(held?.days ?? []), ...said, ...sources.flatMap((s) => s.days)])].sort()
}

/**
 * Since when a write says it holds: since it was said, else now, unless it says so or speaks of a time that is over. What it replaces may have begun only after that, and then it
 * is now as well.
 */
export function startOf({ validFrom, validTo, at }: Pick<MemoryWrite, 'validFrom' | 'validTo' | 'at'>, now: Date, replaced: MemoryEntry[]): Date | undefined {
  if (validFrom || (validTo && validTo <= now)) return validFrom
  return at && at <= now && !replaced.some((n) => n.validity?.from && n.validity.from > at) ? at : now
}

/** Whether an entry held at some time from `from` to `to`. The same words about another time are another entry. */
export const overlaps = (held: Validity | undefined, from: Date | undefined, to: Date | undefined): boolean => !(held?.end && from && held.end <= from) && !(held?.from && to && to <= held.from)

export function admits(reading: Reading, validity: Validity | undefined, now: Date): boolean {
  if (reading === 'history' || !validity) return true
  const at = reading === 'current' ? now : reading
  return (!validity.from || validity.from <= at) && (!validity.end || at < validity.end)
}

/** How an entry stands, and what is said of it beside its words, which never change: to be noted by what is written from it. Of a time it goes by the day. */
export function standOf(entry: MemoryEntry, now: Date): string {
  const { by, story, note, validity } = entry, isOver = validity?.end !== undefined && validity.end <= now
  return `${isOver ? validity.supersededBy ?? 'over' : ''}|${sha256(JSON.stringify([by, dayOf(whenOf(entry)), story, note])).slice(0, 16)}`
}

/** Whether an entry is over since something was written from it, or is said otherwise. An earlier version had `seen` nothing of it, or only that it was over. */
export function isOtherwise(entry: MemoryEntry, seen: string | undefined, now: Date): boolean {
  const [end, said] = standOf(entry, now).split('|'), [endThen = '', saidThen = ''] = seen?.split('|') ?? []
  return (end !== '' && end !== endThen) || (saidThen !== '' && saidThen !== said)
}

/** Leaves out what does not fit, though never the first or an authoritative one. A later, shorter one may still fit. */
export function within(budget: number | undefined, items: MemoryItem[]): MemoryItem[] {
  if (budget === undefined) return items
  let spent = 0
  return items.filter((item, i) => {
    const cost = (item.content?.length ?? item.headline.length + (item.passage?.text.length ?? 0)) + (item.earlier ?? []).reduce((sum, e) => sum + (e.content ?? e.headline).length + (e.reason?.length ?? 0), 0)
    const fits = i === 0 || item.grade === 'authoritative' || spent + cost <= budget
    if (fits) spent += cost
    return fits
  })
}

/** A text on one line, whatever it holds that begins another for somebody: so nothing in it can pass for a heading. */
export const oneLine = (text: string): string => text.replace(/[\s\x1c-\x1e\x85]+/g, ' ').trim()

/** The start of the content on one line, cut at a space where there is one near enough, and never inside a character. */
export function headlineOf(content: string, most: number): string {
  const line = content.replace(/\r\n|[\n\r\f\v\x1c-\x1e\x85\u2028\u2029]/g, ' ').trim()
  if (line.length <= most) return line
  let cut = line.lastIndexOf(' ', most)
  if (cut < most / 2) {
    cut = 0
    for (const { segment } of new Intl.Segmenter().segment(line)) {
      if (cut + segment.length > most) break
      cut += segment.length
    }
  }
  return `${line.slice(0, cut || most).trimEnd()}…`
}
