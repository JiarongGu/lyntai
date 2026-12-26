# Working here

One npm package, `lyntai`: long-term memory in SQLite, ported from the memory of Lyntai for .NET and from the samples that stood on it
(dreams, looking back, feelings, follow-ups). Memory only: no agents, no model clients, no server.

- The .NET library's behaviour is the design. Port it, do not redesign it; its form (containers, builders, an interface for each
  policy) stays behind. What can be a function is a function.
- Table and column names in `src/schema.ts` are the .NET library's, so its files open here; only the vectors, the index of pairs and
  the column `entry_kind` are our own. Add columns; never rename one or give it another meaning. What a write states beside its words
  is in the entry's metadata, under keys of `src/notes.ts`, which also reads those the samples wrote.
- What was said stands first. A feeling, a finding about oneself and what a dream wrote never take a place among the `items` of a
  recall, nor change their order.
- No runtime dependencies. A model is a function the application passes in.
- `npm test` checks the types and runs the tests from source; Node strips the types, so only erasable syntax. `npm run build`
  writes `dist/`.
- Tests say what the memory does. Files they need go under `.tmp/`, which git ignores, never the system's temporary folder.
- The repository is public: no machine paths, names of private projects or accounts, in files or in commit messages.
- The README is the only documentation.
