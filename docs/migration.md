# Migrate an existing memory

## SQLite files from earlier Node revisions

Commit `1ef85b2` can open the earlier Node layouts. The current reader refuses those files on writable opens, read-only opens and imports. The error identifies the layout family and the compatible commit. The source stays unchanged. Work from a backup using that checkout and a separate conversion for the data you need. Rebuild vector indexes with the model you intend to query.

## Move from Lyntai for .NET

Select the same engine, task and scope names as the writer. A bare graph and the graph inside `defaultMemory` have different defaults for salience retention. Use [the engine guide](api.md) and [policy defaults](policies.md) to reproduce the original setup. The folder adapter and SQL stores use the corresponding memory formats. Close any existing folder writer before changing runtimes.

For a populated .NET file, the same version check applies on both runtimes. If a feature already present in the file lacks a migration through `202612250725`, open it read-only or use `importDatabase(from, to)` to extract supported tables into a new SQLite database. Stop the writer first. Inspect `imported`, `left` and `notDeleted` in the result. For individual tasks and scopes use [portable lines](files.md#transfer-entries).

See [test coverage](test-coverage.md) for the counts and .NET-specific exclusions. The [earlier port comparisons](measurements.md#earlier-port-comparisons) cover retrieval, dream prompts, SQLite files and SQL.

## Differences from Lyntai for .NET

- One ES module package exposes functions, string choices, options and plain objects. TypeScript interfaces describe the contracts. Pass stores and functions directly in place of service registration, provider clients and builders. The PostgreSQL adapter has a separate entry point and accepts a driver owned by the application.
- The application owns service lifetimes, policy precedence and provider discovery. Pass one verifier per graph. There is no service collection to check duplicate registrations or validate a future provider before constructing it. As in the .NET `SemanticMemory` constructor, `semanticStore` can be created without an embedder. A nonblank write then fails and recall warns and returns an empty list. See [provider selection](policies.md) for named providers and fallback.
- Use promises, async iterables, `{ signal }`, JavaScript `Date` and millisecond durations. Times carried as `Date` have millisecond precision. Numeric IDs use JavaScript safe integers. Policy bits use numbers or bigints through bit 62. Graph calls check cancellation between storage operations and while waiting for the write lock. Direct calls to the in-memory word, catalog and vector stores run synchronously even with an aborted signal. Public references use string IDs. Vector data uses `Float32Array`.
- Call the [dream journal](dreaming.md) explicitly. It has no scheduler. Choose `v2` or `v7` for the measured settings, or supply each switch and check separately.
- In .NET a dream graph's `lookup` keeps the matching dream. In Node one original takes its place if it fits at the requested `detail`. When the originals are gone or none fits, the dream stays. Extra originals share the separate allowance for `additions`. Use `expand` to open the dream first or `graph.index.recall` to inspect the raw ranking.
- Dream failures record JavaScript error names in `DreamCall.issue`, including `SyntaxError` for unreadable JSON. Use `status` to distinguish a failed call from an invalid response.
- The host schedules cleanup. Call `prune` periodically from the application in place of `AddMemoryPruneJob`.
- `importDatabase` copies memory only. Conversations, jobs, key-value data and other unrelated tables stay in the source and appear in `left`.
- Select SQLite tables with `features` or set `migrate: false` to manage the schema yourself. The PostgreSQL adapter installs its memory tables together and creates the vector table on demand. The SQLite busy timeout can block the thread for 30 seconds. Use a worker if the application must remain responsive during contention.
- Use `evictionFromEnv()` for the four memory environment variables and `composeCurated` for catalog sections. See [stores](files.md) and [reading](reading.md).

## Optional additions in Node

These additions require no table or column changes. The existing calls retain their defaults. The .NET samples have no equivalent switches for the [extra wording, correction attempt, rejection list or selective handling of evidence](dreaming.md#try-one-change-at-a-time). They can produce different prompts, call counts and visible generations. The same holds for [`jobs`](dreaming.md#divide-the-work), the policy functions `headline` and `keepHeadline`, and the recipe switches `throughDreams` and `characterRuns`. In .NET one client does all the work of a dream, the one that proposes reads every original whole, and an earlier dream comes back with all its originals or not at all. After an edit .NET hides the whole generation, while [`selectiveInvalidation`](dreaming.md#put-away-only-the-dreams-over-an-edit) puts away only the dreams that cite the edited source. Other readers still apply their own rules to the stored journal.

Graph readers can [include immediate predecessors](writing.md#read-predecessors) and [show matter references](extensions.md#return-to-open-matters). Both expose more information to the recipient. A [graph batch](writing.md#commit-a-batch) extends atomic replacement to a list of approved edits within one graph and task. Other engines and external indexes are outside that transaction. The method map covers the reference methods. These opt-in paths have separate Node tests.

## Limits of the comparison

- Prefer complete ISO timestamps with explicit offsets. The tools can disagree on accepting short dates such as `1/2/26` or times such as `T09:30`. Local file dates can differ for very early years or times without a date. Only JSON text distinguishes `1.0` or `1E0` from `1` once it reaches a tool.
- Cancellation at the last step of `forget`, `prune`, `reindex` or `import` can change the reported outcome after the same writes. Node also cleans up vectors for entries already pruned and stops pre-cancelled catalog and lexical writes.
- Use plain decimal settings and a single eviction mode. Combined modes, leading zeros and unusual spaces in environment values can parse differently. Hand-edited files with null metadata or fractional integer spellings can also be accepted by only one reader.
- Numeric IDs beyond `Number.MAX_SAFE_INTEGER` cannot be represented exactly. A folder counter above the signed 64-bit range is ignored. An unsafe counter inside that range causes an error to prevent ID reuse.
- Imported ages above roughly 2.25 × 10¹⁵ units may saturate. At the largest .NET duration, `prune` with `olderThan` can return zero in memory, folders and SQLite where .NET and PostgreSQL throw. Unicode versions and unpaired surrogates can affect text comparisons. Node searches SQLite for a single word of any length. The .NET store uses SQLite's `LIKE`, which refuses a pattern above 50,000 bytes.
- The matcher uses `Math.log`. Last-bit rounding can select another equally good passage. In a Windows comparison this changed the passage in 8 of 3,000 English and Chinese queries.
- Error classes, some wording, timestamp formatting and capitalization differ between runtimes. Tool JSON keeps Chinese characters readable. Inspect structured statuses and error fields before displaying a message.
