# Run a model overnight

[Quick start](../README.md) · [Read the results](#read-the-results) · [Measurements](measurements.md)

A dream reads entries, proposes summaries and links, and saves accepted results in
the same memory. Your application schedules the work. Daytime word search can use
those results without running the dream model again.

**This package has only run dreams with stand-ins.** The [published measurements](measurements.md)
come from Lyntai for .NET. Start with a copy and inspect what your own model produces.

## Run one night and undo a batch

Pass an `ask` function to `dreaming(memory, { ask })`. It receives `{ system, user }`
strings and returns a promise for the model's reply **as text**. Send both messages
with their respective roles. Return the assistant's text, including the requested JSON.
Use the same adapter for proposal, checking and review unless you supply `checkedBy`.
The library provides the prompts. Set timeouts and handle provider errors in your application.

This example uses scripted replies for two specific entries. Replace `complete` with
your chat call and return the assistant's text from it. Use a file path for persistent memory.

```js
import { openMemory } from 'lyntai'
import { dreaming, dreamOf } from 'lyntai/dreaming'

const memory = openMemory(':memory:')
const taskKey = 'home'
const here = { taskKey, scope: 'garden' }
await memory.remember({ ...here, content: 'Mei grows mint.' })
await memory.remember({ ...here, content: 'Mei grows basil.' })

const replies = [
  { changes: [{
    kind: 'topic', text: 'Mei grows mint and basil.',
    evidence: [{ source: 1 }, { source: 2 }],
  }] },
  { checks: [{ id: 1, support: [[1, 2]], contradicts: false, misattributed: false }] },
]
async function complete(messages) {
  // Stand-in for a chat model. The first call proposes a summary, the second checks it.
  return JSON.stringify(replies.shift())
}
async function ask({ system, user }) {
  return complete([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ])
}

const dreams = dreaming(memory, { ask })
const batches = []
for await (const batch of dreams.night({ taskKey, parts: 1 })) {
  batches.push(batch)
  console.log(batch.id, batch.entries, batch.left)
}

const saved = batches[0]
if (saved) {
  const items = await memory.entries({ taskKey, ids: saved.entries })
  for (const item of items) console.log(item.content, dreamOf(item))
  // Suppose the reviewer rejects the whole batch.
  const undone = await dreams.undo(saved.id, { taskKey })
  console.log(undone) // true
}
const remaining = await memory.entries({ taskKey })
memory.close()
```

`night` is an async generator. **Each yielded batch has already been accepted.**
Keep its `id` with the task key. `entries` contains entry IDs, which are different
from the batch ID. Undo leaves both garden entries intact.

`parts` defaults to **8**. Iteration stops earlier if there is nothing eligible to read.
A part can take several model calls. Run another night if `batch.dream.unread` is positive.
A failed call rejects the iteration. Earlier accepted batches stay committed.

## Review before writing

`dream` prepares one batch without accepting it. Discard it to leave the reading
position unchanged. Or filter `found` and call `accept`. Even an empty `found` advances
the reading position for unchanged entries.

```js
import { openMemory } from 'lyntai'
import { dreaming } from 'lyntai/dreaming'

const memory = openMemory(':memory:')
const taskKey = 'home'
const here = { taskKey, scope: 'people' }
await memory.remember({ ...here, content: 'Mei likes tea.' })
await memory.remember({ ...here, content: 'Mei likes pears.' })

const ask = async () => JSON.stringify({ changes: [
  { kind: 'topic', text: 'Mei likes tea and pears.', evidence: [1, 2] },
  { kind: 'link', text: 'Two favorites.', evidence: [1, 2] },
] })
const checkedBy = async () => JSON.stringify({
  checks: [{ id: 1, support: [[1, 2]], contradicts: false, misattributed: false }],
})
const dreams = dreaming(memory, { ask, checkedBy })
const draft = await dreams.dream({
  taskKey, direction: 'preferences', wants: 'Keep only what Mei likes.',
})
draft.found = draft.found.filter(finding => finding.what !== 'link')
const accepted = await dreams.accept(draft)
console.log(accepted.entries.length) // 1
memory.close()
```

## Settings and results

`dreaming(memory, settings)` requires `ask`. All settings can be overridden on a
`dream(options)` or `night(options)` call.

| Setting | Default | Effect |
| --- | --- | --- |
| `check` | `'soft'` | Rejects contradictions and misattributions. Allows missing detail. `'strict'` requests closer support and checks merges for loss. `false` skips checking and hunch review. |
| `checkedBy` | `ask` | Model for checking proposals and reviewing earlier hunches. |
| `entries` | 40 | Original entries per batch, minimum 2. Context entries use slots too. |
| `characters` | 32,000 | Estimated input budget. Each original costs its content length plus 60. An oversized entry is skipped entirely. |
| `end` | `'oldest'` | Start with the oldest unread entry. `'newest'` prioritizes recent work. `'both'` alternates, newest first. |
| `wording` | built-in proposal prompt | Replace the instructions. Preserve the requested reply format. |

For each call, pass `taskKey` and optionally `scope`, `direction` (default `'default'`),
`wants` (extra instructions), `where` and `fold` (default `false`). Only `night` takes `parts`.
Each direction tracks its own reading progress within the task. Use separate directions
for different goals. By default the reader considers current, non-derived entries
outside isolated kinds. Supplying `where` replaces the default check for isolated kinds.

Each batch can add up to three previously read neighbors per new entry and revisit
earlier dreams with their evidence. The library scans eligible entries to plan the batch.
Model input grows mainly with new material. Instructions repeat per batch.
Smaller batches help with short context windows but can cost more in total.
Allow room for JSON, earlier dreams and prompts. Chinese can take roughly one token
per character, depending on the tokenizer. The budget is approximate.

| Call | Result |
| --- | --- |
| `await dreams.dream(options)` | Plain `Dream` data with `key`, `taskKey`, `direction`, optional `fold`, `found`, `refused`, `read` (new source IDs), `anew` (stale dream entries revisited), `seen` (revisions) and `unread` (remaining count). |
| `await dreams.accept(draft)` | `{ id, entries, left }`. `left` lists findings skipped because evidence changed, a link existed or folding would remove protected content. Don't accept a draft twice. |
| `dreams.night(options)` | Yields each acceptance result plus `dream`, the corresponding draft. |
| `await dreams.undo(id, { taskKey })` | Boolean. Returns `false` for unknown or already undone batches. |
| `await dreams.judge(entryId, { taskKey, outcome, reason? })` | `void`. Use `'confirmed'` or `'wrong'` for one dream entry. The default reason for `'wrong'` is `'it was wrong'`. |
| `await dreams.hunches(taskKey)` | `{ confirmed, corrected, open }`. Each is an array of items. Use `.length` for counts. |
| `dreamOf(item)` | `undefined` or a mark with batch `id`, `direction` and optional `form`, `hunch`, `confirmed`, `general` and `reason`. |
| `dreamNumbers` | Renumbers references when [importing a task](files.md#move-one-task). |

A proposal needs two distinct source texts. Source numbers in model replies start at 1
within the batch. The library resolves them to entry IDs in `Finding.from`.

- `what: 'entry'` has `text` and `form`. A `rule` guides future work, a `topic`
  summarizes and a `merge` combines repetitions. It may have `builtOn`, `revises`,
  `general`, `hunch` or `reason`. A revision can replace an earlier dream entry.
  A supported reason appears in `earlier` unless the revision is a hunch.
- `what: 'link'` connects two entries. Its `text` appears as `reach.note`.
  The default `kind` is symmetric `'reminds-of'`. You can choose a directional kind
  such as `'disputes'`. Links get checked only when they fit alongside entry checks.
- `what: 'verdict'` names a previous hunch in `of` and an `outcome` of `'confirmed'`
  or `'corrected'`. A correction defaults to a reason of the form `entry 12 says otherwise`,
  using the first conflicting ID. Supply a more specific `reason` before accepting if available.

`refused` includes rejected findings. Malformed proposals can be filtered out earlier.
An unsupported claim can survive as a **hunch**. Label it whenever `dreamOf(item)?.hunch`
is true. Disabling checks also removes this warning signal. Marking a dream entry wrong
keeps its history, suppresses that wording, hides dependent results from current recall
and makes the sources eligible for another pass.

## Read the results

The `derived` query or lens option controls recall.

| Value | What readers see |
| --- | --- |
| `'sources'` | Built-in `lookup` searches generated text too, then returns the original entries. Direct matches among the originals rank first within a group. `reach.from` can identify the derived match. |
| `'itself'` | Default for `wander` and ordinary recall. A matched dream can appear ahead of its sources. Open it with `expand` to inspect them. |
| `'nothing'` | Ignore derived entries and derived paths in recall and walks. Existing ties may already have affected retention. |

With `'sources'`, a dream can stand in when no originals qualify in this scope or kind,
including when sources are isolated. An authoritative dream can appear alongside originals.
If `where` hides an original, lookup can show the others but suppresses the dream text.
An ended or changed source can invalidate a derived result. Forgetting a source removes
dependent entries. A later dream can reread the remaining sources.

Undo removes the batch's derived entries and dependents, reverses its hunch verdicts
and allows rereading. It preserves separately stated ties and other batches' identical
wordings. Batch IDs stay retired.

**Folding is irreversible.** With `fold: true`, accepting a checked summary deletes
the source entries and other work derived from them. The summary survives as a regular
entry. Undo cannot recover the words, even if it returns `true`. Folding checks for lost
facts and reasons and protects authoritative entries, including dependent ones.
A model can still make mistakes. Keep a backup and leave folding off for reversible work.
