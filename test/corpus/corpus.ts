// A made-up history of writes and questions with a known answer to each question, to measure how well a memory recalls.
//
// It is tuned to tell memories apart and not to be lifelike: an entry is asked for when 1.5 to 5 times its first stability has
// passed, where curves of forgetting differ most. At age 0 nothing is ever missed. Later than that, everything is.

import { ArgumentError } from '../../src/core/errors.ts'
import type { MemoryWrite } from '../../src/core/records.ts'
import { diverseNoise, languages, lexicons, type CorpusLanguage, type Lexicon } from './lexicon.ts'
import { seededRandom, type Random } from './random.ts'

export { languages, lexicons, type CorpusLanguage }

export interface CorpusShape {
  /** How often an entry is asked for while it matters. */
  reuseRatio: number
  /** Entries that answer nothing. */
  noiseDensity: number
  /** The higher, the fewer entries are stated once and asked for at the very end. */
  criticalRarity: number
  /** Entries on topics of their own. */
  candidateCount: number
  /** Open an entry after every so many questions for it. 0 for never. */
  expandRatio: number
  /**
   * Facts about one person, at most 3, each stated once and asked for by its subject alone. All of them answer each of these
   * questions, and words lead to one of them only, so the others have to come over links.
   */
  attributeCount: number
  attributeCue: 'discriminative' | 'shares-common-tokens'
  language: CorpusLanguage
  /** Authoritative entries, asked for by a question that shares no telling word with them. */
  authoritativeCount: number
  noiseKind: 'templated' | 'diverse'
  /** Entries that only their headline can be found by. */
  headlineOnlyCount: number
  /** Entries on what is done again and again, of two kinds: many earlier ones and few recent ones. 0, or 3 and more. */
  routineCount: number
  /** How many of them answer the question what is usually done. At least 2, or it would be a question for all or for any of them. */
  routineSupport: number
  /** Whether the recent ones or the many earlier ones answer it at the end. */
  routineAnswer: 'recent' | 'standing'
  /** Writes between the last of the recent ones and the question. */
  routineSettleWrites: number
}

export const defaultShape: Readonly<CorpusShape> = {
  reuseRatio: 4, noiseDensity: 8, criticalRarity: 6, candidateCount: 10, expandRatio: 0, attributeCount: 0, attributeCue: 'discriminative', language: 'english', authoritativeCount: 0, noiseKind: 'templated', headlineOnlyCount: 0,
  routineCount: 0, routineSupport: 3, routineAnswer: 'recent', routineSettleWrites: 0,
}

/** The 60 shapes that what is promised of a corpus is checked over. */
export function gridShapes(): CorpusShape[] {
  return [0, 1, 2, 8, 40].flatMap((noiseDensity) => [0, 1, 3, 5, 10, 40].flatMap((candidateCount) => [1, 10].map((reuseRatio) => ({ ...defaultShape, reuseRatio, noiseDensity, candidateCount }))))
}

export interface CorpusWrite { kind: 'write'; write: MemoryWrite }
export interface CorpusQuery {
  kind: 'query'
  text: string
  /** IDs of the entries that answer it at this point of the history. The same entry may answer an earlier question and not a later one. */
  relevantIds: readonly string[]
  /** How many of them make an answer. 0 for all. */
  supportNeeded: number
}
/** An entry that somebody opened after the question before it. It always answers that question. */
export interface CorpusExpand { kind: 'expand'; entryId: string }
/** Replay them one by one and in order. With all writes before all questions nothing would have grown old in between. */
export type CorpusStep = CorpusWrite | CorpusQuery | CorpusExpand

export const writesOf = (steps: readonly CorpusStep[]): CorpusWrite[] => steps.filter((step) => step.kind === 'write')
export const queriesOf = (steps: readonly CorpusStep[]): CorpusQuery[] => steps.filter((step) => step.kind === 'query')
export const expansionsOf = (steps: readonly CorpusStep[]): CorpusExpand[] => steps.filter((step) => step.kind === 'expand')
export const contentsOf = (steps: readonly CorpusStep[]): string[] => writesOf(steps).map(({ write }) => write.content)

// the delays below are 1.5, 5 and 3 times what a new entry of the default curve has
export const initialStability = 20
const hotDelay = 30, topicalDelay = 100, criticalFloor = 60
const hotRounds = 5
/** After this many rounds, an entry of a round no longer answers. */
const hotWindow = 2
/** Shared by the entries that are stated once. Enough of them for one more or less to make little difference. */
const criticalBudget = 240
const diverseNoiseWords = 5

/** The same shape and seed always make the same texts. The number of steps and their order don't depend on the seed. */
export function generateCorpus(shape: Partial<CorpusShape>, seed: number): CorpusStep[] {
  const { reuseRatio, noiseDensity, criticalRarity, expandRatio, attributeCue, language, noiseKind, routineSupport, routineAnswer, routineSettleWrites, ...counts } = { ...defaultShape, ...shape }
  const routineCount = Math.max(0, counts.routineCount)
  if (routineCount > 0 && routineCount < 3) throw new ArgumentError(`routineCount must be 0 or at least 3, or the earlier ones wouldn't be more than the recent ones (was ${routineCount})`)
  if (routineCount > 0 && routineSupport < 2) throw new ArgumentError(`routineSupport must be at least 2: 0 asks for all of them and 1 for any (was ${routineSupport})`)
  if (routineSettleWrites !== 0 && routineCount === 0) throw new ArgumentError(`routineSettleWrites does nothing without a routineCount (was ${routineSettleWrites})`)
  if (routineSettleWrites < 0) throw new ArgumentError(`routineSettleWrites is a number of writes and can't be negative (was ${routineSettleWrites})`)

  const random = seededRandom(seed), texts = lexicons[language], steps: CorpusStep[] = []
  let written = 0, padded = 0, reused = 0
  const filler = (): string => texts.fillers[random.below(texts.fillers.length)]!
  const write = (content: string, more?: Partial<MemoryWrite>): void => {
    steps.push({ kind: 'write', write: { taskKey: 'corpus', scope: 'sim', content, ...more } })
    written++
  }
  const ask = (text: string, relevantIds: readonly string[] = [], supportNeeded = 0): void => void steps.push({ kind: 'query', text, relevantIds, supportNeeded })
  const pad = (): void => write(texts.padding(`filler${padded++}`, filler()))
  /** Lets time pass by entries that match nothing, where a small shape has too few others. */
  const padTo = (target: number): void => { while (written < target) pad() }
  /** Writes entries of a class, and gives their IDs. */
  const writeAll = (name: string, count: number, contentOf: (id: string, i: number) => string, moreOf?: (id: string) => Partial<MemoryWrite>): string[] =>
    Array.from({ length: Math.max(0, count) }, (_, i) => {
      const id = `${name}${i}`
      write(contentOf(id, i), moreOf?.(id))
      return id
    })
  /** Asks again and again with a write in between, or every answer after the first would be the same one. */
  const reuse = (id: string, textAt: (k: number) => string): void => {
    for (let k = 0; k < Math.max(1, reuseRatio); k++) {
      if (k > 0) pad()
      ask(textAt(k), [id])
      if (expandRatio > 0 && ++reused % expandRatio === 0) steps.push({ kind: 'expand', entryId: id })
    }
  }

  const subjects = texts.attributeSubjects.slice(0, Math.max(0, counts.attributeCount))
  const attributeIds = writeAll('attribute', subjects.length, (id, i) => texts.attribute(id, subjects[i]!, texts.attributeValues[i]!, filler()))
  const authoritativeIds = writeAll('authoritative', counts.authoritativeCount, (id) => texts.authoritative(id, filler()), () => ({ grade: 'authoritative' }))
  const headlineOnlyIds = writeAll('headline', counts.headlineOnlyCount, (id) => texts.padding(id, filler()), (id) => ({ headline: `${texts.headlineMarker} ${id}` }))

  const recentRoutines = routineCount === 0 ? 0 : Math.max(1, Math.trunc(routineCount / 3))
  const standingIds = writeAll('routineA', routineCount - recentRoutines, (id) => texts.routine(id, 0, filler())), standingWritten = written
  if (routineCount > 0) {
    padTo(written + hotDelay)
    ask(texts.routineQuery, standingIds, routineSupport)
  }

  const criticalCount = Math.max(1, Math.trunc(criticalBudget / Math.max(1, criticalRarity)))
  const criticalIds = writeAll('critical', criticalCount, (id) => texts.critical(id, filler()))

  const candidateCount = Math.max(0, counts.candidateCount), units = Math.max(candidateCount, hotRounds), noiseCount = Math.max(1, noiseDensity)
  const topical: { due: number; id: string }[] = [], hot: { due: number; id: string }[] = []
  const reuseTopical = ({ due, id }: { due: number; id: string }): void => { padTo(due); reuse(id, (k) => texts.topicalRepeat(id, k)) }
  const reuseHot = ({ due, id }: { due: number; id: string }): void => { padTo(due); reuse(id, (k) => texts.hotRepeat(id, k)) }
  let noise = 0
  for (let unit = 0; unit < units; unit++) {
    for (const subject of subjects) ask(attributeCue === 'discriminative' ? texts.discriminativeCue(subject) : texts.commonTokenCue(subject), attributeIds)

    // what is about to stop mattering is asked for before the writes of this round, and once more after them, when it no longer answers
    const round = unit - hotWindow, stale = round >= 0 && round < hotRounds ? `hot${round}` : undefined
    if (stale && hot[0]?.id === stale) reuseHot(hot.shift()!)

    if (unit < candidateCount) {
      const id = `topic${unit}`
      write(texts.topical(id, filler()))
      topical.push({ due: written + topicalDelay, id })
    }
    if (unit < hotRounds) {
      const id = `hot${unit}`
      write(texts.hot(id, filler(), unit))
      hot.push({ due: written + hotDelay, id })
    }
    for (const target = Math.trunc((unit + 1) * noiseCount / units); noise < target; noise++) write(noiseOf(texts, noiseKind, `noise${noise}`, random))
    if (stale) ask(texts.hotStale(stale))
    while (topical[0] && topical[0].due <= written) reuseTopical(topical.shift()!)
    while (hot[0] && hot[0].due <= written) reuseHot(hot.shift()!)
  }
  topical.forEach(reuseTopical)
  hot.forEach(reuseHot)

  padTo(criticalCount + criticalFloor)
  for (const id of criticalIds) {
    ask(texts.criticalLookup(id), [id])
    ask(texts.criticalRecall(id), [id])
  }

  if (routineCount > 0) {
    padTo(standingWritten + criticalFloor)
    const recentIds = writeAll('routineB', recentRoutines, (id) => texts.routine(id, 1, filler()))
    padTo(written + routineSettleWrites)
    ask(texts.routineQuery, routineAnswer === 'standing' ? standingIds : recentIds, routineSupport)
  }
  // twice, since a page can have a place for them once and not again
  if (authoritativeIds.length > 0) for (let i = 0; i < 2; i++) ask(texts.unrelatedProbe, authoritativeIds)
  if (headlineOnlyIds.length > 0) ask(texts.headlineMarker, headlineOnlyIds)
  return steps
}

function noiseOf(texts: Lexicon, kind: CorpusShape['noiseKind'], id: string, random: Random): string {
  if (kind === 'templated') return texts.noise(id, texts.fillers[random.below(texts.fillers.length)]!)
  const drawn = new Set<number>()
  while (drawn.size < diverseNoiseWords) drawn.add(random.below(texts.noiseWords.length))
  return diverseNoise(texts, id, [...drawn].map((i) => texts.noiseWords[i]!))
}

const isId = (word: string): boolean => /^[A-Za-z][A-Za-z0-9]*[0-9]$/.test(word)

/** The ID in an entry's text, which is its second word. Diverse noise has it first, so that is refused. */
export function idOf(content: string): string {
  const id = content.split(' ')[1]
  if (id === undefined || !isId(id)) throw new ArgumentError(`'${content}' has no ID as its second word`)
  return id
}

/** The ID in an entry's text, wherever it is. */
export function idAnywhereIn(content: string): string {
  const id = content.split(/\s+/).find(isId)
  if (id === undefined) throw new ArgumentError(`'${content}' has no ID`)
  return id
}
