import { isSameNumber, isSameSignals } from './signals.ts'
import type { AgeSample, GraphNode } from './store.ts'

const isSameSample = (a: AgeSample, b: AgeSample): boolean => isSameNumber(a.ordinal, b.ordinal) && isSameNumber(a.volume, b.volume) && isSameNumber(a.elapsedDays, b.elapsedDays)

/**
 * Whether an entry is still what it was when it was judged to have faded, so that it can be deleted. The revision alone doesn't
 * tell: using an entry or linking it changes how well it is remembered, and moves no revision.
 */
export const isUnchanged = (judged: GraphNode, now: GraphNode): boolean =>
  judged.id === now.id && judged.revision === now.revision && judged.grade === now.grade && judged.recallCount === now.recallCount && judged.degree === now.degree
  && isSameNumber(judged.stability, now.stability) && isSameNumber(judged.difficulty, now.difficulty) && isSameSignals(judged.signals, now.signals)
  && isSameNumber(judged.age, now.age) && isSameSample(judged.ages, now.ages)
  && isSameNumber(judged.strength, now.strength) && isSameNumber(judged.strengthAge, now.strengthAge) && isSameSample(judged.strengthAges, now.strengthAges)
