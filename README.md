# lyntai

Long-term memory for an application, kept in a SQLite file: what was said, what was decided, what was learned. It is found
again by its words, by its meaning and by what it is tied to. A fact that changed gives way to the new one and stays readable
as history. One thing that went on can be looked back on whole, a promise comes back on its day, and a dream puts together what
was written apart.

A library, not a service: no server, no window, no dependencies. It uses the SQLite inside Node, so it needs Node 24 or later,
or the main process of an Electron that has it (45 does).

```sh
npm install lyntai
```

```js
import { openMemory } from 'lyntai'

const memory = openMemory('memory.db')
const here = { taskKey: 'home', scope: 'people' }

const paris = await memory.remember({ ...here, content: 'Mei lives in Paris.', source: 'letter, 5 January' })
await memory.remember({ ...here, content: 'She asked us to water the plants.' })

// by its words
const { items } = await memory.recall({ taskKey: 'home', query: 'where does Mei live' })

// by what was written around it, though it shares no word
const around = await memory.expand(paris.id, { lens: 'wander' })

// corrected: the new fact answers, the old one is history
await memory.remember({ ...here, content: 'Mei lives in Berlin.', supersedes: [paris.id] })
await memory.recall({ taskKey: 'home', query: 'Mei lives' })                        // Berlin
await memory.recall({ taskKey: 'home', query: 'Mei lives', validity: 'history' })   // both, Paris with its end and its successor

memory.close()
```

## Models

It calls no model of its own. Pass functions that do:

```js
const memory = openMemory('memory.db', {
  embedder: { model: 'bge-m3', embed: async (texts, role) => /* a vector for each text */ },
  ask: async ({ system, user }) => /* what your language model answers */,
})
```

Without `embedder` nothing is found by meaning, only by words ("car" does not find "automobile"), and entries that resemble one
another are not tied. Without `ask` nobody says what an entry is about, so two entries about one person under two names stay
apart. All else works the same, and does when a model fails: `onModelError` is told, and `reindex` later embeds what was missed,
or everything after `model` changed.

A write is in the file before a model is asked, so a model cannot lose it. `remember` resolves when the models have answered:
give them a time limit of your own, or do not wait for it.

## What there is

| | |
|---|---|
| `remember` | stores an entry; `supersedes` replaces others, `links` says what it has to do with others, `from` which it came from |
| `findUpdates` | the entries a new one may be a correction of, for you to confirm |
| `recall` | finds, best first, as headlines, matching passages or whole |
| `expand` | opens one entry, with what it is tied to |
| `walk` | goes on from a recall, tie after tie, for as long as you read |
| `retrace`, `stories` | brings back one thing that went on, whole and in order; the names such things have |
| `followUps`, `raised` | what is to be followed up and is due; notes that one was brought up |
| `dream`, `acceptDream`, `undoDream` | has a model put together what is new; writes what it found; takes that back |
| `link` | ties two entries afterwards |
| `end` | ends an entry nothing replaces, with the reason |
| `forget` | deletes some entries, a scope or a task; once the file is closed, their words are nowhere in it |
| `prune` | deletes what has surely faded, or was last written before a date |
| `sources` | where the entries come from, and how recent each source is |
| `count`, `reindex`, `close` | |

## One thing, and your use of it

There is one thing in it: an entry, with ties to others, what it came from and when it held. A promise, a feeling, a recipe and an
appointment are entries of a `kind` that you name. The first example is all that many applications need; each part below stands by
itself. Where something is a matter of taste there is a default, and a value or a function in its place:

| | when you say nothing | when you do |
|---|---|---|
| what a kind is | a word of yours; its entries are like any other | `beside`, and any function below, may go by it |
| where a kind stands in a recall | among the `items`. What dreams write stands `beside` them, three at most, because the words it came from answered better | `beside: { feeling: 3, dream: false }` |
| how fast entries fade | all alike, by how much is written after them | `fades: 0`, or `fades: (entry) => entry.kind === 'promise' ? 0 : 1` |
| what comes first | the words, the meaning, how fresh it is and what it is tied to, each with one vote | `weight: (entry) => entry.metadata?.pinned ? 2 : 1` |
| what is read | all that holds now | `where: (entry) => …`, in `recall`, `retrace`, `followUps` and `dream` |
| when something said often enough counts | nothing judges it; an entry tells the `days` it came up | `where: (entry) => entry.days.length >= 3` |

`beside`, `fades` and `weight` are given to `openMemory`. A kind that stands beside the items takes no place from them and moves none:

```js
const memory = openMemory('companion.db', {
  beside: { feeling: 3, trait: 0 },                        // three feelings go with what is found; traits only when asked for
  fades: (entry) => (entry.kind === 'promise' ? 0 : 1),
})
const mei = { taskKey: 'mei', scope: 'chat' }

const said = await memory.remember({ ...mei, content: 'I am afraid I will forget my lines.', by: 'Mei' })
await memory.remember({ ...mei, kind: 'feeling', content: 'Her voice shook, and I wanted to stay.', by: 'Otto', from: [said.id] })
await memory.remember({ ...mei, kind: 'trait', content: 'I promise too much when I am tired.' })

const { items, beside } = await memory.recall({ taskKey: 'mei', query: 'forget my lines' })
const sure = await memory.recall({ taskKey: 'mei', kind: 'trait', where: (entry) => entry.days.length >= 3 })
```

A notebook has other wishes, and never hears of feelings:

```js
const notes = openMemory('notes.db', { fades: 0, weight: (note) => (note.metadata?.pinned ? 2 : 1) })

const beans = await notes.remember({ taskKey: 'notes', scope: 'garden', content: 'Beans: sow after the last frost.', metadata: { pinned: 'yes' } })
await notes.remember({ taskKey: 'notes', scope: 'calendar', content: 'Dentist at nine.', followUp: '2026-03-09' })
await notes.forget('notes', [beans.id])
```

Should what was felt strongly come first? Measured in the .NET library over 5,882 turns of conversation, how strongly something was felt
told no better than chance whether it was asked for later (an AUC of 0.474, where a guess has 0.5). So nothing here ranks by it. If it is
otherwise with you, `weight` can.

## Looking back

An entry can say who said it (`by`), when (`at`), where that can be read again (`source`), what you want to add (`note`), in what
`story` it belongs, and `from` which entries it came.

```js
const asked = await memory.remember({ ...here, content: 'I am afraid I will forget my lines.', by: 'Mei', at: new Date('2026-03-02'), source: 'chat/41' })
await memory.remember({ ...here, content: 'You know them. We go through them on Sunday.', by: 'Otto', at: new Date('2026-03-02'), source: 'chat/42', story: 'the play' })
await memory.remember({ ...here, content: 'The rehearsal went without a slip.', at: new Date('2026-03-08'), story: 'the play', from: [asked.id] })

const [play] = await memory.retrace({ taskKey: 'home', query: 'rehearsal' })   // or { id }, any entry of it
play.items   // all three, in the order they happened, each in its own words
```

- **What belongs together is what you state**: the name of the story, `from`, `supersedes`, a follow-up and its outcome, and later a
  `link` of kind `same-story`. What was made of one story alone is part of it; what was made of several is not. `where` narrows what you
  are shown, `links: ['reminds-of']` goes on into other stories. What was merely written next to an entry is what `wander` follows; when
  that comes upon an entry of a story, its `id` opens the rest.
- **Words with `by`, `at` or `story` are a happening.** The same words by another, at another time or in another story are another
  entry; all the same, they are the one already there, so events can be told again.
- **`changed` names what an entry came from and has since been corrected or ended.** Nothing else happens to it. Write it again with
  its `from` to say that it still holds.

## Follow-ups

```js
const book = await memory.remember({ ...here, content: 'Give Lin the book back.', followUp: '2026-03-06' })

for (const { id, content } of await memory.followUps({ taskKey: 'home' })) { /* bring it up */ await memory.raised(id, { taskKey: 'home' }) }

await memory.remember({ ...here, content: 'Lin has the book.', supersedes: [book.id] })              // how it ended, or
// await memory.end(book.id, { taskKey: 'home', reason: 'Lin has a copy by now.' })                  // why it was let go
```

- **It is open because you said so.** Nothing is read off the words: they did not tell what would be asked after when that was tried. Any
  kind of entry can be one. A day is a day by the clock of the computer; `true` is due at any time.
- **Only you know whether it was brought up.** `raised` says so, and then it is left alone for `quietDays`: 3 when you say nothing, which
  is a guess, else a number of yours, or `(entry) => …` for each. `limit` is how many at once, 10 when you say nothing.

## Dreams

A dream reads what was written since the last one, beside what is nearest to it, and hands back what a model makes of it: several
entries in one, a link between two, an entry that a later one overturned.

```js
for (;;) {
  const dream = await memory.dream({ taskKey: 'home', direction: 'person', wants: 'Only about Mei as a person: what she likes, what tires her.' })
  if (dream.read.length === 0) break
  dream.found = dream.found.filter((finding) => finding.what !== 'correction')   // look through it, now or tomorrow: it is plain data
  const { id } = await memory.acceptDream(dream)                                 // undoDream(id, { taskKey: 'home' }) takes it back
}
const { items: words, beside: dreams } = await memory.recall({ taskKey: 'home', query: 'what tires Mei' })
```

| yours to say | when you say nothing |
|---|---|
| when | never by itself: it dreams when you call it |
| who dreams, who checks: `ask`, `check` | the memory's own `ask`, for both. A finding that contradicts its sources is left out, one that says more than they do is a `hunch`. `check: false` saves the second call |
| what for: `direction`, `wants` | `default`. A direction is a name of yours: each reads the memory for itself, and what it wrote carries it |
| what is read: `where`, `scope`, `end`, `entries` | all that stands among the items, 40 at a time, from the newest and the oldest end of what is unread in turn, so that neither waits for the other |
| what is kept | what you leave in `found`. Nothing is written before `acceptDream` |
| what becomes of the originals: `originals` | `keep`: they stay, since a model leaves things out and nobody can tell which will matter. `replace`: the new entry takes their place, and they are history. `forget` then deletes them |

- **It goes on where the last accepted dream stopped.** One that was not accepted, or failed, is read again; `acceptDream` with an empty
  `found` only notes what was read.
- **What it wrote says so**: in `dream`, with the entries it is `from`. It is no longer told once one of those has changed. An accepted
  correction ends the older entry, as `supersedes` would, but none that is authoritative or still to be followed up.
- **It is no way to better answers.** Measured in the .NET library with four models, none answered better from dreams than from the
  originals. It is for the connections, and for saying a thing once.

## How it behaves

- **A task is a wall.** Nothing is read, tied or corrected across two `taskKey`s. A `scope` only divides a task: in a recall it
  says where to look, and a tie may still bring an entry of another scope. With `lens: 'lookup'` nothing does.
- **Memory fades by what comes after it, not by the calendar.** What is used is fresh again, and what is found together is tied
  together. Fading only lowers an entry's rank: nothing is deleted by it.
- **`grade: 'authoritative'`** is for what would be wrong to forget. It never fades and comes back whole. Such entries have
  places kept on a page, up to half of it when that much else was found.
- **`lens: 'lookup'`** finds and changes nothing; **`lens: 'wander'`** finds, then follows every tie, the order of writing and what a
  dream connected included. With `threadKey`, the metadata key that names a conversation, it follows one as far as its messages still
  hold, and from end to end with `validity: 'history'`.
- **`foundBy`** gives an entry other wordings to be found by, such as how somebody may ask for it, or what is said when it matters.
- **The same words in one scope are one entry, as long as they speak of the time it held.** Writing them again refreshes it: what
  the write states replaces, what it leaves out stays. Once it has ended they are a new entry, so a fact can come back and what
  held before stays as it was. An `occurrence`, such as a message's id, always makes them an entry of their own.
- **Valid time is what the writer says.** `validFrom` and `validTo` say when a fact held, and `validity` reads what holds now, on
  a date, or everything. Nothing is guessed from the text.
- **It runs on the thread that calls it.** With an embedder a recall compares every vector of the task, about a tenth of a second
  for ten thousand entries. A `where` that few entries fit is held against all of them, over half a second for fifteen thousand; choosing
  what a dream reads takes up to about a second among four thousand.

## The file

Several processes can share it. A write waits up to five seconds for another's and then fails; a recall is returned all the same.

Everything is in the one SQLite file. To back it up or move it, `close()` and copy it; while it is open the newest writes are in
the `-wal` file beside it and a copy would lack them, so use `backup` of `node:sqlite` instead.

A file of Lyntai for .NET opens as it is, but for one of 3.5.3 or earlier, which is refused: name its `engine`. The experiences
and open matters its samples kept are known for what they are, and what was felt is their `note`. Its
dreams stay where they were and are not read.

## Thanks

The use shown above for a companion, with feelings that are a trace and no task, and traits that count after three separate days, is taken
from [Ombre-Brain](https://github.com/P0luz/Ombre-Brain) (MIT).

## License

MIT
