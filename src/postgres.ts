import { postgresStores as open, type PostgresClient, type PostgresOptions, type PostgresStores as Stores } from './stores/postgres/index.ts'
import { cancellable, wordCalls, curatedCalls, vectorCalls } from './stores/cancel.ts'
import { asGraph, type PublicGraph } from './stores/public-graph.ts'

export type { PostgresClient, PostgresConnection, PostgresResult, PostgresValue, PostgresCurated, PostgresVectors, PostgresWords, PostgresOptions } from './stores/postgres/index.ts'
export type PostgresGraph = PublicGraph<Stores['graph']>
export type PostgresStores = Omit<Stores, 'graph'> & { graph: PostgresGraph }

/** Open stores on an application-owned pool. The application closes the pool. */
export function postgresStores(client: PostgresClient, options: PostgresOptions = {}): PostgresStores {
  const stores = open(client, options)
  return {
    ...stores, graph: asGraph(stores.graph), words: cancellable(stores.words, wordCalls),
    curated: cancellable(stores.curated, curatedCalls), vectors: cancellable(stores.vectors, vectorCalls),
  }
}
