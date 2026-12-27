// Age measures how far memory has advanced since an entry or tie was last used.

export interface Tick {
  /** Age units added by this write. */
  advance: number
  /** Multiplier for initial stability. Use 1 for an ordinary write. */
  firmness: number
}

export interface Aging {
  /** Compute the advance and firmness for a write. `last` is the previous write time. */
  tick(write: { content: string }, now: Date, last: Date | undefined): Tick
  /** Age units since the last write. Defaults to 0 while idle. */
  idle?(last: Date, now: Date): number
}

/** Advance one age unit per write. */
export const perWrite = (): Aging => ({ tick: () => ({ advance: 1, firmness: 1 }) })

/** Advance one age unit per 200 characters by default. */
export const perLength = (characters = 200): Aging => ({ tick: ({ content }) => ({ advance: content.length / characters, firmness: 1 }) })

const days = (from: Date, to: Date): number => Math.max(0, to.getTime() - from.getTime()) / 86_400_000

/** Measure age in elapsed days, including idle time. */
export const byCalendar = (): Aging => ({ tick: (_, now, last) => ({ advance: last ? days(last, now) : 0, firmness: 1 }), idle: days })

/**
 * Discount rapid writes to avoid aging the whole memory during a bulk load. Defaults to `perWrite()` over a
 * rolling 5,000 ms window. Create a separate instance per memory.
 */
export function inBursts(aging: Aging = perWrite(), window = 5000): Aging {
  let at = -Infinity, writes = 0
  return {
    ...aging,
    tick(write, now, last) {
      writes = now.getTime() - at <= window ? writes + 1 : 1
      at = now.getTime()
      const { advance, firmness } = aging.tick(write, now, last)
      return { advance: advance / writes, firmness: firmness / Math.sqrt(writes) }
    },
  }
}

/** Add the advances and multiply the firmness values of multiple aging policies. */
export const together = (...all: Aging[]): Aging => ({
  tick(write, now, last) {
    const ticks = all.map((aging) => aging.tick(write, now, last))
    return { advance: ticks.reduce((sum, t) => sum + t.advance, 0), firmness: ticks.reduce((product, t) => product * t.firmness, 1) }
  },
  idle: (last, now) => all.reduce((sum, aging) => sum + (aging.idle?.(last, now) ?? 0), 0),
})
