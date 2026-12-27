// Defaults for page sizes, text limits and batch work.

export interface Sizes {
  /** Default result limit and base expansion width. Defaults to 10. */
  page: number
  /** Generated headline length before an ellipsis. Defaults to 120 characters. Supplied headlines are preserved. */
  headline: number
  /** Maximum matching passage length. Defaults to 400 characters. */
  passage: number
  /** Default character budget for `expand`. Unlimited by default. */
  expand: number
  /** Maximum accepted content length. Defaults to `Infinity`. Longer writes fail. Split them with `inPieces`. */
  longest: number
  /** Initial candidates per requested slot. Defaults to 4. A wider pool can change freshness ranks and hurt results. */
  candidates: number
  /**
   * Default recall distance and normal expansion cap. Defaults to 2. Three hops can reach most of a connected
   * memory.
   */
  hops: number
  /** Number of vector neighbors considered for links and novelty on write. Defaults to 12. */
  nearest: number
  /** Minimum semantic similarity for update suggestions. Defaults to 0.6. */
  alike: number
  /** Recent entries provided to the annotator for context. Defaults to 8. */
  recent: number
  /** Known subject names provided to the annotator. Defaults to 24. */
  known: number
  /** Entries below this retention count as faded. Default pruning threshold is 0.05. */
  faded: number
  /** Embedding and relinking batch size. Defaults to 32. */
  batch: number
}

/** Default numeric limits from Lyntai for .NET. Override fields individually in `MemoryOptions.sizes`. */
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
