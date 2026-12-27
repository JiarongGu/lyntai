// Keep reactions available as context without using emotional intensity to rank factual results.

import type { Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite, Where } from './types.ts'

/** Store and retrieve reactions separately. Set `apart: { feeling: true }` on the memory to keep them out of normal searches. */
export function feelings(memory: Memory, kind = 'feeling') {
  return {
    /** Store a reaction with the configured kind. Use `from` to identify the events it concerns. */
    keep: (write: Omit<MemoryWrite, 'kind'>) => memory.remember({ ...write, kind }),

    /**
     * Return up to 3 reactions by default. Direct reactions come first, newest first. Query matches can fill
     * remaining slots.
     */
    async beside({ taskKey, items, query, limit = 3, where }: { taskKey: string; items: Pick<MemoryItem, 'id'>[]; query?: string; limit?: number; where?: Where }): Promise<MemoryItem[]> {
      const ids = items.map((i) => i.id), led = (await memory.ties(ids, ['led-to'])).filter((t) => ids.includes(t.from)).map((t) => t.to)
      const came = led.length === 0 ? [] : (await memory.entries({ taskKey, ids: led, kind, validity: 'current', where })).reverse()
      const matching = query === undefined || came.length >= limit ? [] : (await memory.recall({ taskKey, query, kind, where, limit, detail: 'full' })).items
      return [...new Map([...came, ...matching].map((i) => [i.id, i])).values()].slice(0, limit)
    },
  }
}
