// What counts as an identifier in a query, and where one stands in a text: the search channel, the score and the passage all go
// by this, so that they agree on which entries hold D123.

import { wordsOf } from './search-terms.ts'

// by UTF-16 unit, where half of a surrogate pair is no letter
const isWord = (unit: string): boolean => /[\p{L}\p{Nd}_]/u.test(unit)

/**
 * The identifiers of a query, each once, at most `max`: words with a letter and a digit (D123, ISSUE-42, v3.5.3), an underscore
 * (snake_case), an inner capital (GraphMemory) or a dot (README.md). Not a number alone.
 */
export function extractIdentifiers(query: string | undefined, max: number): string[] {
  const found = new Set<string>()
  for (const word of wordsOf(query ?? '')) {
    if (found.size >= max) break
    const token = withoutEdges(word)
    if (token.length >= 2 && isShaped(token)) found.add(token)
  }
  return [...found]
}

/** Every position where an identifier stands whole and in this case. Row IDs such as ABC1d and ABC1D differ by case alone. */
export function* findIdentifier(text: string, id: string): Generator<number> {
  if (id === '') return
  for (let at = text.indexOf(id); at >= 0; at = text.indexOf(id, at + 1)) {
    const end = at + id.length
    if ((at === 0 || !isWord(text[at - 1]!)) && (end === text.length || !isWord(text[end]!))) yield at
  }
}

function withoutEdges(word: string): string {
  let start = 0
  let end = word.length
  while (start < end && !isWord(word[start]!)) start++
  while (end > start && !isWord(word[end - 1]!)) end--
  return word.slice(start, end)
}

function isShaped(token: string): boolean {
  const units = token.split('')
  if (!units.some((unit) => /\p{L}/u.test(unit))) return false
  if (token.includes('_') || units.some((unit, i) => /\p{Nd}/u.test(unit) || (i > 0 && /\p{Lu}/u.test(unit) && /\p{Ll}/u.test(units[i - 1]!)))) return true
  // at least two characters on each side of the dot: Type.Member, but not e.g.
  const dot = token.indexOf('.')
  return token.length >= 5 && dot >= 2 && token.length - dot - 1 >= 2
}
