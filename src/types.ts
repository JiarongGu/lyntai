// What an application writes and reads. What it can put in the place of a part of the memory is in `policies/`.

/** `associative` competes and fades; `authoritative` never fades, and is always returned whole. */
export type Grade = 'associative' | 'authoritative'

export interface MemoryWrite {
  /** Whose memory this is. Nothing is ever read, linked or superseded across two of them. */
  taskKey: string
  /** A division inside the task, such as a topic or a conversation. */
  scope: string
  /**
   * The words. The same words in the same scope are one entry, and writing them again refreshes it. Once it has ended, or when
   * the write speaks of another time than it held, they are a new entry, which holds from now unless it says otherwise.
   */
  content: string
  /**
   * Which happening these words are, such as the id of a message. Words with one stand beside the same words without it. Words with
   * `by`, `at` or `story` are a happening without it: said by another, at another time or in another story they are another entry.
   */
  occurrence?: string
  /** What sort of entry it is, in a word of your own: `promise`, `feeling`, `recipe`. The same words of another kind are another entry. */
  kind?: string
  /** Who said it. */
  by?: string
  /** When it was said or happened. */
  at?: Date
  /** Where the words can be read again: a file, a conversation, the id of a message. A line in it, or a page, is yours to keep in `metadata`. */
  source?: string
  /** The name of the one thing going on that it belongs to. */
  story?: string
  /** What you want to say beside the words, such as how it seemed to you. Told with them, and never searched. */
  note?: string
  /** The entries it came from: what was said, for a summary; what caused it, for a feeling. */
  from?: number[]
  /**
   * It is made out of the entries it is `from`, by a model, say, and is nobody's word. So it is told only for as long as all of these hold and are
   * said as they were then, it comes before them where both are found, or `lookup` tells them in its place, and it goes when one of them is forgotten.
   */
  derived?: true
  /** Other wordings it is found by, such as how somebody may ask for it. Replaced whole when given again. */
  foundBy?: string[]
  /** Something to look at again later, in a text of your own that the memory never reads. `due` finds what has one, and `confirm` says that you looked. */
  recheck?: string
  /** What a recall shows of the entry. The start of the content when left out. */
  headline?: string
  /** `associative` when left out. */
  grade?: Grade
  /** Yours to read back, whatever else you know of it. Replaced whole when given again, and taken away by `{}`. */
  metadata?: Record<string, string>
  /**
   * What is said of it only where these words are new. Where they are held already, what was said of them stays. For whoever puts the same on all that it writes, such as a tool that a model calls: said once more,
   * nothing that you had noted of an entry is written over, and one that must not be forgotten stays one.
   */
  ifNew?: Pick<MemoryWrite, 'grade' | 'metadata' | 'headline' | 'note' | 'recheck'>
  /** When it began to hold in the world, which need not be when it was written. What replaces another holds from `at`, else from now. */
  validFrom?: Date
  /** When it stopped holding. */
  validTo?: Date
  /** The entries this one replaces. They end where it starts, and stay readable as history. */
  supersedes?: number[]
  /**
   * Why it replaces them, where somebody said so. It is told with them, to whoever finds this one, in `earlier`; and never searched. Left out when they are replaced once more by it, what was
   * said before stays.
   */
  reason?: string
  /** What this entry has to do with others, as the writer knows it. */
  links?: MemoryLink[]
}

/** What can be said of an entry later, by its id and without its words. What is stated replaces what was, and the rest stays. */
export type Amendment = Pick<MemoryWrite, 'taskKey' | 'by' | 'at' | 'source' | 'story' | 'note' | 'foundBy' | 'headline' | 'grade' | 'metadata'>

export interface MemoryLink {
  to: number
  /** Reads from the entry to its target, such as `reminds-of`, `disputes` or `amends`. It ends neither of them. */
  kind: string
  symmetric?: boolean
  /** A program saw it, such as a dream, and it is nobody's word. Once somebody states the same tie it is theirs, with what they say of it and no longer what the program did. */
  derived?: true
  /** What the two have to do with one another, in words. */
  note?: string
}

/** What the writer of another entry said that one has to do with this. It is the word of that writer, and no finding. */
export interface MemoryLinkedBy {
  from: number
  kind: string
  note?: string
}

export interface WriteResult {
  id: number
  /** Whether it can be found by meaning. False without an `embedder`, or when it failed: `reindex` makes up for it. */
  embedded: boolean
  /** Whether it was said what the entry is about, be it nothing. False without `annotate`, or when that failed: writing it again asks again. */
  annotated: boolean
}

/**
 * What a recall tells where it finds an entry that was `derived` from others: the entry `itself`; or its `sources` in its place, the words it was made of in the end; or `nothing`: then it comes
 * to nothing by what was derived either, be it an entry or a tie, and a walk goes along none of these. It stands for its sources itself where none of them can be told here: they are gone, in another scope, or of a kind that is kept apart or was not asked for. One
 * that `where` hides is there all the same, and is not told in other words.
 */
export type DerivedAs = 'itself' | 'sources' | 'nothing'

/** `current` reads what holds now, a date what held then, `history` everything. */
export type Reading = 'current' | 'history' | Date

/** How much of an entry to return beside its headline: nothing, the passage that matched, or all of it. */
export type Detail = 'headline' | 'matching' | 'full'

/** Which entries you want to see: one it is not true of is not told. It bars no way: what lies behind such a one, by a tie, is still reached. */
export type Where = (entry: MemoryEntry) => boolean

export interface MemoryQuery {
  taskKey: string
  /**
   * Where to look: every scope of the task when left out. What is found may be tied to an entry of another scope, which then
   * comes as well; only `lens: 'lookup'` stays inside.
   */
  scope?: string
  /** What was used or written last when left out. */
  query?: string
  /** These entries alone, also where they are kept `apart`. Read as `lookup` does, unless you name a lens. */
  kind?: string
  where?: Where
  /** `sizes.page` when left out, which is 10. `Infinity` for all there are. */
  limit?: number
  /** `headline` when left out: a recall is a cheap index, and `expand` opens an entry. */
  detail?: Detail
  /** The longest passage `matching` returns: `sizes.passage` when left out, which is 400 characters. */
  passageLength?: number
  /** Leaves out what does not fit in so many characters, though never the first entry or an authoritative one. */
  charBudget?: number
  /** `current` when left out. */
  validity?: Reading
  /**
   * How the memory is read. `lookup` finds and changes nothing, and hands out what was said in the place of what was `derived` from it. `wander` finds, then `expand` and `walk` follow every tie from there. Without a
   * lens a recall also brings what is tied to what it found, and what it returns is remembered better for having been used. Or one of your own.
   */
  lens?: string
  /** Finds by these channels alone, by their names, such as `['words']`: then no model is asked for what the question means. */
  channels?: string[]
  /** One of the `rankings` you gave to `openMemory`, by its name, for this recall alone. */
  ranking?: string
  /** What to tell where something `derived` is found, for this recall alone. `sources` for `lookup` when left out, else `itself`. */
  derived?: DerivedAs
  /** Tells in `candidates` what else was found, and why it is not among the items; and how near in meaning each of them is. */
  explain?: boolean
}

export interface ExpandOptions {
  /** How many ties away to go: 1 when left out, and `sizes.hops` at most, which is 2. */
  hops?: number
  detail?: 'headline' | 'full'
  charBudget?: number
  validity?: Reading
  where?: Where
  lens?: string
  /** Follow these kinds of tie only. */
  kinds?: string[]
  /** Find nothing when the entry belongs to another task. */
  taskKey?: string
  /** False where a program opens it by itself, and nobody chose it: then it is not remembered better for that. */
  chosen?: boolean
  /** The way that led you to it, the item's `reach`: with `learning.walked` the last tie of it weighs more for that. */
  via?: Reach
}

/** What is known of an entry, however it was found. */
export interface MemoryEntry {
  id: number
  taskKey: string
  scope: string
  headline: string
  content: string
  grade: Grade
  kind?: string
  metadata?: Record<string, string>
  occurrence?: string
  /** When it was first written here, which need not be when it was said. */
  written: Date
  /** The days it was said, or showed in the entries it came from, such as `2026-03-02`: on how many it came up, and since when. */
  days: string[]
  by?: string
  at?: Date
  source?: string
  story?: string
  note?: string
  derived?: true
  /** It is of a kind that a recall tells only when it is asked for that kind. */
  apart?: true
  recheck?: string
  /** When you last looked at it, by `confirm`. */
  confirmed?: Date
  validity?: Validity
  /** Goes up when the entry itself changes, never because it was read or said again. */
  revision: number
}

/** When a fact held. An entry whose writer stated none of this has no validity, and always holds. */
export interface Validity {
  from?: Date
  /** The first instant it no longer held. */
  end?: Date
  supersededBy?: number
  /** Why it was ended or replaced, where somebody said so. */
  endedReason?: string
}

/** The way that led to an entry nothing in the query named: from another that was found, or from the derived one in whose place it stands. */
export interface Reach {
  steps: number
  /** The entry the way began at. */
  origin: number
  /** The entry before this one, and the tie between them. */
  from: number
  kind: string
  weight: number
  /** What was said of that tie. */
  note?: string
}

export interface Passage {
  text: string
  /** Where it begins in the content, and how long the whole content is. */
  start: number
  contentLength: number
}

export interface MemoryItem extends Omit<MemoryEntry, 'content'> {
  /** There when asked for with `detail: 'full'`, when authoritative, and on the entry an `expand` opened. */
  content?: string
  /** What matched, with `detail: 'matching'`. Missing when the words of the query are not in the content. */
  passage?: Passage
  /** 0 to 1: how much of the query's words the entry holds, a rare word counting for more. It says nothing of meaning. */
  score?: number
  /** 0 to 1, by place among what the words matched, or by nearness in meaning. 0 for what a tie or a subject brought; that of the derived entry for a source that stands in its place. */
  relevance: number
  /** 0 to 1: how well it is still remembered. */
  retrievability: number
  /** How many ties it has. */
  degree: number
  /** The entries it came from, and which of them ended or are said otherwise since: it may be worth another look then. */
  from?: number[]
  changed?: number[]
  /** What it took the place of, and what that had, the latest first. */
  earlier?: Earlier[]
  /** The other wordings it is found by. There where the item has its content. */
  foundBy?: string[]
  /** What a writer said this entry has to do with others of the same answer. */
  links?: MemoryLink[]
  /** And what the writers of these said that theirs have to do with this one, such as that one `disputes` it. A tie that was stated both ways is among the `links`. */
  linkedBy?: MemoryLinkedBy[]
  reach?: Reach
}

/** An entry that another took the place of. */
export interface Earlier {
  id: number
  headline: string
  /** There where the item itself has its content. */
  content?: string
  /** When it was said, or written where nobody says, and when it stopped holding. */
  at: Date
  end: Date
  /** Why it gave way, as whoever replaced or ended it put it. Missing where nobody said. */
  reason?: string
}

export interface MemoryRecall {
  items: MemoryItem[]
  /**
   * Of a recall, by which channels it was looked for. One that is missing was not asked, failed, or had nothing to go by: without `meaning` nobody looked for the meaning of the question, and that
   * nothing was found by it says nothing.
   */
  channels?: string[]
  /** With `verify`, whether any of what was found answers. Missing where nobody judged that. */
  answered?: boolean
  /** With `explain`, all that was found, in the order it was put in. */
  candidates?: RecallCandidate[]
}

export interface RecallCandidate {
  id: number
  headline: string
  /** Its place in each channel that has an opinion of it. */
  places: Record<string, number>
  /** What each of these made of it in a measure of its own, 0 to 1. Of `meaning` that is how near it is: where that is low for all of them, nothing close is known. How low is low, your embedder says. */
  measures: Record<string, number>
  hop: number
  /**
   * `cut` by the limit, and `budget` by the characters; `unanswering` where whoever looked at it did not name it, and only what is named is told; `sources` where what it was made of stands in its
   * place; `outside` what does not hold in this reading; `dropped` by the ranking. What `where` hides is not named at all, nor what was derived from that where its sources would stand in its place.
   */
  outcome: 'returned' | 'cut' | 'budget' | 'unanswering' | 'sources' | 'outside' | 'dropped'
  /** With `verify`, whether it was said to answer. Missing where nobody was shown it. */
  verified?: boolean
}

export interface WalkOptions {
  /** How many of what the last step found to open next: 3 when left out. */
  seedsPerStep?: number
  /** How many ties away each of them is opened: 1 when left out. */
  hops?: number
  /** The most entries to hold: twice what the recall returned when left out. */
  maxItems?: number
  /** Chooses what to open next in place of the first few found. What you choose is remembered better for it. */
  choose?: (step: WalkStep) => Iterable<MemoryItem>
}

export interface WalkStep {
  /** 1 is the recall itself. */
  number: number
  /** All that is held so far, and what this step added. */
  items: MemoryItem[]
  newItems: MemoryItem[]
  /** How many entries held as headlines this step opened. */
  opened: number
}

/** Which entries `entries` goes through. All that is stated has to be so. */
export interface EntriesQuery {
  taskKey: string
  ids?: number[]
  scope?: string
  /** In these very words: whether you have told it already. */
  content?: string
  kind?: string
  /** The happening its writer named: whether it is held already, ended or not. */
  occurrence?: string
  story?: string
  source?: string
  /** Under each of these keys the value given. */
  metadata?: Record<string, string>
  where?: Where
  /** `history` when left out. */
  validity?: Reading
}

export interface AroundOptions {
  /** How many before it and how many after it: 3 when left out. */
  before?: number
  after?: number
  /** Shows only the entries of which this is true, and counts no others. */
  where?: Where
  /** Find nothing when the entry belongs to another task. */
  taskKey?: string
}

export interface DueQuery {
  taskKey: string
  scope?: string
  /** What was looked at since then is left out. All that has a `recheck` when left out. */
  since?: Date
  where?: Where
  /** The most to tell: all when left out. */
  limit?: number
}

/** A tie as somebody stated it, or the memory made it. */
export interface MemoryTie {
  from: number
  to: number
  kind: string
  weight: number
  note?: string
  /** Nobody has stated it, but a program saw it. */
  derived?: true
}

export interface MemorySource {
  scope: string
  /** Missing for the entries that name none. */
  source?: string
  entries: number
  /** When the latest of them was said, or written where it does not say. */
  latest: Date
}

/** An entry a write may be a new version of, for the writer to confirm. */
export interface UpdateCandidate {
  item: MemoryItem
  byWords: boolean
  byMeaning: boolean
}

export interface MemoryCounts {
  entries: number
  authoritative: number
  /** Faded so far that `prune` is about them. */
  faded: number
  links: number
  subjects: number
}

export interface Embedder {
  /**
   * The name of the model. Vectors of two models cannot be compared, so change it whenever the model changes; then `reindex`
   * embeds again what is stored.
   */
  model: string
  /** Turns each text into a vector. Some models take what is stored and what is asked differently. */
  embed: (texts: string[], role: 'document' | 'query') => Promise<ArrayLike<number>[]>
}

/** Has a language model answer, in words. */
export type Ask = (prompt: { system: string; user: string }) => Promise<string>

/** Something that a language model can be given to call: plain data and a function, for whatever runs your model. */
export interface Tool {
  name: string
  /** What the model is told of it. */
  description: string
  /** What it takes, as a JSON schema. */
  parameters: { type: 'object'; properties: Record<string, unknown>; required?: string[] }
  /** Takes what the model gave, as an object or as the text of one, and gives the text the model is told. What cannot be done is said there, as an `error` it can act on. */
  run(given: unknown): Promise<string>
}
