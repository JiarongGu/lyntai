# Working here

One npm package, `lyntai`: long-term memory in SQLite, ported from the memory of Lyntai for .NET and from the samples that stood on it
(dreams, looking back, feelings, what is unsettled, companions). Memory only: no agents, no model clients, no server.

## What it is

- **It sees to which of all that is kept matters more.** That depends on who asks, and nobody works it out for good. So every rule about it is a default that can be exchanged; and a new idea of how to go about it comes as one more
  part to try beside the others, not as the one that is right for all.
- **One set of data.** Words are kept once, and everything else is a way through them.
- **`lookup` is the library:** much, whole, in the order of the match, and nothing changes by it. It hands out what was said: what is `derived` leads it there, and is told itself only where there is nothing else to give. **`wander` is for what nobody
  thought of looking for:** who knows what they are after digs with `lookup`, and what is lacking then is an idea. It comes upon a few things and goes on by whatever ties them, and hands over little and short, each with the way that led there, to be opened by whoever finds it
  interesting. A tie needs no reason, and straying is no fault. Neither being more exact nor bringing more makes it better, and no exam of right answers says how good it is. **`retrace`** brings one thing back from beginning to end.
  They are used one after another: `wander` is the vague way in, and what catches the eye there is dug for with `lookup`, several times and each time by another word, or with `retrace`. It is the agent who goes on so, for only who reads knows what is interesting: the package
  sees to it that each is good for its part, and does not join them.
- **Dreams are for the night.** What takes thinking happens there, and is written into the same data. By day nothing that is looked for waits for a language model.
- **The core keeps, finds and ties.** Dreams, stories, what is unsettled, feelings and companions stand on it from outside, and so does whatever an application adds.

## What follows from that

- The .NET library's behaviour is the design. It was gone through by the list of its public API (`tests/Lyntai.Tests/Api/Baselines/Lyntai.Core.txt` there), parameter by parameter, for a name that is there says nothing of what it takes. Nothing is left out for being written in Node, or because no use for it comes to mind: what is not here
  is listed in `docs/migration.md` and reported to whoever asked for the work, with what cannot be done without it.
- The writing is Node's: functions, options and plain data where the library has containers, builders and an interface for each policy.
- **Every part of the core can be exchanged without a change to it.** `src/policies/` has one file for each: what the part is, and those that come with the package.
  `src/memory.ts` knows these by what they are alone, never by which one it has. A rule that is a matter of taste belongs there, as a default with its reason beside it. An option that the .NET
  library does not have needs a use that can be named.
- **The core knows of no file and no SQL.** `src/store.ts` says what it asks of whoever keeps the data; `src/sqlite/` is the one that comes with the package.
- **Nothing in the core knows of what stands on it.** `src/dreaming/`, `src/retrace.ts`, `src/matters.ts`, `src/feelings.ts`, `src/companions.ts`, `src/telling.ts` and `src/tools.ts` use what `Memory` gives to everybody, `src/carry.ts` what a `MemoryStore` does, and import nothing of
  one another. When one of them needs something, it is given to everybody, and said in terms of entries, ties and notes. `test/attached.test.ts` attaches one more of that sort.
- **No kind of entry is known to the core by name.** An entry has a kind, ties, what it came from and when it held; a feeling or a promise is one use of these.
- **Its order is not bettered by the way of an exam.** Defaults are the .NET library's, wherever it measured them, but for one: `lookup` hands out originals, for that is what a library does. Another one comes with readings on more than one set of questions, and
  beside the old one, as a part to choose.
- **What a dream asks a model** stands in `src/dreaming/words.ts`: the recipe word for word as it was measured, and beside it what is our own, how the records are marked and how a text is to be written, which came of nights with real models (`docs/measurements.md`).
  Another wording comes beside it, with readings of its own. A stand-in shows that an answer is read, and never what a model makes of the words: so they are changed only with a real one at hand, and a small one among them.

## What has to stay so

- Nobody's words are changed or lost but by whoever wrote them, or by `forget`. What is made of others is `derived`: it says from which entries it is, puts none of them away nor anything else that somebody said, is told only while these are as they were, and goes when one of
  them is forgotten. The core sees to that for all, whoever made it.
- **A number is given once.** What names an entry that is gone, in history, in a note or in somebody's program, never comes to mean another. A dream that was taken back keeps its number as well.
- **The same words are not the same entry** where one was derived and the other said, where two dreams wrote them, or where two matters ended in them: whoever takes one away leaves the other.
- **What came with what is noted as it is written**, such as whose a reason is, or whether a tie is anybody's word. It is not worked out afterwards from times or numbers.
- What `change` hands out is good until it is made or refused, and no longer.
- An entry goes on changing after something was read of it. So whoever writes later than it read says which `revision` it saw, within one `change`.
- What an application writes is never taken for something the memory noted: a key of its metadata that looks like one of ours is kept under another name, by `keptAs`.
- Why something was replaced or ended stands with what gave way, and is told with it to whoever finds what holds now. It is somebody's word: nobody makes one up, and it says why and changes nothing else. A model that gives none has given none.
- A language model proposes, and somebody else decides: by `src/tools.ts` it writes what it heard, and ends or replaces nothing unless `approve` says so, to the entry as it was read. The one way around that is `times`, which is off, as in the .NET library, and says what it lets through. Whose memory it is and what is noted of a write are never among what a model can give.
- What is told in a prompt is one line for each entry, by `oneLine`, whatever is in it.
- `where` says what is shown, never where a reading may go. What may not be told takes no place from what may: it is read further until there are as many that may, and how well one answers is not measured by it. And nothing of what is hidden is told with another, not so much as its number:
  so whoever wants to pick entries and read what they are made of picks from the list. A filter that fails is told of, and never looks like a memory that holds nothing.
- **An ended or hidden entry never changes how the others rank.** A search reads as far as it has to, and the number of candidates stays what it would be without that entry. A channel that scores by place counts only what `told` returns.
- **An unknown option or field is an error.** `src/known.ts` lists the names that each call accepts, and TypeScript checks each list against its type. A renamed option gets a line there that says what to use instead.
- **What names an entry stands where the core knows of it:** in `from`, in a tie, or in `internal`, and never as a number among words or metadata, for there neither a filter nor a move to another memory sees to it. What a tool answers keeps to that as well, a refusal among it.
- **A night loses nothing without a word.** What a model proposed is found, refused, or dropped with the reason; an answer of which nothing can be used is no answer, and what was read for it is read again. That it says once more what a dream said is no reason, but for the very same words:
  who takes away what sounds alike takes away what is new. And a number is taken out of a text only where it can be nothing but a passage of that night.
- Table and column names in `src/sqlite/schema.ts` are the .NET library's, so its files open here; what is our own is said there. Add columns; never rename one or give it another meaning. What is in the
  file and is no entry stands under the engine that `ownOf` names, or in a table of its own, so that a program that does not know it never sees it.
- Files of every version there was open, and tell what they told: `test/files/` has one of each, written by that version. What has to be turned into today's form is in `src/sqlite/upgrade.ts`
  alone. Who only reads reads them as well, by the same steps in a copy in memory, and not a byte is changed: so both tell the same.
- SQL that asks for entries by their numbers goes by `byIds`, or it goes through all there are.
- People write in Chinese as much as in English, and the index of pairs that finds it is another part of SQLite: what is tried in the one is tried in the other.

## Working on it

- No runtime dependencies. A model is a function the application passes in.
- `npm test` checks the types and runs the tests from source; Node strips the types, so only erasable syntax. `npm run build` writes `dist/`.
- Tests say what the memory does. Files they need go under `.tmp/`, which git ignores, never the system's temporary folder.
- Keep `README.md` short. Explain who the package helps, give one runnable start, and link to the guides in `docs/`. Ship both in the npm package. Use relative links that work in a checkout and in `node_modules`.
- Put task guides, API reference, migration notes and measurements in `docs/`. Write plain technical English in the guides and public JSDoc. Lead with the action, use the exact API names, and give defaults, return values, costs and limits. Identify the implementation measured, the models, sample size, token costs and negative results.
- Write standalone examples in fenced `js` blocks. `test/readme.test.ts` must run every example in the README and under `docs/` and check the results. Keep each example independent of the others.
- The repository is public: no machine paths, names of private projects or accounts, in files or in commit messages.
