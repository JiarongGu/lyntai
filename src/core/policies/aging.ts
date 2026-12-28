// What counts as age. A memory ages by what is written to it, so one that is rarely used forgets slowly.

import { ArgumentError } from '../errors.ts'
import { onlyKnown, ranges, requireNumber } from '../options.ts'
import type { MemoryWrite } from '../records.ts'
import type { AgeSample } from '../store.ts'
import type { AgeComposition, Aging, Tick } from './contracts.ts'

const day = 86_400_000

/** Each write counts 1. Put it in `burstDampened`, or a large import ages everything before it by its number of entries. */
export const perWrite = (): Aging => ({ kind: 'derivable', advance: () => ({ position: 1, encoding: 1 }), age: (sample) => sample.ordinal })

/** Each write counts by its length, 1 for every `perUnit` characters. Put it in `burstDampened` too. */
export function contentSize(perUnit = 200): Aging {
  requireNumber(perUnit, ranges.positive, 'contentSize', 'perUnit', 'the length of every write is divided by it.')
  return { kind: 'derivable', advance: (write) => ({ position: write.content.length / perUnit, encoding: 1 }), age: (sample) => sample.volume / perUnit }
}

export interface ElapsedOptions {
  /** Defaults to the system clock. */
  now?: () => Date
}

/** Entries age by the calendar, in days. A memory that nobody uses then forgets too. */
export function elapsed(options: ElapsedOptions = {}): Aging {
  onlyKnown('elapsed', options, ['now'] satisfies (keyof ElapsedOptions)[])
  const { now = () => new Date() } = options, previous = new Map<string, number>()
  return {
    kind: 'derivable',
    advance(_write, engine) {
      const at = now().getTime(), last = previous.get(engine)
      previous.set(engine, at)
      return { position: last === undefined ? 0 : Math.max(0, (at - last) / day), encoding: 1 }
    },
    age: (sample) => sample.elapsedDays,
  }
}

export interface BurstOptions {
  /** What is dampened. Defaults to `perWrite()`. */
  inner?: Aging
  /** Longest gap within a burst, in milliseconds. A steady stream of writes with shorter gaps is one burst. Defaults to 5,000. */
  window?: number
  /** Defaults to the system clock. */
  now?: () => Date
}

export interface BurstDampened extends Aging {
  /** Number of engines whose last burst is still held. */
  readonly trackedEngines: number
}

/**
 * Dampens writes in quick succession: number `n` of a burst counts 1/n, and starts out with 1/√n of the usual stability. So an
 * import of 200 entries ages the memory by about 6, and fades sooner itself. `burstDampened()` is the default.
 */
export function burstDampened(options: BurstOptions = {}): BurstDampened {
  onlyKnown('burstDampened', options, ['inner', 'window', 'now'] satisfies (keyof BurstOptions)[])
  const { inner = perWrite(), window = 5000, now = () => new Date() } = options
  const bursts = new Map<string, { last: number; count: number }>()
  let swept = -Infinity
  // an engine past the window starts anew whether it is held or not, so a name for every user doesn't pile up
  const evict = (at: number): void => {
    if (bursts.size <= 64 || at - swept <= window) return
    swept = at
    for (const [engine, { last }] of bursts) if (at - last > window) bursts.delete(engine)
  }
  return {
    kind: 'accumulating',
    get trackedEngines() { return bursts.size },
    advance(write, engine) {
      const tick = inner.advance(write, engine), at = now().getTime(), { last, count } = bursts.get(engine) ?? { last: -Infinity, count: 0 }
      const n = at - last > window ? 1 : count + 1
      bursts.set(engine, { last: at, count: n })
      evict(at)
      return { position: tick.position / n, encoding: tick.encoding / Math.sqrt(n) }
    },
    // an engine reads the position it kept, since no sample tells how the writes were spread
    age: (sample) => inner.age(sample),
  }
}

/** The default way to combine several: ages and positions add up, and encodings are multiplied. */
export const summedAges: AgeComposition = {
  advance(ticks) {
    if (ticks.length === 0) return { position: 1, encoding: 1 }
    let position = 0, encoding = 1
    for (const tick of ticks) {
      position += tick.position
      encoding *= tick.encoding
    }
    return { position, encoding }
  },
  age(ages) {
    let total = 0
    for (const age of ages) total += age
    return total
  },
}

export interface AgeResolver {
  /** Whether any of them can work out an age from a sample. */
  readonly anyDerivable: boolean
  advance(write: MemoryWrite, engine: string): Tick
  /** The age of an entry, from its sample and from the position it was kept at. */
  compose(sample: AgeSample, accumulated: number): number
}

/** What an engine ages by. No agings, or an empty list, means `burstDampened()`. */
export function resolveAges(aging?: Iterable<Aging>, composition: AgeComposition = summedAges): AgeResolver {
  const given = [...(aging ?? [])], all = given.length === 0 ? [burstDampened()] : given
  const accumulating = all.filter(({ kind }) => kind === 'accumulating').length
  if (accumulating > 1) throw new ArgumentError(`${accumulating} accumulating agings were given; at most one is supported. The store keeps a single position, and two agings that depend on what came before can't share it without blending their histories.`)
  return {
    anyDerivable: all.some(({ kind }) => kind === 'derivable'),
    advance(write, engine) {
      const ticks = all.map((one) => one.advance(write, engine)), { position, encoding } = composition.advance(ticks)
      // the stored position is the accumulating one's alone: the others work theirs out from the sample, and would count twice
      const kept = ticks.filter((_, i) => all[i]!.kind === 'accumulating')
      return { position: kept.length > 0 ? composition.advance(kept).position : position, encoding }
    },
    compose: (sample, accumulated) => composition.age(all.map((one) => (one.kind === 'derivable' ? one.age(sample) : accumulated))),
  }
}
