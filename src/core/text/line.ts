// A memory as one line of a prompt. What it says was written by somebody else, so it must never begin a line of its own.

import { endOf } from '../records.ts'
import type { ItemRelation, Validity } from '../records.ts'
import { trim } from './search-terms.ts'

/** The text on one line, with a space for each line break of any kind. Nothing else is left out. */
export const flatten = (text: string): string => trim(text.replace(/\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/g, ' '))

/** When an entry held, such as ` (valid from 2026-01-01 until 2026-02-01, superseded)`. `''` if that was never stated. */
export function validityNote(validity?: Validity): string {
  if (!validity) return ''
  const end = endOf(validity)
  const parts = [...(validity.from ? [`from ${instant(validity.from)}`] : []), ...(end ? [`until ${instant(end)}`] : [])]
  return parts.length === 0 ? '' : ` (valid ${parts.join(' ')}${validity.supersededAt ? ', superseded' : ''})`
}

/** How an entry stands to others on the page, as something an entry says and not as a fact. `''` if there is nothing. */
export function relationNote(relations: readonly ItemRelation[] = []): string {
  const parts = relations.map(({ relation, assertedByThis }) =>
    relation === 'disputes' ? (assertedByThis ? 'asserts a dispute of another entry shown here' : 'disputed by another entry shown here')
      : assertedByThis ? 'amends another entry shown here' : 'amended by another entry shown here')
  return parts.length === 0 ? '' : ` (${[...new Set(parts)].join('; ')})`
}

/** A date for midnight UTC, and otherwise the second. */
function instant(at: Date): string {
  const text = at.toISOString()
  return text.endsWith('T00:00:00.000Z') ? text.slice(0, -14) : `${text.slice(0, -5)}Z`
}
