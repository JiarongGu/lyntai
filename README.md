# lyntai

Long-term memory for an application, kept in a SQLite file: what was said, what was decided, what was learned.

What it sees to is **which of all that matters more**: what comes first when something is looked for, what has to do with what, what fades
for not being used and what never may, what has given way to something newer and is history now. Keeping the words is the easy part.

But what matters depends on who asks. An archive wants the one number it was asked for, however old; a companion, what came up yesterday;
a project, the promise that nobody has kept yet. No rule is right for all of these, nor for good. So each has a default to begin with, and
[each can be exchanged](#every-part-can-be-exchanged), for a number or a function of yours, once you have seen how it does with what you keep.

What thinks about all that stands on it from outside: dreams that go through the day at night, one thing looked back on from beginning to
end, what is still unsettled, how something felt.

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

// corrected: the new fact answers, and says what it was before and why it changed
await memory.remember({ ...here, content: 'Mei lives in Berlin.', supersedes: [paris.id], reason: 'She found work there.' })
const { items: [berlin] } = await memory.recall({ taskKey: 'home', query: 'Mei lives' })
const [before] = berlin.earlier                                                     // { headline: 'Mei lives in Paris.', reason: 'She found work there.', at, end, … }
await memory.recall({ taskKey: 'home', query: 'Mei lives', validity: 'history' })   // both, Paris with its end and its successor

memory.close()
```

## One memory, read in several ways

There is one set of data. The words are kept once, and everything below is a way through them.

| | |
|---|---|
| **lookup** | the library. What matches, as much of it as you ask for with `limit`, in the order of the match; nothing else comes with it and nothing changes by it. It hands out what was said: where it finds what a dream wrote, you get the entries that was made from, and the dream's own words only when these are gone. Find nothing, and try another word: `memory.recall({ …, lens: 'lookup' })` |
| **wander** | the thread nobody thought of pulling. It comes upon a few things near what is being talked about, and goes on from there along whatever ties them to others: what was said next, what somebody tied, what a dream saw. A tie needs no reason, and where it strays that is no fault: `memory.walk({ …, lens: 'wander' })` |
| **retrace** | one thing that went on, brought back whole and in the order it happened: [`lyntai/retrace`](#looking-back) |
| **dream** | at night a model goes through what the day added, and writes what it makes of it, and the ties it sees, into the same memory. So lookup and wander are better by day, and nobody waits for a model when something is looked for: [`lyntai/dreaming`](#dreams) |

### How they go together

`wander` is the way in, and a vague one. `lookup` and `retrace` are the two ways to dig from there: by words, and along one thing that went on. So whoever takes a memory to work goes through it like this:

1. **`wander` brings a handful**, by what is being talked about.
2. **Something in it catches the eye**, a word or an entry. That some of it lies far off does no harm: whoever reads passes over that.
3. **`lookup` goes after the word, and goes several times**, each time with another, which is often one that the last find has brought. **`retrace` takes the entry**, and brings back all of what it belongs to.

What is interesting, and which word comes next, only the one who reads can say. So the memory does not go on by itself; each of these is a call of its own.

```js
import { openMemory } from 'lyntai'
import { retrace } from 'lyntai/retrace'

const memory = openMemory('diary.db'), diary = { taskKey: 'home', scope: 'diary' }, plan = { ...diary, story: 'the bakery' }
await memory.remember({ ...diary, content: 'We missed the last ferry and slept at the harbour.' })
const cafe = await memory.remember({ ...diary, content: 'The harbour cafe opens at five.' })
await memory.remember({ ...diary, content: 'It rained all week.' })
const bakery = await memory.remember({ ...plan, content: 'Lin dreams of a bakery.' })
await memory.link(cafe.id, bakery.id, { kind: 'reminds-of', symmetric: true, note: 'both are up before anybody else' })   // or a dream saw it
await memory.remember({ ...plan, content: 'The bank said yes to the loan.' })
await memory.remember({ ...diary, content: 'A good oven costs as much as a car.' })
await memory.remember({ ...plan, content: 'Lin ordered the oven.' })

// somebody asks about the ferry
const threads = []
for await (const { newItems } of memory.walk({ taskKey: 'home', query: 'ferry times', lens: 'wander', limit: 3 }, { maxItems: 4 })) {
  for (const { id, headline, reach } of newItems) threads.push(reach ? `${reach.from} → ${id} (${reach.note ?? reach.kind}) ${headline}` : `${id} ${headline}`)
}
// 1 We missed the last ferry and slept at the harbour.
// 1 → 2 (precedes) The harbour cafe opens at five.
// 2 → 4 (both are up before anybody else) Lin dreams of a bakery.
// 2 → 3 (precedes) It rained all week.

// the rain is nothing, but Lin is: what else is there? An oven, it turns out, so that is the next word
const found = []
for (const query of ['Lin', 'oven']) {
  const { items } = await memory.recall({ taskKey: 'home', query, lens: 'lookup' })
  for (const { id, headline } of items) found.push(`${query}: ${id} ${headline}`)
}
// Lin: 7 Lin ordered the oven.
// Lin: 4 Lin dreams of a bakery.
// oven: 7 Lin ordered the oven.
// oven: 6 A good oven costs as much as a car.

// and how did it come to that? The loan is in it, which neither word would have found
const [story] = await retrace(memory, { taskKey: 'home', id: bakery.id })
const whole = story.items.map(({ id, content }) => `${story.name}: ${id} ${content}`)
// the bakery: 4 Lin dreams of a bakery.
// the bakery: 5 The bank said yes to the loan.
// the bakery: 7 Lin ordered the oven.
```

### What wander is for

An agent that knows what it is after finds it by itself: it takes `lookup`, tries another word, and digs. What it cannot look for is what it has not thought of. A more exact search does not bring that. Nor does a fuller page, for whatever is on it has to
be read, and most of it for nothing. So `wander` hands over a few threads, each a line long and with the way it was come to. The agent opens the one it finds interesting, and leaves the rest.

- **Ask with what is being talked about**, not with a question. Nobody asked for the bakery above, and no search for ferries finds it.
- **Keep it small.** `limit` says how many it begins with, 10 when left out, and `maxItems` how many it has come to by the end, twice what it began with when left out. It is there to give an idea, not to fill a page.
- **Tell the way along with the thread.** `reach` has it: from which entry, by what kind of tie, and in `note` what somebody or a dream said of that. Without it a line is only one more thing to read. Where two entries are tied in several ways it tells the one that has a `note`, for that is why, and else the one that weighs most; no other entries come for that, nor in another order. `ties` tells them all.
- **One thread leads to the next.** `expand(id, { lens: 'wander' })` opens the one you chose, all of it, with the threads that lead on from there.
- **It is not to be judged by whether the answer was among them.** That is asked of `lookup`.

Without a lens a recall finds, brings what is tied to that, and remembers it better for having been used.

## What the memory itself does

| | |
|---|---|
| `remember` | stores an entry; `supersedes` replaces others, and `reason` says why; `links` says what it has to do with others, `from` which it came from; what is in `ifNew` is said only where the words are new |
| `amend` | says more of an entry by its id, without its words: other wordings to find it by, a note, a source, who said it |
| `recall` | finds, best first and what is authoritative after the rest, as headlines, matching passages or whole |
| `expand`, `walk` | opens one entry with what it is tied to; goes on from a recall, tie after tie, for as long as you read |
| `around` | what was said before and after an entry, in the same conversation |
| `entries` | all entries of a story, a source, a kind or a day, in the order they were said: nothing is searched for. By `content`, whether you have told it these very words already |
| `sources` | where the entries come from, and how recent each source is |
| `ties`, `link` | the ties entries have; ties two afterwards |
| `findUpdates` | the entries a new one may be a correction of, for you to confirm |
| `end`, `reopen` | ends an entry, with the reason: nothing replaces it, or an entry does that is there already, which `by` names; takes an end back that was a mistake |
| `due`, `confirm` | what has a `recheck`, a text of your own, and waits for somebody to look; says that you looked |
| `change` | makes several changes whole or not at all, and at once: nothing in it can wait, and once it is made or refused nothing can be added |
| `note`, `notes` | what something [built on the memory](#something-of-your-own) keeps beside it |
| `forget`, `scrub`, `prune` | deletes entries, a scope or a task; wipes [the last of it](#what-is-forgotten); deletes what has faded |
| `count`, `reindex`, `relink`, `close` | how much there is, and how much has faded; embeds what has no vector yet; ties what is there by another [`linking`](#every-part-can-be-exchanged) |

An entry can say who said it (`by`), when (`at`), where that can be read again (`source`: a file, say, with the line in `metadata`), what you want to
add (`note`), what sort of entry it is (`kind`, a word of yours) and in what `story` it belongs. All of it comes back with every find. So does
what it took the place of, in `earlier`, with the day each was said, the day it stopped holding and the `reason`, where somebody gave one; and `changed` names what it came from and has since been
corrected or ended.

Why something changed often matters more than what it changed to: whoever would change it back sees what spoke against that. So it is told at once, to whoever finds what holds now, and nobody has to go through the history for it. It is never made
up: where nobody said why, there is no `reason`. The words themselves stay as they were said, the old and the new, and the reason stands beside them.

```js
const asked = await memory.remember({ ...here, content: 'I am afraid I will forget my lines.', by: 'Mei', at: new Date('2026-03-02'), source: 'chat/41' })
await memory.remember({ ...here, content: 'We go through them on Sunday.', by: 'Otto', at: new Date('2026-03-02'), source: 'chat/42', story: 'the play', from: [asked.id] })

await memory.amend(asked.id, { taskKey: 'home', foundBy: ['stage fright', '怯场'] })
await memory.recall({ taskKey: 'home', query: 'stage fright' })
await memory.recall({ taskKey: 'home', query: 'lines', where: (entry) => entry.days.includes('2026-03-02') })
const talk = await memory.around(asked.id, { before: 2, after: 5 })
```

- **`where`** tells only the entries it is true of, by anything known of them, however far down they lie. It bars no way: what lies behind a hidden
  entry, by a tie, is still reached. But nothing of the hidden one is told with another: not in `earlier`, not among the `candidates`, not in a story.
- **Kinds that would get in the way**, such as a log, can be kept `apart`: `openMemory(path, { apart: { log: true } })`. Then they are told only when you ask for
  that `kind`, or go through `entries`, and change nothing about what else is found.
- **A long text is found less well**, and costs its whole length wherever it is read. `inPieces(text, 4000)` cuts it where a reader would stop, for you to write each as an entry; with `sizes: { longest: 4000 }` a longer one is refused, for whoever forgets.
- **Letters typed full-width** (ＮＯＶＡ) are found as usual ones, and the other way round. Chinese and other scripts without spaces are found by pairs of characters.

### Models

It calls no model of its own. Pass functions that do:

```js
import { openMemory, subjectsBy } from 'lyntai'

const memory = openMemory('models.db', {
  embedder: { model: 'bge-m3', embed: async (texts, role) => embed(texts) },   // a vector for each text
  annotate: subjectsBy(async ({ system, user }) => ask({ system, user })),     // what your language model answers
})
```

Without `embedder` nothing is found by meaning, only by words ("car" does not find "automobile"), and entries that resemble one
another are not tied. The `channels` of a recall say by which ways it was looked for: where `meaning` is missing, that nothing was found by it says nothing. Without `annotate` nobody says what an entry is about, so two entries about one person under two names stay
apart. All else works the same, and does when a model fails: `onModelError` is told, and `reindex` later embeds what was missed,
or everything after `model` changed.

A write is in the file before a model is asked, so a model cannot lose it. `remember` resolves when the models have answered:
give them a time limit of your own, or do not wait for it. A question that is looked for by meaning waits for the `embedder`, and for no other model.

## Every part can be exchanged

What matters more is for you to say, and these are the places to say it. What the memory does is said in parts that know nothing of one another. Each is a value or a function that you give to `openMemory`; leave it out and the usual one
is there. Those of the package take options, so mostly it is enough to call one with yours.

| part | what it says | the usual one | others that are there |
|---|---|---|---|
| `channels` | in which ways entries are found | `usualChannels()`: `words()`, `meaning()`, `subjects()` | `identifiers()` for D123 or README.md |
| `ranking`, `rankings` | what comes first; others, for a recall to name | `usualRanking()`: `derivedFirst(fusion())` | `product()`, `blend(one, other)` |
| `linking` | which ties a write makes by itself | `usualLinking(threadKey)`: `bySequence()`, `byThread(key)`, `bySimilarity()`, `bySubject()` | |
| `traversal` | which ties a reading follows, which first, and to which entries | `associations()` | `everything()`, `byKind(weights)`; each takes `remembered`, to pass by what is hardly remembered |
| `aging` | what counts as time passing | `inBursts(perWrite())` | `perLength()`, `byCalendar()`, `together(…)` |
| `forgetting` | how what is not used fades | `powerLaw()` | `paced(curve, (entry) => …)` |
| `salience` | what is unusual enough to be held longer | `novelty()` | `false` |
| `annotate` | what an entry is about, and whether it is one that must not be forgotten | nobody | `subjectsBy(ask)`; with `grades: true` it says the second as well |
| `verify` | who looks at what was found before it is told | nobody | |
| `sizes` | how much of each: entries on a page, characters of a headline, ties to go along, the longest content that is taken | `usualSizes` | any of these numbers |
| `reserve` | how many places of a page what is authoritative takes | all it needs, but never the half that others can fill | a number, or `Infinity` |
| `learning` | what reading does to the memory | all that a recall returned is fresh again, and the first five are tied | less of it (`recall`, `expand`, `most`, `together`, `weight`); or more: with `walked` a way you chose grows wider |
| `lenses` | ways of reading, each of these parts chosen anew | `lookup()`, `wander()` | any of yours, by its name |
| the store | where it is kept | `new SqliteStore(path)`, which a path stands for | whatever is a `MemoryStore` |

```js
import { byCalendar, fusion, identifiers, lookup, openMemory, paced, powerLaw, usualChannels, usualRanking } from 'lyntai'

// an archive: how old an entry is says nothing, it is asked for by its numbers, and reading it teaches it nothing
const archive = openMemory('archive.db', {
  channels: [...usualChannels(), identifiers()],
  ranking: fusion({ fresh: 0, near: 0 }),
  learning: { recall: false, expand: false },
})

// a project: "untouched for three months" means something, and a promise never fades
const project = openMemory('project.db', { aging: byCalendar(), forgetting: paced(powerLaw(), (entry) => (entry.kind === 'promise' ? 0 : 1)) })

// rules of yours: a ranking is a function from what was found to an order, and so is every other part as small as what it says
const pinned = (ranking) => (found, asked) => { const order = ranking(found, asked); return [...order.filter((c) => c.entry.metadata?.pinned), ...order.filter((c) => !c.entry.metadata?.pinned)] }
const byPlace = { kinds: ['same-place'], links: ({ entry }, read) => { const place = entry.metadata?.place, to = place && read.before({ key: 'place', value: place }); return to ? [{ to, kind: 'same-place', back: 'same-place' }] : [] } }
const notes = openMemory('notes.db', { ranking: pinned(usualRanking()), linking: [byPlace], lenses: { shelf: { ...lookup(), ranking: pinned(usualRanking()) } } })
```

- **What you change goes for what is written from then on.** `relink` ties by the present `linking` what is there already, without asking a model.
- **Two parts that may be several**, `channels` and `linking`, do not replace one another: give the usual ones with yours, or leave some out. Two of the same name, or two that write
  the same kind of tie, are refused.
- **A part that fails costs what it would have brought**, and `onModelError` is told; the entry is written, and the rest is found.
- **To see why an entry was not told**, ask with `explain: true`: `candidates` names all that was found, its place in each channel, and whether it was cut by the limit or the characters, dropped by the ranking, passed over by whoever looked, or holds no longer. What is not among them was not
  found at all, or is hidden by `where`. `measures.meaning` says how near each is: where that is low for all, nothing close is known. How low is low depends on your embedder, so look at some questions first that your memory cannot answer.
- **To see how it does with what you keep**, give `onUsed`: it is told what was used, how well that had been remembered until then, and by what. The memory keeps none of this, so whoever wants to fit the curve one day (`powerLaw({ gain, laws })`) begins to write it down now.
- **A ranking can say that nothing more is worth a place**: `floor`, a share of the best, is there in `fusion`, `product` and `blend`.
- **Finding waits for nobody unless you say so.** `verify` is the place for somebody who looks at the best that was found and says which of it answers, such as a model that scores: `{ judge: async ({ query, found }) => ids, depth, verdict }`. Then
  each recall waits for it. No such judge comes with the package, for what takes thinking belongs in the night.

## For a language model

What was found, as text for a prompt; and tools with which a model goes through the memory by itself. They are plain data with a function each, for whatever runs your model.

```js
import { tellItems } from 'lyntai/telling'
import { readingTools, writingTools } from 'lyntai/tools'
import { retraceTool } from 'lyntai/retrace'
import { matterTool, openMatters } from 'lyntai/matters'

const { items } = await memory.recall({ taskKey: 'home', query: 'where does Mei live', detail: 'full' })
const { text, left } = tellItems(items, { characters: 4000, exact: 1000 })            // and what found no room

const whose = { taskKey: 'home', scope: 'people' }, asked = []
const tools = [
  ...readingTools(memory, whose),                                                      // memory_lookup, memory_wander, memory_open
  ...writingTools(memory, { ...whose, stamp: { by: 'the assistant' }, approve: async ({ entries, by, reason }) => { asked.push(reason); return true } }),   // memory_remember, memory_end
  retraceTool(memory, whose), matterTool(openMatters(memory), whose),                  // look_back, note_unsettled
]
const call = async (name, given) => JSON.parse(await tools.find((tool) => tool.name === name).run(given))   // name, description, parameters: a JSON schema

const { items: [known] } = await call('memory_lookup', { query: 'Mei lives' })
const { status } = await call('memory_remember', { content: 'Mei lives in Rome.', supersedes: [{ id: known.id, revision: known.revision }], reason: 'She moved in with her sister.' })
```

- **Every entry is one line**, whatever is in it: a text with lines of its own could write a heading and pass for a rule. What is exact stands first and apart, and has a share of the room that loose finds cannot take. With each line goes what is known: who said it and when, whether it
  still holds, what it was before and why, and the way that led to it.
- **Whose memory it is, is for you to say**, and what is noted of each write: neither is among what a model can give. So make the tools when a conversation begins. With `scopes: true` it may name the scope it looks in or writes to.
- **What a model writes holds; what it says is wrong is a proposal.** `approve` decides that, with the entries as they are now, the reason and what speaks for it. It is done only to the entry as the model had read it, and only if what is to take its place is what it was when you were asked. Where nobody approves, or nobody is there to, what it wrote stands beside the other and
  replaces nothing.
- **With `times: true` it may say when something held, and of that nobody is asked.** An entry that holds, said once more in its own words with a `validTo`, comes to that end, be it one that must not be forgotten; and one that had come to an end can hold again. One that somebody ended with a reason stays as it is. That is off unless you say so,
  and then a time it gives is refused and `memory_end` named to it, which asks.
- **It can say that it does not know.** `meaning` tells how close each find is, and a headline whose `content` is empty that there is more to open.
- **It is told what went wrong in words it can act on**, and of an entry that is another's, or that `where` hides, no more than that there is none.

## Something of your own

Dreams, stories and the rest use nothing that you do not have. What they stand on:

- **`change((change) => …)`** makes several changes whole or not at all, and asks the models afterwards.
- **`derived: true`** on a write says that it was made out of the entries it is `from`, by a model, say, and is nobody's word. The memory sees to the rest: it is told before these where both are
  found, and `lookup` tells these in its place; no longer once one of them is over, or is said to be by another, of another day or story; and it goes when one of them is forgotten, and gives back what it had taken the place of. That can be another that was derived, but none of those it was made of: what somebody said is not put away for it. Should somebody say the very same words, that is an entry of its own, and stays.
  A `link` can be `derived` as well: it is nobody's word until somebody states the same tie, and theirs from then on.
- **`note` and `notes`** keep what your part has to know, such as how far it has read, in the same file. An entry can be named there by its number: that is given once, and no later entry gets it though the first be gone.
- **`expand` with `chosen: false`** opens an entry that nobody chose, and leaves nothing behind.
- **`entries`, `ties`, `recall` with `channels: ['words']`** read without asking a model. `whenOf(entry)` is when it was said, `dayOf` the day of that as it stands in `days`, and `inTime` puts entries in that order.

So what is said can be sorted into kinds as it is written, for instance, without a change to the memory:

```js
async function sorted(memory, write, kinds) {
  const { id } = await memory.remember({ ...write, kind: 'said' })
  const [said] = await memory.entries({ taskKey: write.taskKey, ids: [id] })
  const found = JSON.parse(await ask({ system: `Which of these is said here? ${JSON.stringify(kinds)}`, user: said.content }))
  await memory.change((change) => {
    // it may have been forgotten, or corrected, while the model was thinking
    if (change.entry(id)?.revision !== said.revision) return
    for (const { kind, text } of found) change.remember({ taskKey: write.taskKey, scope: write.scope, kind, content: text, by: write.by, from: [id], derived: true })
  })
}
await sorted(memory, { ...here, by: 'Mei', content: 'Please water the plants on Mondays.' }, { rule: 'how somebody wants something done', preference: 'what somebody likes' })
```

`test/attached.test.ts` has one that also replaces what is said otherwise later, and sorts what a model did not answer for another time.

## Dreams

```js
import { dreaming, dreamOf } from 'lyntai/dreaming'

const dreams = dreaming(memory, { ask })                                   // the model that dreams; `checkedBy` another that checks

for await (const { id, dream } of dreams.night({ taskKey: 'home' })) {}    // part after part, until nothing is left to read

const dream = await dreams.dream({ taskKey: 'home', direction: 'person', wants: 'Only about Mei as a person: what she likes, what tires her.' })
dream.found = dream.found.filter((finding) => finding.what !== 'link')     // or look through it first, now or tomorrow: it is plain data
const { id, entries } = await dreams.accept(dream)
await dreams.undo(id, { taskKey: 'home' })                                 // and it is as if it had never been
```

A dream reads what was written since the last one of its `direction`, each entry beside the three nearest to it among what was read before. So a night costs what the day added. It hands back entries that say several in one (a `rule` for the next
time, a `topic` that sums up, a `merge` of what was said twice) and links between two.

- **What it writes stands in the same memory.** `wander`, and a recall without a lens, tell it before what it was made from, and it opens with that. A link is a tie that `wander` follows, with what the dream saw in `reach.note`.
- **`lookup` hands out the originals.** It looks through what dreams wrote and what was said alike; but what a dream wrote only says where its originals are. They stand in its place, those first that answer best themselves, and `reach.from` is the one an entry was found by, unless it was found
  sooner by itself. The dream's own words come when there are no originals to give: they were deleted by `fold`, are in another scope than you ask for, or are of a kind kept `apart`; or when you ask for its `kind`, or made it `authoritative`.
- **What `where` hides is not told in a dream's words either**, by `lookup`: of a dream made from it you get those of the others that you may see, and never the dream.
- **`derived` says otherwise for one recall**, or for a lens of yours: `'itself'` tells what dreams wrote by `lookup` as well, `'sources'` hands out originals by any way of reading, and `'nothing'` comes to nothing by what they wrote, neither by an entry nor by a tie, and a walk goes along none of these. What a dream had tied is remembered a little better for it all the same.
- **It never changes what somebody said.** It may better an entry of an earlier dream, or say that one was wrong. Where the originals say why it is otherwise now, the better one tells that, in `earlier`; of a `hunch`, which says more than they do, no reason is told. For one that was wrong the model names the entry that says otherwise, and no more; you can
  put your own `reason` into that finding.
- **How strictly it is checked is a setting.** `check: 'soft'`, the usual: what contradicts its sources, or says of one thing what they say of another, is left out; a detail may be missing. `'strict'` goes claim by claim, and leaves out a merge that loses what any of its
  entries said. `false` saves the call and puts more together, but nothing tells a guess from what was said.
- **A guess is marked.** `dreamOf(item)` says whether an entry is a `hunch`: show that wherever you show the entry. What is said later can bear one out, or prove it wrong. `dreams.judge(id, { taskKey, outcome: 'wrong', reason })` takes one back alone: it stays as history, does not come back in the same words, what was built on
  it is told no longer, and what it was made from is read again. `dreams.hunches(taskKey)` counts them.
- **What it wrote is its own**, also where another `direction` came to the same words: taken back, it leaves the other. So does a tie that somebody has stated as well since. And its number stays its own, so taking it back twice hits no later one.
- **What it was made of may change, or be forgotten.** Then it is told no longer, and the next dream of that direction reads the others of these again, with what is new.
- **What the check would not let pass is in `refused`**, so that you see how strict it is with what you keep.
- **Several `direction`s** each read the memory for themselves, for what you `want`, and from what `where` lets them read.
- **It reads up to 40 entries at once**, of 32,000 characters together: `entries` and `characters` say otherwise. The instructions go along with every part, so a few large parts take fewer tokens than many small ones. Take less for a model that loses its way in so many, or cannot read as much: in Chinese a character is about a token, and not a quarter of one.
- **`end`** says where to begin: at the `oldest` of what is unread, the `newest`, or `both` in turn, so that today does not wait until years have been read.
- **`fold: true`** has what it writes take the place of what it was made from, which is deleted when you accept it. It is checked whether every fact and reason is still there, but the words are gone, and it cannot be undone. What is `authoritative` is never folded away, also where an earlier dream led to it. All else that was made of the deleted ones goes with them.
- **`wording`** puts yours in the place of the words that were measured. It has to ask for the same answer.

## Looking back

```js
import { retrace, stories, tellStories } from 'lyntai/retrace'

const [play] = await retrace(memory, { taskKey: 'home', query: 'the play' })     // or { id }, any entry of it
play.items                                                                       // all of it, in the order it happened, each in its own words
await stories(memory, 'home')                                                    // the names stories have
tellStories([play])                                                              // as dated lines for a prompt
```

What belongs together is what you state: the name of the `story`, `from`, `supersedes`, and later a `link` of kind `same-story`. What was made of one story alone is part of it; what was made of several is not. `links: ['reminds-of']` goes on into other
stories. What was merely written next to an entry is what `wander` follows; when that comes upon an entry of a story, its `id` opens the rest.

## What is unsettled

```js
import { openMatters, tellMatters } from 'lyntai/matters'

const book = openMatters(memory)
await book.open({ ...here, content: 'Give Lin the book back.' }, { from: '2026-03-06' })

const due = await book.due({ taskKey: 'home', quietDays: 3 })        // when a conversation begins, without a question
tellMatters(due)
for (const matter of due) await book.raised(matter)                  // once it was really brought up
for (const matter of due) await book.settle(matter, { scope: 'people', content: 'Lin has the book.' })   // or drop(matter, 'Lin has a copy by now')
```

It is open because somebody said so: nothing is read off the words, how strongly it was felt, or how old it is. How long one is left alone after it was raised is yours to say. Told again while it is open it is the same matter. One that is over can be opened again. How it ended is an entry of its own, though two should end in the same words.

## How it felt

```js
import { openMemory } from 'lyntai'
import { feelings } from 'lyntai/feelings'

const memory = openMemory('companion.db', { apart: { feeling: true } }), heart = feelings(memory), mei = { taskKey: 'mei', scope: 'chat' }
const said = await memory.remember({ ...mei, content: 'I am afraid I will forget my lines.', by: 'Mei' })
await heart.keep({ ...mei, content: 'Her voice shook, and I wanted to stay.', by: 'Otto', from: [said.id] })

const { items } = await memory.recall({ taskKey: 'mei', query: 'forget my lines' })
const beside = await heart.beside({ taskKey: 'mei', items, query: 'forget my lines' })
```

A feeling is a trace and no fact: it goes with what was said, and takes no place from what was asked for. Nothing is chosen by how strong it was. Measured in the .NET library over 5,882 turns of conversation, that told no better than chance what was asked for
later.

## Several who heard the same

```js
import { sharedWords } from 'lyntai/companions'

const words = sharedWords(memory, 'said'), ahe = words.companionOf('companion/ahe')
const heard = await words.keep("Let's stop here", { by: 'xiaoman', source: 'table-7/12' })
await ahe.understand('Xiaoman wants to be alone', [{ on: heard, took: 'I heard a goodbye' }], { source: 'table-7/13', why: 'that is how it went last time' })

await words.correct(heard, "Let's stop the chapter here, and do stay", { by: 'xiaoman', source: 'table-9/2', why: 'too few words' })
const [again] = await ahe.toReconsider()                             // it changes nobody's mind
await ahe.change(again, 'Xiaoman wants company', { source: 'table-9/3', why: 'stay was the word left out' })
```

What was said is kept once, in a task of its own, and what each companion makes of it in the task of that companion, with the sayings it rests on. A companion is not a project: each of these has a task of its own, and nothing is read across two. Every act has a `source`, your own
id for it, and the same act again only reads, so you may tell your events again at every start.

## Into another memory

A whole file is moved by copying it. One task of it, such as a companion that is to live in a file with others, goes as text:

```js
import { SqliteStore } from 'lyntai'
import { exportTask, importTask } from 'lyntai/carry'
import { dreamNumbers } from 'lyntai/dreaming'
import { companionNumbers } from 'lyntai/companions'

const from = new SqliteStore('memory.db'), to = new SqliteStore('others.db')
const lines = exportTask(from, { taskKey: 'home' })                                    // JSON, a line for each entry, tie and note; or one `scope` of it
const { entries, there, numbers } = importTask(to, lines, { taskKey: 'mei', renumbering: [dreamNumbers, companionNumbers] })
```

It comes with all that is known of it: who said what and when, what replaced it and why, its ties, and how well it is remembered. Nothing that is there already fades for it. It is taken in whole or not at all; an entry that is there in the same words and of the same time is left as it was, so the
same text twice adds nothing. Vectors are not carried: `reindex` makes them again. Entries keep their numbers in a new file, and in any where none has had one as high, so of several tasks the first alone; else what names entries by number has to be told, and `renumbering` does that for dreams and companions, and takes yours.
Where time passes by the calendar, give the `aging` you open the memory with as well, so that they are as old there as they were. No memory knows what was forgotten in it, so a text
that is older than that brings it back.

## How it behaves

- **A task is a wall.** Nothing is read, tied or corrected across two `taskKey`s. A `scope` only divides a task: in a recall it
  says where to look, and a tie may still bring an entry of another scope. With `lens: 'lookup'` nothing does. How rare a word is, is counted over the whole file: what lies in other tasks is never told, but it can move two finds that are nearly alike.
- **Memory fades by what comes after it, not by the calendar**, unless `aging` says otherwise. What is used is fresh again, and what is found together is tied
  together. Fading only lowers an entry's rank: nothing is deleted by it.
- **`grade: 'authoritative'`** is for what would be wrong to forget. It never fades, comes back whole, and is looked at whether or not it matches. Such entries have
  places kept on a page, up to half of it when that much else was found, and stand after the rest however well they match: `score` says how well. **That does not mean that each is told every time**: on a short page, or where there are many, some find no place.
  What has to be said each time, ask for by itself: `entries({ taskKey, validity: 'current', where: (e) => e.grade === 'authoritative' })`.
- **The same words in one scope and of one `kind` are one entry, as long as they speak of the time it held.** Writing them again refreshes it: what
  the write states replaces, what it leaves out stays. Once it has ended they are a new entry, so a fact can come back and what
  held before stays as it was. Words with `by`, `at` or `story` are a happening: the same by another, at another time or in another story are another entry. An `occurrence`, such as a message's id, always makes them an entry of their own.
- **Valid time is what the writer says.** `validFrom` and `validTo` say when a fact held, and `validity` reads what holds now, on
  a date, or everything. Nothing is guessed from the text.
- **It runs on the thread that calls it.** With an embedder a recall compares every vector of the task: about half a second among 36,000 of 1,024 numbers.

## The file

Several processes can share it. A write waits up to five seconds for another's and then fails; a recall is returned all the same.

Everything is in the one SQLite file, which may be your application's own. To back it up or move it, `close()` and copy it; while it is open the newest writes are in
the `-wal` file beside it and a copy would lack them, so use `backup` of `node:sqlite` instead.

**Who only reads** opens it as `openMemory('file:memory.db?mode=ro')`; of any other path `${pathToFileURL(path).href}?mode=ro` makes such a one, whatever signs are in it. Then nothing is written to it, not even that something was found, and what would change
it is refused. An older file is read so as well, and tells what it will tell once it is brought up to date: that is done to a copy in memory, when it is opened and again after somebody has written to it, which takes 0.4 seconds with 36,000 rows. Open it once for writing, and that is over. What others write meanwhile is found, and one of them may bring
it up to date while you read.

### What is forgotten

`forget` deletes entries, their history, ties and vectors, and whatever was `derived` from them. What somebody wrote from them stays, and so does a name that a model gave to *other* entries for what they are about. Why it had taken the place of another was said with it, and goes as well. A dream of version 0.1 could stand in the place of several, and be all there is of those whose words had been deleted: it goes with any of them that is forgotten. The words are overwritten in the file and taken out of the
index. SQLite may have left a copy of a few letters where a row had been before it was moved: `await memory.scrub()` writes the file anew and wipes these, and the `-wal` file too. That takes about a second for each 100 MB, on the thread that calls it, so do it when nobody is
waiting. It is refused where a table of yours has rows without an `INTEGER PRIMARY KEY`, for these may get other numbers. A backup holds what it held.

### Files of Lyntai for .NET

One of 3.6 or later opens as it is: name its `engine`. It can be read alone before it was ever opened for writing. Once it was, what another program adds to it has to be indexed here: whoever opens the file for writing next does that, and until then opening it for reading alone is refused, and says so. Its experiences and open matters are known for what they are, for `retrace` and `openMatters`. Its dreams were kept elsewhere, and are not read. A file that this package made is of no use to that library.

## Coming from 0.1

Every file opens as it is and is brought up to date once, when it is first opened for writing. Nothing that somebody said is lost: who said it, when, its kind, its story, other wordings, what is unsettled, what is apart, and what dreams made of it. Then the earlier version cannot use the file any more, so copy it before. What is written
differently now:

| 0.1 | now |
|---|---|
| `memory.retrace(…)`, `memory.stories(…)` | `retrace(memory, …)`, `stories(memory, …)` of `lyntai/retrace` |
| `memory.dream`, `acceptDream`, `undoDream` | `dreaming(memory, { ask })` of `lyntai/dreaming`: `dream`, `accept`, `undo`, and `judge` for one entry alone; `item.dream` is `dreamOf(item)` |
| `remember({ …, followUp })`, `followUps`, `raised` | `openMatters(memory)` of `lyntai/matters`: `open(write, { from })`, `due` with `quietDays`, `raised(matter)`; `item.followUp` is `matterOf(item)`. It was quiet for 3 days when you did not say |
| `beside: { feeling: 3, log: 0 }` | `apart: { feeling: true, log: true }`; for what goes beside the items ask by `kind`, or `feelings(memory).beside(…)` |
| `lookup` told what dreams wrote | it tells what that was made from; `derived: 'itself'` tells it as before |
| `ask` of `openMemory` | `annotate: subjectsBy(ask)` |
| `fades`, `weight` | `forgetting: paced(powerLaw(), …)`, a `ranking` of yours |
| `ranking: 'words'`, `'meaning'`, `'model'`, `wanderFrom` | gone: a `ranking` is a function, `verify` is the place for a model that looks, and `wander` starts where it did at first |
| corrections by a dream | gone: a dream changes nothing that somebody said. What was corrected so stays as it is |
| `originals: 'replace'` | gone, for the same reason. What it had put away holds again where its words are there, and what stood in its place is told as any dream is. Where words had been deleted, that is all there is of them, and is an entry like any other, but that it goes when [any of them is forgotten](#what-is-forgotten); and what somebody has replaced since stays history, with all it was made of. `fold` deletes what a dream made one of |
| `scrubOnClose` | gone: `close()` never writes the file anew; call `scrub()` |

## Beside the .NET library

This is the memory of [Lyntai for .NET](https://github.com/JiarongGu/Lyntai.Net) and of the samples that stood on it. It was gone through once by the list of all that library makes public, with every parameter. What is there and not here:

| there | why not here | in its place |
|---|---|---|
| PostgreSQL, files and plain memory to keep it in | nobody has needed one | write a `MemoryStore` |
| several engines behind one, and which of them a write goes to | it is one set of data, read in several ways | open two memories, and put their pages together as you like |
| receipts, which settle a write whose answer was lost | the memory runs in your process: a call has failed, or it is done | an `occurrence` for a write that may be told twice, `change` for several at once |
| a view of a task that another program owns | the same, for reading alone | open the file with `?mode=ro`, or read by `lookup` with `where` |
| the plain stores before the graph: by words, by vectors, and a catalogue of rules that can be switched off; with a bound on how many or how old | an entry can be any of these | `grade: 'authoritative'`, and `entries` for what is to be said each time; `end` and `reopen`; `prune` |
| an entry that has ended stays ended though its words are said again, unless they are given an `Occurrence` | whoever says them again means that it is so once more | they are a new entry, and the old one stays history |
| the text of a memory, which its engines export and import | what it has a line for is not the same: here there are kinds, what is derived, and notes | open its file; to take one task of that elsewhere, `exportTask` |
| ready judges for `verify`, by a language model or by a model that scores | what is looked for waits for no model; and measured there, a small judge did harm when it was shown as much as is usual | a function of yours, and a smaller `depth` |
| a correction for entries that are near to everything in meaning | measured there it moved little, and let in more that had nothing to do with it | a channel of yours |
| the age of an entry in three measures, so that another `aging` goes for what is there already; how often it was used; numbers that a policy of yours notes of an entry; and which policy made a number | it is one number here, and nothing that comes with the package goes by the others | another `aging` goes for what is written from then on; a `forgetting` of yours is given the entry, with its dates and your `metadata`; `onUsed` tells of each use |
| how many points a ranking gave each candidate | a `ranking` gives an order, and points of two of them could not be compared | `candidates` come in that order, with the `places` and `measures` it went by |
| leaving out the names of a write that got no vector, to ask once for both when it is tried again | a vector is made up for by `reindex`, which asks for no names | `reindex` |
| how many hunches had been borne out by a given day | they are counted as they are now | `validity` says when one was found wrong |
| the assistant inside an application: its queue, its turns, the tools of the application, and another maker's agent that goes on | that is an agent, and this is a memory | what it kept is here: an answer that is `derived` `from` what it cites is told for as long as all of that holds |

Of its dreams this is the seventh, with the ways to check it. That sample reads 12 records at once, of 32,768 bytes with the instructions, and makes 8 calls at most; here it is [40 entries](#dreams), and `parts` of a night. It refuses a dream whole when anything it had read was changed meanwhile, and wants to know of each link what it is good for; here only what rests
on the changed entry is left out, and a link needs no reason beside what the two have in common. Not here: the earlier recipes; several whole dreams side by side of which one is read (give each a `direction`, and choose by `where`); a page of `wander` that opens with what `lookup` finds first (a `ranking` of yours).

What was measured there, in December 2026, each against the originals of its own run. Dreams helped most where a reader was handed one page or one reading, and little where it could search on by itself; in one memory in daily use they broke even or fell a little short. More was right, and more was made up. None of it was read
with this package, so ask your own questions both ways, with `derived: 'nothing'` and without, before you rely on it.

**In all of it the page held what the dreams wrote, by `lookup` as well.** Now it hands out the originals, so the 282 that became 347 below says nothing of how much dreams help it today, and that was not measured again. Others have measured a way much like it, on other data and with one thing drawn from each turn: in
[LongMemEval](https://arxiv.org/abs/2410.10813) (table 3, single turns) 69.2 % of what was wanted was among the first ten when only the words themselves were looked through, 78.4 % when facts drawn from them were as well, and 65.4 % by the facts alone. What was handed out was the words each time.

| who dreamt, who read, and what was counted | from the originals | with dreams |
|---|---|---|
| gpt-6.3-astra dreamt over two long conversations; Qwen2.5 7B read a page of five and could open two more. Right, of 900 answers, in two trials | 204, 190 | 271, 263 |
| the second of them: a full answer lay within its reach, of 810, by `wander` and by `lookup` | 169, 282 | 356, 347 |
| Claude Opus 5.6 dreamt; two strong models took over somebody's work with a brief and one fixed reading. Right, of 84, for three dreams | 47 and 55 | 80 to 83 |
| a private memory as it grew, dreamt over by Claude Sonnet 5.5 and Opus 5.5. Right answers for each 1,000 tokens read | 1.88 to 1.95 | 1.58 to 1.85 |
| the same, dreamt over by DeepSeek V4.1 Flash | 1.83 to 1.87 | 1.77 to 1.95 |
| a strong model that searched for itself, over a small memory. Right, of 36, and tokens read for each question | 35, 1,864 | 36, 2,391 |
| the fault behind a symptom, found in the notes of 48 past ones | 39 | 30 to 39 |

## Thanks

That a feeling is a trace and no task, and that what is unsettled comes back by itself, is taken from [Ombre-Brain](https://github.com/P0luz/Ombre-Brain) (MIT).

## License

MIT
