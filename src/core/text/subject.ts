// The one form a subject has, on its way into a store and out of it.

import { isBlank, profileOf, trim } from './search-terms.ts'

// letter by letter: `toLowerCase` writes a sigma at the end of a word in another way, and İ as two characters
const lower = (text: string): string => (/[\u03a3\u0130]/.test(text) ? Array.from(text, (char) => (char === '\u0130' ? char : char.toLowerCase())).join('') : text.toLowerCase())

/** Trimmed and in lower case. `''` for a blank one. */
export const normalizeSubject = (subject?: string): string => (isBlank(subject) ? '' : lower(trim(subject!)))

export const isUsableSubject = (subject?: string): boolean => !isBlank(subject)

/** Each usable subject once, in the order they came. */
export const canonicalSubjects = (subjects?: Iterable<string>): string[] => [...new Set([...subjects ?? []].filter(isUsableSubject).map(normalizeSubject))]

/** Whether a query names a subject. As a whole word, or anywhere in a script without spaces. */
export function matchesSubject(query?: string, subject?: string): boolean {
  const handle = normalizeSubject(subject)
  const text = normalizeSubject(query)
  if (handle === '' || text === '') return false
  if (profileOf(handle).expandsIntoGrams) return text.includes(handle)
  for (let i = text.indexOf(handle); i >= 0; i = text.indexOf(handle, i + 1)) {
    if (!isWordAt(text, i, true) && !isWordAt(text, i + handle.length, false)) return true
  }
  return false
}

/** Whether a letter or a digit is on that side. By whole characters, since half of a surrogate pair is no letter. */
function isWordAt(text: string, boundary: number, before: boolean): boolean {
  const side = Array.from(before ? text.slice(Math.max(0, boundary - 2), boundary) : text.slice(boundary, boundary + 2))
  // one character by itself: with `$` after the class, Node 26 misses letters past U+FFFF
  return /[\p{L}\p{Nd}]/u.test((before ? side.at(-1) : side[0]) ?? '')
}
