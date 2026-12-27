// Scripts written without spaces have no words to split a text at, so it is cut into overlapping pieces.
const spaceless = [
  /[\u3040-\u30ff]/, // kana
  /[\uac00-\ud7af]/, // hangul
  /[\u0e00-\u0e7f]/, // thai
  /[\u0e80-\u0eff]/, // lao
  /[\u1780-\u17ff]/, // khmer
  /[\u1000-\u109f]/, // myanmar
  /[\u0f00-\u0fff]/, // tibetan
  /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/, // han
]
const letter = `[[${spaceless.map((s) => s.source.slice(1, -1)).join('')}]&&[\\p{L}\\p{M}]]`
const paired = new RegExp(letter, 'v')
/** What a word of another script would go on with. A character of a spaceless one beside it begins another word. */
const goesOn = `[[\\p{L}\\p{M}\\p{Nd}_]--${letter}]`
const stretch = new RegExp(`[${letter}\\p{N}]+`, 'gv')
const maxTerms = 256

/** Latin letters and digits as an ordinary keyboard types them, where a text has them full-width: ＮＯＶＡ is NOVA. Of the same length. */
export const narrow = (text: string): string =>
  text.replace(/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
const wide = (text: string): string => text.replace(/[0-9A-Za-z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0))
/** The index keeps what was written, so it is asked for both. */
const bothWidths = (term: string): string[] => (term.length > 64 ? [term] : [term, narrow(term), wide(term)])

/** The words a trigram index can be asked for: those of three characters or more, and numbers among spaceless text. */
export function wordsIn(query: string): string[] {
  const words = tokens(query).flatMap((token) => [...runs(token)])
    .flatMap((run) => (run.spaceless ? run.text.match(/\p{N}{3,}/gu) ?? [] : trimmed(run.text)))
  return distinct(words.flatMap(bothWidths))
}

/** Little words that a sentence begins with, where they have a capital like a name. */
const littleWords = new Set('ah am an as at be by do eh ha he hi if in is it me my no of oh ok on or so to up us we'.split(' '))
/** A word of two letters with a capital that a sentence begins with, or what is said in quotes. No sentence begins after a title with a point, as in Dr. He. */
const opening = /(?<=(?:^|[\n.!?…:;。！？：；])[\p{P}\s]*|["“‘„«「『(])(?<!(?<!\p{L})(?:\p{Lu}|Mrs?|Ms|Dr|St|Prof)\.\s+)\p{Lu}\p{Ll}(?![\p{L}\p{M}\p{Nd}_"”’»」』)])/gu

/**
 * The words of a query that no index has, being shorter than what it is made of. Of two letters: those written as a name is, with a capital or a digit, such
 * as Go, UK or 5G, but no Oh or We at the head of a sentence, where who is He asks for a name; and any beside spaceless text, for the little words of a sentence,
 * is and to, stand in others of their kind. And a character of a spaceless script that stands alone.
 */
export function shortIn(query: string): string[] {
  const asked = narrow(query), mixed = paired.test(asked), said = mixed ? asked : asked.replace(opening, (word) => (littleWords.has(word.toLowerCase()) ? ' ' : word))
  // who says nothing but such a word means it
  const words = tokens(/[\p{L}\p{N}]/u.test(said) ? said : asked).flatMap((token) => [...runs(token)]).filter((run) => !run.spaceless).map((run) => bare(run.text))
    .filter((word) => /^[\p{L}\p{N}]{2}$/u.test(word) && (mixed || /[\p{Lu}\p{N}]/u.test(word)))
  const alone = [...asked.matchAll(stretch)].map(([part]) => part).filter((part) => [...part].length === 1 && paired.test(part))
  return distinct([...words, ...alone]).slice(0, 8)
}

/** Finds each place where a word stands as one: whatever its case, unless `exact`. A character of a spaceless script is one anywhere. */
export function wholeWord(word: string, exact = false): RegExp {
  const escaped = word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  return new RegExp(paired.test(word) ? `(?=${escaped})` : `(?<!${goesOn})(?=${escaped}(?!${goesOn}))`, exact ? 'gv' : 'giv')
}

/** The ways in which a word may be written, but for those that SQLite, which folds only the case of ASCII, takes for the same. */
export function waysToWrite(word: string): string[] {
  const cases = (w: string) => [w.toLowerCase(), w.toUpperCase(), w.slice(0, 1).toUpperCase() + w.slice(1).toLowerCase()]
  return [...new Set([...(/^[ -~]+$/.test(word) ? [word] : cases(word)), ...(wide(word) === word ? [] : cases(wide(word)))])]
}

/** The pairs of a query, in both widths. */
export const pairsAsked = (query: string): string[] => [...new Set([query, narrow(query), wide(query)].flatMap(pairsIn))]

/**
 * Every two characters that stand side by side in spaceless text. Most words of Chinese are two characters long, so the rare
 * ones among them say what a question is about.
 */
export function pairsIn(text: string): string[] {
  const pairs = new Set<string>()
  for (const [part] of text.matchAll(stretch)) {
    const characters = [...part]
    for (let i = 1; i < characters.length; i++) {
      const pair = characters[i - 1]! + characters[i]!
      if (paired.test(pair)) pairs.add(pair)
    }
  }
  return [...pairs]
}

/** All a text is compared with a query by: its words, and pieces of three and of two characters of spaceless text, which are found across its scripts as well. */
export function termsIn(query: string): string[] {
  const pieces = (length: number, words: boolean) => distinct(tokens(query).flatMap((token) => [...runs(token)])
    .flatMap((run) => (run.spaceless ? overlapping(run.text, length) : words ? trimmed(run.text) : [])))
  return [...new Set([...pieces(3, true), ...pieces(2, false), ...pairsIn(query)])].slice(0, maxTerms)
}

/** A text without the punctuation round it. */
export const bare = (text: string): string => text.trim().replace(/^\p{P}+|\p{P}+$/gu, '')

/** A text as it is compared for what it says, whatever the width and the case of its letters. */
export const plainOf = (text: string): string => narrow(text).toLowerCase()

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
/** Characters that are words of their own and never the name of anything. */
const particles = new Set('的了是在我你他她它们不没有和跟与就也都还又才这那哪一二三个些吗呢吧啊呀哦着过给把被从到对向说去来要想会能可以很太更最好大小多少上下里外前后中为因所而且但或如果让叫用再只新老人事年月日天时分点')
/** The characters of a spaceless text that are a word each, such as the name 云 in 云是邻居, but no part of one, as in 白云. */
const aloneIn = (plain: string): string[] => [...segmenter.segment(plain)].map((s) => s.segment).filter((word) => [...word].length === 1 && paired.test(word) && !particles.has(word))
const betweenWords = new RegExp(`[^[\\p{L}\\p{M}\\p{Nd}]--${letter}]+`, 'v')

/**
 * What a text says, piece by piece: its words of two letters and more, the pairs of its spaceless stretches, and the characters that are words of their own there. Another says
 * the same where it has the very piece: Frank's says Frank, and frankly does not, nor deadline Lin.
 */
export function piecesOf(text: string): string[] {
  const plain = plainOf(text)
  return [...new Set([...plain.split(betweenWords).filter((word) => [...word].length > 1), ...(paired.test(plain) ? [...pairsIn(plain), ...aloneIn(plain)] : [])])]
}

/**
 * Of these pieces those that may be a name, of whatever it is: not the little words of a language, which are short and written small. What is of a spaceless script
 * can always be one.
 */
export function namesOf(text: string): string[] {
  const written = narrow(text), stands = (word: string) => written.search(wholeWord(word, true)) >= 0
  return piecesOf(text).filter((piece) => piece.length > 4 || paired.test(piece) || /\p{N}/u.test(piece) || stands(piece.slice(0, 1).toUpperCase() + piece.slice(1)) || stands(piece.toUpperCase()))
}

/** Whether a text writes one of its pieces small, as a name is not. */
export const isSmall = (text: string, piece: string): boolean => narrow(text).search(wholeWord(piece, true)) >= 0

/** Whether two words may be one with another ending, of two letters at most: that tells where somebody has a word from, and never whether it is still said. */
export function isLike(one: string, other: string): boolean {
  const [short, long] = one.length < other.length ? [one, other] : [other, one]
  return short === long || (short.length > 4 && long.length - short.length < 3 && long.startsWith(short) && !paired.test(long))
}

/** Whether a text begins in a script written without spaces. */
export const startsSpaceless = (text: string): boolean => runs(text).next().value!.spaceless

const tokens = (query: string): string[] => query.replaceAll('\0', ' ').split(/\s+/)

const trimmed = (run: string): string[] => {
  const word = bare(run)
  return [...word].length >= 3 ? [word] : []
}

function overlapping(run: string, length: number): string[] {
  const characters = [...run].slice(0, maxTerms + length)
  return Array.from({ length: Math.max(0, characters.length - length + 1) }, (_, i) => characters.slice(i, i + length).join(''))
}

/** Each term once, whatever its case. */
function distinct(terms: string[]): string[] {
  const first = new Map<string, string>()
  for (const term of terms) if (!first.has(term.toUpperCase())) first.set(term.toUpperCase(), term)
  return [...first.values()].slice(0, maxTerms)
}

/** Cuts a token where the script changes. Digits and punctuation stay in the run they stand in. */
function* runs(token: string): Generator<{ text: string; spaceless: boolean }> {
  let start = 0
  let current: number | undefined
  for (let i = 0; i < token.length; i++) {
    const script = scriptOf(token[i]!)
    if (script === undefined || script === current) continue
    if (current !== undefined) {
      yield { text: token.slice(start, i), spaceless: current >= 0 }
      start = i
    }
    current = script
  }
  yield { text: token.slice(start), spaceless: current !== undefined && current >= 0 }
}

/** The place in `spaceless`, -1 for a letter of any other script, undefined for what is not a letter. */
function scriptOf(character: string): number | undefined {
  const script = spaceless.findIndex((s) => s.test(character))
  return script >= 0 || /\p{L}/u.test(character) ? script : undefined
}
