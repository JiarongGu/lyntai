# Build on the same memory

[Core API](api.md) · [Stories](reading.md#reconstruct-a-story) · [Dreams](dreaming.md) · [Tools](tools.md)

## Open matters

Record a promise or unanswered question explicitly. At the start of a conversation,
ask what is due. Only mark an item raised if someone actually mentioned it.

```js
import { openMemory } from 'lyntai'
import { openMatters, tellMatters } from 'lyntai/matters'

const now = () => new Date(2026, 2, 6, 12)
const memory = openMemory(':memory:', { now })
const book = openMatters(memory, { now })
const taskKey = 'home'
const here = { taskKey, scope: 'people' }
const bookLoan = await book.open({ ...here, content: 'Give Lin the book back.' })
await book.open({ ...here, content: 'Call Mei.' }, { from: '2026-03-07' })
const due = await book.due({ taskKey, quietDays: 3 })
const opening = tellMatters(due)

// Lin asked about the book and confirmed the return.
const loan = due.find(m => m.id === bookLoan.id)
if (loan && await book.raised(loan)) {
  await book.settle(loan, { scope: 'people', content: 'Lin has the book.' })
}
const stillOpen = await book.all({ taskKey })
console.log(stillOpen.map(m => m.content)) // ['Call Mei.']
memory.close()
```

`due` skips tomorrow's reminder. `all` includes it. The example passes the same
clock to both `openMemory` and `openMatters`. Both default to the system clock.
`openMatters(memory, { now? } = {})` returns a book whose methods
are asynchronous. Keep the event that caused a matter in a separate entry.
Pass its ID in the write's `from` array. The event stays true after resolution.

| Call | Result |
| --- | --- |
| `open(write, { from?, where? } = {})` | `{ id }`. `from` sets the first reminder time, a Date or local `YYYY-MM-DD`. Default is immediately. With `where`, a hidden matter in the same words stays as it is and a new one opens. |
| `all({ taskKey, scope?, where? })` | All open `Matter` items, including future reminders. |
| `due({ taskKey, scope?, where?, quietDays, limit = 10 })` | Due matters, never raised first, then least recently raised. `quietDays` is required. Supply a number or a function of the matter. Rescheduling to a date after the last mention overrides the quiet period. |
| `raised(matter)` | Boolean. Records the mention. |
| `settle(matter, outcome)` | New outcome ID or `undefined`. The outcome is a write without `taskKey`. It replaces the matter and gets a `'settles'` tie to it, so a walk from the original event can reach the outcome. Identical resolutions get distinct IDs by default. |
| `drop(matter, reason)` | Boolean. Ends the matter without an outcome entry. |
| `within(change)` | The six calls above for use in a transaction, [synchronous](#write-a-batch-as-one). |

### Write a batch as one

`book.within(change)` gives the same calls inside [`memory.change`](api.md#change). They return
their results at once, without a promise, and take effect only if the whole callback succeeds.

```js
import { openMemory } from 'lyntai'
import { openMatters } from 'lyntai/matters'

const memory = openMemory(':memory:')
const book = openMatters(memory)
const here = { taskKey: 'home', scope: 'people' }

async function keep(messages) {
  return memory.change(change => {
    const matters = book.within(change)
    return messages.map(({ text, promise }) => {
      const id = change.remember({ ...here, content: text })
      return promise ? matters.open({ ...here, content: promise, from: [id] }).id : id
    })
  })
}

await keep([
  { text: 'Otto lent us his ladder.', promise: 'Give Otto the ladder back.' },
  { text: ' ' }, // Blank text is an error, so nothing above is stored either.
]).catch(error => console.log(error.message))
const none = await memory.entries({ taskKey: 'home' })
const [ladder] = await keep([
  { text: 'Otto lent us his ladder.', promise: 'Give Otto the ladder back.' },
])
const open = await book.all({ taskKey: 'home' })
console.log(none.length, open[0].id === ladder) // 0 true
memory.close()
```

### Find a matter by your own event ID

A matter's `occurrence` reads back as `open-matter/` followed by the ID you gave, or by a
random one. The prefix keeps the matter apart from an event told in the same words. So look
one up with `memory.entries({ taskKey, occurrence: 'open-matter/m17' })`, and strip the prefix
before you compare it with your ID. Pass `m17` without the prefix to `open`.

### Revisions and repeats

Pass the returned matter to include its `revision` in the check. Stale reads can fail.
Repeatedly opening the same pending matter preserves its ID and date unless rescheduled.
After resolution, use a fresh `occurrence` or omit it. The library never infers a matter
from age, frequency or emotional intensity.

`matterOf(item, now = new Date())` returns an open matter with optional `opens` and `raised`
dates, or `undefined`. `tellMatters(matters, heading?)` returns one line per matter with
its ID in brackets, or an empty string. [`matterTool`](tools.md#write-tools) exposes
opening to a model.

## Feelings

Keep a reaction beside an event so it can guide tone without taking a search slot.

```js
import { openMemory } from 'lyntai'
import { feelings } from 'lyntai/feelings'

const memory = openMemory(':memory:', { apart: { feeling: true } })
const heart = feelings(memory)
const mei = { taskKey: 'mei', scope: 'chat' }
const said = await memory.remember({
  ...mei, content: 'I am afraid I will forget my lines.', by: 'Mei',
})
await heart.keep({
  ...mei, content: 'Her voice shook, and I wanted to stay.', by: 'Otto', from: [said.id],
})
const query = 'forget my lines'
const { items } = await memory.recall({ taskKey: 'mei', query })
const beside = await heart.beside({ taskKey: 'mei', items, query })
memory.close()
```

`feelings(memory, kind = 'feeling')` uses the kind you isolate. `await heart.keep(write)`
sets that kind and returns a `WriteResult`. `await heart.beside({ taskKey, items, query?,
limit = 3, where? })` returns full items. Direct reactions come first, newest first.
Query matches can fill remaining slots. Emotional intensity doesn't decide rank.
In [the .NET study](measurements.md#feelings), it predicted later questions no better
than chance after controlling for length.

## Shared words and separate interpretations

Store a conversation once. Give each companion its own task for interpretations.
A correction prompts reconsideration. It can't decide what a companion thinks.

```js
import { openMemory } from 'lyntai'
import { sharedWords } from 'lyntai/companions'

const memory = openMemory(':memory:')
const words = sharedWords(memory, 'said')
const ahe = words.companionOf('companion/ahe')
const heard = await words.keep("Let's stop here", { by: 'Xiaoman', source: 'table-7/12' })
await ahe.understand(
  'Xiaoman wants to be alone',
  [{ on: heard, took: 'I heard a goodbye' }],
  { source: 'table-7/13', why: 'That is how it went last time.' },
)
await words.correct(heard, "Let's stop the chapter here, and do stay", {
  by: 'Xiaoman', source: 'table-9/2', why: 'Too few words.',
})
const [again] = await ahe.toReconsider()
await ahe.change(again, 'Xiaoman wants company', {
  source: 'table-9/3', why: 'Stay was the word left out.',
})
const current = await ahe.recall('company')
const pending = await ahe.toReconsider()
memory.close()
```

`sharedWords(memory, taskKey)` and `companionOf(taskKey)` select distinct tasks.
Keep project work in another task. The helper looks up each task separately.
Use a stable `source` for each event so you can replay the same events at startup.
The following methods return promises.

| Shared words | Result |
| --- | --- |
| `keep(text, { by, source })` | A `Saying` with `id`, `text`, `by`, `source`, `stands`, optional `because` and the underlying `entry`. |
| `correct(old, text, { by, source, why })` | Replacement saying, or `undefined` on conflict. |
| `withdraw(old, why)` | Boolean. Ends the saying. |
| `read(id)`, `since(id)` | One saying or `undefined`, or an array following corrections from that ID. |
| `recall(topic, limit = 5)` | Matching sayings including history. |

| Companion | Result |
| --- | --- |
| `remember(text, { source, metadata? })` | ID of a personal experience. |
| `understand(text, of, { source, why?, because?, metadata? })` | An `Understanding`. `of` is an array of `{ on: saying, took? }`. `because` lists experience IDs. |
| `toReconsider()` | Interpretations affected by corrections, withdrawals or deletion. |
| `change(old, text, { source, why, of?, because?, metadata? })` | New interpretation using updated or supplied sayings, or `undefined` on conflict. |
| `keep(old, { source, why, because? })` | Reaffirmed interpretation or `undefined` on conflict. |
| `recall(topic, limit = 5)`, `trace(id)` | Current interpretations by topic, or a specific interpretation including history (`undefined` if missing). |

An understanding includes `id`, `text`, `source`, optional `why`, `influences`,
`because`, `kept`, `before`, `stands` and `entry`. An influence lists `words`, optional
`took` and whether they `changed`. Use `companionNumbers` when [moving tasks](files.md#move-one-task).
The helper keeps its references to other entries in the entry's `internal` field, which
reads with `where` leave out. `metadata` holds only what you supplied.

## Build an extension

A classifier can store the speaker's words immediately, wait for a model, then
attach its results if the source still has the revision it read.

```js
import { openMemory } from 'lyntai'

const memory = openMemory(':memory:')
const ask = async () => JSON.stringify([{ kind: 'rule', text: 'Water the plants on Mondays.' }])
const here = { taskKey: 'home', scope: 'people' }
const { id } = await memory.remember({
  ...here, kind: 'said', by: 'Mei', content: 'Please water the plants on Mondays.',
})
const [said] = await memory.entries({ taskKey: 'home', ids: [id] })
if (said) {
  const answer = await ask({
    system: 'Extract rules and preferences as a JSON array of {kind, text}.',
    user: said.content,
  })
  const found = JSON.parse(answer)
  await memory.change(change => {
    if (change.entry(id)?.revision !== said.revision) return
    for (const { kind, text } of found) {
      if (!['rule', 'preference'].includes(kind)) continue
      change.remember({ ...here, kind, content: text, by: said.by, from: [id], derived: true })
    }
    change.note('home', 'classifier/last', id)
  })
}
const rules = await memory.entries({ taskKey: 'home', kind: 'rule' })
memory.close()
```

- Validate model output before writing. Keep the [transaction](api.md#change)
  synchronous. An error rolls it back. The memory runs configured models after commit.
- A derived write needs `from`. It can replace another derived entry, but never an
  original. The core rejects that in `supersedes` and in `end` with `by`. If an
  original no longer holds, `end` it with a reason and without `by`.
- Ordinary and generated entries with identical text are separate.
  Current recall hides a result when a source ends or changes
  speaker, day, story or note. Forgetting a source deletes its derived dependents
  and releases entries those dependents replaced.
- A generated link can use `derived: true` too. Stating the same tie yourself
  takes ownership. Store progress with `note` and `notes`. IDs are never reused.
- Refer to another entry with `from`, `links` or `internal`. An ID inside `content`,
  `reason` or `metadata` shows through a filter and goes stale when the task moves.
- `entries` and `ties` don't call a model. `channels: ['words']` avoids query
  embedding. A configured `verify` can still run. `expand(id, { chosen: false })`
  opens an entry without learning.
