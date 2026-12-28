# Choose an engine

Import the core and local stores from `lyntai`. Each engine has a name, `remember(write)` and `recall(query)`. Keep names stable. A `MemoryRef` contains the engine name and a string ID. A `taskKey` selects whose data to read. A scope groups entries within a task.

| Constructor | Use it for |
| --- | --- |
| `graphMemory(name, graph, options?, parts?)` | Entries with grades, links, subjects, validity, revisions and review history. See [policies](policies.md). |
| `lexicalMemory(name, words, options?)` | Associative text in a log. The word store controls expiry and eviction. |
| `semanticMemory(name, semanticStore({ embedder, vectors }), options?)` | Nearest chunks by meaning. The engine defaults to ten results. The underlying semantic store defaults to five matches and a minimum score of zero. |
| `curatedMemory(name, curated, options?)` | A catalog. Reads are authoritative by default. The default `kind` is `'memory'`. Use `kind: null` for a read-only engine spanning all kinds. |
| `compositeMemory(name, members, options?)` | Read several engines, merge their results and route writes. A reference keeps the member name. |
| `defaultMemory({ graph, words, name, options, parts })` | A composite with a graph member if supplied, otherwise a word member. The default name is `'default'` and the member is named `'default/memory'`. |

Use `memoryEngines(engines, options)` to register engines by name. Use `inspectWiring(engines)` to find unreachable members, unused embeddings and annotations or verification policies that cannot run.

```js
import assert from 'node:assert/strict'
import { defaultMemory, memoryGraph } from 'lyntai'

const memory = defaultMemory({ graph: memoryGraph() })
const write = await memory.remember({ taskKey: 't', scope: 's', content: 'Hats upstairs' })
assert.equal(write.reference.engine, 'default/memory')
const result = await memory.recall({ taskKey: 't', query: 'Hats', lens: 'lookup' })
assert.deepEqual(result.items[0].reference, write.reference)
```

## Operations

Engine operations return promises. Pass `{ signal }` as the final cancellation argument where supported. A store operation can also return a value immediately. Await it when writing code that works across [stores](files.md).

| Task | Operations and return values |
| --- | --- |
| [Write](writing.md) | `remember` returns a reference, the channels that ran and an optional receipt. `find` resolves a stored identity. `findUpdates` lists possible matches before changing anything. |
| [Read](reading.md) | `recall` and `expand` return `items` and `ran`. `viewOf` supplies a task-bound reader. `walkEngine` yields steps asynchronously. |
| Connect | `link` writes a weighted edge. `relate` records a directed dispute or amendment. `relink` recomputes links and returns a count. |
| Review | `due` lists items for checking. `confirm`, `end` and `supersede` report outcomes. `receipt` looks up an operation key. |
| Maintain | `count` returns graph counts, `reindex` reports indexed, failed, skipped and resumed work, `prune` returns a count and `forget` removes task or scope data. |
| Transfer | `export` emits lines through a callback. `import` consumes a synchronous or asynchronous iterable of lines. Both return counts. Only `export` lists skipped members. |

Check optional methods on `MemoryEngine` when accepting engines supplied by callers. Store capabilities matter too. A minimal `GraphStore` can omit optional operations such as keyed writes and portable import. `MemoryWrite`, `MemoryQuery`, `GraphOptions` and `GraphParts` are exported types. The declarations include the exact types of policy arguments and results.

## Other entry points

| Module | Entry point |
| --- | --- |
| `lyntai/postgres` | `postgresStores` |
| `lyntai/dreaming` | `dreamJournal`, `dreamRecipes`, `dreamPresets` |
| `lyntai/matters` | `matterBook`, `readMatter`, `renderMatters`, `openMatterTool` |
| `lyntai/feelings` | `feelingWander`, `feelingLenses`, `renderMoments`, `feelingTool` |
| `lyntai/companions` | `sharedWords` and the companions it creates |
