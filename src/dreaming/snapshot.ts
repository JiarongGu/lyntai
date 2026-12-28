import type { Cancel } from '../core/models.ts'
// A journal as it was read: its originals, what holds of the dreams over them, and what can be made of both.

import { randomUUID } from 'node:crypto'
import { ArgumentError, ArgumentRangeError } from '../core/errors.ts'
import type { Grade, Relation } from '../core/records.ts'
import type { GraphLink, GraphStore } from '../core/store.ts'
import { isBlank } from '../core/text/search-terms.ts'
import { verdictOn } from './checks.ts'
import type { DreamRejection } from './planner.ts'
import { buildGraph, type DreamGraph, type DreamReading } from './graph.ts'
import { displayText, keyOf, outputsOf, type DreamChange, type DreamFeedback, type DreamGeneration, type DreamSource } from './records.ts'
import { Fingerprints, type DreamScope, type DreamState } from './state.ts'

/** What can be read: an original with a `source` of its own, or what a dream made of several. */
export interface DreamEntry {
  text: string
  grade: Grade
  /** Keys of the originals. */
  sources: readonly string[]
  /** Absent for an original. */
  change?: DreamChange
}

/** An approved intuition and what became of it. A correction outweighs a confirmation. */
export interface DreamIntuition {
  claim: DreamChange
  confirmedAt?: Date
  correctedAt?: Date
}

export interface IntuitionScore {
  confirmed: number
  corrected: number
  open: number
}

interface Read {
  selectiveInvalidation?: boolean
  book: number
  state: DreamState
  sources: readonly DreamSource[]
  links: readonly GraphLink[]
  now: () => Date
}
/** What the journal and the planner need of a snapshot, and nobody else. */
export interface Insides extends Read {
  fingerprints: Fingerprints
  unread(): string[]
}
const insides = new WeakMap<DreamSnapshot, Insides>()
export const insidesOf = (snapshot: DreamSnapshot): Insides => insides.get(snapshot)!

/** One reading of a journal. It doesn't follow what is written later, so read again after a change of an original. */
export class DreamSnapshot {
  readonly book: number
  /** Moves on with every change of the journal. */
  readonly revision: number
  readonly selection: DreamScope
  readonly sources: readonly DreamSource[]
  /** The latest generation, also if it no longer holds. */
  readonly headId: string | undefined
  /** The latest generation cites an original that was changed or removed. `undo` or `clear` it before the next dream. */
  readonly stale: boolean
  /** Generations whose originals are still as they were, oldest first. */
  readonly history: readonly DreamGeneration[]
  /** The latest generation, unless it is stale. */
  readonly active: DreamGeneration | undefined
  /** Texts of the rules that were accepted for the context of your application. */
  readonly context: readonly string[]
  /** All originals, and then what the dreams made of them. */
  readonly entries: readonly DreamEntry[]

  constructor(read: Read) {
    const { book, state, sources } = read, fingerprints = new Fingerprints(sources, state)
    this.book = book
    this.revision = state.revision
    this.selection = state.selection
    this.sources = sources
    this.history = read.selectiveInvalidation
      ? state.history.map(generation => surviving(generation, sources, fingerprints))
      : state.history.filter((generation) => holds(generation, sources, fingerprints))
    this.headId = state.history.at(-1)?.id
    this.stale = this.headId !== this.history.at(-1)?.id
    this.active = this.stale ? undefined : this.history.at(-1)
    const outputs = this.active ? outputsOf(this.active) : [], texts = new Set(sources.map(({ text }) => text))
    this.context = outputs.filter(({ accepted }) => accepted).map(displayText)
    this.entries = [
      ...sources.map(({ text, grade, key }): DreamEntry => ({ text, grade, sources: [key] })),
      ...outputs.filter(({ kind, text }) => kind !== 'link' && !texts.has(text)).map((change): DreamEntry => ({ text: displayText(change), grade: 'associative', sources: change.evidence.map(({ key }) => key), change })),
    ]
    const { active } = this, deferred = new Set(active?.deferred)
    insides.set(this, {
      ...read, fingerprints,
      // all of them before the first dream, and else what that one hasn't read as it is now
      unread: () => sources.filter(({ key }) => !active || active.inputs[key] !== fingerprints.of(key) || deferred.has(key)).map(({ key }) => key),
    })
  }

  /** One for each approved intuition of the history. Taken over by a later generation it counts once. */
  get intuitions(): DreamIntuition[] {
    const all: DreamIntuition[] = [], open = new Map<string, DreamIntuition>()
    for (const { changes, proposedAt } of this.history) {
      for (const change of changes) {
        const revised = change.revises === undefined ? undefined : open.get(change.revises)
        if (revised) revised.correctedAt = proposedAt, open.delete(change.revises!)
        const held = change.feedback === 'confirmed' ? open.get(change.parents[0]!) : undefined
        if (held) held.confirmedAt ??= proposedAt
        if (!change.intuitionAt) continue
        const intuition: DreamIntuition = { claim: change }
        open.set(keyOf(change), intuition)
        all.push(intuition)
      }
    }
    return all
  }

  /** What became of the intuitions up to an instant, inclusive. Without one, up to now. */
  score(through?: Date): IntuitionScore {
    const at = through?.getTime() ?? Infinity, score: IntuitionScore = { confirmed: 0, corrected: 0, open: 0 }, isBy = (time: Date | undefined) => time !== undefined && time.getTime() <= at
    for (const { claim, confirmedAt, correctedAt } of this.intuitions) if (isBy(claim.intuitionAt)) score[isBy(correctedAt) ? 'corrected' : isBy(confirmedAt) ? 'confirmed' : 'open']++
    return score
  }

  /**
   * Prepare a verdict on one intuition by its key, which entries of a built graph have in `dream.key`. After a wrong answer name
   * the one the answer relied on, and not all it could see. Nothing is written before `apply`.
   */
  review(key: string, feedback: DreamFeedback, note: string): DreamPlan {
    if (isBlank(note)) throw new ArgumentError('A verdict needs a note that isn\'t blank.')
    if (feedback !== 'confirmed' && feedback !== 'corrected' && feedback !== 'wrong-answer') throw new ArgumentRangeError(`A verdict is 'confirmed', 'corrected' or 'wrong-answer', and not '${String(feedback)}'.`)
    const { active } = this, claim = active && outputsOf(active).find((change) => change.intuitionAt && keyOf(change) === key), { fingerprints, unread, now } = insidesOf(this)
    if (!active || !claim) throw new ArgumentError(`There is no active intuition '${key}' in this reading.`)
    // what wasn't read as it is now stays unread for the next dream
    const deferred = unread()
    return new DreamPlan(this, {
      id: randomUUID(), proposedAt: now(), inputs: Object.fromEntries(fingerprints.all()), changes: [verdictOn(claim, feedback, note)], calls: [], skippedSources: deferred.length, deferred, oldestNext: active.oldestNext, deleteOriginals: false, retained: [], rebuilds: [],
    })
  }

  /**
   * Put a reading of it into a graph of its own, to recall, open and walk. Without a `store` it is kept in this process. Each has a
   * name of its own, so a reference is good for one of them.
   */
  build(reading: DreamReading = 'both', store?: GraphStore, cancel?: Cancel): Promise<DreamGraph> {
    return buildGraph(this, insidesOf(this).links, reading, store, cancel)
  }
}

/** Whether all that a generation cites is as it was. */
function holds(generation: DreamGeneration, sources: readonly DreamSource[], fingerprints: Fingerprints): boolean {
  const { inputs, retained, changes } = generation, isAsRead = (key: string) => fingerprints.has(key) && fingerprints.of(key) === inputs[key]
  const cited = new Set([...retained, ...changes].flatMap(({ evidence }) => evidence).filter(({ quote }) => quote !== '').map(({ key }) => key))
  if (![...cited].every(isAsRead)) return false
  // a later original with the text of a dream would take its place in a graph without a word
  const made = new Set(outputsOf(generation).filter(({ kind }) => kind !== 'link').flatMap((change) => [change.text, displayText(change)]))
  return !sources.some(({ key, text }) => made.has(text) && !isAsRead(key))
}

/** Project each generation without rewriting the evidence kept for history and undo. Evidence already includes ancestors' originals. */
function surviving(generation: DreamGeneration, sources: readonly DreamSource[], fingerprints: Fingerprints): DreamGeneration {
  const unchanged = (key: string) => fingerprints.has(key) && fingerprints.of(key) === generation.inputs[key]
  const collisions = new Set(sources.filter(source => !unchanged(source.key)).map(source => source.text))
  const removed = new Set<string>()
  function keep(change: DreamChange): DreamChange[] {
    const evidence = change.evidence.filter(e => e.quote === '' || unchanged(e.key))
    // A link needs both endpoints. Automatic feedback cites the new witness last.
    const lostWitness = change.feedback && change.callIndex !== undefined && evidence.at(-1) !== change.evidence.at(-1)
    if (!evidence.length || lostWitness || (change.kind === 'link' && evidence.length !== change.evidence.length)
      || (change.kind !== 'link' && (collisions.has(change.text) || collisions.has(displayText(change))))) {
      removed.add(keyOf(change))
      return []
    }
    return [{ ...change, evidence }]
  }
  const retained = generation.retained.flatMap(keep), changes = generation.changes.flatMap(keep)
  function detach(change: DreamChange): DreamChange {
    const parents = change.parents.filter(key => !removed.has(key))
    return { ...change, parents, parentDates: Object.fromEntries(Object.entries(change.parentDates).filter(([key]) => !removed.has(key))) }
  }
  const rebuilds = generation.rebuilds.map(row => ({ ...row, sources: row.sources.filter(unchanged) })).filter(row => row.sources.length)
  return { ...generation, retained: retained.map(detach), changes: changes.map(detach), rebuilds }
}

/** What a dream proposes, to be looked through and applied by the journal it came from. */
export class DreamPlan {
  readonly before: DreamSnapshot
  readonly after: DreamGeneration

  /** Only on request, never written into the journal. */
  declare readonly rejected?: readonly DreamRejection[]

  constructor(before: DreamSnapshot, after: DreamGeneration, rejected?: readonly DreamRejection[]) {
    this.before = before
    this.after = after
    if (rejected) this.rejected = rejected
  }

  /** Say of a proposed link that its first original disputes or amends the second. Both stay current. */
  withRelation(index: number, relation: Relation): DreamPlan {
    const { changes } = this.after, change = changes[index]
    if (change?.kind !== 'link' || (relation !== 'disputes' && relation !== 'amends')) throw new ArgumentError('Expected a direct link and a known relation.')
    return new DreamPlan(this.before, { ...this.after, changes: changes.with(index, { ...change, relation }) }, this.rejected)
  }

  /** Approve some of the changes by their index, and take short general rules among them into the context. */
  select(approve: Iterable<number>, promote: Iterable<number> = []): DreamPlan {
    const { changes } = this.after, keep = new Set(approve), accept = new Set(promote)
    if (![...keep].every((i) => Object.hasOwn(changes, i)) || ![...accept].every((i) => keep.has(i) && changes[i]!.promote)) throw new ArgumentError('Invalid dream selection.')
    return new DreamPlan(this.before, { ...this.after, changes: changes.map((change, i) => ({ ...change, accepted: accept.has(i) })).filter((_, i) => keep.has(i)) }, this.rejected)
  }
}
