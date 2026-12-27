// A long text in parts that can each be an entry of its own. A long entry is found less well, and costs its whole length wherever it is read.

/**
 * The text in pieces of `most` characters at the most, in order: put together again they are the text, and nothing of it is left out or changed. Each ends where a reader would stop: after an empty
 * line, else after a line, a sentence or a word, and only then between two characters. What each is called, and how they are tied, is yours to say, for you know what the text is.
 */
export function inPieces(text: string, most: number): string[] {
  if (!(most >= 1)) throw new RangeError('a piece has one character at least')
  const pieces: string[] = []
  let at = 0
  while (text.length - at > most) {
    const end = endOf(text, at, Math.floor(most))
    pieces.push(text.slice(at, end))
    at = end
  }
  return at < text.length ? [...pieces, text.slice(at)] : pieces
}

/** Where a reader would stop, the best place first: each says whether the text may end before this place. */
const stops: ((text: string, end: number) => boolean)[] = [
  (text, end) => text[end - 1] === '\n' && /\n[^\S\n]*\n$/.test(text.slice(Math.max(0, end - 80), end)),
  (text, end) => text[end - 1] === '\n',
  (text, end) => /[。！？]/.test(text[end - 1]!) || (/\s/.test(text[end - 1]!) && /[.!?]/.test(text[end - 2] ?? '')),
  (text, end) => /\s/.test(text[end - 1]!),
]

/** The last of the best stops. One in the first quarter would leave a sliver, and does not count. */
function endOf(text: string, from: number, most: number): number {
  for (const isStop of stops) for (let end = from + most; end >= from + Math.max(1, Math.floor(most / 4)); end--) if (isStop(text, end)) return end
  // never inside of one character that is written as two
  const end = from + most, isInside = /[\ud800-\udbff]/.test(text[end - 1]!) && /[\udc00-\udfff]/.test(text[end] ?? '')
  return !isInside ? end : most > 1 ? end - 1 : end + 1
}
