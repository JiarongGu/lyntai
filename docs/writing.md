# Write entries and correct a fact

[Quick start](../README.md) · [Write options](api.md#remember) · [Reading](reading.md)

Use `remember` for new words. To correct an entry, keep its `id` and pass it in
`supersedes` on the new write. Give the speaker's `reason` if you have it.

## Show why the answer changed

```js
import { openMemory } from 'lyntai'

const memory = openMemory(':memory:', { now: () => new Date('2026-04-01') })
const here = { taskKey: 'home', scope: 'people' }
const paris = await memory.remember({
  ...here, content: 'Mei lives in Paris.', source: 'letter, 5 January',
})
await memory.remember({
  ...here, content: 'Mei lives in Berlin.',
  at: new Date('2026-03-02'), supersedes: [paris.id],
  reason: 'She found work there.',
})

const question = { taskKey: 'home', query: 'Mei lives', lens: 'lookup' }
const { items: [berlin] } = await memory.recall(question)
const [before] = berlin.earlier
console.log(berlin.headline) // Mei lives in Berlin.
console.log(before.headline, before.reason) // Mei lives in Paris. She found work there.

const history = await memory.recall({ ...question, validity: 'history' })
const then = await memory.recall({ ...question, validity: new Date('2026-02-01') })
memory.close()
```

`recall` asks what holds now. Here the clock says April 1. `history.items` includes
both entries and `then.items` contains Paris. Berlin starts on March 2, when Mei
spoke, even though we recorded the move later.

**When does a correction take effect?** Set `validFrom` on the replacement if you
know the boundary. That instant belongs to the new version. For a new replacement
with no `validFrom`, the library uses `at` if it is no later than now and no earlier
than the start of any entry it replaces. Otherwise it uses now, including when you
omit `at`. A repeat with an existing start keeps it. If the chosen time precedes a
target's start, the write fails.

An ordinary first write without validity bounds holds at every date. `at` alone
records an event time. `validFrom` is inclusive and `validTo` is exclusive. For a
replacement that already expired, supply both bounds so it can start before its end.

The old entry keeps the reason in `validity.endedReason`. The new one shows it in
`earlier[].reason`, so readers can see why a decision changed before reversing it.
Reasons are optional on replacements and never searched. Omitting one on a repeat
replacement preserves the existing reason.

| Situation | Call |
| --- | --- |
| You don't know the previous ID | `await memory.findUpdates(write)` suggests matches. Inspect each `item` before replacing it. |
| The fact ended without a replacement | `await memory.end(id, { taskKey, reason })`. Add `at` to set the end date. |
| The replacement already exists | `await memory.end(id, { taskKey, reason, by: replacement.id })`. Here `by` is a number. The replacement may have ended since. |
| You ended or superseded the wrong entry | `await memory.reopen(id, { taskKey })`. The replacement still exists. |
| You need to change a label or add search terms | `await memory.amend(id, { taskKey, foundBy: ['stage fright'] })` leaves the content, age and end intact. |

## Record a conversation

```js
import { openMemory } from 'lyntai'
import { retrace, stories, tellStories } from 'lyntai/retrace'

const memory = openMemory(':memory:')
const here = { taskKey: 'home', scope: 'chat', at: new Date(2026, 2, 2) }
const asked = await memory.remember({
  ...here, content: 'I am afraid I will forget my lines.', by: 'Mei', source: 'chat/41',
})
await memory.remember({
  ...here, content: 'We go through them on Sunday.', by: 'Otto',
  source: 'chat/42', story: 'the play', from: [asked.id],
})
await memory.amend(asked.id, { taskKey: 'home', foundBy: ['stage fright', '怯场'] })
const match = await memory.recall({
  taskKey: 'home', query: 'stage fright', lens: 'lookup',
  where: entry => entry.days.includes('2026-03-02'),
})
const single = await memory.recall({ taskKey: 'home', query: '怯', lens: 'lookup' })
console.log(single.items[0].id === asked.id) // true, via 怯场
const talk = await memory.around(asked.id, { before: 2, after: 5 })
const names = await stories(memory, 'home')
const [play] = await retrace(memory, { taskKey: 'home', query: 'the play' })
const prompt = tellStories([play])
memory.close()
```

`by` on a write is the speaker's name. `at` records when they spoke. `written`
records when you first stored it. `source` can point to a message or file.
Store a line number or page as a string in `metadata`.

`from` records which entries led to this one. Otto's reply is his own statement.
It survives if Mei's entry is forgotten. Mark a generated summary
[`derived: true`](extensions.md#build-an-extension) so it goes away with its sources.

## Decide what counts as a repeat

Lyntai compares exact content within one `taskKey`, `scope` and `kind`. Stated and
derived entries are distinct. The validity intervals must overlap for a refresh.

- A repeat refreshes the entry. Supplied fields replace prior values. Omitted fields stay.
  Use `ifNew` for defaults that should apply only on insertion.
- Saying the same thing again after it ended normally creates a new entry.
  Specify the validity interval to record an earlier period.
- An explicit `occurrence` distinguishes events. Use a stable message ID to replay a log.
  Reuse it with the same content to refresh the same event.
- Without `occurrence`, any of `by`, `at` or `story` makes this an event.
  Its identity then includes all three **and** `source`. `source` alone doesn't split entries.

## Keep long text searchable

Long entries dilute word matches and cost more to read. `inPieces(text, 4000)` returns
an ordered array of strings. It prefers paragraph, line, sentence and word boundaries.
Joining the pieces with an empty string restores the input. Store each nonblank piece
separately. Use a common `story` and distinct `occurrence` values for repeated passages.
Set `sizes: { longest: 4000 }` to reject longer writes instead of losing text.
