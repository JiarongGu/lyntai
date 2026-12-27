# Working here

One npm package, `lyntai`: long-term memory in SQLite, ported from the memory of Lyntai for .NET and from the samples that stood on it
(dreams, looking back, feelings, follow-ups). Memory only: no agents, no model clients, no server.

- The .NET library's behaviour is the design, and this package is to do all that the library's memory and its samples do. Nothing is left out
  for being written in Node, or because no use for it comes to mind: what is not here yet is named to whoever asked for the work, with what
  cannot be done without it.
- The writing is Node's: functions, options and plain data where the library has containers, builders and an interface for each policy. What
  can be exchanged there can be exchanged here, by a value or a function. It is a library to be built on, with parts that have one task each
  and a test for what they do, not a heap of scripts.
- Table and column names in `src/schema.ts` are the .NET library's, so its files open here; what is our own is said there. Add columns;
  never rename one or give it another meaning. What a write states beside its words is in the entry's metadata, under keys of
  `src/notes.ts`, which also reads those the samples wrote.
- Nothing an application writes is taken for something the memory noted, in new files and in old: a key of its metadata that looks like one of ours is kept under another name, by `keptAs`,
  and read through `metadataIn`; and which entries a dream wrote stands in a table of its own, by the record of that dream. What a dream takes back or a deletion takes along is of its own task.
- An entry goes on changing after something was made of it. So whoever answers later than it asked says which version it saw, and what it says of another counts for nothing: a model that names
  what a write is about, one that decides what comes first, a dream before it is accepted. Which version that is tells `versionOf`, by as much as was told: of a time the day alone, and nothing of what was hidden. `isOtherwise` tells whether that is not so any more. Which write a model has answered is counted, for two may be of one instant, and that something is about nothing is an answer.
- What becomes of all that dreams made of an entry once more is said of it, or something else, is worked out in `#saidAnew` alone, whatever they made: a summary, a correction, a link, a merged entry, a name. Whoever changes
  what an entry says calls that. What stands in the place of others says what follows from its `parts`, each of them whole, and before that what somebody has said of it itself, by `wholeOf`, and is never patched:
  whatever has an entry among its parts is worked out anew with that one, be it in its place still or not. What is said of it itself is noted when it is said, be it that something is taken away, by `ownAs`: whose word a value is cannot be told
  afterwards by what it is.
- Whether anybody says a word still is asked of `#unsaid` alone, and by that very word, of `piecesOf`; that another word is like it, `isLike`, tells only where a dream may have it from. It is asked when an entry goes and when one says less than it did, of all that had a name from elsewhere, be it a dream or what a model said an entry is about: so it is all one who goes first.
  All that an entry says is `#saidIn`, for who loses a word and for who has it still. It is asked of the words alone that were lost there, or whoever forgets one thing waits for all there is; what cannot go yet, or is only to be seen to later, is noted, `dream.unsure`, and asked with the next that is forgotten.
- What may not be told takes no place from what may, wherever so many are counted: it is read further until there are as many that may (`#byWords`, `#first`, `widened`),
  by number and by what `glance` tells: whole is read only what is found so. SQL that asks for entries by their numbers goes by `byIds`, or it goes through all there are. Whoever is shown an entry, be it the one who
  decides, or a model that dreams or checks a dream, is told of others by `withoutHidden` alone. Of what is gone that goes by its own place, and what is not known of it is never taken from the one that tells it.
- What was worked out when a file was opened is worked out again once somebody else has written to it, whichever version that was: by who writes with the file in hand, and by who reads for the very state that is read.
- It is a library: it gives the means, and the application decides what they are for. There is one thing in it, an entry with its kind,
  its ties, what it came from and when it held; a feeling or a promise is one use of that, and no code knows such a kind by name but
  the two a dream writes. Where a rule is a matter of taste, it is a default with its reason beside it, and a value
  or a function replaces it. An option that the .NET library does not have needs a use that can be named; `test/uses.test.ts` holds four
  applications that have little in common.
- What stands `beside` the items of a recall takes no place from them and does not change their order.
- Who puts what was found in order, and by what, is the application's to say, and by `ranking` alone: by a name, by a function, or in numbers. Its defaults were measured, over
  questions of which it is known what answers them, in English and in Chinese and by every lens; another default comes with the same readings beside the old ones, and so do other
  words for the model that looks in `src/deciding.ts`. Without an embedder the rule's order stays what it was.
- `where` says what is shown, in every reading and in what is told of another entry, and never where a reading may go.
- What a dream says of entries that were there before it is a claim in `src/claims.ts`. How an entry stands is worked out from the claims that
  stand and from what people said, and nothing is counted back. So whatever accepting a dream does to an older entry has to be such a claim, or go
  with an entry of the dream; and taking dreams back in any order leaves what a memory without them would be, which `test/claims.test.ts` tries.
- No words are lost that nobody deleted, nor those of an entry that was deleted because another stands in its place. Of such an entry the words go and the
  place stays, `gone` by its `standing`: its times, its ties, and what was made of it. None of that is ever written over to be of the other; a reading that
  comes upon the place is told what stands there. No word of it may be left in the row, nor a digest. With it deleted, every way of reading tells what it told
  with it there, which `test/twice.test.ts` tries.
- Of what was forgotten not a letter may be on any page of the file, once it has been opened and closed as usual, whatever became of the process that forgot it;
  but where others have tables in it, or the application has said that it sees to it itself. What is still to be done for that is noted in the file, in the
  transaction that deletes, and crossed out only when done. A file in which nothing was forgotten does not change by a byte.
- Who opens a file for reading alone reads all that somebody who may write to it reads, whichever version wrote it: a column that is added holds nothing in the older
  files, and a table is empty, and `makeUp` in `src/schema.ts` gives them these in memory. What cannot be read so says what to do.
- Whatever is in the file and is no entry stands under the engine that `ownOf` names, so that a program that does not know it never sees it.
- People write in Chinese as much as in English, and the index of pairs that finds it is another part of SQLite: what is tried in the one is tried in the other.
- Whose words an entry of a dream holds is noted when it is written, and never changed. Forgetting goes by that, and by nothing that is worked out later. So are noted the names it
  has that nobody says whom it cites: those it had read elsewhere, or in what one of these said before, `dream.heard`, with which it goes once nobody says them, and in what stands in the place of others its own, `dream.own`, for it is a witness to neither.
- Without a dream anywhere, none of this may change what a write or a reading does.
- The prompt that was measured stands in `src/dream.ts` word for word. Another wording comes beside it, with readings of its own: over parts not
  read for it before, settled beforehand, once.
- No runtime dependencies. A model is a function the application passes in.
- `npm test` checks the types and runs the tests from source; Node strips the types, so only erasable syntax. `npm run build`
  writes `dist/`.
- Tests say what the memory does. Files they need go under `.tmp/`, which git ignores, never the system's temporary folder.
- The repository is public: no machine paths, names of private projects or accounts, in files or in commit messages.
- The README is the only documentation.
