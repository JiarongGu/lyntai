# Run a model overnight

[Quick start](../README.md) · [Model replies](#match-the-reply-to-the-prompt) · [Review](#review-before-writing) ·
[Settings](#choose-what-to-read) · [Read the results](#read-the-results) · [Measurements](measurements.md)

A dream reads entries, proposes summaries and links, and saves accepted results in
the same memory. Your application schedules the work. Daytime word search can use
those results without running the dream model again.

Use `night` to save each batch automatically. Use [`dream` and `accept`](#review-before-writing)
to inspect a batch first. Leave `fold` off so you can undo it.

## Run one night and undo a batch

Pass an `ask` function to `dreaming(memory, { ask })`. It receives `{ system, user }`
strings and returns a promise for the model's reply **as text**. Send both messages
with their respective roles. Return the assistant's text, including the requested JSON.
Use the same adapter for proposal, checking and review unless you supply `checkedBy`.
The library provides the prompts. Set timeouts and handle provider errors in your application.

The scripted replies below summarize the first and third passages and link the other
two. **The proposal cites passages 1 and 3. The check sees just those two sources
for the summary, numbered 1 and 2.** Replace `complete` with your chat call for real data.

```js
import { openMemory } from 'lyntai'
import { dreaming, dreamOf } from 'lyntai/dreaming'

const memory = openMemory(':memory:')
const taskKey = 'home'
const here = { taskKey, scope: 'garden' }
// Enter the notes out of order. The proposal prompt lists them by event time.
const pot = await memory.remember({ ...here, at: new Date(2026, 4, 2), content: 'The pot cracked.' })
await memory.remember({ ...here, at: new Date(2026, 4, 1), content: 'Mei grows mint.' })
await memory.remember({ ...here, at: new Date(2026, 4, 3), content: 'Mei grows basil.' })
await memory.remember({ ...here, at: new Date(2026, 4, 4), content: 'Lin bought a new pot.' })

const replies = [
  { changes: [
    { kind: 'topic', text: 'Mei grows mint and basil.', evidence: [1, 3] },
    { kind: 'link', text: 'Garden pots', evidence: [2, 4] },
  ] },
  // One statement needs both sources. The link can pass without its own check.
  { checks: [{ id: 1, support: [[1, 2]], contradicts: false, misattributed: false, kept: [] }] },
]
async function complete(messages) {
  return JSON.stringify(replies.shift())
}
async function ask({ system, user }) {
  return complete([
    { role: 'system', content: system },
    { role: 'user', content: user },
  ])
}

const dreams = dreaming(memory, { ask })
const inspected = []
for await (const batch of dreams.night({ taskKey, parts: 1 })) {
  console.log(batch.id, batch.entries, batch.dream.refused, batch.left)
  const items = await memory.entries({ taskKey, ids: batch.entries })
  for (const item of items) console.log(item.content, item.from, dreamOf(item))
  const links = await memory.ties([pot.id], ['reminds-of'])
  console.log(links.length) // 2 directions
  inspected.push({ batch, items, links })
}

// Suppose the reviewer wants to undo this batch.
const [saved] = inspected
const undone = saved && await dreams.undo(saved.batch.id, { taskKey })
const after = await memory.ties([pot.id], ['reminds-of'])
const remaining = await memory.entries({ taskKey })
console.log(undone, after.length, remaining.length) // true 0 4
memory.close()
```

`night` is an async generator. **Each yielded batch has already been accepted.**
Keep its `id` with the task key for `undo`. Use `entries` to open the new entries.
Links have no entry IDs. Read them with `memory.ties` on either endpoint.
`undo` removes the batch's derived entries, dependents and generated links, including
both directions of `reminds-of`. It reverses hunch verdicts and allows rereading.
With [folding](#fold-only-if-you-can-lose-the-originals) off, it preserves the originals,
links someone has since stated explicitly and identical text from other batches.
Unknown or already undone batch IDs return `false`. Batch IDs stay retired.

`parts` defaults to **8**. With no eligible entries the loop runs zero times.
A part can take several model calls. Check `dream.unread` on the last batch to see
whether another night is needed.
A failed call rejects the iteration. Earlier accepted batches stay committed.

## Match the reply to the prompt

### Propose entries and links

`ask` receives one JSON record per line in `user`. Use its `source` number in
`changes[].evidence`. Originals start at 1 in order of `at ?? written`, oldest first,
then ID for ties. Earlier dreams follow the originals. Even with `end: 'newest'`,
read the prompt's numbers. They can differ from the database IDs, and they hold for
this request only. `known: true` marks an original that an earlier night read.

Return an object with a `changes` array. Give each change a `kind` (`'topic'`,
`'rule'`, `'merge'` or `'link'`), new `text` and `evidence` citing at least two
**distinct source texts**. The prompt asks for
`evidence: [{ source: 1 }, { source: 3 }]`. The parser also accepts `[1, 3]` and
numbers written as strings. Anything else, such as `{ id: 1 }` or `true`, is no citation.
A link needs exactly two originals. A merge also requires originals and excludes
authoritative entries. To revise an earlier dream, cite it and set `revises` to its
passage number. Include `reason` only when the sources give one.

The built-in prompt asks for whole sentences in the language of the cited records. It
forbids passage numbers in `text` and remarks on what the records leave out. The model
sees a small part of the memory, so “no repayment is recorded” can be wrong by daylight.

A small model can still write passage numbers. The library removes a bracketed reference
such as `(record 3)` or `（记录3）` if the finding cites that passage and no cited record
uses the word itself. **A bare `(3)` stays**, since it can be a room or a count. If your model
writes bare numbers, use a larger one or strip them in your `ask` function.

### Check each proposal

`checkedBy` (by default `ask`) receives a JSON array in `user`. Each row contains
`id`, `statements`, `sources`, `hasReason`, `fold` and, for a link, `link: true`.
Return a JSON object with a `checks` array. Match the rows in **this request**.
Entries come before links, and the library can split checks across calls.

| Field in each check | What to return |
| --- | --- |
| `id` | Copy the row ID. It starts at 1 on each check call. Give each entry exactly one check. |
| `support` | One array per `statements` element, in order. The library splits the text by sentences. Use **1-based positions in this row's `sources`**. If `hasReason` is true, the last statement is the reason. |
| `contradicts` | `true` if a statement conflicts with the sources, otherwise `false`. |
| `misattributed` | `true` if a claim belongs to another person, event or case, otherwise `false`. |
| `wrongSpeaker` | In strict mode report a speaker mix-up with `true`. Defaults to `false`. |
| `kept` | When the row says `fold: true`, list the local source numbers whose facts and stated reasons the text preserves. All must be present. Otherwise return `[]`. |

An entry needs explicit `false` values for both `contradicts` and `misattributed`
to pass. A true `wrongSpeaker` also rejects it.

For each statement list the sources that jointly support it, or `[]` if they don't.
For the mint and basil row, `[[1, 2]]` supports **one** statement with both sources.
`[[1], [2]]` would support **two** statements separately. `[[1, 3]]` fails because
this row has no third source. For one unsupported statement, `[[]]` marks a
**hunch** if the other checks pass. An empty outer array fails the statement count.

**An entry without a usable check gets a second request** that holds only such rows,
numbered from 1 again. This covers a missing or repeated `id`, a wrong statement count,
a source number outside the row and missing flags. The library refuses the entry if the
second check is unusable too. Each of the two requests is also sent once more if its reply
holds no readable JSON, so one batch of rows takes **at most four check calls**.

**Links can pass without a check.** A batch of links alone skips checking. Otherwise
links use spare room in the last check call. Only a unique matching check with a true
`contradicts`, `misattributed` or `wrongSpeaker` flag rejects a link.

### Review earlier hunches

When earlier hunches and fresh evidence are available, `checkedBy` can also receive
`{ targets, sources }`. Each array starts at 1 independently. Return, for example,
`{"reviews":[{"target":1,"source":2,"outcome":"confirmed"}]}` when the second new
original supports the first hunch in full. Use `"corrected"` for contrary evidence
or `{"reviews":[]}` when nothing resolves. Give at most one verdict per target.

## Review before writing

Call `dream` to get a draft. Here the checker accepts two statements, flags a guess
and rejects a speaker mix-up. The application saves only the supported summary.

```js
import { openMemory } from 'lyntai'
import { dreaming } from 'lyntai/dreaming'

const memory = openMemory(':memory:')
const taskKey = 'home'
const here = { taskKey, scope: 'people' }
await memory.remember({ ...here, content: 'Mei likes tea.' })
await memory.remember({ ...here, content: 'Lin likes apples.' })
await memory.remember({ ...here, content: 'Mei likes pears.' })

const ask = async () => JSON.stringify({ changes: [
  { kind: 'topic', text: 'Mei enjoys tea. She likes pears.', evidence: [{ source: 1 }, { source: 3 }] },
  { kind: 'topic', text: 'Mei might like pear tea.', evidence: [1, 3] },
  { kind: 'topic', text: 'Lin likes apples and pears.', evidence: [2, 3] },
] })
async function checkedBy({ user }) {
  const [summary, guess, mixup] = JSON.parse(user)
  console.log(summary.statements, summary.sources.map(s => s.text))
  return JSON.stringify({ checks: [
    { id: summary.id, support: [[1], [2]], contradicts: false, misattributed: false, kept: [] },
    { id: guess.id, support: [[]], contradicts: false, misattributed: false, kept: [] },
    { id: mixup.id, support: [[]], contradicts: false, misattributed: true, kept: [] },
  ] })
}
const dreams = dreaming(memory, { ask, checkedBy })
const draft = await dreams.dream({
  taskKey, direction: 'preferences', wants: 'Keep only what Mei likes.',
})
console.log(draft.found.length, draft.refused.length) // 2 1
const found = draft.found.filter(f => f.what === 'entry' && !f.hunch)
const accepted = await dreams.accept({ ...draft, found })
console.log(accepted.entries.length, accepted.left.length) // 1 0
memory.close()
```

Discard the draft to leave the reading position unchanged. `accept` records progress
for unchanged entries even if you remove **all** findings. Accept a draft only once.
It returns `{ id, entries, left }`. `night` adds the draft as `batch.dream`.

### Find a missing result

| Where to look | What happened |
| --- | --- |
| `draft.dropped` | Set aside before the check. Each item is `{ proposal, why }` with the model's own object. `why` is `'form'`, `'evidence'` or `'there'`, as listed below. |
| `draft.refused` | Look for a contradiction, misattribution or wrong speaker. For an entry, check for two unusable checks in a row or an incomplete `kept`. |
| `draft.found` | These findings passed. Check `hunch` and your own filter. Only entry findings produce new entry IDs. |
| `accepted.left` | Evidence changed before acceptance, a link already existed or folding would remove protected content. |

Together these lists hold every proposal of the reply. `night` accepts a batch even if it
dropped some, so read `batch.dream.dropped` to see what a night left out.

| `why` | Meaning |
| --- | --- |
| `'form'` | No known `kind`, no `text`, or a citation that names no passage of the request. |
| `'evidence'` | Fewer than two distinct source texts, a link that doesn't join two originals, a merge of dreams, an authoritative source in a merge or fold, or a `revises` that isn't allowed. In [the last round of our trials](measurements.md#what-repetition-is-left) every dropped proposal cited just one message. |
| `'there'` | The exact text is already an entry of the request or a dream of this direction, or you marked that wording wrong. For a link, the same text between the same two entries. |

**A later dream can repeat an earlier one in other words.** The library can't tell a repeat from
a new finding in the same entries, so it keeps both. Remove repeats from `found` before
`accept` if they bother you, or `judge` an entry later.

`refused` contains findings without rejection codes. A finding's `reason` belongs to
the proposal. To diagnose a refusal, compare the request row and reply in your
`checkedBy` adapter, especially the statement count and source numbers.

The library sends the same request once more if a reply lacks the required JSON object, if
the named field isn't an array, or if **nothing in it is usable and some of it has the wrong
form**. `dream` rejects if the second reply is no better. A failed model call rejects
at once. A rejected `dream` leaves the reading position unchanged, so run `night` again.

### Inspect a finding

`Finding.from` contains original **entry IDs**. Citations of earlier dreams expand
to their originals. Use `what` to distinguish the three kinds of finding.

- `what: 'entry'` has `text` and `form`. A `rule` guides future work, a `topic`
  summarizes and a `merge` combines repetitions. It may have `builtOn`, `revises`,
  `general`, `hunch` or `reason`. A revision can replace an earlier dream entry.
  A supported reason appears in `earlier` unless the revision is a hunch.
- `what: 'link'` connects two entries. Its `text` appears as `reach.note`.
  The default `kind` is symmetric `'reminds-of'`. You can choose a directional kind
  such as `'disputes'` by setting `kind` on the finding before acceptance.
- `what: 'verdict'` names a previous hunch in `of` and an `outcome` of `'confirmed'`
  or `'corrected'`. A correction defaults to the reason `something said later speaks against it`
  and ties the entry in `from` to the hunch with a generated `'disputes'` link. Read it with
  `memory.ties([hunchId], ['disputes'])`. Supply a more specific `reason` before accepting if available.

## Choose what to read

Pass `taskKey` to `dream` or `night`. Narrow the task with `scope`. By default the
reader selects current originals outside isolated kinds. Supplying `where` replaces
the isolation filter. Give each goal a `direction` (default `'default'`) to track
progress separately within a task. `wants` adds instructions for that call. Changing
`wants` alone keeps the same reading position. Only `night` takes `parts`.

Set defaults in `dreaming(memory, { ask, ...settings })` or override them on either call.

| Setting | Default | Effect |
| --- | --- | --- |
| `end` | `'oldest'` | Start with the oldest unread entry. `'newest'` starts at the other end. `'both'` alternates by accepted batch, newest first. |
| `entries` | 40 | Maximum originals per batch, including context. Minimum setting of 2. |
| `characters` | 32,000 | Each original costs `content.length + 60`. Larger entries are excluded even from `unread`. Checks can split into several calls. |
| `wording` | built-in prompt | Replace proposal instructions. Keep the reply format. State the language and what to leave out yourself. |
| `checkedBy` | `ask` | Handle checks and reviews of earlier hunches. A larger model here [catches slips a small one lets through](measurements.md#nights-with-this-package). |
| `check` | `'soft'` | Allows omitted detail. `'strict'` asks for closer support and requires `kept` for merges. `false` skips checks, hunch detection and review. |

The library scans eligible entries to plan each batch. It can bring back up to three
previously read neighbors per new entry and revisit earlier dreams with their evidence.
It finds neighbors by shared words and by ties. In a conversation held in two languages,
a new line can miss an earlier one about the same thing. A
[link](api.md#link-and-ties) from the new entry to the old one brings it along.
Budget extra space for JSON, prompts and earlier dreams. `characters` estimates input,
and smaller batches repeat instructions more often. With fewer than two distinct
texts the library skips the proposal call.

On the draft, `read` lists new or reconsidered original IDs, `anew` lists stale dreams
revisited and `unread` counts eligible originals still waiting. Pass `key`, `taskKey`,
`direction`, `fold` (if present) and `seen` (entry revisions) through unchanged to `accept`.

### Fold only if you can lose the originals

**`fold: true` on `dream` or `night` is irreversible.** Acceptance deletes the
summarized sources and their other derived work. The summary becomes a regular
entry. `undo` cannot recover the words even if it returns `true`. Folding requires
checks, skips links and hunch review, and protects authoritative entries including
dependents. The model can still miss facts or reasons. Keep a backup. The default
is `false`. A strict merge's `fold: true` **check row** alone never deletes sources.

## Read the results

The `derived` query or lens option controls recall.

| Value | What readers see |
| --- | --- |
| `'sources'` | Built-in `lookup` searches generated text too, then returns the original entries. Direct matches among the originals rank first within a group. `reach.from` can identify the derived match. |
| `'itself'` | Default for `wander` and ordinary recall. A matched dream can appear ahead of its sources. Ordinary recall and walks also reach a dream from an entry it was made of. Open it with `expand` to inspect its sources. |
| `'nothing'` | Ignore derived entries and derived paths in recall and walks. Existing ties may already have affected retention. |

With `'sources'`, a dream can stand in when no originals qualify in this scope or kind,
including when sources are isolated. An authoritative dream can appear alongside originals.
If `where` hides an original, lookup can show the others but suppresses the dream text.
An ended or changed source can invalidate a derived result. Forgetting a source removes
dependent entries. A later dream can reread the remaining sources.

Label guesses whenever `dreamOf(item)?.hunch` is true.

| Call | Result |
| --- | --- |
| `dreamOf(item)` | `undefined` or a mark with batch `id`, `direction` and optional `form`, `hunch`, `confirmed`, `general` and `reason`. |
| `await dreams.hunches(taskKey)` | `{ confirmed, corrected, open }`. Each is an array of items. Use `.length` for counts. |
| `await dreams.judge(entryId, { taskKey, outcome, reason? })` | `void`. Use `'confirmed'` or `'wrong'` for one dream entry. The default reason for `'wrong'` is `'it was wrong'`. |
| `dreamNumbers` | Renumbers references when [importing a task](files.md#move-one-task). |

Marking a dream entry wrong keeps its history, suppresses that wording, hides
dependent results from current recall and makes the sources eligible for another pass.
