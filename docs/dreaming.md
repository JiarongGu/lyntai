# Run a dream

Create a journal with `dreamJournal({ notes, ask })`. The curated store holds the journal and can also hold source notes. A journal never schedules work. Call `dream(book, options)` to use the model. Calling `dream(book)` without options only plans work that needs no model, such as merging identical texts.

The example supplies a fixed reply to show how a host inspects the result. Replace `ask` with an asynchronous model function to generate proposals.

```js
import assert from 'node:assert/strict'
import { memoryCurated } from 'lyntai'
import { dreamJournal } from 'lyntai/dreaming'

const place = { taskKey: 'garden', scope: 'notes' }
const notes = memoryCurated()
for (const content of ['Sow peas in March', 'Sow beans in May']) {
  await notes.add({ ...place, kind: 'note', content })
}
const journal = dreamJournal({
  notes,
  ask: async () => JSON.stringify({ changes: [{
    kind: 'topic', text: 'Planting calendar', reason: 'Both give sowing dates',
    evidence: [{ source: 1 }, { source: 2 }],
  }] }),
})
const book = await journal.create(place)
const plan = await journal.dream(book, { preset: 'v2' })
assert.equal(plan.after.changes[0].evidence.length, 2)
assert.ok(await journal.apply(plan.select([0])))
const snapshot = await journal.read(book)
const graph = await snapshot.build('both')
const page = await graph.recall({ ...place, query: 'calendar', lens: 'lookup', detail: 'full' })
assert.deepEqual(page.items.map(i => i.content).sort(), ['Sow beans in May', 'Sow peas in March'])
```

## Choose the sources

`create({ taskKey, scope, threadId, graphEngine, includeLog })` returns a numeric book ID. The last three options select additional sources. Supply `conversations(threadId)` for messages, `engine` for graph entries and `log` for the word log. Name the graph member when passing a composite. A graph source needs export and a read-only view. The journal can infer the store from a graph engine.

Use `policy` to set the grade of notes, test which notes, events, nodes and log entries are originals, list related keys and remove originals when folding. Notes default to authoritative. They cannot be merged or folded away by default.

## Set the recipe

Pass `recipe` as a whole object. An omitted switch in that object is off. Omitting the object uses `dreamRecipes.incremental` with the first five switches on.

| Switch | Effect |
| --- | --- |
| `compactRows` | Send number, kind, date and text with shared values stated once. |
| `linkedRows` | Include existing links between numbered rows. Requires `compactRows`. |
| `linkUse` | Ask what an association is useful for. A check with room can judge it too. |
| `increment` | Start windows from unread originals. With it off, revisit every original. |
| `nearestOnly` | Limit earlier material to three nearby originals per new one and a small number of earlier dreams. Requires `increment`. |
| `bothEnds` | Alternate newest and oldest unread starts. Requires `nearestOnly`. |

Set `check` to `false` to skip review of proposals, `'soft'` to reject contradictions or misattributions, or `'hard'` to audit each claim and check that merges retain their sources. A check can mark an unsupported claim as an intuition. The default is `'soft'`. Proposal checks, reviews and failures count toward `maxCalls`.

| Options | Rows | Output tokens | Prompt bytes | Calls | Recipe and check |
| --- | ---: | ---: | ---: | ---: | --- |
| `{}` | 12 | 1,536 | 32,768 | 8 | Incremental, soft |
| `preset: 'incremental'` | 200 | 4,096 | 240,000 | 80 | Incremental, soft |
| `preset: 'checked'` | 200 | 4,096 | 240,000 | 80 | Full rows, hard |
| `preset: 'v2'` | 200 | 4,096 | 240,000 | 80 | Full rows, second wording with reasons, no check |
| `preset: 'v7'` | 200 | 4,096 | 240,000 | 80 | Full rows, seventh wording, hard |

Override a preset with `windowSize`, `maxTokens`, `maxPromptBytes`, `maxCalls`, `instructions`, `recipe` or `check`. The byte cap includes instructions and schema. Oversized originals are deferred intact. See [measurements](measurements.md) for costs.

Supply named functions under `clients` and choose `client` per generation. A missing client records a failed call and leaves the window unread. Each function receives the prompt with `consumer: 'memory'` and optional cancellation and returns a promise for text or an object with `text`, `failure`, `model`, `provider` and `usage`. Pass `{ signal }` as the final argument of journal operations such as `apply(plan, { signal })` and `undo(book, generation, revision, { signal })`. Inspect `plan.after.calls`, `deferred` and `skippedSources` for failures and remaining work.

`DreamCall.issue` records the error's `name` if a client throws, or `Error` for an unnamed failure. It omits the exception message. Unreadable JSON gives `SyntaxError`. An unknown client gives `Unknown dream client.` A client that returns `failure` supplies the issue text itself.

## Inspect, apply and revisit

- `plan.before` holds the snapshot read. `plan.after.changes` lists proposals with evidence and reasons. `withRelation(index, relation)` adds an explicit relation. `select(approved, promoted)` takes zero-based indices. At most three rules can be in context.
- `apply(plan)` returns a boolean. Re-read if the journal or evidence changed. `keepProgress(plan)` can save reading progress without approving new material. `setContext(book, revision, keys)` controls what is promoted.
- `read(book)` exposes `history`, `active`, `stale`, `entries`, `context` and `intuitions`. Use `review(key, feedback, note)` to prepare feedback and `score(through)` to inspect it. `undo(book, generation, revision)` and `clear(book, revision)` require the revision you read.
- `deleteOriginals` defaults to false. Turning it on needs a check and can permanently delete sources when applied. Undo cannot restore them. Provide `policy.removeOriginal` for log entries or messages and the corresponding `vectors` store for graph vectors.

## Read a snapshot

`build(reading)` constructs a separate graph. Choose `'originals'`, `'refinements'` for additional texts, `'links'` for associations, or `'both'` for both additions. The default is `'both'`. Building costs a pass over the snapshot and its links.

Use the returned graph's `recall`, `expand` and `walk`. For `lens: 'lookup'`, the first original that fits takes the matching dream's place. If the originals are gone or none fits, the dream keeps its place. Direct hits keep theirs. Entries already shown are skipped. A folded parent can stand in for missing evidence alongside a new note.

The graph applies `detail` before counting characters. It returns headlines by default, matching passages for `'matching'` and full text for `'full'` or authoritative entries. The main page keeps the query limit and budget, including the engine's first-item and authoritative exceptions. Extra originals share a separate allowance of two entries and 1,600 characters in `additions`. With `build('refinements')`, opening a dream shows its citations. Choose `'both'` to also follow links to earlier dreams with `wander`.

Opening a dream by reference shows the dream first, followed by its citations within the opening budget. With `hops: 0` only the dream is shown. `original` includes diagnostics for the delivered page. Call `graph.index.recall(query)` to inspect the raw ranking.

To mix another lens into a page, pass `{ blend: { lens, count, lead } }` as the second argument of `graph.recall`. The second lens gets up to `count` places, at the end by default or at the beginning with `lead: true`. This costs another recall. `additions` can hold up to two associated entries. `associationsOf` lists the associations of one reference.
