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
| `forget` | deletes a scope or a task; once the file is closed, its words are nowhere in it |
| `prune` | deletes what has surely faded, or was last written before a date |
| `sources` | where the entries come from, and how recent each source is |
| `count`, `reindex`, `close` | |

## Looking back

An entry can say who said it (`by`), when (`at`), where that can be read again (`source`), how it seemed to you (`felt`), in what
`story` it belongs, and `from` which entries it came.

```js
const asked = await memory.remember({ ...here, content: 'I am afraid I will forget my lines.', by: 'Mei', at: new Date('2026-03-02'), source: 'chat/41' })
await memory.remember({ ...here, content: 'You know them. We go through them on Sunday.', by: 'Otto', at: new Date('2026-03-02'), source: 'chat/42', story: 'the play' })
await memory.remember({ ...here, content: 'The rehearsal went without a slip.', at: new Date('2026-03-08'), story: 'the play', from: [asked.id] })

const [play] = await memory.retrace({ taskKey: 'home', query: 'rehearsal' })   // or { id }, any entry of it
play.items   // all three, in the order they happened, each in its own words
```

- **Only what you state makes a story**: its name, `from`, `supersedes`, a follow-up and its outcome. What was merely written next to
  it is what `wander` follows; when that comes upon an entry of a story, its `id` opens the rest.
- **Words with `by`, `at` or `story` are a happening.** The same words by another, at another time or in another story are another
  entry; all the same, they are the one already there, so events can be told again.
- **`changed` names what an entry came from and has since been corrected or ended.** Nothing else happens to it. Write it again with
  its `from` to say that it still holds.

## Feelings, and what somebody finds themselves to be

Both are a `kind` of their own. They take no place from a fact and move none.

```js
await memory.remember({ ...here, kind: 'feeling', content: 'My hands were wet all evening.', by: 'Mei', from: [asked.id] })
const { items, feelings } = await memory.recall({ taskKey: 'home', query: 'forget my lines' })

await memory.remember({ ...here, kind: 'self', content: 'I promise too much when I am tired.' })
const known = (await memory.recall({ taskKey: 'home', kind: 'self' })).items.filter((i) => !i.candidate)
```

- **A feeling is for how to speak of something, not for what is so.** A recall brings the latest that go with what it found, apart
  from the items. When it changes, write the new one from the same entry: `retrace` shows both, on their days.
- **What somebody says of themselves is a `candidate` until it showed on three days**: said again in the same words, or `from`
  entries of other days. A new wording that `supersedes` it has to show itself again, and the old one stays as history.

## Follow-ups

```js
const book = await memory.remember({ ...here, content: 'Give Lin the book back.', followUp: new Date('2026-03-06') })

for (const { id, content } of await memory.followUps({ taskKey: 'home' })) { /* bring it up */ await memory.raised(id, { taskKey: 'home' }) }

await memory.remember({ ...here, content: 'Lin has the book.', supersedes: [book.id] })              // how it ended, or
// await memory.end(book.id, { taskKey: 'home', reason: 'Lin has a copy by now.' })                  // why it was let go
```

It is open because somebody said so: nothing is read off the words or a feeling. `followUp: true` is due at any time. One that was
brought up is left alone for `quietDays`; the three it takes by itself are a guess.

## Dreams

A dream reads what was written since the last one, beside what is nearest to it, and hands back what a model makes of it: several
entries in one, a link between two, an entry that a later one overturned.

```js
for (;;) {
  const dream = await memory.dream({ taskKey: 'home', direction: 'person', wants: 'Only about Mei as a person: what she likes, what tires her.' })
  if (dream.read.length === 0) break
  dream.found = dream.found.filter((finding) => finding.kind !== 'correction')   // look through it, now or tomorrow: it is plain data
  const { id } = await memory.acceptDream(dream)                                 // undoDream(id, { taskKey: 'home' }) takes it back
}
const { items: said, dreams } = await memory.recall({ taskKey: 'home', query: 'what tires Mei' })
```

- **The originals stay, and stand first.** What a dream wrote never takes a place among `items`: it comes beside them in `dreams`, with
  the entries it is `from`. It is left out once one of those has changed. An accepted correction does end the older entry, as
  `supersedes` would; leave those out, as above, to decide each yourself.
- **You name the directions.** Each reads the memory for itself and puts its name on what it writes.
- **One call reads one part**, 40 `entries` unless you say otherwise, and asks the model once or twice, the second time to check each
  finding against the words it came from. What says more than they do is marked a `hunch`.
- **It goes on where the last accepted dream stopped**, from the newest and the oldest end of what is unread in turn. One that was
  not accepted, or failed, is read again; `acceptDream` with an empty `found` only notes what was read.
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
  for ten thousand entries. Choosing what a dream reads takes up to about a second among four thousand.

## The file

Several processes can share it. A write waits up to five seconds for another's and then fails; a recall is returned all the same.

Everything is in the one SQLite file. To back it up or move it, `close()` and copy it; while it is open the newest writes are in
the `-wal` file beside it and a copy would lack them, so use `backup` of `node:sqlite` instead.

A file of Lyntai for .NET opens as it is, but for one of 3.5.3 or earlier, which is refused: name its `engine`. The experiences,
feelings and open matters its samples kept are known for what they are. Its dreams stay where they were and are not read.

## Thanks

That a feeling is a trace and no task, and that what somebody finds of themselves counts after three separate days, is taken from
[Ombre-Brain](https://github.com/P0luz/Ombre-Brain) (MIT).

## License

MIT
