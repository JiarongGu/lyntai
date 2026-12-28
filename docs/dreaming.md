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
| `throughDreams` | Bring earlier material back through the dreams that tell of it, each by its text alone and once a night. Only the nearest earlier original of each new one is shown itself. Requires `nearestOnly`. Cannot be used for a fold. |
| `characterRuns` | Compare texts by runs of two and three characters too, in scripts without spaces. Without it a clause of Chinese counts as one word, so earlier Chinese material is chosen almost only by its place in the conversation, and earlier Chinese dreams hardly ever come back. |

`dreamRecipes.lean` has the first five switches and the last two. See [what it changed](measurements.md#divided-nights).

Set `check` to `false` to skip review of proposals, `'soft'` to reject contradictions or misattributions, or `'hard'` to audit each claim and check that merges retain their sources. A check can mark an unsupported claim as an intuition. The default is `'soft'`. Proposal checks, reviews and failures count toward `maxCalls`.

| Options | Rows | Output tokens | Prompt bytes | Calls | Recipe and check |
| --- | ---: | ---: | ---: | ---: | --- |
| `{}` | 12 | 1,536 | 32,768 | 8 | Incremental, soft |
| `preset: 'incremental'` | 200 | 4,096 | 240,000 | 80 | Incremental, soft |
| `preset: 'checked'` | 200 | 4,096 | 240,000 | 80 | Full rows, hard |
| `preset: 'v2'` | 200 | 4,096 | 240,000 | 80 | Full rows, second wording with reasons, no check |
| `preset: 'v7'` | 200 | 4,096 | 240,000 | 80 | Full rows, seventh wording, hard |

Override a preset with `windowSize`, `maxTokens`, `maxPromptBytes`, `maxCalls`, `instructions`, `recipe` or `check`. Many providers count reasoning as output. Raise `maxTokens` for a model that reasons, or its replies can be cut off. The byte cap includes instructions and schema. Oversized originals are deferred intact. See [measurements](measurements.md) for costs.

Supply named functions under `clients` and choose `client` per generation, or [one for each kind of work](#divide-the-work). A missing client records a failed call and leaves the window unread. Each function receives the prompt with `consumer: 'memory'` and optional cancellation and returns a promise for text or an object with `text`, `failure`, `model`, `provider` and `usage`. Pass `{ signal }` as the final argument of journal operations such as `apply(plan, { signal })` and `undo(book, generation, revision, { signal })`. Inspect `plan.after.calls`, `deferred` and `skippedSources` for failures and remaining work.

`DreamCall.issue` records the error's `name` if a client throws, or `Error` for an unnamed failure. It omits the exception message. Unreadable JSON gives `SyntaxError`. An unknown client gives `Unknown dream client.` A client that returns `failure` supplies the issue text itself.

## Divide the work

A dream has four kinds of work, and they ask for different abilities. Each can go to a function of its own, from any provider. Put the functions under `clients` and name them in `jobs`.

| Work | What it takes | Not at all | Without a model | By a function |
| --- | --- | --- | --- | --- |
| Shorten long originals | Understand one text at a time and copy from it exactly | Leave `jobs.shorten` out. This is the default. | Return your own short text from `policy.headline` | `jobs.shorten` |
| Connect | Hold many rows in mind, infer, and see what is out of date | Call `dream(book)` without options | The same call merges identical texts | `jobs.connect` |
| Check proposals | Read one claim closely against the few texts it cites | `check: false` | | `jobs.check` |
| Review earlier guesses | Compare a guess with what is new | `jobs.review: false` | | `jobs.review` |

Connecting, checking and reviewing go to `client`, or to `ask`, unless `jobs` names somebody else. So a dream without `jobs` works as before. The functions below give fixed replies to show who is asked.

```js
import assert from 'node:assert/strict'
import { memoryCurated } from 'lyntai'
import { dreamJournal, dreamRecipes } from 'lyntai/dreaming'

const place = { taskKey: 'garden', scope: 'notes' }
const notes = memoryCurated()
await notes.add({ ...place, kind: 'note', content: 'Sow peas in March. ' + 'The bed by the wall is the warmest. '.repeat(20) })
await notes.add({ ...place, kind: 'note', content: 'Sow beans in May' })
const read = []
const journal = dreamJournal({
  notes,
  clients: {
    thinker: async ({ user }) => {
      read.push(...JSON.parse(user).rows.map(row => row.text))
      return JSON.stringify({ changes: [{ kind: 'topic', text: 'Peas go in two months before beans', evidence: [{ source: 1 }, { source: 2 }] }] })
    },
    reader: async ({ schema }) => JSON.stringify(schema.includes('"lines"')
      ? { lines: [{ id: 1, passages: ['Sow peas in March.', 'Peas love snow.'] }] }
      : { checks: [{ id: 1, support: [[1, 2]], contradicts: false, misattributed: false, kept: [] }] }),
  },
})
const plan = await journal.dream(await journal.create(place), {
  recipe: dreamRecipes.lean,
  jobs: { shorten: 'reader', connect: 'thinker', check: 'reader', review: false },
  retryInvalid: true,
})
assert.deepEqual(plan.after.calls.map(call => call.client), ['reader', 'thinker', 'reader'])
assert.deepEqual(read, ['Sow peas in March.', 'Sow beans in May'])
assert.equal(plan.after.changes[0].evidence.length, 2)
```

- **Shorten.** For originals above 600 UTF-8 bytes the function picks the passages that matter, up to eight originals in a call, just before a window shows them. It has to copy them word for word. A passage that the original doesn't have, or that somebody else says there, is dropped, as with the second one in the example. An original without a usable passage is read whole. Only the function that connects reads the passages. Checks, evidence and `lookup` go by the originals. The journal remembers the passages while it is open. Give the policy `keepHeadline(source, headline)` to store them and `headline(source)` to return them, and each original is asked about once. `keepHeadline` is called whether or not you apply the dream. What isn't picked can't get into a dream from that original. Short messages gain nothing.
- **Connect.** Use the most capable function here. The others see one text or one claim at a time and cannot make up for it.
- **Check.** This needs far less. Set `retryInvalid: true` for a function that sometimes misses the form, because a claim without a usable verdict isn't kept. If the second attempt fails too, the window is left for the next dream.
- **Review.** With `false` nobody is asked. A guess that comes back in a window can still be revised by the proposals. What you lose are confirmations, so `score()` leaves more guesses open.

All calls count toward `maxCalls`, and each entry of `plan.after.calls` names its `client`. A client that is missing records a failed call. A fold refuses `jobs.shorten`, because it has to read all that it replaces.

## Try one change at a time

Pass any of these options to `journal.dream(book, options)`. None is part of a preset.

- `instructions: 'standalone'` adds a paragraph to `'current'`. It asks the model to leave gaps in the record out of its conclusions and to keep passage numbers out of the text. It uses the same evidence numbers and checks. The paragraph costs input tokens and takes room away from sources. A model can still ignore it. The wording of `'current'`, `'v2'` and `'v7'` stays the same. Models then tend to date their statements. A check reads the text of a source without its `createdAt`, so it marks nearly every dated text as an intuition. Put the date in the text itself to avoid that. Use a `windowSize` above 12 so that news meets the earlier messages it belongs to.
- `retryInvalid: true` allows one more attempt for an unreadable proposal, check or intuition review. The request repeats the same data with a short explanation of the error, and names every claim that still needs a verdict. Examples include broken JSON, a missing array, a whole set of malformed proposals or a missing check for one claim. A mixed proposal reply keeps its usable rows. A retry can fill missing verdicts and cannot overturn a valid refusal. A failed client call, cancellation or a valid empty proposal gets no retry. Both calls count toward `maxCalls` and appear separately in `after.calls`. Each has the same output limit. If the correction would exceed `maxPromptBytes` or there are no calls left, it is skipped. A link stays without a verdict, so an unusable one on links alone causes no retry. If a claim has no usable verdict after the second attempt either, the window stays unread. Allow for extra latency, tokens and fewer windows per night.
- `explainRejections: true` adds `plan.rejected`. Each row identifies the proposal by zero-based `callIndex` in `after.calls` and `rowIndex` in that reply. Inspect the parsed `proposal`, the proposed `change` when available, and `detail`. The `why` field distinguishes invalid form (`form`), evidence rules (`evidence`), repetition (`there`) and checks (`check`, including a missing judgment). Rows refused for `form` or `evidence` have no `change`. Their source numbers are places in that prompt, which the plan doesn't keep, so only the text tells you what they were about. Unreadable JSON has no rows. Inspect the call's `issue` instead. Keeping replies in the plan costs memory and can expose source text. It adds no model calls. The journal saves the usual call summaries only.

For a rejection by a check, `judgment` is `'refused'` for a negative verdict or `'unavailable'` when no usable judgment arrived. See [the nights with these options](measurements.md#nights-with-the-opt-in-options) for results with three models and [the night comparison](measurements.md#compare-one-night) for a run of your own.

## Put away only the dreams over an edit

Normally a generation is stale once an original it cites is changed or removed. None of its dreams are read, and the next dream has to wait for `undo`. If `undo` returns false because no earlier generation holds either, use `clear`. Open the journal with `dreamJournal({ notes, selectiveInvalidation: true })` to put away only the texts and links that cite that original, along with whatever was made of them. The rest of the night stands and the next dream can go ahead.

The other originals that the dreams cited are unread again, as is the edited one. The next dream can tell of them anew. It also sees their neighbors, so it can repeat what a standing dream tells. Allow for the tokens. An intuition stands without a confirmation whose evidence changed, and is open again.

A new original in the words of a dream takes its place. A folded dream has no originals left to change. If the dream that revised it is put away, the folded dream comes back.

This costs a scan of the evidence and sources for each generation and makes no model calls. The stored history keeps the dreams that were put away. A reader without the option still finds the generation stale. Use separate data removal procedures for privacy.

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
