// Splits a query into the terms that every store searches for, so that what a recall finds doesn't depend on where it is kept.

import { ArgumentError } from '../errors.ts'

// ——— characters ———

// JavaScript's own trim and \s take U+FEFF for a space and don't know U+0085
const space = '\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000'
const blank = new RegExp(`^[${space}]*$`)
const spaces = new RegExp(`[${space}]+`)
const oneSpace = new RegExp(`[${space}]`)

export const isSpace = (char: string): boolean => oneSpace.test(char)
export const isBlank = (text: string | null | undefined): boolean => text === undefined || text === null || blank.test(text)

export function trimEnd(text: string): string {
  let end = text.length
  while (end > 0 && isSpace(text[end - 1]!)) end--
  return text.slice(0, end)
}

export function trim(text: string): string {
  let start = 0
  while (start < text.length && isSpace(text[start]!)) start++
  return trimEnd(text.slice(start))
}

/** The words of a query. A NUL separates them too, since PostgreSQL refuses it in a parameter. */
export const wordsOf = (query: string): string[] => query.replaceAll('\0', ' ').split(spaces).filter((word) => word !== '')

// `toUpperCase` writes some letters as several, turns the dotless ı and the long ſ into I and S, and knows no capital for the
// Greek letters with an iota subscript, where one letter for one is needed
const irregular = /[\u0131\u017f]/
const iotaSubscript = /[\u1f80-\u1f87\u1f90-\u1f97\u1fa0-\u1fa7]/

function upperOf(char: string): string {
  if (irregular.test(char)) return char
  if (iotaSubscript.test(char)) return String.fromCharCode(char.charCodeAt(0) + 8)
  if (char === '\u1fb3' || char === '\u1fc3' || char === '\u1ff3') return String.fromCharCode(char.charCodeAt(0) + 9)
  const upper = char.toUpperCase()
  return upper.length === char.length ? upper : char
}

/** The text without case, for comparison. It keeps its length, so a position in it is one in the text. */
export function foldCase(text: string): string {
  const upper = text.toUpperCase()
  return upper.length === text.length && !irregular.test(text) ? upper : Array.from(text, upperOf).join('')
}

/** Whether the text contains the other one, whatever the case. */
export const containsText = (text: string, other: string): boolean => foldCase(text).includes(foldCase(other))

// ——— scripts ———

/** How the words of a script become search terms. */
export interface ScriptProfile {
  name: string
  /** Search for runs of a few characters, for a script without spaces between words. Otherwise for whole words. */
  expandsIntoGrams: boolean
  /** Characters per run in a full-text index. At least 3, the shortest that one can match. */
  indexGramLength: number
  /** Characters per run that a substring search takes too. 0 for none. Most Chinese words have two characters. */
  substringGramLength: number
}

/** The fewest characters that a full-text index can match. */
export const minimumTermLength = 3
/** The most terms of a query. SQLite refuses an expression that is nested deeper than its limit. The first ones are kept. */
export const maxTerms = 256

const spaced: ScriptProfile = { name: 'spaced', expandsIntoGrams: false, indexGramLength: minimumTermLength, substringGramLength: 0 }
const spaceless = (name: string): ScriptProfile => ({ name, expandsIntoGrams: true, indexGramLength: 3, substringGramLength: 2 })

// Korean has spaces, but its particles are written onto the word, so a whole word would miss it. In Tibetan the mark between
// syllables is no space either. The ranges must not overlap.
const scripts: readonly { profile: ScriptProfile; ranges: readonly (readonly [number, number])[] }[] = [
  { profile: spaceless('kana'), ranges: [[0x3040, 0x30ff]] },
  { profile: spaceless('hangul'), ranges: [[0xac00, 0xd7af]] },
  { profile: spaceless('thai'), ranges: [[0x0e00, 0x0e7f]] },
  { profile: spaceless('lao'), ranges: [[0x0e80, 0x0eff]] },
  { profile: spaceless('khmer'), ranges: [[0x1780, 0x17ff]] },
  { profile: spaceless('myanmar'), ranges: [[0x1000, 0x109f]] },
  { profile: spaceless('tibetan'), ranges: [[0x0f00, 0x0fff]] },
  { profile: spaceless('han'), ranges: [[0x3400, 0x4dbf], [0x4e00, 0x9fff], [0xf900, 0xfaff]] },
]

export const scriptProfiles: readonly ScriptProfile[] = [spaced, ...scripts.map((script) => script.profile)]

/** Absent for a character of no script, such as a digit, a mark or half of a surrogate pair. */
function profileOfUnit(text: string, at: number): ScriptProfile | undefined {
  const code = text.charCodeAt(at)
  const script = scripts.find(({ ranges }) => ranges.some(([low, high]) => code >= low && code <= high))
  return script?.profile ?? (/\p{L}/u.test(text[at]!) ? spaced : undefined)
}

/** One word in runs of a single script, so that a Latin word within Chinese stays whole. Digits and marks stay with the run they are in. */
function scriptRuns(token: string): { run: string; profile: ScriptProfile }[] {
  const runs: { run: string; profile: ScriptProfile }[] = []
  let start = 0
  let current: ScriptProfile | undefined
  for (let i = 0; i < token.length; i++) {
    const profile = profileOfUnit(token, i)
    if (profile === undefined || profile === current) continue
    if (current !== undefined) {
      runs.push({ run: token.slice(start, i), profile: current })
      start = i
    }
    current = profile
  }
  return [...runs, { run: token.slice(start), profile: current ?? spaced }]
}

/** The script a text starts with. */
export const profileOf = (token: string): ScriptProfile => (token ? scriptRuns(token)[0]!.profile : spaced)

// ——— terms ———

function collect(raw: string | undefined, keyOf: (term: string) => string, gramLength: (profile: ScriptProfile) => number, keepWholeRuns: boolean): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  const add = (term: string): boolean => {
    const key = keyOf(term)
    if (seen.has(key)) return false
    seen.add(key)
    terms.push(term)
    return true
  }
  for (const token of wordsOf(raw ?? '')) {
    for (const { run, profile } of scriptRuns(token)) {
      const chars = Array.from(run)
      if (profile.expandsIntoGrams) {
        const length = gramLength(profile)
        for (let i = 0, taken = 0; length >= 1 && i + length <= chars.length && taken < maxTerms; i++) if (add(chars.slice(i, i + length).join(''))) taken++
      } else if (keepWholeRuns) {
        const word = withoutPunctuation(chars)
        if (word.length >= minimumTermLength) add(word.join(''))
      }
    }
    if (terms.length >= maxTerms) break
  }
  return terms.slice(0, maxTerms)
}

/** Without punctuation at either end. A symbol stays, as in C++ and $100. */
function withoutPunctuation(chars: string[]): string[] {
  let start = 0
  let end = chars.length
  while (start < end && /\p{P}/u.test(chars[start]!)) start++
  while (end > start && /\p{P}/u.test(chars[end - 1]!)) end--
  return chars.slice(start, end)
}

/** Terms that a full-text index can match, each once whatever its case. Empty if the query is too short for one. */
export const extractTerms = (raw?: string): string[] => collect(raw, foldCase, (profile) => profile.indexGramLength, true)

const shortGrams = (raw?: string): string[] => collect(raw, (term) => term, (profile) => profile.substringGramLength, false)

/** Terms for a substring search, which can also match the two characters that most Chinese words have. */
export const substringTerms = (raw?: string): string[] => [...new Set([...extractTerms(raw), ...shortGrams(raw)])].slice(0, maxTerms)

/** Whether `substringTerms` has any that `extractTerms` hasn't. */
export const hasShortSpacelessTerms = (raw?: string): boolean => shortGrams(raw).length > 0

/** How many of the terms a text contains, whatever the case. Of several texts together, a term counts once. Without terms, 1 if a text contains `whole`. */
export function matchCount(text: string | undefined | readonly (string | undefined)[], terms: readonly string[], whole?: string): number {
  const texts = (Array.isArray(text) ? text as readonly (string | undefined)[] : [text as string | undefined]).filter((t) => t !== undefined && t !== '').map((t) => foldCase(t!))
  if (terms.length > 0) return terms.map(foldCase).filter((term) => texts.some((t) => t.includes(term))).length
  if (isBlank(whole)) return 0
  const said = foldCase(trim(whole!))
  return texts.some((t) => t.includes(said)) ? 1 : 0
}

// ——— SQL ———

export interface LikeClause {
  /** True where any term matches. */
  predicate: string
  /** How many terms match, to order by. */
  matchCount: string
  termCount: number
  /** Patterns by parameter name, which has no `@` here. */
  parameters: Record<string, string>
}

export interface LikeOptions {
  /** `'LIKE'` or `'ILIKE'`. Defaults to `'LIKE'`. */
  op?: string
  /** Start of the parameter names. Defaults to `'kw'`. */
  prefix?: string
  /** Take terms of two characters too, which an index of three can't speed up. Defaults to true. */
  includeShortTerms?: boolean
}

/**
 * SQL that matches the terms of a query in any of these columns. The query becomes parameters. The columns, the operator and
 * the prefix are written into the SQL, so never take them from a user.
 */
export function likeClause(raw: string | undefined, columns: string | readonly string[], { op = 'LIKE', prefix = 'kw', includeShortTerms = true }: LikeOptions = {}): LikeClause {
  const among = typeof columns === 'string' ? [columns] : columns
  if (among.length === 0) throw new ArgumentError('At least one column is required.')
  const found = includeShortTerms ? substringTerms(raw) : extractTerms(raw)
  const terms = found.length > 0 ? found : [trim((raw ?? '').replaceAll('\0', ' '))]
  // one test per column and not one over both together, so that each column's index can be used
  const predicates = terms.map((_, i) => {
    const each = among.map((column) => `${column} ${op} @${prefix}${i} ESCAPE '\\'`)
    return each.length === 1 ? each[0]! : `(${each.join(' OR ')})`
  })
  return {
    predicate: `(${predicates.join(' OR ')})`,
    matchCount: `(${predicates.map((predicate) => `CASE WHEN ${predicate} THEN 1 ELSE 0 END`).join(' + ')})`,
    termCount: terms.length,
    parameters: Object.fromEntries(terms.map((term, i) => [`${prefix}${i}`, likeContains(term)])),
  }
}

/** Expression for an FTS5 table with trigrams. `undefined` if the query is too short, so search for a substring then. */
export function ftsQuery(raw?: string): string | undefined {
  const terms = extractTerms(raw)
  return terms.length === 0 ? undefined : terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' OR ')
}

/** Escape a text for LIKE with `ESCAPE '\'`. */
export const likeEscape = (term: string): string => term.replace(/[\\%_]/g, '\\$&')
export const likeContains = (term: string): string => `%${likeEscape(trim(term))}%`
export const likeStartsWith = (prefix: string): string => `${likeEscape(prefix)}%`
