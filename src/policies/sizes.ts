// How much of each: numbers and no rules, every one a place to begin at. What a single call can say for itself, such as its `limit`, it says there.

export interface Sizes {
  /** Entries on a page, where a call gives no `limit`; and of each kind of tie as many are followed from an entry that is opened. */
  page: number
  /** Characters of a headline that is made of the start of a content. One that somebody wrote is used as it is. */
  headline: number
  /** Characters of the passage that `detail: 'matching'` tells, where a call gives no `passageLength`. */
  passage: number
  /** Characters an `expand` may bring, where it gives no `charBudget`. */
  expand: number
  /** The longest content that is taken. A longer one is refused and never cut, for half of what was said may say something else: put it `inPieces`. */
  longest: number
  /** Candidates looked at for each entry that was asked for. More of them made a page worse where it was measured, for each has a say in how fresh the others are. */
  candidates: number
  /** Ties to go along, at the most, from what was found. With three, nearly all of a memory is reached from anywhere in it. */
  hops: number
  /** The nearest others in meaning that a write is held against, to be tied to and to tell how unusual it is. */
  nearest: number
  /** From how near in meaning on an entry may be what a write is a new version of, 0 to 1. */
  alike: number
  /** What `annotate` is shown: so many of the entries written last, for whom "she" is, and so many of the names in use, or nobody uses one twice. */
  recent: number
  known: number
  /** Below which retrievability, 0 to 1, an entry counts as faded, and is what `prune` is about. */
  faded: number
  /** Texts the embedder is given at once. */
  batch: number
}

/** The .NET library's numbers. None is worth changing before you have seen what it does to what you keep. */
export const usualSizes: Sizes = {
  page: 10, headline: 120, passage: 400, expand: Infinity, longest: Infinity, candidates: 4, hops: 2, nearest: 12, alike: 0.6, recent: 8, known: 24, faded: 0.05, batch: 32,
}

/** Of these there may be none; of the others there is one at least. */
const mayBeNone = ['expand', 'hops', 'nearest', 'recent', 'known'], shares = ['alike', 'faded']

export function sizesOf(stated: Partial<Sizes> = {}): Sizes {
  const sizes = { ...usualSizes }
  for (const [name, value] of Object.entries(stated) as [keyof Sizes, number | undefined][]) {
    if (!Object.hasOwn(usualSizes, name)) throw new RangeError(`sizes: there is none called '${name}'`)
    if (value === undefined) continue
    const [least, most] = shares.includes(name) ? [0, 1] : [mayBeNone.includes(name) ? 0 : 1, Infinity]
    if (!(value >= least && value <= most)) throw new RangeError(`sizes: ${name} is ${most === 1 ? 'between 0 and 1' : `${least} or more`}, and not ${value}`)
    sizes[name] = value
  }
  return sizes
}
