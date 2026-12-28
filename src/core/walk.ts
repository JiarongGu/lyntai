// A recall, and then step by step what is linked to what it found.

import type { MemoryEngine } from './engine.ts'
import { ArgumentError, isCallerMistake } from './errors.ts'
import { isStopped, type Cancel } from './models.ts'
import { onlyKnown } from './options.ts'
import { emptyRecall, isSameRef, ranOf, refKey, type MemoryItem, type MemoryQuery, type MemoryRecall, type Source } from './records.ts'

export interface EngineWalkOptions {
  /** How many of the new items of a step are opened for the next one. Defaults to 3. */
  seedsPerStep?: number
  /** How far each of them is followed. Defaults to 1. */
  hops?: number
  /** Most entries of the walk. Defaults to twice what the recall returned. */
  maxItems?: number
  /**
   * Choose the items to open for the next step, as many as you like. `[]` ends the walk. What you choose is a use of the entry, and
   * what the default picks isn't. Don't go by `relevance`, which an item reached over a link doesn't have.
   */
  seedSelector?: (step: EngineWalkStep) => Iterable<MemoryItem>
  /** Read every step through this lens. Defaults to the one of the query. */
  lens?: string
}

export interface EngineWalkStep {
  /** 1 for the recall. */
  number: number
  /** All entries so far, in the order they came. */
  items: MemoryItem[]
  /** Those that came with this step. */
  newItems: MemoryItem[]
  /** How many that were there as a headline have their full text since this step. */
  upgradedCount: number
  ran: Source[]
}

/**
 * Walk an engine. Leave the loop when you have enough; it ends by itself when a step brings nothing new or `maxItems` is reached.
 * The first step always comes, empty if the recall failed. A later one that fails ends the walk. An engine that can't open entries
 * gives one step.
 */
export function walkEngine(engine: MemoryEngine, query: MemoryQuery, options: EngineWalkOptions = {}, cancel?: Cancel): AsyncGenerator<EngineWalkStep, void, undefined> {
  // here and not in the generator, whose first line runs only when somebody asks for a step
  if (!engine || !query) throw new ArgumentError('A walk needs an engine and a query.')
  onlyKnown('walkEngine', options, ['seedsPerStep', 'hops', 'maxItems', 'seedSelector', 'lens'] satisfies (keyof EngineWalkOptions)[])
  return walk(engine, query, options, cancel)
}

async function* walk(engine: MemoryEngine, query: MemoryQuery, options: EngineWalkOptions, cancel?: Cancel): AsyncGenerator<EngineWalkStep, void, undefined> {
  const { seedsPerStep = 3, hops = 1, seedSelector, lens = query.lens } = options
  /** `undefined` if it failed. */
  const read = async (work: () => Promise<MemoryRecall>): Promise<MemoryRecall | undefined> => {
    try {
      return await work()
    } catch (error) {
      if (isStopped(cancel) || isCallerMistake(error)) throw error
      return undefined
    }
  }

  const recall = await read(() => engine.recall({ ...query, lens }, cancel)) ?? emptyRecall(), state = new WalkState(options.maxItems ?? recall.items.length * 2)
  state.beginStep()
  for (const item of recall.items) state.hold(item)
  let step = state.step(1, recall.ran)
  yield step

  if (!engine.expand) return
  const select = seedSelector ?? (({ newItems }: EngineWalkStep) => newItems.slice(0, Math.max(seedsPerStep, 0)))
  for (let number = 2; ; number++) {
    const seeds = [...select(step)], ran: Source[] = []
    if (seeds.length === 0) return
    state.beginStep()
    for (const seed of seeds) {
      cancel?.signal?.throwIfAborted()
      // the task above all: a selector can hand back any entry, and an ID is good for the whole engine
      const near = await read(() => engine.expand!({
        reference: seed.reference, taskKey: query.taskKey, hops, detail: query.detail, validity: query.validity, lens, chosen: seedSelector !== undefined, ...(seed.reach && { via: seed.reach }),
      }, cancel))
      // half a step would pass for a whole one
      if (!near) return
      ran.push(...near.ran)
      for (const item of near.items) state.hold(rebased(item, seed))
    }
    step = state.step(number, ranOf(...ran))
    if (step.newItems.length === 0 && step.upgradedCount === 0) return
    yield step
  }
}

/** Counted from where the walk began, and not from the entry that was opened on the way. */
function rebased(item: MemoryItem, seed: MemoryItem): MemoryItem {
  if (!item.reach || !seed.reach || !isSameRef(item.reach.origin, seed.reference)) return item
  return { ...item, reach: { ...item.reach, steps: seed.reach.steps + item.reach.steps, origin: seed.reach.origin } }
}

/** What a walk has come upon. */
export class WalkState {
  readonly #most: number
  readonly #at = new Map<string, number>()
  readonly items: MemoryItem[] = []
  newItems: MemoryItem[] = []
  upgradedCount = 0

  constructor(maxItems: number) {
    this.#most = maxItems
  }

  beginStep(): void {
    this.newItems = []
    this.upgradedCount = 0
  }

  hold(item: MemoryItem): void {
    const key = refKey(item.reference), at = this.#at.get(key), held = at === undefined ? undefined : this.items[at]
    if (at !== undefined && held) {
      if (held.content !== undefined || item.content === undefined) return
      // an entry that is opened comes back as if the way began there
      const { reach: _, ...whole } = item
      this.items[at] = { ...whole, ...(held.reach && { reach: held.reach }) }
      this.upgradedCount++
      return
    }
    if (this.items.length >= this.#most) return
    this.#at.set(key, this.items.length)
    this.items.push(item)
    this.newItems.push(item)
  }

  step(number: number, ran: Source[]): EngineWalkStep {
    return { number, items: [...this.items], newItems: this.newItems, upgradedCount: this.upgradedCount, ran }
  }
}
