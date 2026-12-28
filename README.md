# lyntai

Give a Node.js application a memory it can search by words, follow through links and read as it stood on a particular day. Keep the data in SQLite, a folder of text files, PostgreSQL or memory. The package includes no server or model client.

Install with `npm install lyntai` on Node.js 24 or later. Run this as an ES module.

```js
import assert from 'node:assert/strict'
import { graphMemory, sqliteStores } from 'lyntai'

const stores = sqliteStores('notebook.db')
try {
  const memory = graphMemory('memory', stores.graph)
  const place = { taskKey: 'garden', scope: 'notes' }
  await memory.remember({
    ...place, content: 'The spare key is in the greenhouse.',
    metadata: { by: 'Sam', source: 'notebook/12' },
  })
  const page = await memory.recall({
    ...place, query: 'greenhouse', lens: 'lookup', detail: 'full',
  })
  assert.equal(page.items[0].content, 'The spare key is in the greenhouse.')
} finally {
  stores.close()
}
```

- [Choose an engine](docs/api.md) and [open a store](docs/files.md).
- [Write and correct entries](docs/writing.md), [look up or follow a lead](docs/reading.md) and [choose policies](docs/policies.md).
- [Offer tools](docs/tools.md), [run a dream](docs/dreaming.md) or [track matters, feelings and companions](docs/extensions.md).
- [Migrate existing data](docs/migration.md) and [read the measurements](docs/measurements.md).
