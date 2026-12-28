import { ArgumentError } from './errors.ts'
import type { Embedder } from './models.ts'

const nameOf = (provider: Embedder) => provider.id ?? provider.model

/** Resolve a graph's choice before writing. A shared seed source makes that choice per request. */
export function selectEmbedder(given: Embedder | readonly Embedder[] | undefined, id?: string): Embedder | undefined {
  const providers: readonly Embedder[] = given === undefined ? [] : Array.isArray(given) ? given : [given]
  if (id?.trim()) {
    const selected = providers.find(p => nameOf(p).toLowerCase() === id.toLowerCase())
    if (!selected) throw new ArgumentError(`Unknown vectorProviderId '${id}'. Available providers include ${providers.map(nameOf).join(', ') || '(none)'}.`)
    if (typeof selected.embed !== 'function') throw new ArgumentError(`vectorProviderId '${id}' cannot embed text into vectors.`)
    return selected
  }
  const capable = providers.filter(p => typeof p.embed === 'function')
  if (capable.length < 2) return capable[0]
  return {
    model: capable[0]!.model,
    get available() { return capable.some(provider => provider.available !== false) },
    async embed(texts, role, cancel) {
      let failure: unknown
      for (const provider of capable) {
        cancel?.signal?.throwIfAborted()
        if (provider.available === false) continue
        try { return await provider.embed(texts, role, cancel) }
        catch (error) { failure = error }
      }
      cancel?.signal?.throwIfAborted()
      throw failure ?? new Error('No embedding provider is available.')
    },
  }
}
