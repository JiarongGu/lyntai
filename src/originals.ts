// The way back from what was derived to the entries it was made of in the end, whatever lies between.

import { inTime } from './entries.ts'
import type { MemoryStore, Node, Source } from './store.ts'

/** An entry that nobody derived, and the way to it. */
export interface Original {
  node: Node
  /** How many ties away it is, and from which entry the last of them leads. */
  way: { steps: number; from: number }
}

/** Looks once for what each entry was made of, in one state of the memory. `isLoose` says of all that one was made of whether it is no longer as it was. */
export class Originals {
  readonly #store: MemoryStore
  readonly #isLoose: (sources: Source[]) => boolean
  readonly #made = new Map<number, Source[]>()

  constructor(store: MemoryStore, isLoose: (sources: Source[]) => boolean) {
    this.#store = store
    this.#isLoose = isLoose
  }

  /** Reads at once what several entries were made of: for a page of them that is much less than one after another. */
  load(nodes: Node[]): void {
    for (let some = nodes; some.length > 0;) {
      const ids = [...new Set(some.filter((n) => n.derived && !this.#made.has(n.id)).map((n) => n.id))]
      if (ids.length === 0) return
      const sources = this.#store.sources(ids)
      for (const id of ids) this.#made.set(id, sources.get(id) ?? [])
      some = [...sources.values()].flat().map((s) => s.node)
    }
  }

  /** What an entry was made of, in the order it was said. Nothing where any of it, or of what lies between, is no longer as it was. */
  of(derived: Node): Original[] | undefined {
    this.load([derived])
    const found = new Map<number, Original>(), seen = new Set([derived.id])
    for (let some = [derived.id], steps = 1; some.length > 0; steps++) {
      const next: number[] = []
      for (const from of some) {
        const sources = this.#made.get(from)!
        if (this.#isLoose(sources)) return undefined
        for (const { node } of sources) {
          if (seen.has(node.id)) continue
          seen.add(node.id)
          if (node.derived) next.push(node.id)
          else found.set(node.id, { node, way: { steps, from } })
        }
      }
      some = next
    }
    return inTime([...found.values()].map((o) => o.node)).map((node) => found.get(node.id)!)
  }
}
