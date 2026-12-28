// Takes a memory through a corpus, and counts what a recall leaves out and what it brings along.

import type { MemoryEngine } from '../../src/core/engine.ts'
import type { MemoryItem, MemoryRef } from '../../src/core/records.ts'
import { idOf, type CorpusQuery, type CorpusStep } from './corpus.ts'

export interface RecallQuality {
  /** Share of the needed answers that didn't come. */
  missRate: number
  /** Share of the places asked for that went to something else. An empty place counts as none. */
  pollutionRate: number
}

/** One question. `supportNeeded` is how many of the relevant ones make an answer, 0 for all of them. */
export function qualityOf(recalled: readonly string[], relevant: readonly string[], limit: number, supportNeeded = 0): RecallQuality {
  const wanted = new Set(relevant), got = new Set(recalled), found = [...wanted].filter((id) => got.has(id)).length
  const needed = supportNeeded <= 0 ? wanted.size : Math.min(supportNeeded, wanted.size)
  return {
    missRate: needed === 0 ? 0 : Math.max(0, needed - found) / needed,
    pollutionRate: limit <= 0 ? 0 : recalled.filter((id) => !wanted.has(id)).length / limit,
  }
}

export interface Replay {
  limit: number
  idOf?: (content: string) => string
  /** Runs before each question, with the reference of every entry written so far by its ID in the corpus. */
  beforeQuery?: (query: CorpusQuery, written: ReadonlyMap<string, MemoryRef>) => void
  afterWrite?: (reference: MemoryRef) => void | Promise<void>
  /** Runs after each question, with the IDs in the corpus of what was recalled. */
  afterQuery?: (query: CorpusQuery, recalled: readonly string[], items: readonly MemoryItem[]) => void
}

/** All questions together: `miss` is the share of all answers wanted that didn't come, `pollution` the share of all that came that was noise. */
export interface NoiseShare {
  miss: number
  pollution: number
  expansions: number
}

/** Writes, asks and opens one after another, and in order. */
export async function replay(engine: MemoryEngine, steps: readonly CorpusStep[], { limit, idOf: read = idOf, beforeQuery, afterWrite, afterQuery }: Replay): Promise<NoiseShare> {
  const written = new Map<string, MemoryRef>(), ids = new Map<string, string>()
  let returned = 0, noise = 0, wanted = 0, missed = 0, expansions = 0
  for (const step of steps) {
    if (step.kind === 'write') {
      const { reference } = await engine.remember(step.write), id = read(step.write.content)
      written.set(id, reference)
      ids.set(reference.id, id)
      await afterWrite?.(reference)
    } else if (step.kind === 'query') {
      beforeQuery?.(step, written)
      const { items } = await engine.recall({ taskKey: 'corpus', scope: 'sim', query: step.text, limit }), got = items.map(({ reference }) => ids.get(reference.id) ?? reference.id)
      returned += got.length
      noise += got.filter((id) => id.startsWith('noise')).length
      wanted += step.relevantIds.length
      missed += step.relevantIds.filter((id) => !got.includes(id)).length
      afterQuery?.(step, got, items)
    } else {
      const reference = written.get(step.entryId)
      if (!reference) continue
      await engine.expand!({ reference })
      expansions++
    }
  }
  return { miss: wanted === 0 ? 0 : missed / wanted, pollution: returned === 0 ? 0 : noise / returned, expansions }
}
