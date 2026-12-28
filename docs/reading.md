# Read a memory

Use `recall({ taskKey, scope, query, lens, limit, detail })` for a page. Omit `scope` to read across the task. Graph recall defaults to 10 items. Set `detail` to `'headline'`, `'full'` or `'matching'`. Matching passages default to 400 characters. Set a positive `spanChars` on an engine query to change this. A task view uses the default. `charBudget` limits the returned text. Authoritative items and the entry opened by `expand` include full text.

- Choose `lens: 'lookup'` to search by rank in the word and meaning channels. It follows no edges by default and learns nothing from the read. A [dream graph](dreaming.md) uses a matching dream to find its original sources.
- Choose `lens: 'wander'` to find starting points. Opening them can reinforce them and follows links other than similarity by default.
- Omit `lens` to use the engine's configured traversal, ranking and learning. The default graph can reinforce results and associate entries recalled together.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph, walkEngine } from 'lyntai'

const memory = graphMemory('garden', memoryGraph(), {}, { linking: [] })
const place = { taskKey: 'me', scope: 'plans' }
const a = await memory.remember({ ...place, content: 'Plant sweet peas' })
const b = await memory.remember({ ...place, content: 'Mend the trellis' })
await memory.link(a.reference, b.reference, { kind: 'needs' })
const page = await memory.viewOf('me').recall({ query: 'peas', detail: 'full' })
assert.equal(page.items[0].standing, 'current')
const seen = new Set()
for await (const step of walkEngine(memory, { ...place, query: 'peas', lens: 'wander' }, { maxItems: 2 })) {
  for (const item of step.newItems) seen.add(item.reference.id)
}
assert.ok(seen.has(b.reference.id))
```

## Open and follow results

Call `expand({ taskKey, reference, hops, detail, charBudget, lens })` to open a result. The reference identifies its owning engine. Use `walkEngine(engine, query, options)` for repeated expansion. Each step reports `items`, `newItems`, `upgradedCount` and `ran`. The defaults open three seeds per step, follow one hop and allow twice the initial page size. Supply `seedSelector` to decide which items to open or break out of the loop to stop.

## Read without teaching the graph

Use `viewOf(taskKey, permits?)` for a reader bound to a task. Its `recall` and `expand` wrap each item with a source task and standing. Use `revisionOf(reference)` before proposing a change. For a graph query, `validity` defaults to `'current'`. Choose `'history'` to include past and future entries or pass a `Date` for a particular instant.

Inspect `ran` for the channels that ran. Set `explain: true` on a graph recall to request `candidates` with ranks, hop counts, scores and outcomes, including candidates filtered or cut by limits. Explanations take extra memory. A relevance value describes the match and a score describes the ordering chosen by a policy.

## Catalog sections

Pass catalog entries to `composeCurated(entries, options)`. It returns a string with enabled entries grouped by kind in ordinal order. Within a kind the oldest comes first, then the lowest ID. Each entry and kind occupies a single line. An empty selection gives an empty string.

The default header is `## ` followed by the kind. Pass a `header(kind)` function or a `bullet` string (default `- `) to change the format. Supply `taskKey` and optionally `scopes` to select the task and scopes along with entries that apply everywhere.
