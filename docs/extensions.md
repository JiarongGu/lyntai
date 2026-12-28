# Use the sample modules

Pass an engine with graph capabilities to these modules. Each keeps its own conventions for metadata, links and occurrences.

## Return to open matters

Use `matterBook` to mark something as unsettled. Pass `{ from }` to delay the first reminder. `quiet` is in milliseconds. Record a reminder only when it was actually raised. Settle against the revision you hold.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph } from 'lyntai'
import { matterBook } from 'lyntai/matters'

const book = matterBook(graphMemory('notes', memoryGraph()))
const place = { taskKey: 'me', scope: 'plans' }
await book.open({ ...place, content: 'Ask about the tickets' })
const [first] = await book.toRaise({ ...place, quiet: 3600000, limit: 2 })
const seen = await book.raised(place.taskKey, first)
assert.ok(await book.settle(seen, { ...place, content: 'Tickets collected' }))
assert.deepEqual(await book.toRaise({ ...place, quiet: 0, limit: 2 }), [])
```

`readMatter` interprets an item. `renderMatters` prepares prompt text. `openMatterTool` exposes opening a matter to a caller. A reminder uses confirmation and settlement uses supersession. The default settlement reason is `'settled'`.

For a prompt with identifiers, use `renderMatters(list, { references: true })` or `book.render(list, { heading: 'Pending', references: true })`. Each line starts with a reference such as `[notes::12]`. This distinguishes even identical requests, which otherwise share one line. The default and the string heading argument still show just the words. References use some of the 4,000 character allowance and can increase input tokens. Matters beyond the allowance are left out without a notice, so keep the `limit` of `toRaise` small. To match a returned reference against the matters you showed, compare it with `refText(matter.item.reference)` from `lyntai`. Obtain approval and use the revision you read.

To include a matter in a [graph batch](writing.md#commit-a-batch), import `matterChanges` from `lyntai/matters`. Its functions return changes without writing. Use `open(write, from?)`, `raised(matter, at?)`, `settle(matter, outcome, reason?)` or `drop(matter, reason)`. Supply the task once to the batch. Raising, settlement and dropping require the matter with its revision. The batch opener assigns a fresh occurrence unless you give one. It skips the book's search for a similar open matter. Keep the change for a retry or supply the same occurrence explicitly. A closed occurrence cannot be reopened this way.

An `operationKey` on the settlement outcome belongs to the replacement as a whole. A settlement also creates a new occurrence by default. For an exact retry, reuse the same change including that occurrence.

## Read feelings in order

Install `feelingLenses` on the graph. Use `keep` with a thread, a date with a time zone and a source. Metadata uses `thread`, `moment.at`, `moment.source` and the optional `moment.felt`. Set `threadKey` when your thread links use a different key. Use `about` for a topic or `from` for a reference.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph } from 'lyntai'
import { feelingLenses, feelingWander } from 'lyntai/feelings'

const memory = graphMemory('notes', memoryGraph(), {}, { lenses: feelingLenses })
const feelings = feelingWander(memory)
const place = { taskKey: 'me', scope: 'travel' }
await feelings.keep({ ...place, content: 'Excited about the ferry' }, {
  thread: 'trip', at: '2026-01-04T07:30:00Z', source: 'chat/9',
})
const moments = await feelings.about({ ...place, query: 'ferry' }, { maxItems: 4 })
assert.equal(moments[0].source, 'chat/9')
```

`renderMoments` keeps the days with the words. `feelingTool` exposes a bounded lookup. A record describes the feeling on the day it was written.

## Share words across companions

`sharedWords(engine, task)` defaults to task `'said'`. It stores `by` and `source` in metadata. Give each companion a separate task. A correction or withdrawal leaves each companion's own interpretation in place for review.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph } from 'lyntai'
import { sharedWords } from 'lyntai/companions'

const words = sharedWords(graphMemory('notes', memoryGraph()))
const reader = words.companionOf('reader')
const saying = await words.keep('I need a break', { by: 'Sam', source: 'chat/1' })
await reader.understand('Sam may want to be alone', [
  { on: saying, effect: 'Asked for a break' },
], { source: 'thought/1' })
await words.correct(saying, 'I need a lunch break', {
  by: 'Sam', source: 'chat/2', why: 'Clarified over lunch',
})
assert.equal((await reader.toReconsider()).length, 1)
```

Use `since` for the chain of corrections and `recall` for a topic. A companion can `remember` private experience, `understand` a saying, `change` its interpretation or `keep` it with a reason. Give each event a stable source so replaying the event can find it again.
