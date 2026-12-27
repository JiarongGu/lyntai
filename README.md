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

## What there is

| | |
|---|---|
| `remember` | stores an entry; `supersedes` replaces others, `links` says what it has to do with others, `from` which it came from |
| `amend` | says more of an entry by its id, without its words: other wordings to find it by, a note, a source, who said it |
| `findUpdates` | the entries a new one may be a correction of, for you to confirm |
| `recall` | finds, best first and what is authoritative after the rest, as headlines, matching passages or whole |
| `expand` | opens one entry, with what it is tied to |
| `around` | what was said before and after an entry, in the same conversation |
| `walk` | goes on from a recall, tie after tie, for as long as you read |
| `retrace`, `stories` | brings back one thing that went on, whole and in order; the names such things have |
| `followUps`, `raised` | what is to be followed up and is due; notes that one was brought up |
| `dream`, `acceptDream`, `undoDream` | has a model put together what is new; writes what it found; takes that back, all or some of it |
| `link` | ties two entries afterwards |
| `end` | ends an entry nothing replaces, with the reason |
| `forget` | deletes some entries, a scope or a task; once the file is closed, their words are [nowhere in it](#what-is-forgotten) |
| `prune` | deletes what has surely faded, or was last written before a date |
| `sources` | where the entries come from, and how recent each source is |
| `scrub` | wipes what is left in the file of what was forgotten, at a time of your choosing: else [`close` does](#what-is-forgotten) |
| `count`, `reindex`, `close` | |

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

What a model says of an entry goes by what it was shown. Is that forgotten while it answers, no name is kept that nobody else says, and `remember` answers
`annotated: false`.

A write is in the file before a model is asked, so a model cannot lose it. `remember` resolves when the models have answered:
give them a time limit of your own, or do not wait for it.

### What comes first

An entry is found by its words, and with an `embedder` by its meaning as well. Who puts in order what was found, and by what, is `ranking`. It is given to `openMemory` for all, or to
one `recall` or `walk`, which then goes before:

| `ranking` | who decides | what for |
|---|---|---|
| `'even'`, when you say nothing | a rule: the words and the meaning count the same | any question; no model is asked to look, and it waits for the `embedder` alone, if there is one |
| `'words'` | the rule, with the words counting twice | names, numbers and quotations: what the words put in front stays there |
| `'meaning'` | the rule, with the meaning counting twice | what is asked in other words than it was said in |
| `'model'` | your language model, `ask`, looks at the twenty best and says which of them answer | where it matters most what comes first, and a call for each question may be waited for |
| a function | you: a reranker, say, or a rule of your own | |
| an object | any of these, in numbers | |

```js
await memory.recall({ taskKey: 'home', query: 'ERR-4012', ranking: 'words' })

const { items, named } = await memory.recall({ taskKey: 'home', query: 'who can fix the boiler', ranking: 'model' })
named   // those that answer, in the opinion of the model, also where `limit` left no place for them. Empty: none of those it was shown. Missing: nobody has decided

// a model that scores, for instance: ids, the best first, and whoever is left out comes after
const byScore = async ({ query, found }) => {
  const scores = await rerank(query, found.map((entry) => entry.passage))
  return found.map(({ id }, i) => ({ id, score: scores[i] })).sort((a, b) => b.score - a.score).slice(0, 10).map(({ id }) => id)
}

const strict = openMemory('memory.db', {
  embedder,
  ranking: {
    words: 1, meaning: 1,                    // the rule: how much each counts, and so do fresh and near, but for `lookup`
    k: 5, nearest: 20,                       // how much the first places count beside the later ones, and how many are looked at for their meaning
    by: byScore,                             // who has the last word: 'rule', 'model', or a function
    verdict: 'only',                         // whom it names comes 'first', or counts as one 'vote' more, or 'only' these are told, beside what is `authoritative`
    shown: 20, passageLength: 400,           // how many of the best it is shown, and how much of each
  },
})
```

- **Begin with `'even'`.** It was never the worst of the three rules, and loses little of what either way has in front. Which of the others suits you depends on the embedder and on
  how you ask: try them with questions of your own.
- **A model that looks puts by far the most answers first**, and with `verdict: 'only'` you read a third as much, for which up to six in a hundred
  questions more had no answer among what was told. But every recall with it waits for a call, and
  pays for it: so it may be for some of them alone. [What was measured](#who-says-what-comes-first) tells how much either gives.
- **It is only as good as who decides**: one that guesses leaves hardly an answer first. Where you are not sure of it take `verdict: 'vote'`, which costs less then. It has to see
  enough as well: 400 characters of each entry are the default, and of a longer one those that match.
- **When nobody has decided, the rule stands as if nobody had been asked**, and `named` is missing: when it failed, or named none of those it was shown, of which `onModelError` is
  told; or when all it had named were said otherwise while it looked, by another person, say. An entry it was not shown as it is now is never among the `named`.
- **It is shown what may be told**, and nothing of what `where` hides. What is `authoritative` is not put to it, and has its places whatever is said, with `'only'` too: so look among the items for one that
  answers before you say that you do not know. Without a lens, only what it named is remembered better for having been found.
- **`weight` is about an entry, whatever is asked**, and is part of the rule. `ranking` is about the question.
- **A question that only points at something finds it by neither**: "what you told me that evening" holds nothing of what was told. Say what you know besides: `where` narrows
  a recall to a day or to who said it, and `around` tells what else was said there.

## One thing, and your use of it

There is one thing in it: an entry, with ties to others, what it came from and when it held. A promise, a feeling, a recipe and an
appointment are entries of a `kind` that you name. The first example is all that many applications need; each part below stands by
itself. Where something is a matter of taste there is a default, and a value or a function in its place:

| | when you say nothing | when you do |
|---|---|---|
| what a kind is | a word of yours; its entries are like any other | `beside`, and any function below, may go by it |
| where a kind stands in a recall | among the `items`, and so does what a dream made, before what it was made from: [read so, it answered best](#does-it-answer-better) | `beside: { feeling: 3 }` puts up to three of a kind beside the items, `0` tells them only when asked for |
| how fast entries fade | all alike, by how much is written after them | `fades: 0`, or `fades: (entry) => entry.kind === 'promise' ? 0 : 1` |
| what comes first | the words, the meaning, how fresh it is and what it is tied to, each with one vote | `weight: (entry) => entry.metadata?.pinned ? 2 : 1` for an entry; for a question [`ranking`](#what-comes-first): how much each counts, or who decides, which may be a model or a function of yours |
| what is shown | all that holds now | `where: (entry) => …`, wherever something is read. An entry it is not true of is told nowhere, nor named in `earlier`, `from` or `parts` of another, nor shown to whoever [decides what comes first](#what-comes-first), nor to a [dream](#dreams) with the same condition. That goes for one that was deleted for what a dream put in its place, by all that is still known of it, such as when it was written and how long it held: its words are not, so one that a condition asks the words of is taken for hidden. But it takes no place from others and bars no way: what lies behind it is still reached, also where it is the one you open or the only one that matches |
| when something said often enough counts | nothing judges it; an entry tells the `days` it came up | `where: (entry) => entry.days.length >= 3` |

A day is asked for the same way: `where: (entry) => entry.days.includes('2026-12-24')`, or `entry.days.some((day) => day >= '2026-12-20' && day <= '2026-12-24')`.

`beside`, `fades`, `weight` and `ranking` are given to `openMemory`, and `ranking` to a recall as well. A kind that stands beside the items takes no place from them and moves none:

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

Should what was felt strongly come first? It [told nothing](#what-was-felt-strongly) of what was asked for later, so nothing here ranks by it. If it is otherwise with you, `weight` can.

## Looking back

An entry can say who said it (`by`), when (`at`), where that can be read again (`source`: a file, say, with the line in `metadata`), what you
want to add (`note`), in what `story` it belongs, and `from` which entries it came. All of it comes back with every find.

```js
const asked = await memory.remember({ ...here, content: 'I am afraid I will forget my lines.', by: 'Mei', at: new Date('2026-03-02'), source: 'chat/41' })
await memory.remember({ ...here, content: 'You know them. We go through them on Sunday.', by: 'Otto', at: new Date('2026-03-02'), source: 'chat/42', story: 'the play' })
await memory.remember({ ...here, content: 'The rehearsal went without a slip.', at: new Date('2026-03-08'), story: 'the play', from: [asked.id] })

const [play] = await memory.retrace({ taskKey: 'home', query: 'rehearsal' })   // or { id }, any entry of it
play.items   // all three, in the order they happened, each in its own words

const talk = await memory.around(asked.id, { before: 2, after: 5 })            // what was said there, whether or not it belongs to a story
```

- **Where nothing of this was ever stated, nor that one entry replaced another, there is no story to tell**: `retrace` by a topic finds nothing, and by an entry that entry alone. Such a memory is
  looked back on with `around`, and with `wander`, which go by what was written before and after.
- **What belongs together is what you state**: the name of the story, `from`, `supersedes`, a follow-up and its outcome, and later a
  `link` of kind `same-story`. What was made of one story alone is part of it; what was made of several is not. `where` narrows what you
  are shown, of a story and of the names `stories` tells, `links: ['reminds-of']` goes on into other stories. What was merely written next to an entry is what `wander` follows; when
  that comes upon an entry of a story, its `id` opens the rest.
- **What holds now tells what it took the place of.** `earlier` lists the entries it superseded, and those they had, with the day each was said and
  the day it stopped holding: that on which the correction was said, however late you write it down.
- **`around` goes back to the conversation**: the one `threadKey` names, else all from the same `source`, else the scope.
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
- **The same words of two people, or in two stories, are two.** Told again by one of them it is that one.
- **Only you know whether it was brought up.** `raised` says so, and then it is left alone until the day agreed on after that, if there is
  one, else for `quietDays`: 3 when you say nothing, which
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
const { items: tired } = await memory.recall({ taskKey: 'home', query: 'what tires Mei' })   // what a dream made of it first, then the words
```

| yours to say | when you say nothing |
|---|---|
| when | never by itself: it dreams when you call it |
| who dreams, who checks: `ask`, `checkedBy` | the memory's own `ask`, for both |
| how strictly it is checked: `check` | `'soft'`, [and what the others give](#how-strictly-to-check) |
| in what words the model is asked: `wording` | `'full'`, [and what `'brief'` gives](#in-what-words-to-ask) |
| what for: `direction`, `wants` | `default`. A direction is a name of yours: each reads the memory for itself, and what it wrote carries it |
| what is read: `where`, `scope`, `end`, `entries` | all that stands among the items, 40 at a time, from the newest and the oldest end of what is unread in turn, so that neither waits for the other |
| what is written | what you leave in `found`, and not before `acceptDream` |
| what becomes of the originals: `originals` | `keep`: they stay, are found as before and open from the new entry. `replace`: they end as if it had superseded them, [those it can stand for](#in-the-place-of-the-originals). `acceptDream` says which were `replaced`, and `forget` deletes those, at once or later, without anything being told less for it |
| where it is read | what it made of several entries is of kind `dream`: among the items, where it matches before the first of what it was made from, and that after it. `beside: { dream: 3 }` puts it beside, `where: (entry) => !entry.dream` reads the originals alone. What it noted of two entries, a link or a correction, is of kind `dream-note` and stands beside |

### How strictly to check

- **`check: 'soft'`**, the default, leaves out what contradicts its sources or says of one thing what they say of another, and marks as a `hunch` what
  says more than they do. A missing detail is no fault. Read as a memory grew, it gave the fewest wrong answers of the three.
- **`check: false`** saves the call and puts more together, and by `lookup` one dream made so read best of all. But a guess then looks like what was
  said, and a correction, being nobody's word but the dream's, comes as a `hunch`: accepted so it is noted beside both entries and ends neither. Look
  at the two, take the `hunch` off the finding, and it ends the older one.
- **A link is checked too**, also where a dream has found nothing else. It ends nothing and may be no more than an association, so it is left out only
  where the check speaks against it.
- **`check: 'strict'`** goes statement by statement, and leaves out as well what puts several entries into one and loses what any of them said. Laid
  over a dream made without a check it left 2 of 15 such entries, and every reading fell, so it is not the default. It suits `originals: 'replace'`.

### In what words to ask

- **`wording: 'full'`**, the default, is the prompt of the .NET library's seventh dream, word for word as it was when [measured](#does-it-answer-better), and
  after it what this package asks and answers in a form of its own. It was held against that prompt alone, [in three rounds](#in-what-words-a-dream-is-asked): in the last, the
  only one to go by, it was as good or a little better.
- **`wording: 'brief'`** asks for a few entries of a sentence or two. Over two such parts, against the prompt the library has now, they were easier to
  find (5 against 3) and more to the point (4.5 against 4), but lost more (3 against 4), were less often right (4 against 4.5) and came with 9 links
  where that gave 41.

These are few parts of one memory, and tell what the dreams are like, not how many questions they answer.

### In the place of the originals

With `originals: 'replace'` an entry takes the place of those it was made from that it can stand for: of the same `scope`, `kind`, `story` and `by`, which it
then has as well. A guess takes no place, nor does an entry of which a part holds only until a day.

- **Whose source and whose note it is stays plain.** It has a `source` or a `note` of its own only where all of them give the same. Else `parts` tells what each had
  said beside its words, with its `id`, also once that one is deleted: that a book says how much flour is no word of the book about the hour.
- **What has to go on counting, does**: a key of your `metadata`, such as a pin, where one of them has it and no other has it otherwise, with `parts` to tell whose
  it was; every tie you stated; and every wording to be found by. Where `where` hides the only one that had said something, it is told neither of the whole nor by another that stood for that one.
- **A conversation leads on through it**: it stands where they stood, between what was said before them and after.
- **Once an entry it was made of is over**, such as one it could not take the place of, it is told no longer, and the others are back.
- **The others can be deleted**, all that were `replaced` in one `forget`, at once or whenever you like. Their words are gone from the file then. The wordings
  they were found by, and what each had beside its words, the new entry has from the start, and as it is now: what you say of one of them later by `amend`, or take away, is said of its part there and of all that follows from the parts, while what you said of the new entry
  itself stands, or took away of it, also when one of them comes to say the same, or no more. What stays of themselves is their place: what you wrote
  `from` them or tied to them is told of the new entry, a conversation goes on from it, and it answers for a day on which they held. An entry you name alone is
  another matter if it is told by itself again by then: its words will be nowhere. So where a dream had `replaced` one only, delete that at once or look first.
- **The number of one that was deleted so leads to the new entry**, in `expand`, `around`, `retrace`, `from` and `links`. To replace or end something, name the
  new entry itself: that is said of all it tells, and by the old number it is refused.
- **From then on it alone tells what they said, and is told whatever becomes of what else it was made of**, or of a dream it was built on. `dream.kept` says
  so, `changed` names what is over, and no further dream is made of it.
- **To have somebody's words gone**, `forget` the entry, and with it the one that stands in its place, if there is one. Then nothing is left that a dream made of
  them, before or after, in the same dream or another, nor one that took no more than a name from them, though it did not say so: it goes with the last entry that says the name, in whatever order you forget
  them, and with the next thing you forget if that last one was `replaced` and is deleted as such, or was pruned. But an entry that
  alone tells what you had deleted for it stays with such a name: `forget` it as well. What was merged with them is told by itself again, unless you had deleted that: what nothing else tells
  goes along. So does the whole of a merged entry when any of what it was made of is to be forgotten.
- **A name is said by that very word**, with an 's at most: neither does frankly say Frank, nor deadline Lin. It may be a single character such as 云, but none of the little words of the language, such as 天 or 人:
  these are taken for no name. And one that is a word as well, such as Grant or 高兴, is said for as long as anybody says that word. Look for such ones yourself, and `forget` what has them.
- **Whose words they are counts.** Say by `amend` that another had said one of them, at another time, in another story or with another note, and the new entry is told no longer, having been written
  from what was not so: they are themselves again, and are read again. Delete them all the same, and `parts` tells who said which. Where nothing had been said of that before, nothing was wrong, and it stands.
- **What you say of it you say of them**: replaced or ended, it takes them with it, also when the dream is taken back.
- **Said again, one of them is itself again.** Whoever writes the words of an entry that a dream has put away, by a merge or a correction, has the last word: it
  is the same entry as before, and holds. A message that is only told again with the day it had changes nothing. Once its words are deleted nothing is left to
  know them by, and said again they are another entry: to have those gone, `forget` that one and the merged entry, which tells them still.

### What else it does

- **It goes on where the last accepted dream stopped.** One that was not accepted, or failed, is read again; `acceptDream` with an empty
  `found` only notes what was read.
- **What it wrote says so**: in `dream`, with the entries it is `from`, which `expand` opens with it, and with `hunch` where it is a guess: show that
  wherever you show the entry. `form` is what the model called it, a `rule` for the next time, a `topic` that sums up or a `merge` of what was said twice,
  `general` that it holds a rule to be a lasting one, and `reason` why, where the entries say. An accepted correction ends the older entry, as
  `supersedes` would, but none that is authoritative or still to be followed up.
- **It stands on what it was told.** Say otherwise who said an entry, on what day, in what story or with what note, and all that dreams made of it counts no more: a summary is not told, what a
  correction had ended holds again, a link is not followed, and the next dream reads all of it anew. It stays so if you say it once more as it was. That more is said, such as the hour of that day, changes nothing.
- **An entry that has ended, or was replaced, takes only a summary with it**, which is told no longer. A correction stays, as one does that you made with `supersedes`: that somebody has left Berlin does not bring them back to
  Paris. And so does a link, for what the two had in common they still had.
- **What was read may change before you accept.** What rests on an entry that was corrected, ended or said otherwise meanwhile is not written, and that entry is read again. Neither is what says a name
  that it had only read in an entry it does not name, if nobody says that any more.
- **Taken back, it is as if it had not been accepted**, but for what people said since, which stands. It is all one in which order dreams are taken back
  that were built on one another, and whether whole or entry by entry: what an entry is follows from what people said and from the dreams that still stand,
  and nothing is counted back. `undoDream` says whether that was the `whole` of it: what you deleted meanwhile is `missing`, and an entry that alone
  tells it is `kept`, be it of this dream or of a later one that was built on it.
- **Findings that overturn one another in a ring count for nothing**, none of them, for as long as all are there: nothing says which is right. What they had put
  away is told again, and the next dream reads it anew; what that makes of it counts. Take one of the ring back, and it is worked out anew which of the others
  count. What `acceptDream` wrote and does not count as things stand, for this or because another finding overturned what it was made of, it names as
  `overruled`.
- **It may guess wrong, and can be corrected.** One entry is taken back alone, by the `dream` it carries:
  `undoDream(entry.dream.id, { taskKey: 'home', only: [entry.id], reason: 'It is Otto who likes it.' })`. It stays as history with the reason and
  does not come back in the same words. What a later dream built on it goes as well, and the next one makes that anew from the originals. What you wrote
  `from` it is then from what it was made of.
- **`wander` follows the links it saw**, from either end.

## How it behaves

- **A task is a wall.** Nothing is read, tied or corrected across two `taskKey`s. A `scope` only divides a task: in a recall it
  says where to look, and a tie may still bring an entry of another scope. With `lens: 'lookup'` nothing does.
- **Memory fades by what comes after it, not by the calendar.** What is used is fresh again, and what is found together is tied
  together. Fading only lowers an entry's rank: nothing is deleted by it.
- **`grade: 'authoritative'`** is for what would be wrong to forget. It never fades and comes back whole. Such entries have
  places kept on a page, up to half of it when that much else was found, and stand after the rest however well they match: `score` says how well.
- **`lens: 'lookup'`** finds and changes nothing; **`lens: 'wander'`** finds, then follows every tie, the order of writing and what a
  dream connected included. It starts at what `lookup` puts first, which [led further](#where-wander-starts); where what is asked for is mostly fresh,
  `ranking: { wanderFrom: 'fresh' }` may do better. With `threadKey`, the
  metadata key that names a conversation, it follows one as far as its messages still hold, or a dream's entry stands in their place, and from end to end with
  `validity: 'history'`.
- **A query is any words**: those somebody just said, or those you have in mind yourself. Where the one does not find it the other may, so ask twice
  rather than with both at once. What was said a moment ago is found as well. A word of two letters is looked for where it is written as a name, with a capital or a digit, such as Go, UK or 5G, though not for a little word that a sentence begins with, such as Oh or We, while "Who is He?" asks for Dr He,
  or stands beside Chinese or another script without spaces, and so is a character that stands alone; other little words are not.
- **`foundBy`** gives an entry other wordings to be found by, such as how somebody may ask for it, or what is said when it matters. To an entry that is there
  already `memory.amend(id, { taskKey: 'home', foundBy: ['…'] })` gives them, or a note, a source, a story, who said it and when: what is stated so
  replaces what was, and the rest stays. An entry that is of another conversation by its `metadata` now is told there by `around`; `wander` goes on along the way it was written.
- **The same words in one scope and of one `kind` are one entry, as long as they speak of the time it held.** Said of another time they are another, and so they
  are of another `kind`, or when you leave out the one it has, under the same `occurrence` too: what was felt may be in the words of what was said. Writing
  them again refreshes it: what the write states replaces, what it leaves out stays. Once somebody has ended it they are a new entry, so a fact can come back and
  what held before stays as it was. An `occurrence`, such as a message's id, always makes them an entry of their own.
- **Valid time is what the writer says.** `validFrom` and `validTo` say when a fact held, and `validity` reads what holds now, on
  a date, or everything. Nothing is guessed from the text. What is over takes no place from what holds, however much of it there is.
- **`metadata` is yours**, under whatever names, and comes back as it was given; `{}` takes it away. What the memory notes for itself is never read from it. Only in a file that an earlier version wrote, or a sample of the .NET library,
  are keys such as `said.by` or `moment.by` read as what these versions wrote there, for nothing tells them apart.
- **It runs on the thread that calls it.** With an embedder a recall compares every vector of the task, about a tenth of a second
  for ten thousand entries. A `where` that few entries fit is held against all that match, once each: that took 0.15 of a second
  in all among five thousand with vectors of 768 numbers, and 0.3 among fifteen thousand without; choosing
  what a dream reads takes up to about a second among four thousand. To forget something took a quarter of a second among thirty thousand, with or without dreams, and twice that where a dream has a name from there; the file is
  scrubbed [after that](#what-is-forgotten).

## The file

Several processes can share it. A write waits up to five seconds for another's and then fails; a recall is returned all the same.

Everything is in the one SQLite file. To back it up or move it, `close()` and copy it; while it is open the newest writes are in
the `-wal` file beside it and a copy would lack them, so use `backup` of `node:sqlite` instead.

**Who only reads** opens it as `openMemory('file:memory.db?mode=ro')`; of any other path `${pathToFileURL(path).href}?mode=ro` makes such a one, whatever signs are in it. Then nothing is written to it, not even that something was found, and what would change
it is refused. A file that an earlier version of this package wrote, or Lyntai for .NET, tells there what it tells once it was opened for writing: what it lacks is
made up in memory, for ten thousand entries in some milliseconds, or in about a second where the .NET library was the last to write to it. SQLite makes two files beside it
even so, `-wal` and `-shm`. What others write meanwhile is found, whichever version or library they are of. Where it may not, and nobody writes to the file meanwhile, `?mode=ro&immutable=1` does without them;
but it does not read a `-wal` that a process left behind when it was killed, and what was written last is missing there without a word. Open the file once as usual after that.

**What an earlier version of this package had dreams write** is told as before, but it had noted less of it: not from where a name is, nor what each of the originals had said where they all said the same. So take such dreams back,
by `undoDream`, before you forget a name there, or say more of what they had replaced; and `forget` what stands in the place of originals that are deleted already together with whom it has a name from.

A file of Lyntai for .NET opens as it is, but for one of 3.5.3 or earlier, which is refused until a later version of that library has opened it: name its `engine`. The experiences
and open matters its samples kept are known for what they are, and what was felt is their `note`. Its
dreams stay where they were and are not read. Such a file goes back and forth between the two. If another program gives an entry a new `headline`, the Chinese in it is found here once `amend` states it again; what is in words with spaces is at once. What this package keeps in it for itself, such as the record of a
dream, other wordings to find an entry by and the places of what was deleted, stands apart under an `engine` of its own. That library neither sees it nor deletes
it, so have what is to be gone forgotten here. **One that this package made is of no use to that
library**: it lacks columns the library needs, so that it finds nothing there, and may do so without an error, and cannot write. The file takes no harm by it.

### What is forgotten

What you `forget` is overwritten, but SQLite leaves a copy behind where it had moved a row to another page, and a few letters may stay there, in no row and no
index. So `close()` has SQLite write the whole file anew once something was forgotten in it. A file in which nothing was is not touched.

With an entry goes what a model had made of it: a name that it gave to others for what they are about, "she" being Mei, is taken from them unless somebody still says it.
So it is when the last who says it is said by `amend` to have said something else, and what a dream had only heard goes by the same. One that the model had made up, and that never stood in the words you forget, stays. And a model that answers late is not heard: when the entry was said otherwise since it was asked, or when what was asked after that has its answer already, be it that the entry is about nothing. `annotated` is false then.

- **What was not done is done the next time.** The file notes that something was forgotten. If the program is killed, or another one is writing for more than the
  second that `close()` waits, whoever next opens and closes the file does it.
- **It takes as long as the file is large**, not as much as was forgotten: about a second for each 100 MB, on the thread that calls it. Until then others can read, and
  their writes wait: they fail after five seconds. This was read on a computer with a solid-state drive and little else to do. On a busy one, 244 MB took 16 seconds once.

  | entries | file | `close()` |
  |---|---|---|
  | 10,000 | 10 MB | 0.15 s |
  | 10,000 with vectors of 768 numbers | 49 MB | 0.4 to 0.8 s |
  | 50,000 with vectors | 244 MB | 2 s |
  | 110,000 with vectors | 540 MB | 3.5 to 8 s |

- **You can choose the time.** `scrubOnClose: false` leaves it to you, and a function decides by the size, for a window that has to be gone at once:

  ```js
  const memory = openMemory('companion.db', { scrubOnClose: (bytes) => bytes < 100e6 })

  // when nobody is waiting: at once if there is nothing to do, and false if another program was in the way
  const done = await memory.scrub()
  ```

  Say so wherever you open the file, or another `close()` does it after all. It wipes the `-wal` file too, so that after it nothing is left even while the file is
  open. You can also call `scrub` in a worker thread, or a process, that opens the same file, but still do it when nobody is waiting: a write stops the
  thread that makes it until its turn comes, and with it all that this thread does. With 122 MB, the application's own thread stood still for up to half a second where it only
  read, and for up to two where it wrote as well.
- **There has to be room for two more of the file**, for the `-wal` beside it and for a copy. Up to 100 MB the copy is in memory. That of a larger file is in the system's
  temporary folder until it is done, which on Windows is usually on drive C: set `TMP` to another, also by `process.env` before the call. On other systems it is `SQLITE_TMPDIR`, and has to be set before the
  process opens its first database, for SQLite reads it once.
- **`close()` leaves a file alone that has other tables than the memory's**, your application's or those of Lyntai for .NET. Call `scrub` there. It refuses, and names the
  table, if one has rows without an `INTEGER PRIMARY KEY`, for they may get other numbers: if nothing goes by these, run `VACUUM` yourself. That is the same, and `scrub` knows of it.

## What was measured

What the defaults rest on. None of it is about your memory: try what matters to you with questions of your own.

### Who says what comes first

Over questions of which it is known what answers them; in each field how many of a hundred had an answer first, among the first five and among the first ten.
By the rule, with `lookup`:

| | `'even'` | `'words'` | `'meaning'` |
|---|---|---|---|
| ten long conversations, 1,531 questions, embeddinggemma | 43.2, 73.3, 82.4 | 39.5, 63.1, 74.7 | 46.1, 76.7, 84.3 |
| the same, Qwen3-Embedding-0.6B | 39.0, 65.7, 74.3 | 37.1, 59.6, 70.5 | 37.8, 65.8, 75.4 |
| 10,866 things said in many chats, all in one memory, 470 questions, embeddinggemma | 30.2, 68.1, 78.7 | 31.7, 66.6, 77.2 | 28.5, 66.4, 79.1 |
| the same, Qwen3-Embedding-0.6B | 36.8, 74.7, 80.9 | 34.3, 70.4, 78.9 | 37.4, 72.6, 81.7 |
| two of the conversations translated into Chinese, 230 questions, embeddinggemma | 44.8, 70.4, 80.0 | 37.0, 61.7, 73.0 | 46.1, 73.5, 81.3 |
| the same, Qwen3-Embedding-0.6B | 33.5, 60.9, 67.8 | 33.0, 55.7, 65.2 | 33.0, 55.2, 67.4 |
| of 2,814 times that the words alone had an answer among the first ten: no more there | 66 | 22 | 142 |
| of 1,390 times that they had it first: none among the first three | 23 | 1 | 105 |

With a model that looks, one of nine billion parameters on the computer itself (a variant of Qwen3.5-9B in four bits; embeddinggemma for the vectors), over a part of the same questions. It took some
two seconds for each, four at a time:

| | `'even'` | `'model'` | `verdict: 'vote'` | `verdict: 'only'`, and how many it tells |
|---|---|---|---|---|
| the conversations, 192 questions | 38.5, 70.8, 79.7 | 56.3, 81.3, 83.3 | 51.0, 81.3, 83.3 | 56.3, 78.6, 79.7 of 3.2 |
| the chats, 94 | 26.6, 62.8, 71.3 | 44.7, 72.3, 79.8 | 39.4, 70.2, 79.8 | 44.7, 70.2, 73.4 of 3.5 |
| in Chinese, 115 | 47.8, 70.4, 79.1 | 61.7, 78.3, 81.7 | 60.0, 77.4, 81.7 | 61.7, 76.5, 78.3 of 3.5 |
| the conversations without a lens, 96 | 40.6, 68.8, 77.1 | 56.3, 81.3, 81.3 | 54.2, 81.3, 81.3 | 56.3, 78.1, 78.1 of 2.9 |
| the same, by `wander` | 40.6, 67.7, 78.1 | 57.3, 81.3, 81.3 | 56.3, 80.2, 81.3 | 57.3, 77.1, 77.1 of 3.0 |

- **`'even'`** was never the worst of the three. Nothing that was tried with the rule came near to a model that looks. With `'only'` up to 6.4 of a hundred fewer
  had an answer among the first ten.
- **One that guesses**, naming three of the twenty by chance, left 5.6 of a hundred answers first where the rule has 43.2, and 33.8 with `verdict: 'vote'`. In the .NET library a model of
  four billion parameters that was shown 80 headlines did harm, and one that scores, of less than 500 MB, did good.
- **Shown the first 120 characters of long entries**, the same model made 9 of 59 questions better and 20 worse.
- **A small `k` keeps in front what is first by either.** With 60, as is usual, what both had somewhere in the middle came before it: 62 of those 1,390 were not among the first three, and without a
  lens 29.8 of a hundred had an answer first where it is 42.5 now. A larger `nearest` was no way to better answers.
- **Short names in a question** were not looked for until these were read again: that changed the page for 35 of the 2,231 questions, and moved no number by more than 0.3 where the rule decides. Little words such as Oh were
  taken for names at first: put before 766 of the questions, that word gave 14 of them a better place and 79 a worse one.

### Where wander starts

Started at what `lookup` puts first, the pages read by `wander` gave more right answers for the same reading in every trial, with dreams (1.59 and 1.94 for each 1,000 tokens) and without (1.36
and 1.70). But in one memory in daily use 35 of 60 questions had an answer first with `ranking: { wanderFrom: 'fresh' }`, and 26 otherwise: what was asked for there was mostly fresh.

### What was felt strongly

Should it come first? Measured in the .NET library over 5,882 turns of conversation, how strongly something was felt
told no better than chance whether it was asked for later (an AUC of 0.474, where a guess has 0.5). So nothing here ranks by it. If it is
otherwise with you, `weight` can.

### In what words a dream is asked

In each round Claude Opus 5.6 dreamt over six parts of a private memory, forty entries each, once with either prompt. It also checked what came, and marked it
twice over, each time in a session of its own that knew nothing of the others: not which set was of which prompt, and the second had the two the other way
round. In each field first the prompt alone, then the default here. Marks are from 1 to 5, the mean of both times; of the links it says how many were
found of use the one time and the other:

| round | found better, by parts | to the point | right | loses little | easy to find | links of use |
|---|---|---|---|---|---|---|
| 1: two sentences more came after the prompt | 4, 2 | 4.2, 4.1 | 4.8, 4.3 | 4.1, 3.8 | 4.0, 3.9 | 17 and 17 in 23, 10 and 9 in 20 |
| 2: those taken out, over the same six parts | 2, 4 | 4.3, 4.3 | 4.3, 4.3 | 4.1, 4.3 | 4.0, 4.0 | 24 and 22 in 32, 17 and 15 in 27 |
| 3: as it is now, over six others | 1, 3; of two they thought differently | 4.1, 4.3 | 4.0, 4.1 | 3.8, 4.0 | 4.0, 4.0 | 17 and 17 in 28, 19 and 20 in 32 |

- **The second round says little.** The two sentences, to write in the records' own key words and to leave out what is in doubt, were taken out because the
  first round was lost, and then the same parts were read again.
- **The third was settled beforehand and read once**: parts that nobody had dreamt over in the rounds before, chosen by date and scope. The judges were from
  52 to 68 in 100 sure of what they found better, so the difference is small.
- **Between the second and the third what is said of links had changed.** Until then one between two entries that only followed one another in a conversation
  was thrown away, without the model being told that it would be. Now none is for that; and one sentence, among those that come after the measured prompt,
  asks to link two that somebody has connected already only for something else they have in common.

### Does it answer better?

Often, and not always. These are the readings of the .NET library in December 2026, each against the originals of its own run:

| who dreamt, who read, and what was counted | from the originals | with dreams |
|---|---|---|
| gpt-6.3-astra dreamt over two long conversations; a small model (Qwen2.5 7B) read a page of five and could open two more. Right, of 900 answers, in two trials | 204, 190 | 271, 263 |
| the same: statements the originals bear out, for each 1,000 tokens read | 0.88, 0.39 | 1.29, 0.59 |
| the second of them: a full answer lay within its reach, of 810, by `wander` and by `lookup` | 169, 282 | 356, 347 |
| Claude Opus 5.6 dreamt; two strong models took over somebody's work with a brief and one fixed reading. Right, of 84, for three dreams | 47 and 55 (without the brief 41 and 42) | 80 to 83 |
| gpt-6.3-astra dreamt over a private memory; Claude Sonnet 5.5 read. Right answers for each 1,000 tokens read, by `lookup` and by `wander` | 1.96, 1.36 | 1.89 to 2.13, 1.45 to 1.76 |
| the same memory as it grew, dreamt over by Claude Sonnet 5.5 and Opus 5.5 | 1.88 to 1.95 | 1.58 to 1.85 |
| the same, dreamt over by DeepSeek V4.1 Flash | 1.83 to 1.87 | 1.77 to 1.95 |
| a strong model that searched for itself, over a small memory. Right and shown, of 36, and tokens read for each question | 35, 1,864 | 36, 2,391 |
| the fault behind a symptom, found in the notes of 48 past ones | 39 | 30 to 39 |

- **How it is read decides as much as what was dreamt.** The trials that gained had dreams and originals on one page, a dream before what it was
  made from, as here. With the dreams set apart, and places kept for the originals, there were 191 right where the originals alone had 202, and 0.72
  statements borne out where they had 0.96; with dreams put in the place of the originals, 211 and 201.
- **The great gains were with a reader that is handed one page or one reading.** The one that searched on by itself had 35
  of 36 from the originals already, and read 28% more with dreams.
- **More was right, and more was made up.** In the first row the claims that nothing bore out rose from 258 and 133 to 360 and 187, though they were a
  smaller share of all that was said.
- **The test memories were few**: two conversations, one private memory, invented histories. In the first rows a model of the dreamer's family was
  the judge. The dreams were those of the .NET library. The wording here is that of the second trial in the first rows; with what this package adds to it, no
  questions have been put to its dreams yet.

So ask your own questions both ways, with and without `where: (entry) => !entry.dream`, before you rely on it. That leaves the dreams out, though
their words still count in how rare a word is; `beside: { dream: 0 }` keeps them out of that as well.

## Thanks

The use shown above for a companion, with feelings that are a trace and no task, and traits that count after three separate days, is taken
from [Ombre-Brain](https://github.com/P0luz/Ombre-Brain) (MIT).

## License

MIT
