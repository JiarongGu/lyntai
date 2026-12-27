// What counts as time passing. The memory stands at a position that moves on as it is written to, and the age of an entry, or of a tie, is how far it
// has moved since that was last used. What moves it, and how far, is said here.

export interface Tick {
  /** How far a write moves the memory on: how much it crowds what was there before. */
  advance: number
  /** How firmly the entry is held beside an ordinary one: 1, or less for what is taken in in a rush. */
  firmness: number
}

export interface Aging {
  /** What a write does. `last` is when the memory was written to before. */
  tick(write: { content: string }, now: Date, last: Date | undefined): Tick
  /** How far the memory moves on between the last write and now, though nobody writes. Not at all when left out. */
  idle?(last: Date, now: Date): number
}

/** Every write counts the same: what is seldom used in a quiet memory is long remembered. */
export const perWrite = (): Aging => ({ tick: () => ({ advance: 1, firmness: 1 }) })

/** A long text crowds more than a note: so many characters count as one write. */
export const perLength = (characters = 200): Aging => ({ tick: ({ content }) => ({ advance: content.length / characters, firmness: 1 }) })

const days = (from: Date, to: Date): number => Math.max(0, to.getTime() - from.getTime()) / 86_400_000

/** A day is a day, also where nobody writes. For a memory in which "untouched for three months" means something. */
export const byCalendar = (): Aging => ({ tick: (_, now, last) => ({ advance: last ? days(last, now) : 0, firmness: 1 }), idle: days })

/**
 * Of writes that follow within `window` milliseconds of each other each counts for less, and is held less firmly: reading in a document neither buries
 * what was known before it, nor stays as long as a note written by itself. It remembers the last write, so give each memory one of its own.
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

/** Several at once: what each of them moves is added up. */
export const together = (...all: Aging[]): Aging => ({
  tick(write, now, last) {
    const ticks = all.map((aging) => aging.tick(write, now, last))
    return { advance: ticks.reduce((sum, t) => sum + t.advance, 0), firmness: ticks.reduce((product, t) => product * t.firmness, 1) }
  },
  idle: (last, now) => all.reduce((sum, aging) => sum + (aging.idle?.(last, now) ?? 0), 0),
})
