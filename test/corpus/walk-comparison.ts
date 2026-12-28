// Compares ways to walk a memory over the same questions, and says what the numbers support. An option is only judged where it was
// seen to act: one that never did scores the same as one that makes no difference.

import { fingerprintOf, mcNemar, meanOf, pairedMeanInterval, pairedRateInterval, type Interval } from './statistics.ts'
import { cosineLift, type WalkReading } from './walks.ts'

export interface WalkStore {
  /** Links by kind, and their weights together. */
  edges: Readonly<Record<string, number>>
  weights: Readonly<Record<string, number>>
  /** Entries that were learned about before the walks. */
  taught: number
  /** The walks left everything as it was. */
  untouched: boolean
}

export interface WalkArm {
  name: string
  /** The arm that is the same but for one option. */
  off?: string
  readings: readonly WalkReading[]
  store?: WalkStore
  /** Why it wasn't seen doing what it is named for. */
  unmet?: string
}

export interface WalkRun {
  model: string
  /** Names the texts, so that runs over others aren't compared. */
  corpus: string
  settings: string
  commit?: string
  /** False where a stand-in made the vectors, so nothing was measured. */
  isEvidence: boolean
  arms: readonly WalkArm[]
  command?: string
  holds?: string
}

// ——— whether an arm was seen doing what it is named for. Each returns why not, or nothing. ———

const resembles = 'resembles'
const total = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0)
const reachedAlong = ({ readings }: WalkArm, kind: string): number => total(readings.map(({ along }) => along?.[kind] ?? 0))
/** The first kind but this one of which the stores hold different numbers. */
const otherKind = (a: WalkStore, b: WalkStore, but?: string): string | undefined => Object.keys({ ...a.edges, ...b.edges }).find((kind) => kind !== but && (a.edges[kind] ?? 0) !== (b.edges[kind] ?? 0))

export const leftAlone = ({ name, store }: WalkArm): string | undefined => (store?.untouched === false ? `reading \`${name}\` changed its store, so later questions met another one` : undefined)

export function wanders(arm: WalkArm): string | undefined {
  const near = reachedAlong(arm, resembles)
  if (near > 0) return `\`${arm.name}\` reached ${near} entries by resemblance, which \`wander\` does not walk`
  return total(arm.readings.map(({ reached }) => reached)) === 0 ? `\`${arm.name}\` reached nothing past its first page` : undefined
}

export const walksResemblance = (arm: WalkArm): string | undefined => (reachedAlong(arm, resembles) === 0 ? `\`${arm.name}\` reached nothing by resemblance, so limiting those links could not show` : undefined)

export const movesFirstPages = (off: WalkArm, on: WalkArm): string | undefined =>
  pathsOf(off, on).some(([a, b]) => `${a[0]}` !== `${b[0]}`) ? undefined : `\`${on.name}\` returned every first page of \`${off.name}\` unchanged, so the option never re-ranked one`

export function keepsToCaps(off: WalkArm, on: WalkArm, caps: Readonly<Record<string, number>>): string | undefined {
  const isOver = ({ along }: WalkReading): boolean => Object.entries(caps).some(([kind, most]) => along !== undefined && (along[kind] ?? 0) > most)
  if (on.readings.some(isOver)) return `\`${on.name}\` holds more of a kind than its share allows`
  return off.readings.some(isOver) ? undefined : `no walk of \`${off.name}\` held more of a kind than the shares allow, so they never applied`
}

export function linksLess({ store: all }: WalkArm, { store: fewer }: WalkArm): string | undefined {
  if (!all || !fewer) return 'a store was not counted'
  const before = all.edges[resembles] ?? 0, after = fewer.edges[resembles] ?? 0
  if (after >= before) return `the limit refused no link: ${before} by resemblance without it, ${after} with it`
  if (after === 0) return 'the limit refused every resemblance link, which is another arm: a store without the kind'
  const kind = otherKind(all, fewer, resembles)
  return kind === undefined ? undefined : `the stores also differ in \`${kind}\` links, so there are two differences`
}

export const isTaught = ({ name, store }: WalkArm): string | undefined => (store && store.taught > 0 ? undefined : `the history of \`${name}\` taught its store nothing`)

export function strengthens({ store: plain }: WalkArm, { store: heavier }: WalkArm): string | undefined {
  if (!plain || !heavier) return 'a store was not counted'
  const kind = otherKind(plain, heavier)
  if (kind !== undefined) return `the stores differ in how many \`${kind}\` links they hold, so weight is not the one difference`
  const before = total(Object.values(plain.weights)), after = total(Object.values(heavier.weights))
  return after > before ? undefined : `no walked edge was strengthened: the links weigh ${before.toFixed(0)} without it and ${after.toFixed(0)} with it`
}

/** The walks of both for every question that both kept one for. */
function pathsOf(off: WalkArm, on: WalkArm): [WalkPath, WalkPath][] {
  const before = new Map(off.readings.map(({ question, path }) => [question, path]))
  return on.readings.flatMap(({ question, path }) => { const other = before.get(question); return path && other ? [[other, path] as [WalkPath, WalkPath]] : [] })
}
type WalkPath = NonNullable<WalkReading['path']>

// ——— comparing two arms ———

export interface WalkMetric {
  name: string
  isHigherFurther: boolean
  of(reading: WalkReading): number | undefined
}
export const walkMetrics: readonly WalkMetric[] = [
  { name: 'cosine above the store\'s', isHigherFurther: false, of: cosineLift },
  { name: 'overlap with pure cosine', isHigherFurther: false, of: (r) => r.nearOverlap },
  { name: 'new ground per entry', isHigherFurther: true, of: (r) => r.groundPerEntry },
  { name: 'share landing on hubs', isHigherFurther: false, of: (r) => r.hubShare },
]

export interface WalkChange extends Interval {
  metric: string
  pairs: number
  off: number
  on: number
  mean: number
  /** Unresolved where it may as well be chance. */
  move: 'unresolved' | 'further' | 'nearer'
}

/**
 * `propose-on` needs a metric that went further, none that came nearer, and a first page that can't have lost much. That takes
 * about 100 questions with an answer, even if none was lost. It is what the numbers say, and not a decision.
 */
export type WalkVerdict = 'propose-on' | 'keep-off' | 'first-page-dropped' | 'undecided' | 'unmeasured'

export interface WalkComparison {
  off: string
  on: string
  questions: number
  unpaired: number
  /** Questions with an answer, and the share of first pages that had it. */
  firstPagePairs: number
  firstPageOff: number
  firstPageOn: number
  onlyOff: number
  onlyOn: number
  /** Chance of such a difference between the first pages if there were none. */
  firstPageChance: number
  /** The most that may have been lost, below 0. */
  firstPageLow: number
  reachedOff: number
  reachedOn: number
  changes: readonly WalkChange[]
  verdict: WalkVerdict
  /** Absent if the walks weren't kept. */
  walksChanged?: number
  unmet?: string
}

/** With fewer pairs than this nothing is resolved. The same difference on a handful would look like certainty. */
const leastPairs = 20
/** The most the first page may lose. */
const firstPageMargin = 0.02
/** For 5% shared among the four metrics, since any one of them can decide. */
const sharedQuantile = 2.497705

export function compareArms(off: WalkArm, on: WalkArm): WalkComparison {
  const before = new Map(off.readings.map((reading) => [reading.question, reading])), after = new Map(on.readings.map((reading) => [reading.question, reading]))
  const pairs = [...before.keys()].filter((question) => after.has(question)).sort().map((question) => [before.get(question)!, after.get(question)!] as const)
  const judged = pairs.flatMap(([a, b]) => (a.firstPageHit === undefined || b.firstPageHit === undefined ? [] : [[a.firstPageHit, b.firstPageHit] as const]))
  const onlyOff = judged.filter(([a, b]) => a && !b).length, onlyOn = judged.filter(([a, b]) => !a && b).length
  const chance = mcNemar(onlyOff, onlyOn), { low } = pairedRateInterval(onlyOff, onlyOn, judged.length), changes = walkMetrics.map((metric) => changeOf(metric, pairs))
  const paths = pathsOf(off, on), walksChanged = paths.length === 0 ? undefined : paths.filter(([a, b]) => JSON.stringify(a) !== JSON.stringify(b)).length
  const unmet = off.unmet ?? on.unmet ?? (walksChanged === 0 ? 'every walk is the same entry for entry, so there is no difference to read' : undefined)
  const moved = (move: WalkChange['move']): boolean => changes.some((change) => change.move === move)
  const verdict: WalkVerdict = unmet !== undefined ? 'unmeasured'
    : onlyOff > onlyOn && chance < 0.05 ? 'first-page-dropped'
    : changes.every((change) => change.pairs < leastPairs) ? 'undecided'
    : !moved('further') ? 'keep-off'
    : moved('nearer') || judged.length < leastPairs || low < -firstPageMargin ? 'undecided'
    : 'propose-on'
  return {
    off: off.name, on: on.name, questions: pairs.length, unpaired: before.size + after.size - 2 * pairs.length, firstPagePairs: judged.length, firstPageOff: meanOf(judged.map(([a]) => Number(a))), firstPageOn: meanOf(judged.map(([, b]) => Number(b))),
    onlyOff, onlyOn, firstPageChance: chance, firstPageLow: low, reachedOff: meanOf(pairs.map(([a]) => a.reached)), reachedOn: meanOf(pairs.map(([, b]) => b.reached)), changes, verdict,
    ...(walksChanged !== undefined && { walksChanged }), ...(unmet !== undefined && { unmet }),
  }
}

function changeOf({ name, isHigherFurther, of }: WalkMetric, pairs: readonly (readonly [WalkReading, WalkReading])[]): WalkChange {
  const both = pairs.flatMap(([a, b]) => { const x = of(a), y = of(b); return x === undefined || y === undefined ? [] : [[x, y] as const] })
  const { mean, low, high } = pairedMeanInterval(both.map(([a, b]) => b - a), sharedQuantile)
  return { metric: name, pairs: both.length, off: meanOf(both.map(([a]) => a)), on: meanOf(both.map(([, b]) => b)), mean, low, high, move: both.length < leastPairs || (low <= 0 && high >= 0) ? 'unresolved' : (mean > 0) === isHigherFurther ? 'further' : 'nearer' }
}

/** Every arm with the one that is the same but for its option. */
export function comparisonsIn({ arms }: WalkRun): WalkComparison[] {
  const byName = new Map(arms.map((arm) => [arm.name, arm]))
  return arms.flatMap((arm) => { const off = arm.off === undefined ? undefined : byName.get(arm.off); return off ? [compareArms(off, arm)] : [] })
}

function assertSame(what: string, parts: Record<string, readonly [string, string]>, so: string): void {
  for (const [name, [a, b]] of Object.entries(parts)) if (a !== b) throw new Error(`The ${what} differ in ${name} ('${a}' against '${b}'); ${so}.`)
}

/** The same arms in two runs, for a change of the code. */
export function compareRuns(before: WalkRun, after: WalkRun): WalkComparison[] {
  assertSame('runs', { model: [before.model, after.model], corpus: [before.corpus, after.corpus], settings: [before.settings, after.settings], evidence: [`${before.isEvidence}`, `${after.isEvidence}`] }, 'they do not pair')
  const later = new Map(after.arms.map((arm) => [arm.name, arm]))
  return before.arms.flatMap((arm) => { const other = later.get(arm.name); return other ? [compareArms({ ...arm, name: `${arm.name} (before)` }, { ...other, name: `${arm.name} (after)` })] : [] })
}

/** Runs of the same arms over different texts as one. */
export function poolRuns(runs: readonly WalkRun[]): WalkRun {
  const first = runs[0]!, { command: _, ...rest } = first, armsOf = ({ arms }: WalkRun): string => arms.map(({ name }) => name).join(', ')
  for (const run of runs) {
    assertSame('slices', { model: [first.model, run.model], settings: [first.settings, run.settings], evidence: [`${first.isEvidence}`, `${run.isEvidence}`], commit: [first.commit ?? 'none', run.commit ?? 'none'], arms: [armsOf(first), armsOf(run)] }, 'they are not one run')
  }
  if (new Set(runs.map(({ corpus }) => corpus)).size < runs.length) throw new Error('Two of the slices are the same corpus.')
  const asked = runs.flatMap(({ arms }) => arms[0]!.readings.map(({ question }) => question)), twice = asked.find((question, i) => asked.indexOf(question) !== i)
  if (twice !== undefined) throw new Error(`Two slices ask a question under one key ('${twice}').`)
  return {
    ...rest, corpus: fingerprintOf(runs.map(({ corpus }) => corpus)), arms: first.arms.map((_, at) => pooledArm(runs.map(({ arms }) => arms[at]!))),
    holds: `${runs.length} slices, ${asked.length} questions: ${runs.map(({ holds }) => holds ?? '').join(' | ')}`,
  }
}

function pooledArm(parts: readonly WalkArm[]): WalkArm {
  const { store: _, unmet: _u, ...first } = parts[0]!, stores = parts.flatMap(({ store }) => store ?? []), slice = parts.findIndex(({ unmet }) => unmet !== undefined)
  const summed = (some: readonly Readonly<Record<string, number>>[]): Record<string, number> => {
    const sums = new Map<string, number>()
    for (const [kind, value] of some.flatMap(Object.entries<number>)) sums.set(kind, (sums.get(kind) ?? 0) + value)
    return Object.fromEntries(sums)
  }
  return {
    ...first, readings: parts.flatMap(({ readings }) => readings),
    ...(stores.length === parts.length && { store: { edges: summed(stores.map(({ edges }) => edges)), weights: summed(stores.map(({ weights }) => weights)), taught: total(stores.map(({ taught }) => taught)), untouched: stores.every(({ untouched }) => untouched) } }),
    ...(slice >= 0 && { unmet: `in slice ${slice + 1}, ${parts[slice]!.unmet}` }),
  }
}
