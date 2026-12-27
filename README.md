# lyntai

Give an agent or an application long-term memory in one SQLite file. Store what people said,
find it again by words or by following links, and keep the reasons behind corrections.

An archive may rank an old reference number first. A chat assistant may care more about
yesterday's conversation. Start with the defaults and [change how entries rank, link or fade](docs/policies.md)
when you know what matters to your readers.

## Try it in five minutes

Use Node.js 24 or later with built-in SQLite. You can also run it in an Electron main process
with that support (for example, Electron 45). There are no runtime dependencies, server or UI.
You supply the agent and any model clients. Word search works offline.
The nightly dreams and the model tools have [been through a few days with Claude Haiku,
Sonnet and Opus](docs/measurements.md#nights-with-this-package).

Run `npm install lyntai`. Save this as `demo.mjs` and run `node demo.mjs`.

```js
import { openMemory } from 'lyntai'

const memory = openMemory('memory.db')
const here = { taskKey: 'home', scope: 'notes' }
await memory.remember({ ...here, content: 'Mei has the spare key.' })
await memory.remember({ ...here, content: 'Water the plants on Monday.' })

const { items } = await memory.recall({
  taskKey: 'home', query: 'spare key', lens: 'lookup', detail: 'full',
})
console.log(items[0].content) // Mei has the spare key.
memory.close()
```

Run it again. The same two entries are still there. Repeating these writes refreshes them.
`taskKey` separates memories. A `scope` groups entries within one task.

## Where to go next

| I want to… | Read |
| --- | --- |
| Write entries, correct a fact and explain why | [Writing and history](docs/writing.md) |
| Find a match, follow a lead or reconstruct a story | [Lookup, wander and retrace](docs/reading.md) |
| Check a method, option, default or return value | [API reference](docs/api.md) |
| Change the ranking or add semantic search | [Policies and models](docs/policies.md) |
| Give a model search tools or format a prompt | [Model tools](docs/tools.md) |
| Run a model overnight, review its work or undo it | [Dreaming](docs/dreaming.md) |
| Decide whether dreams are worth the tokens | [Nights with real models, and measurements from Lyntai for .NET](docs/measurements.md) |
| Track open matters, feelings or different interpretations | [Extensions](docs/extensions.md) |
| Find engine and task names, back up, move or delete data | [SQLite files](docs/files.md) |
| Upgrade from 0.2 or 0.1, or open a .NET file read-only | [Migration and differences](docs/migration.md) |

SQLite work runs on the calling thread. A large vector search can block it.

## Credits and license

Ported from the memory library and samples in [Lyntai for .NET](https://github.com/JiarongGu/Lyntai.Net).
[Ombre-Brain](https://github.com/P0luz/Ombre-Brain) (MIT) inspired storing feelings separately
and bringing up open matters without a query.

MIT
