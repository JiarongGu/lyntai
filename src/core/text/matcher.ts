import type { Span } from '../records.ts'
import { extractIdentifiers, findIdentifier } from './identifiers.ts'
import { foldCase, substringTerms } from './search-terms.ts'

/** How well an entry answers a query, and where. */
export interface QueryMatcher {
  /** The share of the query's words that an entry holds, from 0 to 1. Rare words count more. */
  score(headline: string, content: string): number
  /** The passage with the most of them, the first of several. Longer than `chars` only if a single word is. */
  span(content: string, chars: number): Span | undefined
}

interface Term {
  text: string
  /** Counts only whole and in its case, as an identifier does. */
  whole: boolean
  weight: number
}

interface Hit {
  at: number
  end: number
  term: number
}

// The last bit of an IDF weight can break a tie between two sliding windows.
// Reduce x to [1,2) and sum log(m) = 2 atanh((m-1)/(m+1)) with guard bits.
const unit = 1n << 112n
function logMantissa(m: number): bigint {
  const fixed = BigInt(m * 2 ** 52) << 60n
  const y = ((fixed - unit) * unit) / (fixed + unit), square = y * y / unit
  let sum = 0n
  for (let power = y, odd = 1n; power; power = power * square / unit, odd += 2n) sum += power / odd
  return 2n * sum
}
const ln2 = logMantissa(2)
function weightOf(x: number): number {
  let exponent = Math.floor(Math.log2(x))
  if (2 ** exponent > x) exponent--
  return Number(BigInt(exponent) * ln2 + logMantissa(x / 2 ** exponent)) / Number(unit)
}

/** More places of one word than this tell nothing new. */
const maxOccurrences = 64

/**
 * Read a query against the entries that a recall considers, for how rare a word is among them. A word that none of them holds
 * counts as little as one that all of them hold, since it tells no entry from another. `undefined` for a query without words.
 */
export function matcherOf(query: string | undefined, entries: readonly { headline: string; content: string }[]): QueryMatcher | undefined {
  const words: { text: string; whole: boolean }[] = extractIdentifiers(query, Infinity).map((text) => ({ text, whole: true }))
  const known = new Set(words.map(({ text }) => foldCase(text)))
  for (const text of substringTerms(query)) {
    if (known.has(foldCase(text))) continue
    known.add(foldCase(text))
    words.push({ text, whole: false })
  }
  if (words.length === 0) return undefined

  const corpus = entries.map(({ headline, content }) => [readable(headline), readable(content)])
  const weights = new Map<number, number>()
  const terms = words.map((word): Term => {
    const held = corpus.filter((texts) => texts.some((text) => holds(text, word))).length || corpus.length
    let weight = weights.get(held)
    if (weight === undefined) {
      weight = weightOf(1 + (corpus.length - held + 0.5) / (held + 0.5))
      weights.set(held, weight)
    }
    return { ...word, weight }
  })
  const total = terms.reduce((sum, term) => sum + term.weight, 0)

  return {
    score(headline, content) {
      const texts = [readable(headline), readable(content)]
      const held = terms.reduce((sum, term) => (texts.some((text) => holds(text, term)) ? sum + term.weight : sum), 0)
      return total <= 0 ? 0 : Math.min(Math.max(held / total, 0), 1)
    },
    span: (content, chars) => spanOf(content, terms, chars),
  }
}

interface Readable {
  text: string
  folded: string
}

const readable = (text: string): Readable => ({ text, folded: foldCase(text) })

function* positions({ text, folded }: Readable, word: { text: string; whole: boolean }): Generator<number> {
  if (word.whole) return yield* findIdentifier(text, word.text)
  const said = foldCase(word.text)
  for (let at = folded.indexOf(said); at >= 0; at = folded.indexOf(said, at + 1)) yield at
}

const holds = (text: Readable, word: { text: string; whole: boolean }): boolean => !positions(text, word).next().done

function spanOf(content: string, terms: readonly Term[], chars: number): Span | undefined {
  const text = readable(content)
  const hits: Hit[] = []
  terms.forEach((term, i) => {
    let seen = 0
    for (const at of positions(text, term)) {
      hits.push({ at, end: at + term.text.length, term: i })
      if (++seen >= maxOccurrences) break
    }
  })
  if (hits.length === 0) return undefined
  sortByPlace(hits, 0, hits.length, 2 * (Math.floor(Math.log2(hits.length)) + 1))

  // a window over the hits that is as long as it may be, moved from each to the next
  const inside = new Map<number, number>()
  let weight = 0
  let to = 0
  const take = (): void => {
    const { term } = hits[to++]!
    const count = inside.get(term) ?? 0
    if (count === 0) weight += terms[term]!.weight
    inside.set(term, count + 1)
  }
  let best = { weight: -1, from: 0, to: 0 }
  for (let from = 0; from < hits.length; from++) {
    while (to < hits.length && hits[to]!.end - hits[from]!.at <= chars) take()
    if (to === from) take() // longer than the window by itself, and still the match
    if (weight > best.weight) best = { weight, from, to }
    const { term } = hits[from]!
    inside.set(term, inside.get(term)! - 1)
    if (inside.get(term) === 0) weight -= terms[term]!.weight
  }
  const matched = hits.slice(best.from, best.to)
  return cut(content, matched[0]!.at, matched.reduce((end, hit) => Math.max(end, hit.end), 0), chars)
}

/**
 * Sort hits by where they start, in the steps of the .NET library's sort. Several words often start at one place in Chinese,
 * and their order, which that sort doesn't keep, decides between passages that are equally good.
 */
function sortByPlace(hits: Hit[], from: number, to: number, depth: number): void {
  const place = (i: number): number => hits[i]!.at
  const swap = (i: number, j: number): void => { [hits[i], hits[j]] = [hits[j]!, hits[i]!] }
  const order = (i: number, j: number): void => { if (place(i) > place(j)) swap(i, j) }
  while (to - from > 16) {
    if (depth-- === 0) return heapSort(hits, from, to)
    const last = to - 1
    const middle = from + ((last - from) >> 1)
    order(from, middle)
    order(from, last)
    order(middle, last)
    const pivot = place(middle)
    swap(middle, last - 1)
    let left = from
    let right = last - 1
    while (left < right) {
      while (place(++left) < pivot);
      while (pivot < place(--right));
      if (left < right) swap(left, right)
    }
    swap(left, last - 1)
    sortByPlace(hits, left + 1, to, depth)
    to = left
  }
  if (to - from === 3) {
    order(from, from + 1)
    order(from, from + 2)
    order(from + 1, from + 2)
    return
  }
  for (let i = from + 1; i < to; i++) for (let j = i; j > from && place(j) < place(j - 1); j--) swap(j, j - 1)
}

function heapSort(hits: Hit[], from: number, to: number): void {
  // counted from 1, as heaps are
  const get = (i: number): Hit => hits[from + i - 1]!
  const set = (i: number, hit: Hit): void => { hits[from + i - 1] = hit }
  const sink = (i: number, size: number): void => {
    const hit = get(i)
    while (i <= size >> 1) {
      let child = 2 * i
      if (child < size && get(child).at < get(child + 1).at) child++
      if (hit.at >= get(child).at) break
      set(i, get(child))
      i = child
    }
    set(i, hit)
  }
  const size = to - from
  for (let i = size >> 1; i >= 1; i--) sink(i, size)
  for (let i = size; i > 1; i--) {
    const top = get(1)
    set(1, get(i))
    set(i, top)
    sink(1, i - 1)
  }
}

const isLowSurrogate = (text: string, at: number): boolean =>(text.charCodeAt(at) & 0xfc00) === 0xdc00

/** Widen a match to `chars`, a third of the room before it, and move each edge to a line or a word where one is near. */
function cut(content: string, matchStart: number, matchEnd: number, chars: number): Span {
  const spare = Math.max(0, chars - (matchEnd - matchStart))
  let start = Math.max(0, matchStart - Math.floor(spare / 3))
  let end = Math.min(content.length, Math.max(matchEnd, start + chars))
  if (end - start > chars) end = start + chars
  if (end - start < chars) start = Math.max(0, end - chars)
  end = Math.max(end, matchEnd)
  start = Math.min(start, matchStart)

  if (start > 0) {
    const line = content.lastIndexOf('\n', matchStart - 1)
    const space = content.indexOf(' ', start)
    if (line >= start) start = line + 1
    else if (space >= 0 && space < start + Math.min(32, matchStart - start)) start = space + 1
  }
  if (end < content.length) {
    const space = content.lastIndexOf(' ', end - 1)
    if (space >= Math.max(matchEnd, end - 32)) end = space
  }
  if (start > 0 && isLowSurrogate(content, start)) start--
  if (end < content.length && isLowSurrogate(content, end)) end--
  return { text: content.slice(start, end), start, contentLength: content.length }
}
