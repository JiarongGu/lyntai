# Open a store

Match each engine to its store. The graph, word log, curated catalog and vectors have separate contracts. Their functions are typed as `GraphStore`, `WordStore`, `CuratedStore` and `VectorStore`.

| Location | Graph | Words | Catalog | Vectors |
| --- | --- | --- | --- | --- |
| Process | `memoryGraph()` | `memoryWords()` | `memoryCurated()` | `memoryVectors()` |
| Text folder | `fileGraph(folder)` | `fileWords(folder)` | `fileCurated(folder)` | Supply another store |
| `sqliteStores(path)` | `graph` | `words` | `curated` | `vectors` |
| `postgresStores(pool)` | `graph` | `words` | `curated` | `vectors` with pgvector |

The word log keeps the newest 500 entries per scope by default. Pass `eviction` to configure the bounds. Vector searches can scan the whole collection. Use `spacedVectors` to separate embedding spaces.

## SQLite

Pass a path, `':memory:'` or a `DatabaseSync` connection. Close the returned group with `close()`. The owner of a supplied connection is responsible for its lifetime. With `{ readOnly: true }`, open an existing file. A connection you supply must itself be read-only. For an older layout the reader can upgrade a copy in memory. See [migration](migration.md).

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

Open each store on a folder and call its `close()` when finished. A process keeps the index in memory and writes changes through to disk. Give one process exclusive use. Close all writers before editing the files. Unreadable records are skipped with a warning. Keep the journal with the files so interrupted changes can be recovered.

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

## Transfer entries

Use the engine's portable lines for a task or one scope. Keep the lines in order. Graph import returns `imported`, `alreadyPresent`, `links`, `linksDropped` and `skipped`. Check these counts. The example buffers all lines for clarity. For large transfers pass a writer and an async iterable.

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
