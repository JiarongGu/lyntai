import { ArgumentError } from '../errors.ts'
import { requireCount } from '../options.ts'
import { isSpace } from './search-terms.ts'

/**
 * Split a text that is too long for one entry into parts of at most `maxChars` characters. Each part ends after a blank line
 * if it can, or else after a line, a sentence or a word. Joined together, the parts are the text again. How they are linked and
 * what headline each has is for your application to say.
 */
export function splitChunks(content: string, maxChars: number): string[] {
  if (typeof content !== 'string') throw new ArgumentError('There is no text to split.')
  requireCount(maxChars, 1, 'splitChunks', 'maxChars', 'a part holds at least one character')
  if (content === '') return []
  const parts: string[] = []
  let at = 0
  while (content.length - at > maxChars) {
    const end = breakIn(content, at, maxChars)
    parts.push(content.slice(at, end))
    at = end
  }
  return [...parts, content.slice(at)]
}

const breaks: ((text: string, end: number) => boolean)[] = [
  (text, end) => text[end - 1] === '\n' && text[end - 2] === '\n',
  (text, end) => text[end - 1] === '\n',
  (text, end) => /[\u3002\uff01\uff1f]/.test(text[end - 1]!) || (end >= 2 && isSpace(text[end - 1]!) && /[.!?]/.test(text[end - 2]!)),
  (text, end) => isSpace(text[end - 1]!),
]

/** The last break of the best kind that leaves at least a quarter of the limit, so that an early line break makes no tiny part. */
function breakIn(text: string, from: number, max: number): number {
  const limit = from + max
  const floor = from + Math.max(1, Math.floor(max / 4))
  for (const isBreak of breaks) for (let end = limit; end >= floor; end--) if (isBreak(text, end)) return end
  return /[\ud800-\udbff]/.test(text[limit - 1]!) && limit - 1 > from ? limit - 1 : limit
}
