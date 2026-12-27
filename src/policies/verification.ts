// Optional verification runs before paging and adds latency to text queries.

export interface Verify {
  /** Return selected IDs in order, an empty iterable for no answer, or `undefined` to abstain. */
  judge(asked: { query: string; found: { id: number; headline: string; content: string; relevance: number }[] }): Promise<Iterable<number> | undefined>
  /** Ordinary candidates shown per requested result. Defaults to 4. A weak judge can do worse with more candidates. */
  depth?: number
  /**
   * `'first'` promotes selected entries by default. `'vote'` combines the two orders. `'only'` excludes unselected
   * ordinary results. Authoritative slots are separate.
   */
  verdict?: 'first' | 'vote' | 'only'
}
