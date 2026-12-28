import { propagateStop } from './models.ts'
import { isBlank } from './text/search-terms.ts'
import { routeOver, verdictOf, type RoutingOptions } from './providers.ts'
import { ArgumentError, UnsupportedError } from './errors.ts'
import type { Log } from './models.ts'
import type { Embedder } from './models.ts'

const nameOf = (provider: Embedder) => provider.id ?? provider.model

/** Resolve a graph's choice before writing. A shared seed source makes that choice per request. */
export function selectEmbedder(given: Embedder | readonly Embedder[] | undefined, id?: string, log?: Log, routing?: RoutingOptions): Embedder | undefined {
  let providers: readonly Embedder[] = given === undefined ? [] : Array.isArray(given) ? given : [given]
  if (id && !isBlank(id)) {
    const selected = providers.find(p => nameOf(p).toLowerCase() === id.toLowerCase())
    if (!selected) throw new ArgumentError(`Unknown vectorProviderId '${id}'. Available providers include ${providers.map(nameOf).join(', ') || '(none)'}.`)
    if (typeof selected.embed !== 'function') throw new ArgumentError(`vectorProviderId '${id}' cannot embed text into vectors.`)
    providers = [selected]
  }
  const capable = providers.filter(p => typeof p.embed === 'function')
  if (capable.length === 0) return undefined
  const route = routeOver<Embedder>(given!, routing)
  return {
    model: capable[0]!.model,
    get available() { return capable.some(provider => provider.available !== false) },
    async embed(texts, role, cancel) {
      let current: Embedder | undefined
      let vectors: ArrayLike<number>[]
      try {
        vectors = await route(capable.filter(p => p.available !== false), provider => {
          current = provider
          return provider.embed(texts, role, cancel)
        }, nameOf, cancel, log)
      } catch (error) {
        propagateStop(error, cancel)
        const detail = error instanceof Error ? error.message : String(error)
        const prefix = current ? nameOf(current) + ': ' : ''
        throw new UnsupportedError(`Every embedding backend failed (${verdictOf(error)}). ${prefix}${detail}`, { cause: error })
      }
      if (vectors.length !== texts.length) throw new UnsupportedError(`${nameOf(current!)}: the embedding backend returned ${vectors.length} vectors for ${texts.length} texts`)
      return vectors
    },
  }
}
