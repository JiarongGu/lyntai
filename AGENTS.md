# Working on lyntai

Keep one Node.js package for long-term memory. Applications supply models and database clients. Keep runtime dependencies, agents, servers and schedulers out of the package.

## Follow the reference

Use Lyntai for .NET and its memory samples to decide behavior, including defaults, failures and edge cases. Read the test body and implementation together. Keep the method map in `test/port.tsv` current. Document missing behavior and its consequences in `docs/migration.md` and report it.

Use functions, options, plain data, promises and `AbortSignal`. Run dreams only on request and keep both `v2` and `v7` available. In a dream graph, `lookup` returns the available originals behind a matching dream. Return the dream itself when no originals remain or none fits the budget. Keep raw ranking accessible. Let callers choose when to follow a lead from `wander`, look it up or open it.

## Keep the boundaries

- Keep engines, views, composition, tools and change approval in `src/core/`. Graph operations live in `src/core/graph/`. Put replaceable policies in `src/core/policies/`. Keep option names checked against their types and reject unknown options.
- Define storage operations in `src/core/store.ts` and `src/core/stores.ts`. Keep persistence and SQL in `src/stores/`. Run shared contracts on every applicable backend. Test English and Chinese searches, including short terms.
- Keep dreaming, matters, feelings and companions outside the core. Preserve the public entry points in `package.json`.
- Keep measured defaults and prompts reproducible. Add alternative policies and recipes alongside them. Test prompt changes with real models, including a small one. Record implementation, sample size, models, token costs and negative results in `docs/measurements.md`. Fixed replies test parsing and control flow only.

## Preserve the data

- Keep tasks isolated. Preserve references, occurrences, history, reasons, revisions and receipts. Never reuse a deleted entry's ID. Guard delayed changes with the revision read and check it atomically. Preserve the distinction between forgetting, ending and fading.
- Keep task identity, approval and write metadata under host control. A proposal alone cannot authorize an end or replacement. Keep tool time controls opt-in. Render each prompt entry on one line.
- Keep `lookup` free of learning. Check filters, traversal, budgets and reinforcement separately. Propagate caller cancellation. Preserve the difference between a verifier that found no answer and one that gave no opinion.
- Keep dream evidence, review and undo intact. Account for failed windows and retain unread work. Removing originals requires explicit destructive folding and verification.
- Preserve .NET table and column meanings. Keep SQLite upgrades in `src/stores/sqlite/` and old file fixtures in `test/files/`. Verify read-only opens leave the source unchanged and agree with writable upgrades.

## Verify changes

Use Node.js 24 or later and erasable TypeScript. Run `npm test` for types and tests from source and `npm run build` for `dist/`. Put test scratch files under `.tmp/`. To check the map and run its Node tests, run `node test/check-port.ts` with the reference `tests/Lyntai.Tests` directory as its argument.

Keep the README short with one runnable start and relative links to the guides in `docs/`. Ship both. Use plain English and exact API names. Document defaults, costs, limits and return values. Keep fenced JavaScript examples standalone and run each through `test/readme.test.ts`.

Keep machine paths, private project names and private accounts out of files and commits.
