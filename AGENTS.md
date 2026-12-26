# Working here

One npm package, `lyntai`: long-term memory in SQLite, ported from the memory of Lyntai for .NET and from the samples that stood on it
(dreams, looking back, feelings, follow-ups). Memory only: no agents, no model clients, no server.

- The .NET library's behaviour is the design. Port it, do not redesign it; its form (containers, builders, an interface for each
  policy) stays behind. What can be a function is a function.
- Table and column names in `src/schema.ts` are the .NET library's, so its files open here; what is our own is said there. Add columns;
  never rename one or give it another meaning. What a write states beside its words is in the entry's metadata, under keys of
  `src/notes.ts`, which also reads those the samples wrote.
- It is a library: it gives the means, and the application decides what they are for. There is one thing in it, an entry with its kind,
  its ties, what it came from and when it held; a feeling or a promise is one use of that, and no code knows such a kind by name but
  the two a dream writes. Where a rule is a matter of taste, it is a default with its reason beside it, and a value or a function replaces it. An option
  that no use can be named for stays out; `test/uses.test.ts` holds three applications that have little in common.
- What stands `beside` the items of a recall takes no place from them and does not change their order.
- No runtime dependencies. A model is a function the application passes in.
- `npm test` checks the types and runs the tests from source; Node strips the types, so only erasable syntax. `npm run build`
  writes `dist/`.
- Tests say what the memory does. Files they need go under `.tmp/`, which git ignores, never the system's temporary folder.
- The repository is public: no machine paths, names of private projects or accounts, in files or in commit messages.
- The README is the only documentation.
