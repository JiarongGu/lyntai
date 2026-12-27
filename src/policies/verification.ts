// Who may look at what was found before it is returned, and say which of it answers. Nobody does unless you put somebody here: finding waits for no model, and what
// takes thinking is done at night, by a dream. The place is kept for a memory that is worth the wait.

export interface Verify {
  /** Says which of these answer, by their ids, the best first; none is an answer too. Nothing where it has no opinion: then all is as if it had not been asked. */
  judge(asked: { query: string; found: { id: number; headline: string; content: string; relevance: number }[] }): Promise<Iterable<number> | undefined>
  /** How many of the best it is shown for each entry that was asked for: 4 when left out. A weak judge does harm with so many. */
  depth?: number
  /**
   * What its word is worth. `first` when left out: what it names comes before all else. `vote`: it counts like one more signal, which costs less where it is wrong. `only`: what
   * it does not name is left out, but for what is authoritative.
   */
  verdict?: 'first' | 'vote' | 'only'
}
