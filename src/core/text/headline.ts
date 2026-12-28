import { flatten } from './line.ts'
import { trimEnd } from './search-terms.ts'

const characters = new Intl.Segmenter('en', { granularity: 'grapheme' })

/**
 * The start of a text on one line, cut between two words and marked with `…`. It isn't cut at the end of a sentence, since
 * "The build gate is dev." would be wrong of "The build gate is dev.mjs verify". 0 or less for no limit.
 */
export function deriveHeadline(content: string, maxChars: number): string {
  const text = flatten(content)
  if (maxChars <= 0 || text.length <= maxChars) return text
  // only in the latter half: the one space of a Chinese text is often the one after a date at its start
  const space = text.lastIndexOf(' ', maxChars)
  return `${trimEnd(text.slice(0, space < Math.max(1, Math.floor(maxChars / 2)) ? hardCut(text, maxChars) : space))}…`
}

// Newer versions of Unicode, and so of Node, join two consonants of an Indian script into one character. The .NET library
// doesn't, and a headline should be the same whatever wrote it. The two vowels excepted join in every version.
const betweenConsonants = /(?<=[\p{M}\u200d])(?![\u0e33\u0eb3])(?=\p{Lo})/u

/** Between two characters as a reader sees them. Within one that is too long alone, but never within a surrogate pair. */
function hardCut(text: string, maxChars: number): number {
  const splitsPair = /^[\ud800-\udbff][\udc00-\udfff]$/.test(text.slice(maxChars - 1, maxChars + 1))
  return endWithin(text, maxChars) || (splitsPair ? maxChars - 1 : maxChars) || 2
}

/** The end of the last character that fits, or 0 if the first one doesn't. */
function endWithin(text: string, maxChars: number): number {
  let end = 0
  for (const { segment } of characters.segment(text)) {
    for (const character of segment.split(betweenConsonants)) {
      if (end + character.length > maxChars) return end
      end += character.length
    }
  }
  return end
}
