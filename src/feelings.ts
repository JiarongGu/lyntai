// How something felt, over a memory and from outside of it. A feeling is a trace and no fact: it goes with what was said, for how to speak of it, and takes no place from what was asked for. So
// have its kind kept `apart` when you open the memory. Nothing is ever chosen by how strong one was: measured in the .NET library, that told nothing of what was asked for later.

import type { Memory } from './memory.ts'
import type { MemoryItem, MemoryWrite, Where } from './types.ts'

export function feelings(memory: Memory, kind = 'feeling') {
  return {
    /** Keeps how something felt, in the words of whoever felt it, with what it came `from`. */
    keep: (write: Omit<MemoryWrite, 'kind'>) => memory.remember({ ...write, kind }),

    /** What goes with these items: first what came from one of them, the latest first, then what the question itself matches. */
    async beside({ taskKey, items, query, limit = 3, where }: { taskKey: string; items: Pick<MemoryItem, 'id'>[]; query?: string; limit?: number; where?: Where }): Promise<MemoryItem[]> {
      const ids = items.map((i) => i.id), led = (await memory.ties(ids, ['led-to'])).filter((t) => ids.includes(t.from)).map((t) => t.to)
      const came = led.length === 0 ? [] : (await memory.entries({ taskKey, ids: led, kind, validity: 'current', where })).reverse()
      const matching = query === undefined || came.length >= limit ? [] : (await memory.recall({ taskKey, query, kind, where, limit, detail: 'full' })).items
      return [...new Map([...came, ...matching].map((i) => [i.id, i])).values()].slice(0, limit)
    },
  }
}
