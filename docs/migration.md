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
- A dream graph's `lookup` returns the available originals behind a matching dream. A dream can stand in when its originals are gone. One original takes the dream’s place. The rest share the separate allowance for additions. Open a reference with `expand` to see the dream first. Inspect the raw ranking through `graph.index.recall`.
- The host schedules cleanup. Call `prune` periodically from the application in place of `AddMemoryPruneJob`.
- `importDatabase` copies memory only. Conversations, jobs, key-value data and other unrelated tables stay in the source and appear in `left`.
- Select SQLite tables with `features` or set `migrate: false` to manage the schema yourself. The PostgreSQL adapter installs its memory tables together and creates the vector table on demand. The SQLite busy timeout can block the thread for 30 seconds. Use a worker if the application must remain responsive during contention.
- Use `evictionFromEnv()` for the four memory environment variables and `composeCurated` for catalog sections. See [stores](files.md) and [reading](reading.md).

## Limits of the comparison

- Prefer ISO timestamps with explicit offsets. The invariant parser handles the documented forms and the tested English and Chinese dates. It does not implement every regional or ambiguous spelling accepted by .NET. Only JSON text distinguishes `1.0` or `1E0` from `1` once it reaches a tool.
- Numeric IDs beyond `Number.MAX_SAFE_INTEGER` cannot be represented exactly. A folder counter above the signed 64-bit range is ignored. An unsafe counter inside that range causes an error to prevent ID reuse.
- Imported ages above roughly 2.25 × 10¹⁵ units may saturate. Floating-point scores can differ in the last bit. In a Windows comparison the logarithms differed on 45 of 20,100 inputs. The matching passages agreed in 3,000 English and Chinese queries. Unicode version differences can still change case matching for uncommon letters.
- Error classes, some wording, timestamp formatting and capitalization differ between runtimes. Tool JSON keeps Chinese characters readable. Inspect structured statuses and error fields before displaying a message.
