import { randomUUID } from 'node:crypto'
import { deletedOf, goingWith, retired, settle, withoutDreams, wordOf, type Claim } from './claims.ts'
import { agePast, continued, faded, retrievability, salienceOf, tickOf, type Burst } from './decay.ts'
import { byModel } from './deciding.ts'
import { checked, correctable, dreamPrompt, findingsIn, nextReading, versionOf } from './dream.ts'
import { admits, changedOf, daysOf, entryOf, headlineOf, itemOf, wantedBy, whenOf, within, withEarlier, withoutHidden, withTies, type Telling } from './items.ts'
import { matcherOf, openingOf } from './matching.ts'
import { commonOf, dayOf, followUpIn, happeningOf, isDreamt, keptAs, listIn, markOf, metadataOf, occurrenceOf, overAs, overIn, partAnew, saidIn, sourceKeys, standsFor, statedBy } from './notes.ts'
import { measured, placesOf, placesReserved, rank, rankingOf, votesOf, widened, type Candidate, type Place, type Votes } from './ranking.ts'
import { retrace, storyNames } from './retrace.ts'
import { namesOf, narrow, pairsIn, piecesOf, says } from './search-terms.ts'
import { orderKinds, ownKinds, Store, timeText, type About, type Hit, type Neighbour, type Node, type Seed } from './store.ts'
import { names, subjectPrompt, subjectsIn } from './subjects.ts'
import type {
  AcceptOptions, Amendment, AroundOptions, Ask, Decide, Dream, DreamFinding, DreamOptions, DreamResult, Embedder, ExpandOptions, FollowUpQuery, Lens, MemoryCounts, MemoryEntry,
  MemoryItem, MemoryQuery, MemoryRecall, MemorySource, MemoryWrite, RankedEntry, Ranking, RankingOptions, Reach, Reading, RetraceQuery, Story, StoryName, UndoOptions, UndoResult, UpdateCandidate, Validity, WalkOptions, WalkStep, Where, WriteResult,
} from './types.ts'
import { walk } from './walk.ts'

const defaultLimit = 10
const defaultPassage = 400
const maxHops = 2
/** Below this an entry counts as faded. */
const fadedFloor = 0.05
/** Candidates read for each entry asked for. Where some are not to be told more are read, until there are as many that are. */
const candidatesPerItem = 4
/** How many entries a topic may be near to in meaning, for the stories they belong to. */
const maxCandidates = 1000
/** How many entries in a row that are not to be shown an `expand` passes through on its way. */
const mostPassed = 20
/** As good as all of them, where SQLite wants a number. */
const everyOne = 1e9
/**
 * Asked in spaceless text, an entry that holds less of the question than this share of what the best one holds is not ranked by
 * it. The words of asking cannot be told from the others there, and so many entries hold one that they would bury the best.
 */
const leastShare = 0.25
/** How many of a recall's entries are tied to one another for having been found together. */
const recalledTogether = 5
/** How near in meaning two entries are to be tied, how many neighbours a write looks at, and a recall. */
const resembling = 0.6
const nearestToWrite = 6
const nearestToQuery = 20
/** How many of the best somebody else than the rule is shown, to say which of them answer. */
const shownToDecide = 20
/** Of one subject: how many entries a write is tied to, and how many a query that names it brings. */
const tiedBySubject = 3
const broughtBySubject = 5
const embeddedAtOnce = 32
/**
 * How many entries of a kind go beside the items of a recall where the application does not say: enough to show that there are some, few
 * enough to be read with every answer.
 */
const besideItems = 3
const day = 24 * 60 * 60 * 1000

/** Only `wander` follows these. */
const wanderedOnly = [...orderKinds, 'dreamt']

interface Way {
  /** How many ties away a recall itself goes, and an expansion may go. */
  recallHops: number
  expandHops: number
  without: string[]
  /** Whether one step takes the strongest ties of all kinds together, or of each kind. */
  together: boolean
  /** Whether a subject the query names brings what is about it. */
  subjects: boolean
  ages: boolean
  learns: { recall: boolean; expand: boolean }
}
const plain: Way = {
  recallHops: maxHops, expandHops: maxHops, without: wanderedOnly, together: true, subjects: true, ages: true,
  learns: { recall: true, expand: true },
}
const lenses: Record<Lens, Way> = {
  lookup: { ...plain, recallHops: 0, expandHops: 0, subjects: false, ages: false, learns: { recall: false, expand: false } },
  wander: { ...plain, recallHops: 0, without: ['resembles'], together: false, subjects: false, learns: { recall: false, expand: true } },
}

export interface MemoryOptions {
  /**
   * Which memory of the file to use: several can share one file, and none sees another's entries. `memory` when left out. What it keeps for itself stands
   * under its name with `/own` after it.
   */
  engine?: string
  /** Finds entries by meaning, and ties those that resemble one another. */
  embedder?: Embedder
  /** Says what each entry is about, and ties those about the same thing. Asked once for every write. */
  ask?: Ask
  /**
   * Kinds of entry that stand beside the items of a recall, and how many of each at most. They take no place among the items, change
   * nothing in their order and bury nothing; `kind` still finds them all. For what goes with a fact and is none, such as a feeling. `false`
   * puts a kind among the items, where those you do not name are.
   *
   * What a dream made of several entries is of kind `dream` and stands among the items, before what it was made from: of the ways that were
   * measured, answers were best with this one. `dream: 3` puts it beside. What a dream noted of two entries, a link or a correction, is of
   * kind `dream-note` and stands beside, three at most. The file keeps where a kind stands, for a program that opens it without saying.
   */
  beside?: Record<string, number | false>
  /**
   * How fast entries fade, for all or for each: 1 when left out, 0.5 half as fast, 0 never. Fading lowers an entry's rank; only `prune`
   * deletes for it.
   */
  fades?: number | ((entry: MemoryEntry) => number)
  /**
   * How much each entry weighs when a recall puts what it found in order: 1 when left out. What is found at two places is close, so 1.1
   * lifts an entry by some six places, and 2 puts it before nearly all others. With an `embedder` the first places are further apart, see `ranking`: what
   * stood tenth came to the sixth place by 1.1 and to the first by 2, and by `lookup` to the ninth and the third.
   */
  weight?: (entry: MemoryEntry) => number
  /** Who says what comes first when somebody asks, and by what: `even`, a rule, when left out. A recall may say otherwise for itself. */
  ranking?: Ranking
  /** The metadata key that names a conversation, so that `wander` can follow one. What was ended in it is only passed in `history`. */
  threadKey?: string
  /**
   * Whether `close` scrubs the file when something was forgotten in it: always when left out, `false` never, or by how large the file is, such as
   * `(bytes) => bytes < 100e6`. It takes about a second for each 100 MB, on the thread that calls it. What `close` leaves is not lost sight of: the file
   * says so, and `scrub` does it at a time that suits you, or the next `close` that may.
   */
  scrubOnClose?: boolean | ((bytes: number) => boolean)
  /** Told when a model function failed, or one of yours that ranks, and the memory went on without it. A warning of the process when left out. */
  onModelError?: (error: unknown, during: 'embed' | 'ask' | 'rank') => void
  /** What time it is, for tests. */
  now?: () => Date
}

/**
 * Opens the memory kept in a SQLite file, which may be your application's own, and makes what is missing. A path such as `file:memory.db?mode=ro` opens it for
 * reading alone: then what is missing is made up in memory, nothing is written, and what would write fails.
 */
export function openMemory(path: string, options: MemoryOptions = {}): Memory {
  const { engine = 'memory', beside = {}, fades } = options
  for (const [kind, most] of Object.entries(beside)) if (most !== false && !(most === Infinity || (Number.isInteger(most) && most >= 0))) throw new RangeError(`beside: ${kind} is neither false nor how many`)
  if (typeof fades === 'number') measured('fades', fades)
  deciderIn(rankingOf(options.ranking), options.ask)
  return new Memory(new Store(path, engine, new Map(Object.entries(beside).map(([kind, most]) => [kind, most !== false]))), options)
}

export class Memory {
  readonly #store: Store
  readonly #options: MemoryOptions
  #burst: Burst | undefined

  constructor(store: Store, options: MemoryOptions) {
    this.#store = store
    this.#options = options
  }

  /** Closes the file. If something was forgotten in it, now or before, by this process or another, it scrubs it first, unless `scrubOnClose` says no. */
  close(): void {
    const { scrubOnClose = true } = this.#options
    this.#store.close(typeof scrubOnClose === 'function' ? scrubOnClose : () => scrubOnClose)
  }

  /**
   * Wipes what is left of what was forgotten: SQLite overwrites what is deleted, but a few letters may stay where a row had been before it was moved. The file is
   * written anew for that, which takes about a second for each 100 MB, and others cannot write meanwhile. Does nothing if nothing was forgotten since the
   * last time.
   *
   * True when not a letter is left, in the file or in the `-wal` file beside it. False when another process kept it from that for five seconds, or there
   * was no room: then try again later. Refuses a file in which a table of yours has rows without an `INTEGER PRIMARY KEY`, for these may get other numbers,
   * unless you have run `VACUUM` since.
   */
  async scrub(): Promise<boolean> {
    return this.#store.scrub()
  }

  /**
   * Stores an entry, or refreshes the one already in these words. What is refused is refused whole: nothing is written.
   *
   * The entry is in the file before a model is asked. This resolves when the models have answered, and what they say was added.
   */
  async remember(write: MemoryWrite): Promise<WriteResult> {
    const { taskKey, scope, content, kind, validFrom, validTo } = write
    if (!content.trim()) throw new TypeError('content is blank')
    notBlank(write, ['occurrence', 'kind', 'by', 'source', 'story'])
    if (write.followUp === '') throw new RangeError('followUp is blank')
    if (isDreamt(kind)) throw new RangeError(`kind '${kind}' is for what a dream wrote; name yours otherwise`)
    if (validFrom && validTo && validTo < validFrom) throw new RangeError('validTo is before validFrom')
    const { ask } = this.#options, standing = this.#store.standingOf(kind)
    const asked = ask && !standing ? this.#promptFor(write) : undefined
    const now = this.#now()
    const replaced = [...new Set(write.supersedes)], from = [...new Set(write.from)]
    // what stands beside the items buries nothing that was known
    const burst = standing ? this.#burst : continued(this.#burst, now)
    const { id, cues } = this.#store.transaction(() => {
      const start = startOf(write, now, this.#store.some(replaced))
      const sources = from.map((source) => this.#meant(source, taskKey))
      const open = write.followUp ? this.#sameMatter(write, from, now) : undefined
      const identity = { taskKey, scope, content, kind, occurrence: open?.occurrence ?? occurrenceOf(write) }
      const same = this.#store.inWords(identity)
      const held = this.#heldAs(same, start, validTo, now)
      if (write.followUp && !open && same.length > 0) throw new Error(`the follow-up '${write.occurrence}' is over; under another occurrence it is open again`)
      if (held && from.includes(held.id)) throw new RangeError(`entry ${held.id} cannot come from itself`)
      const anew = held && this.#anew(taskKey, held.metadata, metadataOf(write, held.metadata), now)
      const id = this.#store.keep({
        ...write,
        ...identity,
        standing,
        days: daysWith(write, sources, held, now),
        // said again without a day, it waits for the day it had
        recheck: write.followUp && !(open && write.followUp === true) ? markOf(write.followUp) : undefined,
        metadata: metadataOf(write, held?.metadata, { ...overAs({ ...overIn(held?.metadata), ...this.#store.overOf(from, now) }), ...anew }),
        derivedHeadline: write.grade === 'authoritative' ? content : headlineOf(content),
        // what replaces another, or comes back after it had ended, does not reach back before it
        validFromIfUnset: replaced.length > 0 || (same.length > 0 && held === undefined) ? start : undefined,
        now,
        tick: standing || !burst ? apart : tickOf(burst),
      }, held?.id)
      if (anew) this.#store.unreadBy(taskKey, id)
      if (anew || (held && (validFrom || validTo))) settle(this.#store, now, { over: [id] })
      if (replaced.length > 0) this.#supersede(id, replaced, taskKey, now)
      this.#derive(id, from, !standing)
      for (const { to, kind, symmetric } of write.links ?? []) this.#link(this.#own(id, taskKey), to, { kind, symmetric })
      if (!standing) {
        this.#order(id, this.#store.before(id, taskKey, { scope }), 'follows', 'precedes')
        const key = this.#options.threadKey, value = key && write.metadata?.[key]
        if (value) this.#order(id, this.#store.before(id, taskKey, { key, value }), 'follows-in-thread', 'precedes-in-thread')
      }
      const cues = this.#keepCues({ ...identity, id, standing }, write.foundBy, now)
      return { id, cues: held ? [...cues, ...this.#passOn(id, write.foundBy, now)] : cues }
    })
    this.#burst = burst

    const [vector, subjects, wordings] = await Promise.all([
      this.#embed(content, 'document'),
      asked && this.#orWithout('ask', async () => subjectsIn(await ask!(asked.prompt))),
      cues.length > 0 ? this.#vectors(cues.map((c) => c.content), 'document') : undefined,
    ])
    const added = (vector || subjects) && this.#store.attempt(() => {
      wordings?.forEach((v, i) => this.#store.keepVector(cues[i]!.id, this.#options.embedder!.model, v))
      const sure = asked && subjects && this.#stillSaid(taskKey, subjects, asked)
      return this.#add(id, vector, sure) && { all: sure?.length === subjects?.length }
    })
    return { id, embedded: Boolean(added) && vector !== undefined, annotated: Boolean(added) && subjects !== undefined && (added as { all: boolean }).all }
  }

  /**
   * Says more of an entry, by its id and without its words: a note, a source, other wordings it is found by. What is stated replaces what was said of it
   * before, and the rest stays. It has not come up again for that, nor is it fresher; and what has ended stays so.
   *
   * `by`, `at`, `story` and `source` tell one happening from another in the same words, unless the write named an `occurrence`. So it is refused to say
   * what makes of the entry one that is there already.
   */
  async amend(id: number, { taskKey, ...stated }: Amendment): Promise<void> {
    notBlank(stated, ['by', 'source', 'story'])
    const now = this.#now()
    const cues = this.#store.transaction(() => {
      const node = this.#own(id, taskKey), { scope, content, kind, standing } = node, stands = metadataOf(stated, node.metadata), anew = this.#anew(taskKey, node.metadata, stands, now), metadata = stands && { ...stands, ...anew }
      const occurrence = happeningOf(node.occurrence, node.metadata, metadata), identity = { taskKey, scope, content, kind, occurrence }, isAnother = occurrence !== node.occurrence
      const [same] = isAnother ? this.#store.inWords(identity) : []
      if (same) throw new RangeError(`entry ${same.id} says this already, in the same words`)
      // the day it was written stood for the day it was said, for as long as nobody told that
      const days = stated.at && [...new Set([...daysOf(node).filter((day) => day !== dayOf(whenOf(node))), dayOf(stated.at)])].sort()
      this.#store.amend(id, { ...stated, metadata, days, now }, isAnother ? identity : undefined)
      const cues = this.#keepCues({ ...identity, id, standing }, stated.foundBy, now)
      if (anew) this.#store.unreadBy(taskKey, id), settle(this.#store, now, { over: [id] })
      // a dream ends nothing that is authoritative
      const { claims } = stated.grade === 'authoritative' ? wordOf(this.#store, id) : { claims: [] }
      if (claims.length > 0) settle(this.#store, now, { struck: claims })
      return [...cues, ...this.#passOn(id, stated.foundBy, now)]
    })
    const vectors = cues.length > 0 ? await this.#vectors(cues.map((c) => c.content), 'document') : undefined
    if (vectors) this.#store.attempt(() => vectors.forEach((v, i) => this.#store.keepVector(cues[i]!.id, this.#options.embedder!.model, v)))
  }

  /**
   * What an entry notes when it is now said to be by another, of another time or in another story than it was: what a dream made of it before went by that.
   * Nothing where that was not told, or there never was a dream.
   */
  #anew(taskKey: string, before: Node['metadata'], after: Node['metadata'], now: Date): Record<string, string> | undefined {
    const [was, is] = [saidIn(before), saidIn(after ?? before)]
    const differs = [[was.by, is.by], [was.at?.getTime(), is.at?.getTime()], [was.story, is.story]].some(([one, other]) => one !== undefined && one !== other)
    return differs && this.#store.hasDreams(taskKey) ? { 'said.anew': JSON.stringify({ after: this.#store.last(), at: timeText(now) }) } : undefined
  }

  /**
   * What is said of an entry later is said of what a dream has put in its place as well, and of what stands in the place of that: so it stays when the entry is
   * deleted for being told there. Gives the other words that are new.
   */
  #passOn(id: number, foundBy: string[] | undefined, now: Date): { id: number; content: string }[] {
    const node = this.#store.node(id)!, found: { id: number; content: string }[] = []
    for (let at = id; ;) {
      const by = this.#store.held(at)!.supersededBy
      if (by === undefined || !this.#store.claims('about', at).some((c) => c.what === 'placed' && c.by === by)) return found
      const { gone, metadata } = this.#store.held(by)!, teller = this.#store.node(by)
      if (!gone) this.#store.keepMetadata(by, partAnew(metadata, node, this.#store.claims('entry', by).filter((c) => c.what === 'placed').map((c) => c.about)))
      if (teller && foundBy) found.push(...this.#keepCues(teller, [...this.#store.cuesOf([by]), ...foundBy], now))
      at = by
    }
  }

  #keepCues(entry: Parameters<Store['keepCues']>[0], foundBy: string[] | undefined, now: Date): { id: number; content: string }[] {
    return foundBy ? this.#store.keepCues(entry, [...new Set(foundBy.map((w) => w.trim()).filter(Boolean))], now) : []
  }

  /** Finds what the query matches and what is tied to it, best first, as headlines unless asked for more. */
  async recall(query: MemoryQuery): Promise<MemoryRecall> {
    return (await this.#find(query)).recall
  }

  /** A recall, and what matches as well but is not to be shown, the best first, for a walk to go on from. */
  async #find(query: MemoryQuery): Promise<{ recall: MemoryRecall; behind: number[] }> {
    const way = query.kind ? lenses.lookup : wayOf(query.lens)
    whole('limit', query.limit)
    const ranking = rankingOf(this.#options.ranking, query.ranking), decide = deciderIn(ranking, this.#options.ask)
    if ((query.limit ?? defaultLimit) <= 0) return { recall: { items: [], beside: [] }, behind: [] }
    const vector = query.query?.trim() ? await this.#embed(query.query, 'query') : undefined
    const decided = decide && query.query?.trim() ? await this.#decided(query, way, vector, ranking, decide) : undefined
    const { recall, used, behind } = this.#store.reading(() => this.#read(query, way, vector, ranking, decided))
    // what was found is worth having, though another process should keep the file from learning that it was used
    if (way.learns.recall) this.#store.attempt(() => this.#learn(used), 100)
    return { recall, behind }
  }

  /**
   * Has somebody else than the rule say which of the best that were found answer. Nothing where nothing was found, nobody answered, or the answer fits none of
   * these. The file is not held meanwhile, so what was `gathered` is of use only as long as nobody wrote to it.
   */
  async #decided(query: MemoryQuery, way: Way, vector: Float32Array | undefined, ranking: RankingOptions, decide: Decide): Promise<Decided | undefined> {
    const { shown = shownToDecide, passageLength = defaultPassage } = ranking, said = query.query!
    const { gathered, stamp, found } = this.#store.reading(() => {
      const now = this.#now(), { gathered, others, wanted } = this.#ordered(query, way, vector, ranking, now, { wide: true })
      const best = others.slice(0, shown), matcher = matcherOf(said, best.map((c) => c.node))
      return { gathered, stamp: this.#store.stamp(), found: withoutHidden(this.#store, best.map(({ node, places }): RankedEntry => {
        const { content } = node, at = (by: Place['by']) => places.find((place) => place.by === by)?.at
        const passage = content.length <= passageLength ? content : matcher?.passage(content, passageLength)?.text ?? openingOf(content, passageLength)
        return { ...entryOf(node, now), passage, places: { words: at('words'), meaning: at('meaning') } }
      }), new Map(best.map((c) => [c.id, c.node])), wanted) }
    })
    if (found.length === 0) return undefined
    const revisions = new Map(found.map((entry) => [entry.id, entry.revision]))
    const named = await this.#orWithout('rank', async () => {
      const answer = await decide({ query: said, found }) as unknown
      if (answer === null || typeof answer !== 'object' || !(Symbol.iterator in answer)) throw new Error('whoever decides what comes first gave no list of ids')
      const all = [...new Set(answer as Iterable<number>)], known = all.filter((id) => revisions.has(id))
      if (all.length > 0 && known.length === 0) throw new Error('whoever decides what comes first named none of those that were shown')
      return known
    })
    return named && { gathered, stamp, named, revisions }
  }

  /**
   * Whom somebody has named of those shown, but for those that are over or said otherwise by now: it had judged what was said before. Nothing where that is all of
   * them, for then it has judged nothing that is there.
   */
  #namedStill({ named, revisions }: Decided, { taskKey, validity = 'current' }: MemoryQuery, now: Date): number[] | undefined {
    if (named.length === 0) return named
    const { held } = this.#heldOn(taskKey, validity, now), there = new Map(this.#store.some(named).filter(held).map((n) => [n.id, n.revision])), still = named.filter((id) => there.get(id) === revisions.get(id))
    return still.length > 0 ? still : undefined
  }

  /**
   * What a recall finds, the best first; what is authoritative apart, for it has places of its own. `decided` is what somebody else than the rule has said, who
   * sees so many, however few are asked for: `wide`.
   */
  #ordered(query: MemoryQuery, way: Way, vector: Float32Array | undefined, ranking: RankingOptions, now: Date, { decided, wide = decided !== undefined }: { decided?: Decided; wide?: boolean } = {}) {
    const { validity = 'current', query: said = '' } = query, { verdict = 'first', shown = shownToDecide } = ranking, { named = [] } = decided ?? {}
    const limit = Math.min(query.limit ?? defaultLimit, everyOne), wanted = wantedBy(query.where, now)
    const { held, since } = this.#heldOn(query.taskKey, validity, now), reads = (node: Node) => held(node) && wanted(node)
    const most = wide ? Math.max(limit, Math.ceil(shown / candidatesPerItem)) : limit
    const gathered = decided && decided.stamp === this.#store.stamp() ? decided.gathered : this.#gather(query, way, most, vector, reads, ranking, now), admitted = gathered.filter((c) => reads(c.node))
    const behind = gathered.filter((c) => c.relevance > 0 && !wanted(c.node) && held(c.node)).sort((a, b) => b.relevance - a.relevance).map((c) => c.id)
    // who asks for what dreams wrote, or for history, sees what no longer rests on anything as well
    const stale = !isDreamt(query.kind) && validity !== 'history' ? this.#stale(admitted.map((c) => c.node), now) : new Set<number>()
    const found = admitted.filter((c) => !stale.has(c.id))
    if (verdict === 'vote') for (const [i, id] of named.entries()) found.find((c) => c.id === id)?.places.push({ by: 'verdict', at: i + 1 })
    const votes = votesOf(ranking, vector !== undefined || (verdict === 'vote' && named.length > 0)), ranked = this.#dreamsFirst(this.#ranked(found, way.ages, votes, now))
    // a way that starts at what answers best led further, with dreams and without, in all that was measured
    const best = way === lenses.wander && said.trim() && ranking.wanderFrom !== 'fresh' ? this.#dreamsFirst(this.#ranked(found, false, votes, now)) : []
    // authoritative entries have places kept for them, after the others, and leave room for what else was found
    const [authoritative, ordinary] = [true, false].map((exact) => {
      const isOne = (c: Found) => (c.node.grade === 'authoritative') === exact, first = best.find(isOne), own = ranked.filter(isOne)
      return first ? [first, ...own.filter((c) => c !== first)] : own
    }) as [Found[], Found[]]
    const chosen = verdict === 'vote' ? [] : named.flatMap((id) => ordinary.find((c) => c.id === id) ?? [])
    return { gathered, authoritative, others: [...new Set([...chosen, ...ordinary])], chosen, found, behind, limit, wanted, reads, since }
  }

  #read(query: MemoryQuery, way: Way, vector: Float32Array | undefined, ranking: RankingOptions, decided: Decided | undefined): { recall: MemoryRecall; used: Node[]; behind: number[] } {
    const { detail, query: said = '' } = query, now = this.#now(), named = decided && this.#namedStill(decided, query, now)
    // where nobody decides, or none of them answers, the rule has them as if nobody had been asked
    const { authoritative, others: all, chosen, found, behind, limit, wanted, reads, since } = this.#ordered(query, way, vector, ranking, now, named?.length ? { decided: { ...decided!, named } } : {})
    const others = named && ranking.verdict === 'only' ? chosen : all
    const reserved = placesReserved(authoritative.length, others.filter((c) => c.hop === 0).length, limit, authoritative.some((c) => c.places.length > 0))
    const page = [...others.slice(0, limit - reserved), ...authoritative.slice(0, reserved)]
    const beside = query.kind === undefined ? this.#beside(query, page.map((c) => c.node), vector, reads, now, ranking) : []
    const matcher = matcherOf(said, [...found.map((c) => c.node), ...beside])
    const itemsOf = (all: { node: Node; relevance?: number; reach?: Reach }[]) => all.map(({ node, relevance, reach }) => ({
      ...since(this.#item(node, now, { full: detail === 'full', relevance, reach })),
      score: matcher ? matcher.score(node) : undefined,
      passage: matcher && detail === 'matching' ? matcher.passage(node.content, query.passageLength ?? defaultPassage) : undefined,
    }))
    const recall = this.#told(itemsOf([...page, ...beside.map((node) => ({ node }))]), wanted, query.charBudget, [...page.map((c) => c.node), ...beside], page.length, now)
    const told = page.map((c) => c.node).filter((n) => recall.items.some((i) => i.id === n.id))
    return named ? { recall: { ...recall, named }, used: told.filter((n) => named.includes(n.id)), behind } : { recall, used: told, behind }
  }

  /**
   * Whether an entry is told of the time that is asked about. Of a day before a dream put it in the place of others, it is where one of those held then
   * whose words are gone: it tells these now, and says since when that one held.
   */
  #heldOn(taskKey: string, validity: Reading, now: Date): { held: (node: Node) => boolean; since: (item: MemoryItem) => MemoryItem } {
    const holds = (its: Validity | undefined) => admits(validity, its, now), before = validity instanceof Date ? this.#store.tellingOn(taskKey, validity) : undefined
    return {
      held: (node) => holds(node.validity) || before?.has(node.id) === true,
      since: (item) => (before?.has(item.id) && !holds(item.validity) ? { ...item, validity: { ...item.validity, from: before.get(item.id) } } : item),
    }
  }

  /** The first `own` of the items, and what stands beside them, which has only the room that is left. */
  #told(items: MemoryItem[], wanted: (node: Node) => boolean, budget: number | undefined, nodes: Node[], own: number, now: Date): MemoryRecall {
    const main = new Set(items.slice(0, own).map((i) => i.id))
    const told = withTies(this.#store, within(budget, withEarlier(this.#store, items, wanted)), new Map(nodes.map((n) => [n.id, n])), now, ownKinds, wanted)
    return { items: told.filter((i) => main.has(i.id)), beside: told.filter((i) => !main.has(i.id)) }
  }

  #ranked(found: Found[], ages: boolean, votes: Votes, now: Date): Found[] {
    const { weight } = this.#options
    if (weight) for (const c of found) c.weight = measured('weight', weight(entryOf(c.node, now)))
    return rank(found, ages, votes, (c) => c.weight)
  }

  /** Puts what a dream made, where it matches, before the first of what it was made from, unless the application weighs it less. */
  #dreamsFirst(ranked: Found[]): Found[] {
    const dreams = ranked.filter((c) => c.node.kind === 'dream' && c.places.length > 0)
    if (dreams.length === 0) return ranked
    const sources = this.#store.sources(dreams.map((d) => d.id)), madeOf = new Map<number, Found[]>()
    for (const dream of dreams) for (const { id } of sources.get(dream.id) ?? []) madeOf.set(id, [...(madeOf.get(id) ?? []), dream])
    return [...new Set(ranked.flatMap((c) => [...(madeOf.get(c.id) ?? []).filter((dream) => dream.weight >= c.weight), c]))]
  }

  /**
   * Those of these entries that a dream wrote from something that has changed since, or to tell of a correction, when the entry it ended tells that. And
   * those that were put to rest, of whatever day it is asked, and whatever kind they are of: what they were made of tells of that day.
   */
  #stale(nodes: Node[], now: Date): Set<number> {
    const dreamt = nodes.filter((n) => isDreamt(n.kind)), sources = dreamt.length > 0 ? this.#store.sources(dreamt.map((n) => n.id)) : new Map()
    const isAtRest = ({ metadata }: Node) => metadata?.['dream.out'] !== undefined && !metadata['dream.kept']
    return new Set([...nodes.filter(isAtRest), ...dreamt.filter((n) => (n.metadata?.['dream.what'] === 'correction' && !n.metadata['dream.hunch']) || changedOf(sources.get(n.id) ?? [], now).length > 0)].map((n) => n.id))
  }

  /** How well an entry is still remembered, at the speed the application has it fade at. */
  #remembered(node: Node, now: Date): number {
    return node.grade === 'authoritative' ? 1 : retrievability({ ...node, age: node.age * this.#pace(node, now) })
  }

  #pace(node: Node, now: Date): number {
    const { fades = 1 } = this.#options
    return typeof fades === 'number' ? fades : measured('fades', fades(entryOf(node, now)))
  }

  #item(node: Node, now: Date, how: Telling): MemoryItem {
    return itemOf(node, this.#remembered(node, now), now, how)
  }

  /** Of each kind that stands beside the items, what came from these entries or matches the query, the best first. */
  #beside(query: Pick<MemoryQuery, 'taskKey' | 'scope' | 'query' | 'lens' | 'validity'>, items: Node[], vector: Float32Array | undefined, reads: (node: Node) => boolean, now: Date, ranking: RankingOptions): Node[] {
    const { taskKey, scope, query: said, lens } = query
    return this.#store.besideKinds(taskKey).flatMap((kind) => {
      const most = Math.min(this.#options.beside?.[kind] || (this.#options.beside?.[kind] === undefined ? besideItems : 0), everyOne)
      if (most === 0) return []
      const window = most * candidatesPerItem, admits = (n: Node) => reads(n) && (lens !== 'lookup' || scope === undefined || n.scope === scope)
      const sight = this.#sight(admits), matched = said?.trim() ? this.#byWords(taskKey, scope, said, window, kind, sight).filter((s) => s.matched && admits(s)) : []
      const best = matched.reduce((weight, s) => Math.max(weight, s.wordWeight!), 0)
      const channels: Record<Exclude<Place['by'], 'verdict'>, Node[]> = {
        words: matched.filter((s) => s.wordWeight! >= best / 2),
        meaning: vector ? this.#alike(vector, taskKey, scope, window, kind, sight).filter((s) => s.relevance >= resembling) : [],
        ties: widened(window, (few) => this.#store.neighbours(items.map((n) => n.id), taskKey, { kinds: ['led-to'], perKind: few, total: few, of: kind }), admits),
      }
      const found = new Map<number, Found>()
      for (const [by, channel] of Object.entries(channels) as [Place['by'], Node[]][]) {
        for (const [i, node] of channel.filter(admits).entries()) {
          if (!found.has(node.id)) found.set(node.id, this.#foundOf(node, 0, 0, now))
          found.get(node.id)!.places.push({ by, at: i + 1 })
        }
      }
      const ranked = this.#ranked([...found.values()], true, votesOf(ranking, vector !== undefined), now).map((c) => c.node), stale = query.validity === 'history' ? new Set<number>() : this.#stale(ranked, now)
      return ranked.filter((n) => !stale.has(n.id)).slice(0, most)
    })
  }

  /**
   * Opens one entry in full, whether or not it still holds, followed by what it is tied to. By the number of one that was deleted for having been replaced,
   * what stands in its place. Nothing when there is no such entry.
   */
  async expand(id: number, options: ExpandOptions = {}): Promise<MemoryRecall> {
    return this.#open(id, options, wayOf(options.lens).learns.expand)
  }

  #open(id: number, options: ExpandOptions, learns: boolean): MemoryRecall {
    const { recall, used } = this.#store.reading(() => this.#expand(id, options))
    if (learns && used.length > 0) this.#store.attempt(() => this.#learn(used), 100)
    return recall
  }

  /**
   * Looks back on what went on: the whole of each story a topic or an entry belongs to, in the order it happened, the best match's
   * first. An entry that names no story comes with what it came from and what it led to. What belongs together is yours to say: by `story`
   * and `from` in a write, by a `link` of kind `same-story` later, by `where` when you look. Changes nothing.
   */
  async retrace(query: RetraceQuery): Promise<Story[]> {
    const { taskKey } = query
    whole('limit', query.limit)
    const vector = query.id === undefined && query.query?.trim() ? await this.#embed(query.query, 'query') : undefined
    return this.#store.reading(() => {
      const now = this.#now(), alike = () => (vector ? this.#nearest(vector, taskKey, undefined, maxCandidates) : []).filter((n) => n.score >= resembling).map((n) => n.id)
      return retrace(this.#store, query.id === undefined ? query : { ...query, id: this.#store.nodeFor(query.id)?.id ?? query.id }, alike, now).map(({ name, nodes, more }) => ({ name, items: this.#whole(nodes, now, query.where), more }))
    })
  }

  /**
   * What was said around an entry, in its order and whole, with the entry itself among it: in the conversation `threadKey` names, else in
   * its `source`, else in its scope. Whether or not it still holds. Changes nothing.
   */
  async around(asked: number, { before = 3, after = 3, where, taskKey }: AroundOptions = {}): Promise<MemoryItem[]> {
    whole('before', before)
    whole('after', after)
    return this.#store.reading(() => {
      const node = this.#store.nodeFor(asked)
      if (!node || (taskKey !== undefined && taskKey !== node.taskKey)) return []
      const { id } = node, now = this.#now(), { threadKey } = this.#options, key = threadKey && keptAs(threadKey), thread = key && node.metadata?.[key], { source } = saidIn(node.metadata)
      const places = [...(thread ? [{ keys: [key], value: thread }] : []), ...(source ? [{ keys: sourceKeys, value: source }] : [])]
      // a source that holds nothing else is the message itself, and says nothing of what was around it
      let said = places.map((by) => this.#store.saidWhere(node.taskKey, by)).find((all) => all.some((e) => e.id !== id))
        ?? this.#store.saidWhere(node.taskKey, { scope: node.scope })
      if (!said.some((e) => e.id === id)) said = [...said, { ...node, text: node.content }]
      const order = said.map((e) => ({ id: e.id, at: whenOf(e).getTime() })).sort((a, b) => a.at - b.at || a.id - b.id).map((e) => e.id), at = order.indexOf(id)
      const wanted = wantedBy(where, now), sees = (ids: number[]) => (where ? this.#store.some(ids).filter(wanted).map((n) => n.id) : ids)
      const seen = new Set(where ? sees(order) : order), [earlier, later] = [order.slice(0, at).filter((i) => seen.has(i)), order.slice(at + 1).filter((i) => seen.has(i))]
      const shown = [...earlier.slice(Math.max(earlier.length - before, 0)), ...(seen.has(id) ? [id] : []), ...later.slice(0, after)]
      const nodes = new Map(this.#store.some(shown).map((n) => [n.id, n]))
      return this.#whole(shown.map((i) => nodes.get(i)!), now, where)
    })
  }

  /** The names stories have, the one last added to first: the name to use again for the same one. */
  async stories(taskKey: string, { where }: { where?: Where } = {}): Promise<StoryName[]> {
    return this.#store.reading(() => storyNames(this.#store, taskKey, where, this.#now()))
  }

  /**
   * The follow-ups whose day has come, without a question. One that was never brought up is first, by its day; then the one left alone the
   * longest. A day agreed on after it was brought up comes before the quiet. Changes nothing: only you know whether one was really brought up, and say so with `raised`.
   */
  async followUps({ taskKey, scope, limit = defaultLimit, where, quietDays = 3, all = false }: FollowUpQuery): Promise<MemoryItem[]> {
    whole('limit', limit)
    const now = this.#now(), quietFor = (node: Node) => measured('quietDays', typeof quietDays === 'number' ? quietDays : quietDays(entryOf(node, now)), Infinity) * day
    return this.#store.reading(() => {
      const due = this.#openMatters(taskKey, scope, now).filter(wantedBy(where, now))
        .map((node) => ({ node, from: followUpIn(node.recheck)!.from?.getTime(), raised: node.raised?.getTime() }))
        .filter(({ node, from, raised }) => all || (!(from! > now.getTime()) && (raised === undefined || from! > raised || raised + quietFor(node) <= now.getTime())))
        .sort((a, b) => Number(a.raised !== undefined) - Number(b.raised !== undefined)
          || (a.raised ?? a.from ?? Infinity) - (b.raised ?? b.from ?? Infinity) || a.node.id - b.node.id)
      return this.#whole(due.slice(0, limit).map((d) => d.node), now, where)
    })
  }

  /** Notes that a follow-up was brought up, so that it is left alone for a while. False when it is over, or was never one. */
  async raised(id: number, { taskKey }: { taskKey: string }): Promise<boolean> {
    const now = this.#now()
    return this.#store.transaction(() => {
      const node = this.#own(id, taskKey)
      const open = followUpIn(node.recheck) !== undefined && admits('current', node.validity, now)
      if (open) this.#store.raise(id, now)
      return open
    })
  }

  /** Where the entries that hold now come from, by scope and by `source`, and when the latest of each was said: how recent an answer can be. */
  async sources(taskKey: string, scope?: string): Promise<MemorySource[]> {
    return this.#store.reading(() => this.#store.origins(taskKey, scope, this.#now()))
  }

  /**
   * Has a model read what was written since the last dream of this direction, beside what is nearest to it, and says what it hands back.
   * It reads one part and asks once or twice; dream again until `read` is empty. Changes nothing, and fails when the model does.
   */
  async dream(options: DreamOptions): Promise<Dream> {
    const { taskKey, scope, direction = 'default', wants, wording = 'full', ask = this.#options.ask, check = 'soft', checkedBy = ask, characters = 32_000 } = options
    if (!ask) throw new Error('there is no model to dream with')
    if (check !== false && check !== 'soft' && check !== 'strict') throw new RangeError(`check: '${check}' is neither false nor 'soft' nor 'strict'`)
    if (!direction.trim()) throw new TypeError('direction is blank')
    if (wording !== 'full' && wording !== 'brief') throw new RangeError(`wording: '${wording}' is neither 'full' nor 'brief'`)
    if (options.entries !== undefined && !(options.entries >= 2)) throw new RangeError('a dream reads two entries at least')
    const reading = this.#store.reading(() => nextReading(this.#store, options, this.#now()))
    const prompt = dreamPrompt(reading, wants, wording)
    const proposed = prompt ? findingsIn(await ask(prompt), reading).filter((f, _, all) => !this.#dreamtBefore(taskKey, all).has(f.text)) : []
    const found = check ? await checked(checkedBy!, check, proposed, reading, characters)
      : proposed.map((f) => (f.what === 'correction' ? { ...f, hunch: true as const } : f))
    return { id: randomUUID(), taskKey, ...(scope === undefined ? {} : { scope }), direction, found, read: reading.read, unread: reading.unread,
      versions: Object.fromEntries(reading.rows.map(({ node }) => [node.id, versionOf(node)])) }
  }

  /**
   * Writes what a dream found, as entries of their own, and notes what it read, so that the next one reads on. With nothing left in
   * `found` it notes that alone. A correction ends the entry it overturns, as `supersedes` does, unless it is still a `hunch`; every other
   * entry stays as it is, unless `originals` says otherwise. What a dream wrote before in the same words is not written again.
   *
   * What rests on an entry that was said otherwise since the dream read it is not written, and is read again; and where one of those it read was deleted since, neither is
   * what says a word that nobody else does.
   */
  async acceptDream({ id: key, taskKey, scope, direction, found, read, versions = {} }: Dream, { originals = 'keep' }: AcceptOptions = {}): Promise<DreamResult> {
    if (originals !== 'keep' && originals !== 'replace') throw new RangeError(`originals: '${originals}' is neither 'keep' nor 'replace'`)
    const now = this.#now()
    const { id, written, overruled, replaced } = this.#store.transaction(() => {
      const record = { taskKey, scope: scope ?? '', content: direction, occurrence: `dream/${key}`, standing: 'dreaming' as const, derivedHeadline: '', now, tick: apart }
      if (this.#store.inWords(record).length > 0) throw new Error('this dream was accepted before')
      const id = this.#store.keep(record, undefined)
      const named = (f: DreamFinding) => [...f.from, ...(f.builtOn ?? []), ...(f.replaces === undefined ? [] : [f.replaces])]
      const nodes = new Map(this.#store.some([...found.flatMap(named), ...Object.keys(versions).map(Number)]).map((n) => [n.id, n]))
      const isAsRead = (entry: number) => versions[entry] === undefined || (nodes.has(entry) && versionOf(nodes.get(entry)!) === versions[entry])
      const unsaid = Object.keys(versions).every((entry) => nodes.has(Number(entry)) || this.#store.held(Number(entry))) ? new Set<DreamFinding>() : this.#unsaid(taskKey, found.map((f) => [f, `${f.text}\n${f.reason ?? ''}`]))
      const outdated = new Set(found.filter((f) => unsaid.has(f) || !named(f).every(isAsRead)))
      const again = new Set([...read.filter((entry) => !isAsRead(entry)), ...[...outdated].flatMap((f) => f.from)])
      const holds = (entry: number) => {
        const node = nodes.get(entry)
        return node?.taskKey === taskKey && !isDreamt(node.kind) && !node.metadata?.['dream.kept'] && admits('current', node.validity, now) ? node : undefined
      }
      const stands = (entry: number) => { const node = nodes.get(entry); return node?.taskKey === taskKey && node.kind === 'dream' && !node.validity?.end }
      const before = this.#dreamtBefore(taskKey, found)
      const sound = found.filter((f) => !outdated.has(f) && f.from.length > 1 && f.from.every(holds) && (f.builtOn ?? []).every(stands)
        && (f.what !== 'correction' || correctable(holds(f.from[0]!)!)) && !before.has(f.text))
      const { overturned, since, placed } = endedBy(sound, (entry) => nodes.get(entry)!, originals === 'replace')
      const bettered = new Set<number>(), entries = new Map<DreamFinding, number>()
      // what else rests on an entry that is overturned here is known to rest on it
      const known = (finding: DreamFinding) => Object.fromEntries(finding.from.filter((n) => overturned.has(n)).map((n) => [n, overturned.get(n)!]))
      const heard = this.#hearing(nodes)
      const written = sound.filter((f) => f.what !== 'correction' || f.hunch || since.has(f)).map((finding, i) => {
        const { what, text, from, hunch, form, general, reason, builtOn = [], replaces } = finding, places = from.filter((entry) => placed.get(entry) === finding)
        const sources = from.map((entry) => holds(entry)!), common = commonOf(sources), kind = places.length > 0 ? common.kind : what === 'entry' ? 'dream' : 'dream-note'
        const mark = {
          'dream.id': String(id), 'dream.direction': direction, 'dream.what': what, ...(hunch ? { 'dream.hunch': 'true' } : {}),
          ...(form ? { 'dream.form': form } : {}), ...(general ? { 'dream.general': 'true' } : {}), ...(reason ? { 'dream.reason': reason } : {}),
          ...overAs(known(finding)), ...heldBy([...from, ...builtOn].map((entry) => nodes.get(entry)!)), ...heard(finding),
        }
        const identity = { taskKey, scope: common.scope, content: text, kind, occurrence: `dream/${key}/${i}` }, standing = this.#store.standingOf(kind)
        const stated = places.length > 0 ? statedBy(places.map((n) => holds(n)!)) : undefined
        const entry = this.#store.keep({
          ...identity, standing,
          ...(places.length > 0 ? { validFromIfUnset: now } : {}),
          metadata: stated ? metadataOf({ ...common, ...stated.said }, {}, { ...mark, ...stated.more }) : mark,
          days: daysWith({}, sources, undefined, now),
          // no fresher than the freshest of what it was made from, or the last dream would be all that is read without a question
          age: Math.min(...sources.map((n) => n.age)),
          derivedHeadline: headlineOf(text), now, tick: apart,
        }, undefined)
        entries.set(finding, entry)
        this.#derive(entry, from, false)
        for (const parent of new Set([...builtOn, ...sources.filter((n) => n.metadata?.['dream.id'] !== undefined).map((n) => n.id)])) {
          this.#store.tie({ from: entry, to: parent, kind: 'builds-on', connects: false })
        }
        const claim = (what: Claim['what'], about: number, by: number, at?: Date) => this.#store.claim({ dream: id, entry, what, about, by, at })
        if (since.has(finding)) claim('corrected', from[0]!, from[1]!, since.get(finding))
        if (what === 'link') {
          const [one, other] = from.slice(0, 2).sort((a, b) => a - b) as [number, number]
          claim('linked', one, other)
          this.#store.tieLinked(one, other)
        }
        if (replaces !== undefined && stands(replaces) && !bettered.has(replaces)) {
          bettered.add(replaces)
          claim('bettered', replaces, entry, now)
        }
        for (const place of places) claim('placed', place, entry, now)
        if (places.length > 0) {
          this.#store.keepCues({ ...identity, id: entry, standing }, this.#store.cuesOf(places), now)
          this.#store.tieLike(entry, places)
        }
        return { id: entry, text }
      })
      settle(this.#store, now, { over: [...overturned.keys(), ...bettered], placed: placed.keys() })
      // by how they stand now: what one finding overturns may take from another what that was made of
      const overruled = written.filter((w) => this.#store.held(w.id)!.metadata['dream.out'] !== undefined).map((w) => w.id)
      const replaced = [...placed].map(([entry, finding]) => [entry, entries.get(finding)!] as const).filter(([entry, by]) => this.#store.held(entry)!.supersededBy === by)
      this.#store.keepMetadata(id, { 'dream.read': JSON.stringify(read.filter((entry) => !again.has(entry))), 'dream.wrote': JSON.stringify(written.map((w) => w.id)), ...(replaced.length > 0 ? { 'dream.replaced': JSON.stringify(replaced) } : {}) })
      return { id, written, overruled, replaced: replaced.map(([entry]) => entry) }
    })
    const vectors = written.length > 0 ? await this.#vectors(written.map((w) => w.text), 'document') : undefined
    if (vectors) this.#store.attempt(() => vectors.forEach((v, i) => this.#add(written[i]!.id, v)))
    return { id, entries: written.map((w) => w.id), overruled, replaced }
  }

  /**
   * Takes back all that accepting a dream did, so that the memory is as if it had not been accepted, but for what people said since: that
   * stands. What it read is read again. Or takes back `only` some of its entries, which end with the `reason`. What a later dream built on
   * them goes as well, and the next one makes it anew from the originals. It is all one in which order this is done.
   *
   * False when there is no such dream or entry. Else it says whether that was the `whole` of it, or which entries were deleted and cannot come
   * back, and which are `kept` for telling what nothing else does since.
   */
  async undoDream(id: number, { taskKey, only, reason = 'taken back' }: UndoOptions): Promise<UndoResult | false> {
    if (!reason.trim()) throw new TypeError('reason is blank')
    const now = this.#now()
    return this.#store.transaction(() => {
      const record = this.#store.dream(id, taskKey)
      if (!record) return false
      // one that goes with what it was built on may be found wrong itself as well, and so may one that is only kept
      const written = this.#store.writtenBy(id).filter((e) => !only || (only.includes(e.id) && !e.gone && (e.metadata['dream.out'] === undefined || e.endedReason === retired || e.metadata['dream.kept'] !== undefined)))
      if (only && written.length === 0) return false
      // those somebody has deleted since as well: that nothing is missing where they had been bettered or merged
      const ids = [...new Set([...(only ? [] : listIn(record.metadata['dream.wrote'])), ...written.map((e) => e.id)])]
      const missing = deletedOf(this.#store, only ? ids.flatMap((entry) => this.#store.claims('entry', entry)) : this.#store.claims('dream', id))
      const { stay, kept } = settle(this.#store, now, only ? { wrong: { ids, reason: reason.trim() } } : { undone: ids })
      if (!only) {
        this.#store.remove([...ids.filter((entry) => !stay.includes(entry)), ...(stay.length > 0 ? [] : [id])], taskKey)
        if (stay.length > 0) this.#store.keepMetadata(id, { ...record.metadata, 'dream.read': '[]', 'dream.wrote': JSON.stringify(stay) })
      }
      const told = [...stay.filter((entry) => !this.#store.held(entry)!.gone), ...kept]
      missing.push(...deletedOf(this.#store, kept.flatMap((entry) => this.#store.claims('entry', entry))).filter((entry) => !ids.includes(entry)))
      const [away, left] = [missing, told].map((all) => [...new Set(all)].sort((a, b) => a - b)) as [number[], number[]]
      return { whole: away.length === 0 && left.length === 0, missing: away, kept: left }
    })
  }

  /**
   * Tells of a finding which of the entries a dream had read it has a word from that none of those it is made of says, though it does not name them: a name, say, that it put
   * for "she". What is made of a finding goes on having these.
   */
  #hearing(nodes: Map<number, Node>): (finding: DreamFinding) => { 'dream.heard'?: string } {
    const known = new Map<number, Set<string>>(), piecesOfEntry = (id: number) => known.get(id) ?? known.set(id, piecesIn(this.#store.wordsOf([id]))).get(id)!
    const noted = (id: number, ...keys: string[]) => keys.flatMap((key) => listIn(nodes.get(id)!.metadata?.[key]))
    return ({ text, reason = '', from, builtOn = [] }) => {
      const cited = new Set([...from, ...builtOn]), said = new Set([...cited].flatMap((id) => [...piecesOfEntry(id)]))
      const strange = namesOf(`${text}\n${reason}`).filter((piece) => lostIn(piece, said) === undefined)
      const others = strange.length === 0 ? [] : [...nodes.keys()].filter((id) => !cited.has(id) && strange.some((piece) => lostIn(piece, piecesOfEntry(id)) !== undefined))
      const all = new Set([...[...cited].flatMap((id) => noted(id, 'dream.heard')), ...others.flatMap((id) => [id, ...noted(id, 'dream.holds', 'dream.through', 'dream.heard')])])
      return all.size > 0 ? { 'dream.heard': JSON.stringify([...all].sort((a, b) => a - b)) } : {}
    }
  }

  /** Which of these words a dream wrote, so that they are told still or were found wrong. */
  #dreamtBefore(taskKey: string, found: DreamFinding[]): Set<string> {
    const before = this.#store.dreamtAs(taskKey, found.map((f) => f.text)), stale = this.#stale(before, this.#now())
    return new Set(before.filter(({ id, validity }) => (validity?.endedReason === undefined ? !stale.has(id) : validity.endedReason !== retired)).map((n) => n.content))
  }

  /**
   * The entry that a write in the same words tells again: one that held at the time it speaks of, or would have, had no dream put it away. Where
   * the write says that it holds after a dream did so, it does again: who says so has the last word.
   */
  #heldAs(same: Node[], start: Date | undefined, validTo: Date | undefined, now: Date): Node | undefined {
    const found = same.find((n) => overlaps(n.validity, start, validTo)) ?? same.find((n) => overlaps(withoutDreams(this.#store, n), start, validTo))
    if (!found || !start || (validTo && validTo <= now)) return found
    const { over, claims } = wordOf(this.#store, found.id), struck = over ? [] : claims.filter((c) => c.at! <= timeText(start)!)
    if (struck.length > 0) settle(this.#store, now, { struck })
    return found
  }

  /** Recalls, then opens what each step found and goes on from what that brings, until nothing new comes or you stop. */
  walk(query: MemoryQuery, options: WalkOptions = {}): AsyncGenerator<WalkStep, void> {
    // what the walk opens of itself is not remembered better for it; what you choose is
    const learns = options.choose !== undefined && wayOf(query.lens).learns.expand
    const { taskKey, validity, lens, detail, kind } = query
    const { hops } = options
    // what the recall was asked for holds for all that follows
    const where = kind === undefined ? query.where : (entry: MemoryEntry) => entry.kind === kind && (query.where?.(entry) ?? true)
    return walk(() => this.#find(query), (id) => {
      const { items, beside } = this.#open(id, { taskKey, validity, lens, hops, where, detail: detail === 'full' ? 'full' : 'headline' }, learns)
      return { items: kind === undefined ? items : [...items, ...beside], beside }
    }, options)
  }

  /** States what one entry has to do with another. Stated again, the tie weighs more. */
  async link(from: number, to: number, how: { kind: string; weight?: number; symmetric?: boolean }): Promise<void> {
    const node = this.#store.nodeFor(from)
    if (!node) throw new RangeError(`there is no entry ${from}`)
    this.#store.transaction(() => this.#link({ ...node, id: from }, to, { ...how, adds: true }))
  }

  /** Ends an entry nothing replaces, such as a follow-up that is let go, now or at another time. It stays as history. False when it had been ended before. */
  async end(id: number, { taskKey, reason, at = this.#now() }: { taskKey: string; reason: string; at?: Date }): Promise<boolean> {
    if (!reason.trim()) throw new TypeError('reason is blank')
    const { validity } = this.#own(id, taskKey)
    if (validity?.from && at < validity.from) throw new RangeError(`entry ${id} had not begun by then`)
    return this.#store.transaction(() => {
      const ended = this.#store.end(id, reason.trim(), at)
      if (ended) settle(this.#store, at, { over: [id] })
      return ended
    })
  }

  /** The entries that hold now and may be what this write is a new version of, the likeliest first. Changes nothing. */
  async findUpdates(write: MemoryWrite, limit = defaultLimit): Promise<UpdateCandidate[]> {
    const vector = await this.#embed(write.content, 'document')
    return this.#store.reading(() => this.#updatesOf(write, limit, vector))
  }

  #updatesOf(write: MemoryWrite, limit: number, vector: Float32Array | undefined): UpdateCandidate[] {
    const { taskKey, scope, content, kind } = write
    const now = this.#now()
    const window = Math.max(limit * 5, 20)
    const self = this.#store.inWords({ taskKey, scope, content, kind, occurrence: occurrenceOf(write) }).find((n) => overlaps(n.validity, now, undefined))?.id
    const found = new Map<number, { node: Node; score: number; byWords: boolean; byMeaning: boolean }>()
    const isMeant = (node: Node) => node.id !== self && !isDreamt(node.kind) && admits('current', node.validity, now)
    const sight = this.#sight(isMeant)
    for (const seed of this.#byWords(taskKey, scope, content, window, kind, sight)) {
      if (seed.matched) found.set(seed.id, { node: seed, score: seed.relevance, byWords: true, byMeaning: false })
    }
    const near = new Map((vector ? this.#nearest(vector, taskKey, scope, everyOne, { kind }) : []).filter((n) => n.score >= resembling).map((n) => [n.id, n.score]))
    for (const node of this.#these(this.#first([...near.keys()], window, sight))) {
      const words = found.get(node.id)
      found.set(node.id, { node: words?.node ?? node, score: Math.max(near.get(node.id)!, words?.score ?? 0), byWords: !!words, byMeaning: true })
    }
    return [...found.values()]
      .filter(({ node }) => isMeant(node))
      .sort((a, b) => Number(b.byMeaning) - Number(a.byMeaning) || b.score - a.score || b.node.id - a.node.id)
      .slice(0, limit)
      .map(({ node, score, byWords, byMeaning }) => ({ item: this.#item(node, now, { full: true, relevance: score }), byWords, byMeaning }))
  }

  /**
   * Deletes a scope, or some entries by their ids, or without either the whole task: entries, history, ties and vectors, and whatever a dream
   * wrote that holds words of any of them. Says how many entries went. What a dream had put away for an entry that goes so comes back. What an
   * entry replaced is an entry of its own, and stays. Where a dream has put another in the place of one that is named by its id, that one alone
   * goes, and nothing is told less for it: its words are still told by the other, which has to be named if they are to go, and then takes them all
   * along. A name that nobody else says is taken from what a model had said others are about. While the file is open the words may still stand in it, or in the `-wal` file beside it: `close` or `scrub` wipes them, and should the process
   * not come to that, the next `close` does.
   */
  async forget(taskKey: string, what?: string | number[]): Promise<number> {
    return this.#store.transaction(() => {
      if (what === undefined) return this.#store.forget(taskKey)
      const named = this.#store.named(taskKey, what), byName = Array.isArray(what)
      const now = this.#now(), { heard, emptied, anew, going, holding } = this.#goingWith(taskKey, named, byName ? what : undefined)
      // who names an entry of a dream does not want it made again, and what it said of others stays
      const dreamt = named.filter((id) => this.#store.held(id)!.metadata['dream.id'] !== undefined), gone = [...new Set([...(byName ? [] : dreamt), ...holding, ...heard])]
      const lost = piecesIn(this.#store.wordsOf([...going, ...emptied]))
      for (const [about, by] of anew) this.#store.claim({ dream: Number(this.#store.held(by)!.metadata['dream.id']), entry: by, what: 'placed', about, by, at: now })
      for (const id of gone) this.#store.unread(Number(this.#store.held(id)!.metadata['dream.id']), this.#store.sourcesOf(id))
      settle(this.#store, now, { gone, deleted: going.filter((id) => !gone.includes(id)), emptied })
      // what somebody said of one since, when it stood there no longer, goes on as well
      for (const id of emptied) this.#passOn(id, this.#store.cuesOf([id]), now)
      const count = this.#store.forget(taskKey, going, emptied)
      this.#store.dropSubjects(taskKey, [...this.#unsaid(taskKey, this.#store.subjectsOf(taskKey).map((s) => [s, s]), lost)])
      return count
    })
  }

  /**
   * What goes when somebody has these entries deleted, `asked` for by their ids or not; and with it what a dream wrote in a word it had `heard` from them, where nobody
   * says that any more. One that alone tells what somebody else had said, and was deleted, stays: that is not to be lost for a word.
   */
  #goingWith(taskKey: string, named: number[], asked: number[] | undefined) {
    /** How much of what people had said would be told by nothing, were these gone and all that is built on them in turn. */
    const lostWith = (ids: number[]): number => {
      const { going } = goingWith(this.#store, taskKey, [], ids)
      return going.length > ids.length ? lostWith(going) : going.filter((id) => this.#store.held(id)?.metadata['dream.id'] === undefined).length
    }
    for (const heard: number[] = []; ;) {
      const all = [...new Set([...named, ...heard])], plan = asked ? goingWith(this.#store, taskKey, asked, all) : wholly(all, this.#store.tellingOf(all)), without = new Set(plan.going)
      const hearing = this.#store.hearingOf(plan.going).filter((n) => !without.has(n.id) && !heard.includes(n.id))
      const more = hearing.length === 0 ? [] : [...this.#unsaid(taskKey, hearing.map((n) => [n.id, namesOf(`${n.content}\n${n.metadata?.['dream.reason'] ?? ''}`).join('\n')]), piecesIn(this.#store.wordsOf(plan.going)), without)]
      // one after the other, for two may tell the same, and then the second is the only one
      const before = more.length === 0 ? 0 : lostWith(plan.going), next = more.find((id) => lostWith([...plan.going, id]) === before)
      if (next === undefined) return { ...plan, heard }
      heard.push(next)
    }
  }

  /**
   * Deletes what has surely faded below a retrievability, 0.05 when left out, and what was last written before a date. Only what stands
   * among the items, and never what is authoritative, history, a follow-up, or what another entry came from. It keeps an entry as
   * long as strong ties could still hold it, so `count` may call more faded.
   */
  async prune(taskKey: string, { scope, below = fadedFloor, before }: { scope?: string; below?: number; before?: Date } = {}): Promise<number> {
    if (!(below >= 0 && below <= 1)) throw new RangeError('below lies between 0 and 1')
    const past = agePast(below), now = this.#now()
    return this.#store.transaction(() => {
      const faded = this.#store.faded(taskKey, scope, (n) => (n.age * this.#pace(n, now)) / n.stability > past, before)
      if (faded.length === 0) return 0
      // what a dream had put in the place of others takes none with it that were not to go
      const dreamt = faded.filter((id) => this.#store.held(id)!.metadata['dream.id'] !== undefined)
      if (dreamt.length > 0) settle(this.#store, now, { deleted: dreamt })
      this.#store.remove(faded, taskKey)
      return faded.length
    })
  }

  async count(taskKey: string, scope?: string): Promise<MemoryCounts> {
    return this.#store.reading(() => {
      const nodes = this.#store.nodes(taskKey, scope), now = this.#now()
      return {
        entries: nodes.length,
        authoritative: nodes.filter((n) => n.grade === 'authoritative').length,
        faded: nodes.filter((n) => !n.validity?.end && !n.standing && this.#remembered(n, now) < fadedFloor).length,
        ...this.#store.counts(taskKey, scope),
      }
    })
  }

  /** Embeds what has no vector of the present model: after the model changed, or failed, or came later than the entries. */
  async reindex(taskKey?: string): Promise<{ embedded: number; failed: number }> {
    const { embedder } = this.#options
    if (!embedder) throw new Error('there is no embedder to reindex with')
    const done = { embedded: 0, failed: 0 }
    for (let after = 0; ;) {
      const batch = this.#store.unembedded(embedder.model, taskKey, after, embeddedAtOnce)
      if (batch.length === 0) return done
      const vectors = await this.#vectors(batch.map((e) => e.content), 'document')
      if (vectors) this.#store.transaction(() => batch.forEach((e, i) => this.#store.keepVector(e.id, embedder.model, vectors[i]!)))
      done[vectors ? 'embedded' : 'failed'] += batch.length
      after = batch.at(-1)!.id
    }
  }

  #expand(asked: number, options: ExpandOptions): { recall: MemoryRecall; used: Node[] } {
    const way = wayOf(options.lens)
    const { validity = 'current', kinds } = options
    const node = this.#store.nodeFor(asked)
    if (!node || (options.taskKey !== undefined && options.taskKey !== node.taskKey)) return { recall: { items: [], beside: [] }, used: [] }
    const { id } = node, now = this.#now(), full = options.detail === 'full', wanted = wantedBy(options.where, now), { held, since } = this.#heldOn(node.taskKey, validity, now)
    const nodes = [node].filter(wanted), items = nodes.map((n) => this.#item(n, now, { full: true, relevance: 1 }))
    // what a dream made opens with all it was made from, whether or not that still holds
    const madeOf = !kinds && (options.hops ?? 1) > 0 && node.metadata?.['dream.id'] !== undefined ? this.#store.sources([id]).get(id)?.map((s) => s.id) ?? [] : []
    for (const source of this.#store.some(madeOf).filter(wanted)) {
      items.push(this.#item(source, now, { full, reach: { steps: 1, origin: id, from: id, kind: 'comes-from', weight: 1 } }))
      nodes.push(source)
    }
    const seen = new Set([id, ...madeOf])
    let frontier = [id]
    for (let steps = 1; steps <= Math.min(options.hops ?? 1, way.expandHops) && frontier.length > 0; steps++) {
      const reached: Neighbour[] = [], passed = new Map<number, number>()
      // what is not to be shown is passed through, and what lies behind it is reached all the same
      for (let at = frontier, further = 0; at.length > 0 && further <= mostPassed; further++) {
        const next = this.#step(at, node.taskKey, way, defaultLimit, kinds).filter((n) => !seen.has(n.id) && seen.add(n.id))
        for (const n of next.filter(wanted)) reached.push(n), passed.set(n.id, further)
        at = next.filter((n) => !wanted(n)).map((n) => n.id)
      }
      const stale = validity === 'history' ? new Set<number>() : this.#stale(reached, now)
      for (const next of reached.filter((n) => held(n) && !stale.has(n.id))) {
        items.push(since(this.#item(next, now, { full, reach: reachOf(next, steps + passed.get(next.id)!, id) })))
        nodes.push(next)
      }
      frontier = reached.map((n) => n.id)
    }
    const beside = kinds ? [] : this.#beside({ taskKey: node.taskKey, validity }, [node], undefined, (n) => held(n) && wanted(n), now, rankingOf(this.#options.ranking))
    return { recall: this.#told([...items, ...beside.map((n) => this.#item(n, now, { full }))], wanted, options.charBudget, [...nodes, ...beside], items.length, now), used: node.standing || !wanted(node) ? [] : [node] }
  }

  #whole(nodes: Node[], now: Date, where: Where | undefined): MemoryItem[] {
    return withTies(this.#store, nodes.map((n) => this.#item(n, now, { full: true })), new Map(nodes.map((n) => [n.id, n])), now, ownKinds, wantedBy(where, now))
  }

  #openMatters(taskKey: string, scope: string | undefined, now: Date): Node[] {
    return this.#store.matters(taskKey, scope).filter((n) => followUpIn(n.recheck) && admits('current', n.validity, now))
  }

  /**
   * The open follow-up a write tells again: the one with its occurrence, else one in the same words that came from the same entries or
   * from none, the one last brought up, or else written last. What is said by another, or of another story, is another.
   */
  #sameMatter({ taskKey, scope, content, kind, occurrence, by, story }: MemoryWrite, from: number[], now: Date): Node | undefined {
    const other = (stated: string | undefined, held: string | undefined) => stated !== undefined && held !== undefined && stated !== held
    const open = this.#openMatters(taskKey, scope, now).filter((n) => n.content === content && n.kind === kind)
      .filter((n) => { const said = saidIn(n.metadata); return !other(by, said.by) && !other(story, said.story) })
      .sort((a, b) => (b.raised?.getTime() ?? 0) - (a.raised?.getTime() ?? 0) || b.id - a.id)
    if (occurrence !== undefined) return open.find((n) => n.occurrence === `open-matter/${occurrence}`)
    if (from.length === 0) return open[0]
    const ties = this.#store.ties(open.map((n) => n.id), ['comes-from', 'left-open-by']), sources = Map.groupBy(ties, (t) => t.id)
    // by whatever number it is named, that of what is gone or that of what stands there
    const tellers = this.#store.tellers([...from, ...ties.map((t) => t.other)]), told = (id: number) => tellers.get(id) ?? id
    return open.find((n) => from.every((id) => sources.get(n.id)?.some((t) => told(t.other) === told(id)))) ?? open.find((n) => !sources.has(n.id))
  }

  /** Ties an entry to what it came from. `connects` is whether the tie helps to keep them remembered. */
  #derive(id: number, from: number[], connects: boolean): void {
    for (const source of from) {
      this.#store.tie({ from: id, to: source, kind: 'comes-from', connects })
      this.#store.tie({ from: source, to: id, kind: 'led-to', connects })
    }
  }

  #supersede(by: number, replaced: number[], taskKey: string, now: Date): void {
    const { validity } = this.#store.node(by)!
    const start = validity?.from ?? now
    if (validity?.endedReason !== undefined || (validity?.end && validity.end <= start)) {
      throw new Error(`entry ${by} has an end of its own by then, so it can replace nothing`)
    }
    const after = new Set<number>()
    for (let next = validity?.supersededBy; next !== undefined && !after.has(next); next = this.#store.held(next)?.supersededBy) after.add(next)
    for (const id of replaced) {
      if (id === by) throw new RangeError(`entry ${id} cannot replace itself`)
      if (after.has(id)) throw new Error(`entry ${id} replaces entry ${by}, and cannot be replaced by it; end it, or give the other a later start`)
      const { validity: held, recheck } = this.#own(id, taskKey)
      const other = held?.supersededBy, teller = other === undefined ? undefined : this.#store.held(other)?.gone ? this.#store.tellers([other]).get(other) : this.#store.node(other)?.id
      if (teller !== undefined && teller !== by) throw new Error(`entry ${id} was already replaced by entry ${teller}; replace that one instead`)
      if (held?.from && start < held.from) throw new RangeError(`entry ${id} began after the entry that would replace it`)
      // what a person says as well is theirs, whatever becomes of the dream that said it first
      this.#store.strike(this.#store.claims('about', id).filter((c) => c.what !== 'linked' && c.by === by).map((c) => c.id))
      this.#store.supersede(id, by, start)
      // so that what left it open still leads to how it ended
      if (followUpIn(recheck)) this.#tieBothWays(by, id, 'settles')
    }
    settle(this.#store, start, { over: replaced })
  }

  /** An entry of a task, whose number has to be its own: what is to be said of it is not to be said of others. */
  #own(id: number, taskKey: string): Node {
    const node = this.#meant(id, taskKey)
    if (node.id !== id) throw new RangeError(`entry ${id} was deleted, and entry ${node.id} stands in its place; name that one if you mean all it says`)
    return node
  }

  /** The entry of a task that a number leads to: its own, or where that was deleted for being replaced, what stands in its place. */
  #meant(id: number, taskKey: string): Node {
    const node = this.#store.nodeFor(id)
    if (node?.taskKey !== taskKey) throw new RangeError(`there is no entry ${id} in task '${taskKey}'`)
    return node
  }

  #link(from: Node, to: number, { kind, weight, symmetric, adds }: { kind: string; weight?: number; symmetric?: boolean; adds?: boolean }): void {
    if (ownKinds.includes(kind)) throw new RangeError(`ties of kind '${kind}' are written by the memory itself; name a kind of your own`)
    if (this.#meant(to, from.taskKey).id === this.#meant(from.id, from.taskKey).id) throw new RangeError(`entry ${to} cannot be linked to itself`)
    this.#store.tie({ from: from.id, to, kind, weight, adds })
    if (symmetric) this.#store.tie({ from: to, to: from.id, kind, weight, adds })
  }

  #tieBothWays(a: number, b: number, kind: string, how: { adds?: boolean; connects?: boolean } = {}): void {
    this.#store.tie({ from: a, to: b, kind, ...how })
    this.#store.tie({ from: b, to: a, kind, ...how })
  }

  /**
   * Ties an entry to what somebody wrote before it, and to what a dream has put in the place of that. The order of writing says nothing of
   * either, so it does not keep them remembered.
   */
  #order(id: number, before: number[], follows: string, precedes: string): void {
    for (let at = before; at.length > 0; at = this.#store.inPlaceOf(at)) {
      for (const one of at) {
        this.#store.tie({ from: id, to: one, kind: follows, connects: false })
        this.#store.tie({ from: one, to: id, kind: precedes, connects: false })
      }
    }
  }

  /**
   * What the query matches, by each way of finding it. Of each there are as many as are asked for that may be told, however many are over by now or not to be shown: these
   * take the place of none. Some of them come along, for what they are tied to is found through them.
   */
  #gather(query: MemoryQuery, way: Way, limit: number, vector: Float32Array | undefined, reads: (node: Node) => boolean, ranking: RankingOptions, now: Date): Found[] {
    const { taskKey, scope, kind } = query, wanted = limit * candidatesPerItem
    const sight = this.#sight(reads), channels: Channel[] = [{ by: 'words', seeds: this.#byWords(taskKey, scope, query.query, wanted, kind, sight) }]
    if (way.subjects && query.query) channels.push({ by: 'ties', seeds: this.#named(query.query, taskKey, scope, sight).slice(0, wanted) })
    if (vector) channels.push({ by: 'meaning', seeds: this.#alike(vector, taskKey, scope, ranking.nearest ?? Math.min(nearestToQuery, wanted), kind, sight) })
    const share = query.query && pairsIn(query.query).length > 0 ? leastShare : 0
    return this.#follow(channels, (seeds) => seeds.filter(reads), share, taskKey, way, wanted, now)
  }

  /**
   * Who may be told, for all ways of finding: each entry is looked at once, whichever way comes upon it, and no more of it is read than the application goes by. A
   * condition that few entries fit is held against all of them, so this is what such a recall takes.
   */
  #sight(reads: (node: Node) => boolean): Sight {
    const judged = new Map<number, boolean>()
    return {
      reads,
      judge: (ids) => {
        const unknown = ids.filter((id) => !judged.has(id))
        if (unknown.length > 0) for (const node of this.#store.glance(unknown)) judged.set(node.id, reads(node))
        return judged
      },
    }
  }

  /** The first of these entries that may be told, as many as are asked for; and no more than that of the others, which come first among them. */
  #first(ids: number[], most: number, sight: Sight): number[] {
    const found: number[] = []
    let told = 0, others = 0
    for (let at = 0; at < ids.length && told < most;) {
      const some = ids.slice(at, at += Math.max(at, Math.min(most, ids.length))), judged = sight.judge(some)
      for (const id of some) {
        if (told >= most) break
        if (judged.has(id) && (judged.get(id) ? told++ < most : others++ < most)) found.push(id)
      }
    }
    return found
  }

  /** These entries, whole and in this order. */
  #these(ids: number[]): Node[] {
    const nodes = new Map(this.#store.some(ids).map((n) => [n.id, n]))
    return ids.flatMap((id) => nodes.get(id) ?? [])
  }

  /** What is about a subject the query names. */
  #named(query: string, taskKey: string, scope: string | undefined, sight: Sight): Seed[] {
    const about = this.#store.subjects(taskKey, scope, 256).filter((s) => names(query, s))
      .flatMap((s) => this.#first(this.#store.about(s, taskKey, scope, everyOne), broughtBySubject, sight))
    return this.#these([...new Set(about)]).map((node) => ({ ...node, relevance: 0, matched: false }))
  }

  /**
   * What the words of the query match: as many as are asked for that may be told, and of the others some that match as well. Mostly these are on the first page there is.
   * Where they are not, all that matches is put in order once, by number, and it is read on in that; and whole only what is found so.
   */
  #byWords(taskKey: string, scope: string | undefined, query: string | undefined, most: number, kind: string | undefined, sight: Sight): Seed[] {
    const page = this.#page(taskKey, scope, query, most, kind)
    if (page.length < most || page.filter(sight.reads).length >= most) return page
    const own = this.#store.hits(taskKey, scope, query, { kind }), cues = query?.trim() && this.#store.hasCues(taskKey, kind) ? this.#store.hits(taskKey, scope, query, { kind, cues: true }) : []
    for (let few = most * 4; ; few *= 4) {
      const hits = pageOf(own, cues, few), judged = sight.judge(hits.map((h) => h.id))
      if (hits.length >= few && hits.filter((h) => judged.get(h.id)).length < most) continue
      const matches = hits.filter((h) => h.matched).length, places = new Map(hits.map((h, i) => [h.id, { ...h, relevance: h.matched ? 1 - i / matches : 0 }])), left = { told: most * 4, others: most * 4 }
      return this.#these(hits.filter((h) => left[judged.get(h.id) ? 'told' : 'others']-- > 0).map((h) => h.id)).map((node) => ({ ...node, ...places.get(node.id)! }))
    }
  }

  /** The first that the words of the query match, by an entry's own words or by a wording it is found by, whichever holds more of them; whether or not they may be told. */
  #page(taskKey: string, scope: string | undefined, query: string | undefined, limit: number, kind: string | undefined): Seed[] {
    const seeds = this.#store.seed(taskKey, scope, query, limit, { kind })
    if (!query?.trim() || !this.#store.hasCues(taskKey, kind)) return seeds
    const found = new Map(seeds.map((s) => [s.id, s]))
    for (const cue of this.#store.seed(taskKey, scope, query, limit, { kind, cues: true })) {
      const id = ownerOf(cue), held = found.get(id), node = held ?? this.#store.node(id)
      if (!node || !cue.matched || (held?.matched && held.wordWeight! >= cue.wordWeight!)) continue
      found.set(id, { ...node, matched: true, relevance: 0, wordWeight: cue.wordWeight })
    }
    const exact = (s: Seed) => Number(s.grade === 'authoritative')
    const matched = [...found.values()].filter((s) => s.matched).sort((a, b) => exact(b) - exact(a) || b.wordWeight! - a.wordWeight!)
    return [...matched.map((s, i) => ({ ...s, relevance: 1 - i / matched.length })), ...seeds.filter((s) => !found.get(s.id)!.matched)]
  }

  /** What is near the query in meaning, by its own words or by a wording it is found by: the nearest that may be told, and of the others some that are as near. */
  #alike(vector: Float32Array, taskKey: string, scope: string | undefined, most: number, kind: string | undefined, sight: Sight): Seed[] {
    let near = this.#nearest(vector, taskKey, scope, everyOne, { kind })
    if (this.#store.hasCues(taskKey, kind)) {
      const best = new Map([...near, ...this.#nearest(vector, taskKey, scope, everyOne, { kind, cues: true })].sort((a, b) => a.score - b.score).map((n) => [n.id, n]))
      near = [...best.values()].sort((a, b) => b.score - a.score || b.id - a.id)
    }
    const scores = new Map(near.map((n) => [n.id, n.score]))
    return this.#these(this.#first([...scores.keys()], most, sight)).map((node) => ({ ...node, relevance: Math.min(Math.max(scores.get(node.id)!, 0), 1), matched: true }))
  }

  /** The seeds, with their places in each channel among those the reading admits, and what the way brings from them. */
  #follow(channels: Channel[], read: (seeds: Seed[]) => Seed[], share: number, taskKey: string, way: Way, wanted: number, now: Date): Found[] {
    const found = new Map<number, Found>()
    for (const { by, seeds } of channels) {
      for (const s of seeds) if (!found.has(s.id)) found.set(s.id, this.#foundOf(s, 0, s.relevance, now))
      const own = read(seeds), least = share * own.reduce((most, s) => Math.max(most, s.wordWeight ?? 0), 0)
      const matched = own.filter((s) => s.matched && (s.wordWeight ?? least) >= least)
      const places = placesOf(matched.map((s) => -s.relevance))
      // a channel that finds all of them alike has no opinion of their order
      if (matched.length === 1 || new Set(places).size > 1) matched.forEach((s, i) => found.get(s.id)!.places.push({ by, at: places[i]! }))
    }
    let frontier = [...found.keys()]
    for (let hop = 1; hop <= way.recallHops && frontier.length > 0; hop++) {
      const reached = this.#step(frontier, taskKey, way, wanted)
      frontier = []
      for (const next of reached) {
        // what a dream made is found by what it says, and stands for its own words alone
        if (found.has(next.id) || isDreamt(next.kind) || isDreamt(found.get(next.from)!.node.kind)) continue
        const origin = found.get(next.from)!.reach?.origin ?? next.from
        found.set(next.id, { ...this.#foundOf(next, hop, 0, now), reach: reachOf(next, hop, origin) })
        frontier.push(next.id)
      }
    }
    return [...found.values()]
  }

  #foundOf(node: Node, hop: number, relevance: number, now: Date): Found {
    return { id: node.id, node, hop, relevance, places: [], retrievability: this.#remembered(node, now), weight: 1 }
  }

  /** What the entries are tied to, the ties that still weigh most first. */
  #step(from: number[], taskKey: string, way: Way, limit: number, kinds?: string[]): Neighbour[] {
    const limits = { kinds, without: kinds ? [] : way.without, perKind: limit, total: way.together ? limit : limit * 8 }
    return this.#store.neighbours(from, taskKey, limits)
      .sort((a, b) => faded(b.weight, b.tieAge) - faded(a.weight, a.tieAge) || b.id - a.id)
  }

  /** What was used is fresh again, and what was found together is tied. History is read without being brought back. */
  #learn(nodes: Node[]): void {
    const living = nodes.filter((n) => !n.validity?.end)
    const together = living.slice(0, recalledTogether)
    for (const node of living) if (node.grade === 'associative') this.#store.touch(node.id)
    for (const [i, a] of together.entries()) {
      for (const b of together.slice(i + 1)) this.#tieBothWays(a.id, b.id, 'recalled-with', { adds: true })
    }
  }

  /** Adds to an entry what the models said of it, and ties it to what they say it is like. False when it was forgotten meanwhile. */
  #add(id: number, vector: Float32Array | undefined, subjects: string[] = []): boolean {
    const node = this.#store.node(id)
    if (!node) return false
    const { taskKey, scope } = node
    if (vector && (node.standing || isDreamt(node.kind))) this.#store.keepVector(id, this.#options.embedder!.model, vector)
    else if (vector) {
      const around = this.#nearest(vector, taskKey, scope, nearestToWrite * candidatesPerItem), dreamt = (n: { id: number }) => this.#store.held(n.id)?.metadata['dream.id'] !== undefined
      // what a dream wrote takes no place among the nearest, or it would be missed by them once the dream is taken back
      const near = around.filter((n) => !dreamt(n)).slice(0, nearestToWrite).filter((n) => n.id !== id)
      this.#store.keepVector(id, this.#options.embedder!.model, vector, salienceOf(near.map((n) => n.score)))
      for (const { id: to, score } of [...near, ...around.slice(0, nearestToWrite).filter((n) => n.id !== id && dreamt(n))]) if (score >= resembling) this.#tieBothWays(id, to, 'resembles')
    }
    if (subjects.length > 0) this.#store.keepSubjects(id, subjects)
    const sharing = subjects.flatMap((s) => this.#store.about(s, taskKey, scope, tiedBySubject + 1).filter((to) => to !== id).slice(0, tiedBySubject))
    for (const to of new Set(sharing)) this.#tieBothWays(id, to, 'shares-subject')
    return true
  }

  #now(): Date {
    return this.#options.now?.() ?? new Date()
  }

  #nearest(vector: Float32Array, taskKey: string, scope: string | undefined, limit: number, about?: About): { id: number; score: number }[] {
    return this.#store.nearest(vector, this.#options.embedder!.model, taskKey, scope, limit, about)
  }

  async #embed(text: string, role: 'document' | 'query'): Promise<Float32Array | undefined> {
    return (await this.#vectors([text], role))?.[0]
  }

  /** Nothing when there is no embedder, or it failed: a memory without its model still remembers and finds by words. */
  async #vectors(texts: string[], role: 'document' | 'query'): Promise<Float32Array[] | undefined> {
    const { embedder } = this.#options
    return embedder && this.#orWithout('embed', async () => {
      const vectors = (await embedder.embed(texts, role)).map((v) => Float32Array.from(v))
      if (vectors.length !== texts.length || !vectors.every((v) => v.length > 0 && v.every(Number.isFinite))) {
        throw new Error(`the embedder did not give ${texts.length} vectors of finite numbers`)
      }
      return vectors
    })
  }

  /** Asks what a write is about, given what was written before it, which the model may name it by. */
  #promptFor({ taskKey, scope, content }: MemoryWrite): Asked {
    const recent = this.#store.seed(taskKey, scope, undefined, 8), known = this.#store.subjects(taskKey, scope, 24)
    return { prompt: subjectPrompt(content, known, recent.map((s) => s.content)), recent, known }
  }

  /** Those of a model's answers that may be kept: what it had read may have been forgotten since, and then nothing is named by a word that only that had. */
  #stillSaid(taskKey: string, subjects: string[], { recent, known }: Asked): string[] {
    const there = new Set(this.#store.some(recent.map((n) => n.id)).map((n) => n.id)), inUse = new Set(this.#store.subjectsOf(taskKey))
    const lost = [...recent.filter((n) => !there.has(n.id)).map((n) => n.content), ...known.filter((s) => !inUse.has(s))]
    if (lost.length === 0) return subjects
    const unsaid = this.#unsaid(taskKey, subjects.map((s) => [s, s]), piecesIn(lost))
    return subjects.filter((s) => !unsaid.has(s))
  }

  /**
   * Those of these texts, each by what it is known by, that say a word nobody says of all who go on to be there: a name, a pair of characters. Of the words that are
   * `lost` alone, where it is known which these are. What a model or a dream took up from others is no witness to it.
   */
  #unsaid<T>(taskKey: string, texts: [T, string][], lost?: Set<string>, without = new Set<number>()): Set<T> {
    const owners = new Map<string, T[]>()
    for (const [key, text] of texts) {
      for (const piece of piecesOf(text)) {
        const word = lost ? lostIn(piece, lost) : piece
        if (word !== undefined) owners.set(word, [...(owners.get(word) ?? []), key])
      }
    }
    if (owners.size > 0) for (const { id, words } of this.#store.saidIn(taskKey)) {
      if (without.has(id)) continue
      const plain = narrow(words).toLowerCase()
      for (const word of owners.keys()) if (says(plain, word)) owners.delete(word)
      if (owners.size === 0) break
    }
    return new Set([...owners.values()].flat())
  }

  async #orWithout<T>(during: 'embed' | 'ask' | 'rank', call: () => Promise<T>): Promise<T | undefined> {
    try {
      return await call()
    } catch (error) {
      const { onModelError = (e) => process.emitWarning(`lyntai went on without its model: ${during} failed: ${e}`) } = this.#options
      try { onModelError(error, during) } catch (failed) { process.emitWarning(`lyntai: onModelError itself failed: ${failed}`) }
      return undefined
    }
  }
}

/** What a model was asked of a write, and what it was given to go by. */
interface Asked {
  prompt: { system: string; user: string }
  recent: Node[]
  known: string[]
}

/** Which entries may be told: whether one may that is at hand, and which of these numbers, with all that were asked before. */
interface Sight {
  reads: (node: Node) => boolean
  judge: (ids: number[]) => Map<number, boolean>
}

/** What one way of finding brought, the best first. */
interface Channel {
  by: Place['by']
  seeds: Seed[]
}

/** Whom somebody else than the rule has named of what was found, when that was, and in which revision each was shown. */
interface Decided {
  gathered: Found[]
  stamp: string
  named: number[]
  revisions: Map<number, number>
}

interface Found extends Candidate {
  node: Node
  /** What the application makes of it. */
  weight: number
  reach?: Reach
}

/** The words of some texts. */
const piecesIn = (texts: string[]): Set<string> => new Set(texts.flatMap(piecesOf))

/** The word that is lost and stands in this one, be it with an ending. */
function lostIn(word: string, lost: Set<string>): string | undefined {
  if (lost.has(word)) return word
  for (let length = word.length - 1; length >= 4; length--) for (let at = 0; at + length <= word.length; at++) if (lost.has(word.slice(at, at + length))) return word.slice(at, at + length)
  return undefined
}

/** The first `few` of what the words match, with the places that authoritative ones have there; and of what other words find, where these hold more than an entry's own. */
function pageOf(own: Hit[], cues: Hit[], few: number): Hit[] {
  const [exact, others] = [true, false].map((exact) => own.filter((h) => h.exact === exact)) as [Hit[], Hit[]], reserved = placesReserved(exact.length, others.length, few)
  const found = new Map([...exact.slice(0, reserved), ...others.slice(0, few - reserved)].map((h) => [h.id, h]))
  for (const cue of cues.slice(0, few)) {
    const held = found.get(cue.id)
    if (!held?.matched || held.wordWeight < cue.wordWeight) found.set(cue.id, cue)
  }
  return [...found.values()].sort((a, b) => Number(b.matched) - Number(a.matched) || Number(b.exact) - Number(a.exact) || b.wordWeight - a.wordWeight)
}

/** What is stated has to say something. */
function notBlank<K extends string>(stated: Partial<Record<K, string>>, names: K[]): void {
  for (const name of names) if (stated[name]?.trim() === '') throw new TypeError(`${name} is blank`)
}

/** Who has the last word on what comes first, where that is not the rule. */
function deciderIn({ by = 'rule', ask }: RankingOptions, own: Ask | undefined): Decide | undefined {
  if (by !== 'model') return by === 'rule' ? undefined : by
  const model = ask ?? own
  if (!model) throw new Error('there is no model to look at what was found: give an ask, to the memory or in the ranking')
  return byModel(model)
}

/** How many of something: a whole number, or all there are. */
function whole(name: string, value: number | undefined): void {
  if (value !== undefined && value !== Infinity && !Number.isInteger(value)) throw new RangeError(`${name} is ${value}, which is no whole number`)
}

const wholly = (named: number[], holding: number[]) => ({ emptied: [], anew: [], going: [...new Set([...named, ...holding])], holding })

/**
 * Whose words an entry holds that is made of these: what people said, and what dreams had written on the way to it. Whatever becomes of any of them, it
 * goes on to.
 */
function heldBy(nodes: Node[]): Record<'dream.holds' | 'dream.through', string> {
  const all = (key: 'dream.holds' | 'dream.through', dreamt: boolean) =>
    JSON.stringify([...new Set(nodes.flatMap((n) => [...((n.metadata?.['dream.id'] !== undefined) === dreamt ? [n.id] : []), ...listIn(n.metadata?.[key])]))].sort((a, b) => a - b))
  return { 'dream.holds': all('dream.holds', false), 'dream.through': all('dream.through', true) }
}

/** Neither moves the memory on, nor is held by its age. */
const apart = { advance: 0, stability: 20 }

/** The entry a wording finds. */
const ownerOf = (cue: Node): number => Number(cue.occurrence!.split('/')[1])

/**
 * What the findings of a dream end: the entries that are overturned, by which other and `since` when for each correction that says so; and those that
 * are `placed`, each with the finding that is to stand there.
 */
function endedBy(found: DreamFinding[], entry: (id: number) => Node, replace: boolean) {
  const overturned = new Map<number, number>(), since = new Map<DreamFinding, Date>(), placed = new Map<number, DreamFinding>()
  const said = (finding: DreamFinding) => whenOf(entry(finding.from[1]!)).getTime()
  for (const finding of found.filter((f) => f.what === 'correction' && !f.hunch).sort((a, b) => said(a) - said(b))) {
    const [older, newer] = finding.from as [number, number], start = correctedAt(entry(older), entry(newer))
    if (start && !overturned.has(older) && !overturned.has(newer)) overturned.set(older, newer), since.set(finding, start)
  }
  for (const finding of replace ? found.filter((f) => f.what === 'entry' && !f.hunch) : []) {
    const sources = finding.from.map(entry), common = commonOf(sources)
    // what holds only until a day would be told after it, or take with it what still holds
    if (sources.some((n) => n.validity?.end)) continue
    for (const n of sources) if (correctable(n) && !overturned.has(n.id) && !placed.has(n.id) && standsFor(common, n)) placed.set(n.id, finding)
  }
  return { overturned, since, placed }
}

/** Since when the later of two entries holds instead of the earlier one: since it began to, or was said. Nothing where the times do not fit. */
function correctedAt(older: Node, newer: Node): Date | undefined {
  const begun = older.validity?.from, said = whenOf(newer), { from, end, supersededBy } = newer.validity ?? {}
  const start = from ?? (begun && begun > said ? begun : said)
  return older.validity?.supersededBy !== undefined || supersededBy !== undefined || (begun && start < begun) || (end && end <= start) ? undefined : start
}

/** The days an entry came up, this write included: the one it says, else those of the entries it came from, else today. */
function daysWith({ at }: Pick<MemoryWrite, 'at'>, sources: Node[], held: Node | undefined, now: Date): string[] {
  const said = at ? [dayOf(at)] : sources.length > 0 ? [] : [dayOf(now)]
  return [...new Set([...(held ? daysOf(held) : []), ...said, ...sources.flatMap(daysOf)])].sort()
}

const reachOf = (next: Neighbour, steps: number, origin: number): Reach =>
  ({ steps, origin, from: next.from, kind: next.tie, weight: next.weight })

function wayOf(lens: Lens | undefined): Way {
  const way = lens === undefined ? plain : lenses[lens]
  if (!way) throw new RangeError(`there is no lens '${lens}'`)
  return way
}

/**
 * Since when a write says it holds: since it was said, else now, unless it says so or speaks of a time that is over. What it replaces may have
 * begun only after that, and then it is now as well.
 */
function startOf({ validFrom, validTo, at }: MemoryWrite, now: Date, replaced: Node[]): Date | undefined {
  if (validFrom || (validTo && validTo <= now)) return validFrom
  return at && at <= now && !replaced.some((n) => n.validity?.from && n.validity.from > at) ? at : now
}

/** Whether an entry held at some time from `from` to `to`. The same words about another time are another entry. */
const overlaps = (held: Validity | undefined, from: Date | undefined, to: Date | undefined): boolean =>
  !(held?.end && from && held.end <= from) && !(held?.from && to && to <= held.from)
