# Open a store

Match each engine to its store. The graph, word log, curated catalog and vectors have separate contracts. Their functions are typed as `GraphStore`, `WordStore`, `CuratedStore` and `VectorStore`.

| Location | Graph | Words | Catalog | Vectors |
| --- | --- | --- | --- | --- |
| Process | `memoryGraph()` | `memoryWords()` | `memoryCurated()` | `memoryVectors()` |
| Text folder | `fileGraph(folder)` | `fileWords(folder)` | `fileCurated(folder)` | Supply another store |
| `sqliteStores(path)` | `graph` | `words` | `curated` | `vectors` |
| `postgresStores(pool)` | `graph` | `words` | `curated` | `vectors` with pgvector |

The word log keeps the newest 500 entries per scope by default. Pass `eviction` to configure the bounds. Each word store accepts `recallLimit` (default 20). A limit on a recall takes precedence. TTLs are milliseconds and must produce a date in years 1 through 9999. Omit the TTL for the configured default. Vector searches can scan the whole collection. Use `spacedVectors` to separate embedding spaces.

Use `evictionFromEnv(env, base)` to get an eviction policy. It reads `process.env` by default. Pass the result as `eviction`. Missing or invalid values leave the corresponding base option unchanged.

| Variable | Result |
| --- | --- |
| `LYNTAI_MEMORY_MAX_ENTRIES` | Maximum entries per scope. Zero or less removes the bound. |
| `LYNTAI_MEMORY_MAX_CHARS` | Maximum characters per scope. Zero or less removes the bound. |
| `LYNTAI_MEMORY_EVICTION` | `Fifo` chooses `oldest` and `Lru` chooses `least-used`. |
| `LYNTAI_MEMORY_TTL_SECONDS` | Positive seconds, converted to milliseconds for `defaultTtl`. |

## SQLite

Pass a path, `':memory:'` or a `DatabaseSync` connection. Close the returned group with `close()`. The owner of a supplied connection is responsible for its lifetime. With `{ readOnly: true }`, open an existing file. A connection you supply must itself be read-only. For an older .NET layout the reader can upgrade a copy in memory. See [migration](migration.md).

By default the package manages all three memory features. Pass `features: ['Memory']` for `graph` and `words`, `'CuratedMemory'` for `curated` and `'Governance'` for `vectors`. Combine these names in the array to share a file. An empty array installs no tables. With `migrate: false` the application supplies the schema. Connections opened by the package wait up to 30 seconds for a busy database.

```js
import assert from 'node:assert/strict'
import { sqliteStores, graphMemory } from 'lyntai'

const place = { taskKey: 't', scope: 's' }
const stores = sqliteStores('index.db')
try {
  await graphMemory('notes', stores.graph).remember({ ...place, content: '茶室在二楼' })
} finally {
  stores.close()
}
const reader = sqliteStores('index.db', { readOnly: true })
try {
  const graph = graphMemory('notes', reader.graph)
  const result = await graph.recall({ ...place, query: '茶室', lens: 'lookup', detail: 'full' })
  assert.equal(result.items[0].content, '茶室在二楼')
} finally {
  reader.close()
}
```

`scrub()` rebuilds a writable file and empties its log. It needs space for a copy. A busy connection can cause it to return false. Tables relying on implicit row IDs can make it refuse the operation.

## Text files

Open each store on a folder and call its `close()` when finished. A process keeps the index in memory and writes changes through to disk. Give one process exclusive use. Close all writers before editing the files. The reader accepts .md and .MD records in UTF-8 or byte-order-marked UTF-16. Dates without an offset use local time. Unreadable records are skipped with a warning. Keep the journal with the files so interrupted changes can be recovered.

A [graph batch](writing.md#commit-a-batch) uses a single journal commit. Refreshing existing entry files can also write a temporary `state/batch-undo.json` containing their earlier text and metadata. Allow space for those copies. After an interruption, reopen the folder with this version of Node's adapter before switching readers. It checks the committed write count and restores the old files if needed. Other readers do not recover this temporary file. New entry files without a committed journal line are skipped and their IDs remain reserved.

```js
import assert from 'node:assert/strict'
import { fileGraph, graphMemory } from 'lyntai'

const store = fileGraph('notes')
try {
  await graphMemory('graph', store).remember({ taskKey: 't', scope: 's', content: 'library key' })
} finally {
  store.close()
}
const reopened = fileGraph('notes')
try {
  const found = await graphMemory('graph', reopened).find('t', 's', 'library key')
  assert.equal(found.content, 'library key')
} finally {
  reopened.close()
}
```

## PostgreSQL

Import `postgresStores` from `lyntai/postgres`. Install your preferred driver separately. Pass a `pg` pool or a `PostgresClient` implementing `query` and `connect`. A leased connection supplies `query` and `release`. The application closes the pool.

Use PostgreSQL 12 or later with `pg_trgm`. The automatic schema mode runs migrations before the first statement. With `{ schema: 'manual' }`, call `await stores.migrate()` yourself. Vector tables are created on first use in either mode and require pgvector. Queries use parameters and the `lyntai_` table prefix.

## Implement a store

Use `GraphStore`, `WordStore`, `CuratedStore` or `VectorStore` for the operations an engine needs. Pass an optional `{ signal }` as the final parameter to a data operation. Use `undefined` for any skipped optional parameters. The in-memory word, catalog and vector stores ignore cancellation when called directly. Graph calls check the signal before store operations. A standalone SQLite review batch can retain the valid prefix when a later row fails. Use `link(engine, from, to, kind, weight, symmetric)` to write one edge or `linkMany(engine, edges)` to commit a batch. Implement the optional methods your engine uses for history, operation keys, imports and maintenance. Use the corresponding contract in the source repository's `test/stores` to exercise an adapter.

`graphSql` exports the common SQL statements with named parameters. Map the column aliases to lower camel case, materialize timestamps as `Date` values and preserve signed 64-bit provenance columns. Pass rows to `nodeFromRow`, `linkFromRow` or `reviewFromRow`. The first two take the current encoding time as a second argument. `graphSql.classify` and `graphSql.classifyConfirm` interpret the state after a conditional write changed no row.

For keyword seeds use `graphSql.seedMatching(likeClause(query, columns))` and bind the clause's `parameters`. Supply column names and the dialect expression for `graphSql.prune` from trusted adapter code. Bind all user values separately.

For a word store, `applyEviction` loads a scope with a size limit and calls the deletion callback only when rows exceed that limit. Pass the just-written ID to protect that row. `capEvictSql(mode, excludeWritten)` is the SQL alternative for a count limit. Set `excludeWritten` to true when binding a protected ID.

## Transfer entries

Use the engine's portable lines for a task or one scope. Keep the lines in order. Graph import returns `imported`, `alreadyPresent`, `links` and `linksDropped`. Check these counts. The example buffers all lines for clarity. For large transfers pass a writer and an async iterable.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph } from 'lyntai'

const from = graphMemory('notes', memoryGraph())
const to = graphMemory('notes', memoryGraph())
await from.remember({ taskKey: 't', scope: 's', content: 'garden map' })
const lines = []
await from.export('t', 's', line => { lines.push(line) })
assert.equal((await to.import('t', 's', lines)).imported, 1)
assert.equal((await to.import('t', 's', lines)).alreadyPresent, 1)
```
