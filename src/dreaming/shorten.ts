// A few passages of each long original in one line, for a model that looks through many of them. They are copied and not retold, so
// that code can see whether they are there. Whatever rests on an original goes by its whole text.

import type { Cancel } from '../core/models.ts'
import { flatten } from '../core/text/line.ts'
import { isBlank } from '../core/text/search-terms.ts'
import { jsonText, readAs, type Parsed } from './json.ts'
import type { DreamCall, DreamSource, PlanOptions } from './records.ts'
import { asked, shortened, type Model } from './replies.ts'
import { shortenAsked } from './words.ts'

/** UTF-8 bytes of a text that is worth a line of its own. */
const longFrom = 600
/** Bytes that a prompt keeps free for a line that isn't written yet. */
export const lineBytes = 300
/** Most originals of one call, so that their lines fit into the reply. */
const together = 8

export const isLong = ({ text }: DreamSource, { room }: PlanOptions): boolean => room.sizeOf(text) > longFrom

/** Whether an original says this, or whoever is named before it does on a line of theirs. */
function says(original: string, passage: string): boolean {
  if (flatten(original).includes(passage)) return true
  const [, who, words] = /^([^:：]+[:：]) *(.+)$/u.exec(passage) ?? []
  return who !== undefined && original.split(/\r?\n/).some((line) => line.trimStart().startsWith(who) && flatten(line).includes(words!))
}

/** Ask for the passages of each and pass on those that are there. An original without any is read whole. */
export async function shorten(sources: readonly DreamSource[], keep: (source: DreamSource, line: string) => void | Promise<void>, model: Model, options: PlanOptions, calls: DreamCall[], cancel?: Cancel): Promise<void> {
  const { room, maxCalls } = options, capacity = room.beside(shortenAsked)
  let batch: DreamSource[] = [], remaining = capacity
  async function flush(): Promise<void> {
    const some = batch, lines = new Map<number, string>()
    batch = [], remaining = capacity
    if (some.length === 0 || calls.length >= maxCalls) return
    function read(rows: readonly Parsed[]): string | undefined {
      for (const row of rows) {
        const { id = 0, passages = [] } = readAs(row, shortened) ?? {}, source = some[id - 1]
        const line = passages.flatMap((passage) => (source && !isBlank(passage) && says(source.text, flatten(passage!)) ? [flatten(passage!)] : [])).join(' … ')
        // the first row for a number counts, and a line that saves nothing is none
        if (source && line !== '' && !lines.has(id) && room.sizeOf(line) < room.sizeOf(source.text)) lines.set(id, line)
      }
      return lines.size === some.length ? undefined : `Expected passages for each id from 1 to ${some.length}, copied word for word.`
    }
    const { rows } = await asked(model, shortenAsked, 'lines', `[${some.map(rowOf).join(',')}]`, options, calls, cancel, read)
    read(rows)
    for (const [id, line] of lines) await keep(some[id - 1]!, line)
  }
  for (const source of sources) {
    const size = room.sizeOf(rowOf(source, together)) + 1
    if (size > capacity) continue
    if (size > remaining || batch.length === together) await flush()
    batch.push(source)
    remaining -= size
  }
  await flush()
}
const rowOf = ({ text }: DreamSource, i: number): string => jsonText({ id: i + 1, text }, true)
