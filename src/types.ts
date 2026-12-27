/** `associative` competes and fades; `authoritative` never fades, and is always returned whole. */
export type Grade = 'associative' | 'authoritative'

export interface MemoryWrite {
  /** Whose memory this is. Nothing is ever read, linked or superseded across two of them. */
  taskKey: string
  /** A division inside the task, such as a topic or a conversation. */
  scope: string
  /**
   * The words. The same words in the same scope are one entry, and writing them again refreshes it. Once it has ended, or when
   * the write speaks of another time than it held, they are a new entry, which holds from now unless it says otherwise. One that only a dream
   * has put away is itself again.
   */
  content: string
  /**
   * Which happening these words are, such as the id of a message. Words with one stand beside the same words without it. Words with
   * `by`, `at` or `story` are a happening without it: said by another, at another time or in another story they are another entry.
   */
  occurrence?: string
  /**
   * What sort of entry it is, in a word of your own: `promise`, `feeling`, `recipe`. The same words of another kind are another entry, and so they are
   * without it: `amend` says more of an entry without telling its words again.
   * It is treated as any other, unless `openMemory` was told otherwise.
   */
  kind?: string
  /** Who said it. */
  by?: string
  /** When it was said or happened. */
  at?: Date
  /** Where the words can be read again: a file, a conversation, the id of a message. A line in it, or a page, is yours to keep in `metadata`. */
  source?: string
  /** The name of the one thing going on that it belongs to, which `retrace` brings back whole. `stories` tells the names in use. */
  story?: string
  /** What you want to say beside the words, such as how it seemed to you. Told with them, and never searched. */
  note?: string
  /**
   * The entries it came from: what was said, for a summary; what caused it, for a feeling; where it showed, for a habit. One that was deleted for having been
   * replaced can be named still, and is told as what stands in its place.
   */
  from?: number[]
  /**
   * Something to come back to: `followUps` brings it by itself until another entry supersedes it or it is ended. From a day on, such as
   * `2026-03-02` by the clock of this computer, from a `Date`, or at any time with `true`. It is an entry of its own beside an event told in
   * the same words.
   */
  followUp?: string | Date | true
  /** Other wordings it is found by, such as how somebody may ask for it. Replaced whole when given again. */
  foundBy?: string[]
  /** What a recall shows of the entry. The start of the content when left out. */
  headline?: string
  /** `associative` when left out. */
  grade?: Grade
  /** Yours to read back, whatever else you know of it and whatever you call it. Replaced whole when given again, and taken away by `{}`. */
  metadata?: Record<string, string>
  /** When it began to hold in the world, which need not be when it was written. What replaces another holds from `at`, else from now. */
  validFrom?: Date
  /** When it stopped holding. */
  validTo?: Date
  /** The entries this one replaces. They end where it starts, and stay readable as history. */
  supersedes?: number[]
  /** What this entry has to do with others, as the writer knows it. */
  links?: MemoryLink[]
}

/**
 * What can be said of an entry later, by its id: all that a write states beside the words, but for what sort of entry it is, how it is tied to others and
 * when it held.
 */
export type Amendment = Pick<MemoryWrite, 'taskKey' | 'by' | 'at' | 'source' | 'story' | 'note' | 'foundBy' | 'headline' | 'grade' | 'metadata'>

export interface MemoryLink {
  to: number
  /** Reads from the entry to its target, such as `reminds-of`, `disputes` or `amends`. It ends neither of them. */
  kind: string
  symmetric?: boolean
}

export interface WriteResult {
  id: number
  /** Whether it can be found by meaning. False without an `embedder`, or when it failed: `reindex` makes up for it. */
  embedded: boolean
  /** Whether the model said what it is about, be it nothing. False without `ask`, for what stands `beside`, or when it failed: writing it again asks again. */
  annotated: boolean
}

/**
 * How an entry's memory is read.
 *
 * `lookup` finds and changes nothing. `wander` finds, then follows every tie from what it found. Without a lens, a recall
 * also brings what is tied to what it found, and what it returns is remembered better for having been used.
 */
export type Lens = 'lookup' | 'wander'

/** `current` reads what holds now, a date what held then, `history` everything. */
export type Reading = 'current' | 'history' | Date

/** How much of an entry to return beside its headline: nothing, the passage that matched, or all of it. */
export type Detail = 'headline' | 'matching' | 'full'

export interface MemoryQuery {
  taskKey: string
  /**
   * Where to look: every scope of the task when left out. What is found may be tied to an entry of another scope, which then
   * comes as well; only `lens: 'lookup'` stays inside.
   */
  scope?: string
  /** What was used or written last when left out. */
  query?: string
  /**
   * Finds the entries of this kind alone, wherever they stand, as `lookup` does. What a dream made of several entries is of kind `dream`,
   * what it noted of two of them of kind `dream-note`.
   */
  kind?: string
  /** Leaves out the entries for which this is not true. */
  where?: Where
  /** 10 when left out. */
  limit?: number
  /** `headline` when left out: a recall is a cheap index, and `expand` opens an entry. */
  detail?: Detail
  /** The longest passage `matching` returns: 400 characters when left out. */
  passageLength?: number
  /** Leaves out what does not fit in so many characters, though never the first entry or an authoritative one. */
  charBudget?: number
  /** `current` when left out. */
  validity?: Reading
  lens?: Lens
  /** Who says what comes first, for this one. */
  ranking?: Ranking
}

/**
 * Who says what comes first when somebody asks, and by what. By name:
 *
 * - `even`, when left out: the rule alone, where the words and the meaning count the same.
 * - `words`: the words count twice. What they put in front stays there, and fewer answers are found on the whole. For names, numbers and quotations.
 * - `meaning`: the meaning counts twice. More is found that was asked for in other words, and some of what the words had in front falls back.
 * - `model`: a language model looks at the best the rule has found and says which of them answer. By far the most came first with it. It is a call for every
 *   question, and the recall waits for it.
 *
 * Or a function of yours says it in place of the model; or `RankingOptions` say all of it in numbers. What a recall says of it goes before what `openMemory`
 * was told, and what it leaves out is as told there. Where nothing is asked, only the rule counts.
 */
export type Ranking = 'even' | 'words' | 'meaning' | 'model' | Decide | RankingOptions

/**
 * Says which of these answer the question, by their ids and the best first; an empty list where none does. Whoever is not named comes after. When it fails,
 * or names none that it was shown, `onModelError` is told, and the rule stands. What `where` hides is not told here either.
 */
export type Decide = (asked: { query: string; found: RankedEntry[] }) => Iterable<number> | Promise<Iterable<number>>

/** An entry as it is put to whoever decides, in the order of the rule. What is `authoritative` is not, and has its places whatever is said. */
export interface RankedEntry extends MemoryEntry {
  /** The whole content, or the stretch that matches where that is longer than `passageLength`. */
  passage: string
  /** Its place by its words, and by its meaning. Missing where it was not found so. */
  places: { words?: number; meaning?: number }
}

/**
 * An entry is found by its words, and with an `embedder` by its meaning; how fresh it is and how near by its ties counts too, but for `lookup`. Each of these
 * gives it a place, and a place is worth the more the better it is.
 */
export interface RankingOptions {
  /** 1 when left out, as each of the four. Twice as much as another counts for twice as much; 0 has no say in the order. */
  words?: number
  meaning?: number
  fresh?: number
  near?: number
  /**
   * How much the first places by words and by meaning are worth beside the later ones: a place is worth `1 / (k + place)`. With a small `k` what is first by
   * either stays in front. With a large one what both find comes first, though neither has it near the front. 5 when left out, and 60 without an `embedder`.
   */
  k?: number
  /**
   * How many entries that may be told are looked at for being near in meaning: 20 when left out, or fewer where few are asked for. More are no better by themselves: with a large `k`
   * they were mostly worse, since more was found by both.
   */
  nearest?: number
  /**
   * Where `wander` starts when it is asked something: at the `best` answer, which is what `lookup` puts first, when left out. At `fresh`, what comes first once it
   * counts as well how fresh it is: for a memory that is mostly asked for what was used or written lately.
   */
  wanderFrom?: 'best' | 'fresh'
  /** Who has the last word: the `rule` that all of the above make, when left out; a `model`; or a function of yours. */
  by?: 'rule' | 'model' | Decide
  /** The model: the memory's own `ask` when left out. */
  ask?: Ask
  /**
   * What its word is worth. `first` when left out: whom it names comes first, in its order, and the others after. `vote`: it counts as much as the words do, or the
   * meaning, which costs little where it is right and saves something where it guesses. `only`: whom it does not name is left out, but for what is
   * `authoritative`.
   */
  verdict?: 'first' | 'vote' | 'only'
  /** How many of the best it is shown: 20 when left out; and how much of each: 400 characters. With 120 of long entries it did more harm than good. */
  shown?: number
  passageLength?: number
}

export interface StoryName {
  name: string
  entries: number
  /** When the first and the latest of them happened. */
  first: Date
  latest: Date
}

export interface ExpandOptions {
  /** How many ties away to go: 1 when left out, 2 at most. */
  hops?: number
  detail?: 'headline' | 'full'
  charBudget?: number
  validity?: Reading
  lens?: Lens
  /** Shows only the entries of which this is true. When it is not true of the one opened, what lies behind that comes all the same. */
  where?: Where
  /** Follow these kinds of tie only. */
  kinds?: string[]
  /** Find nothing when the entry belongs to another task. */
  taskKey?: string
}

/**
 * What is known of an entry, however it was found. `where`, `fades`, `weight` and `quietDays` are given one, and may go by any of it.
 */
export interface MemoryEntry {
  id: number
  headline: string
  content: string
  grade: Grade
  /** Missing where the writer gave none. `dream` or `dream-note` when a dream wrote it. */
  kind?: string
  metadata?: Record<string, string>
  occurrence?: string
  scope: string
  /** When it was first written here, which need not be when it was said. */
  written: Date
  /** The days it was said, or showed in the entries it came from, such as `2026-03-02`: on how many it came up, and since when. */
  days: string[]
  by?: string
  at?: Date
  source?: string
  story?: string
  note?: string
  /**
   * There where a dream put it in the place of several, and these did not all say the same beside their words: what each of them said. No `source` or
   * `note` that is told here is said of the whole. A key of yours is as well, where no other had it otherwise.
   */
  parts?: Part[]
  /** There while it is still to be followed up: from which day on, and when it was last brought up. */
  followUp?: { from?: Date; raised?: Date }
  /** There when a dream wrote it. */
  dream?: DreamMark
  validity?: Validity
  /** Goes up when the entry itself changes, never because it was read or said again. */
  revision: number
}

/** What an entry said beside its words, in whose place another stands now, where that does not say the same. It may be deleted since. */
export interface Part {
  id: number
  /** Who said it, and in what story, where that was said or corrected later, so that it is not one for all. */
  by?: string
  story?: string
  at?: Date
  source?: string
  note?: string
  /** What it had under keys of yours that others had not, or had otherwise. */
  metadata?: Record<string, string>
}

/**
 * Which entries you want to see, wherever it can be given: one it is not true of is not told, neither as an item nor in what is told of
 * another, such as `earlier` or `from`. It hides an entry and bars no way: what lies behind it, by a tie or in a story, is still reached, also
 * from one that you name or that alone matches. It has to answer at once.
 */
export type Where = (entry: MemoryEntry) => boolean

/** When a fact held. An entry whose writer stated none of this has no validity, and always holds. */
export interface Validity {
  from?: Date
  /** The first instant it no longer held. */
  end?: Date
  supersededBy?: number
  endedReason?: string
}

/** The way that led to an entry nothing in the query named. */
export interface Reach {
  steps: number
  /** The entry the way began at. Missing, as `from` is, where `where` does not show it. */
  origin?: number
  /** The entry before this one, and the tie between them. */
  from?: number
  kind: string
  weight: number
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
  /** 0 to 1, by place among what the words matched, or by nearness in meaning. 0 for what a tie or a subject brought. */
  relevance: number
  /** 0 to 1: how well it is still remembered. */
  retrievability: number
  /** How many ties it has. */
  degree: number
  /** The entries it came from, and which of them were corrected or ended since: it may be worth another look then. One of these may be deleted by now. */
  from?: number[]
  changed?: number[]
  /** What it took the place of, and what that had, the latest first. In a recall and an `expand`. */
  earlier?: Earlier[]
  /** What a writer said this entry has to do with others of the same recall. */
  links?: { to: number; kind: string }[]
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
}

export interface DreamMark {
  /** For `undoDream`. */
  id: number
  direction: string
  what: DreamFinding['what']
  /** Not all of it is said in what it came from. */
  hunch?: true
  /**
   * One of the entries it was made from is over, or was taken back with the dream that wrote it, or its own dream was; and it is told all the same, for
   * nothing else tells what was deleted for it. `changed` names what is over where that is still there. No dream reads it.
   */
  kept?: true
  form?: DreamFinding['form']
  general?: true
  reason?: string
}

export interface MemoryRecall {
  /** What a dream made, when it matches, comes before the entries it was made from, and is left out once one of those has changed. */
  items: MemoryItem[]
  /**
   * Of each kind that stands beside the items, those that match the query or came from one of the items, the best first. They take no
   * place among the items and move none.
   */
  beside: MemoryItem[]
  /**
   * Whom the one with the last word on the order has named, a `model` or a function of yours, the best first: they answer, in its opinion, also those there was no
   * place for among the items; and none does when it is empty. Missing where nobody has decided: since nobody was asked, or it failed, or all it had named are said
   * otherwise by now. Then the rule has them as if nobody had been asked. With a recall that has it, these alone are remembered better for being found.
   */
  named?: number[]
}

/** The entries of one thing that went on, in the order they happened, each whole and whether or not it still holds. */
export interface Story {
  /** Missing where entries came from one another and none names a story. */
  name?: string
  items: MemoryItem[]
  /** How many more there are, past the `limit`. */
  more: number
}

export interface RetraceQuery {
  taskKey: string
  /** What it was about: words of any of its entries, or its name. */
  query?: string
  /** Any entry of it, such as one a walk came upon. */
  id?: number
  /** The most entries to return: all when left out. What matched stays, then how each story ended, its own entries, and the nearest of the rest. */
  limit?: number
  /** Shows only the entries of which this is true: `(entry) => entry.story !== undefined` keeps to what names its story. */
  where?: Where
  /** Follows these kinds of `links` into other stories as well, such as a `reminds-of` of your own. They come after. */
  links?: string[]
}

export interface FollowUpQuery {
  taskKey: string
  scope?: string
  /** 10 when left out. */
  limit?: number
  /** Leaves out the entries for which this is not true. */
  where?: Where
  /** How long one that was `raised` is left alone, for all or for each: 3 when left out, which is a guess. 0 brings it back every time, `Infinity` never again. */
  quietDays?: number | ((entry: MemoryEntry) => number)
  /** Also those whose day has not come, and those left alone. */
  all?: boolean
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

export interface MemorySource {
  scope: string
  /** Missing for the entries that name none. */
  source?: string
  entries: number
  /** When the latest of them was said, or written where it does not say. */
  latest: Date
}

export interface DreamOptions {
  taskKey: string
  scope?: string
  /** What you call this way of dreaming. Each reads the memory for itself, and what it wrote carries the name. `default` when left out. */
  direction?: string
  /** What it is for and what to leave out, in words for the model. */
  wants?: string
  /**
   * In what words the model is asked: `full` when left out, those of the .NET library's seventh dream, for they were measured. `brief` asks for
   * a few entries of a sentence or two, which were easier to find, but lost more and came with far fewer links.
   */
  wording?: 'full' | 'brief'
  /** The model that dreams: the memory's own `ask` when left out. */
  ask?: Ask
  /**
   * How each finding is checked against the words it came from, by a call of its own. `soft` when left out: what contradicts them, or says
   * of one thing what they say of another, is left out; what says more than they do is a `hunch`; a detail may be missing. `strict` goes
   * statement by statement, and leaves out as well what puts several into one and loses what any of them said. `false` asks nobody: a call
   * less, and more is put together, but nothing tells a guess from what was said, and a correction ends nothing by itself.
   */
  check?: false | 'soft' | 'strict'
  /** The model that checks: the one that dreams when left out. */
  checkedBy?: Ask
  /** What it may read, asked of every entry that holds now but those dreams wrote. All that stands among the items when left out. No model is told of what it hides by another entry either. */
  where?: Where
  /** The most entries it reads at once, 40 when left out, of so many characters together, 32000 when left out. A longer entry is never read. */
  entries?: number
  characters?: number
  /** Which end of what is unread to read: in turn when left out, the newest first. */
  end?: 'newest' | 'oldest'
}

/**
 * What a dream hands back: an `entry` that says several in one; a `link` between two; or a `correction`, where the second entry it
 * comes from overturned the first.
 */
export interface DreamFinding {
  what: 'entry' | 'link' | 'correction'
  /** With the `brief` wording, that of a link ends in a line after `→`: what the dream suggests to do with it, which nobody said. */
  text: string
  /** What the model called an entry: a `rule` for the next time, a `topic` that sums up, or a `merge` of what was said more than once. */
  form?: 'rule' | 'topic' | 'merge'
  /** The model holds this rule to be lasting and general. */
  general?: true
  /** Why, where the entries give a reason. */
  reason?: string
  /** The entries it comes from. */
  from: number[]
  /**
   * Not all of it is said there. A correction has it when nobody checked it: accepted so, it is noted beside both entries and ends neither.
   * Take it off once you have looked at the two yourself.
   */
  hunch?: true
  /** Entries of earlier dreams that it was built on. When one of them is taken back, it goes as well, and is dreamt anew. */
  builtOn?: number[]
  /** An entry of an earlier dream that this one replaces. */
  replaces?: number
}

/** Plain data, to look through now or later. Nothing is written before `acceptDream`. */
export interface Dream {
  id: string
  taskKey: string
  scope?: string
  direction: string
  /** Take out what you do not want. */
  found: DreamFinding[]
  /** The entries it read for the first time. None are left when it is empty. */
  read: number[]
  /**
   * In which version it was told of each entry, by whom, on what day, in what story and with what note. What rests on one that is said otherwise by the time it is accepted is not written, and
   * that one is read again; nor is what says a name that nobody says any more.
   */
  versions?: Record<string, string>
  /** How many are left once this one is accepted. */
  unread: number
}

export interface AcceptOptions {
  /**
   * What becomes of the entries a new one was made from. `keep` when left out: they stay, to be found as before and opened from the new
   * one, which read best when that was measured. `replace`: they end as if the new one had superseded them. It
   * takes the place of those alone that it can stand for, of the same scope, kind, story and speaker, and says what any of them alone had to say, but
   * for what they say differently. A `hunch` takes none, nor does one of which a part holds only until a day. Neither deletes; `forget` does.
   */
  originals?: 'keep' | 'replace'
}

export interface UndoOptions {
  taskKey: string
  /** Takes back these entries of the dream alone, such as a hunch that was wrong. They stay as history, and do not come back in the same words. */
  only?: number[]
  /** Why, to be read in that history. */
  reason?: string
}

export interface DreamResult {
  /** For `undoDream`. */
  id: number
  /** What was written. A finding is not when one of its entries was replaced, ended or forgotten since it was read. */
  entries: number[]
  /**
   * Those of them that do not count as it stands, since another finding of this dream overturned what they were made of, or they overturn one
   * another. What they would have put away is there, and the next dream reads it again. Taking back what stands against them has them count.
   */
  overruled: number[]
  /**
   * With `originals: 'replace'`, the entries whose place is taken now. `forget` deletes them, now or later, and nothing is told less for it, nor of what you say of them
   * until then, if you name all of them together. But an entry named alone that is told by itself again meanwhile, also if it is the only one here, is one whose words are to be
   * nowhere.
   */
  replaced: number[]
}

export interface UndoResult {
  /** Whether all of it is undone: nothing was missing for it, and nothing had to stay. */
  whole: boolean
  /** Entries that were deleted since, and cannot come back. */
  missing: number[]
  /**
   * Entries that are told all the same, for nothing else tells what was deleted for them: of this dream, or of another. Each says so in its `dream`, by
   * which `only` takes it back as well.
   */
  kept: number[]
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
