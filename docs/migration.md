# Migrate an existing memory

## Open a SQLite file from the earlier Node package

Keep a backup before the first writable open. Pass the path to `sqliteStores`. Use the original engine name, task and scope. The earlier default graph used `'memory'`. Inspect the graph through `graphMemory('memory', stores.graph)`. Use `validity: 'history'` to include ended entries. `{ readOnly: true }` lets you check an older file using a copy in memory before upgrading on disk.

The compatibility reader preserves existing IDs, links and historical data. It translates the old entry fields into metadata and recomputes graph identity using content and occurrence. Where older rows would collide, the upgrade assigns a separate occurrence. It keeps the existing metadata if a destination key is already in use. Internal data from earlier versions can remain in the database. New writes use the graph contract.

The compatibility test opens a fixture written by the code at `1ef85b2`, checks its bytes after a read-only open, writes through the new package and opens the file again. It also exercises earlier layouts.

## Move from Lyntai for .NET

Select the same engine, task and scope names as the writer. A bare graph and the graph inside `defaultMemory` have different defaults for salience retention. Use [the engine guide](api.md) and [policy defaults](policies.md) to reproduce the original setup. The folder adapter and SQL stores use the corresponding memory formats. Close any existing folder writer before changing runtimes.

For a populated .NET file, the same version check applies on both runtimes. If a feature already present in the file lacks a migration through `202612250725`, open it read-only or use `importDatabase(from, to)` to extract supported tables into a new SQLite database. Stop the writer first. Inspect `imported`, `left` and `notDeleted` in the result. For individual tasks and scopes use [portable lines](files.md#transfer-entries).

See [test coverage](test-coverage.md) for the counts and .NET-specific exclusions. The [earlier port comparisons](measurements.md#earlier-port-comparisons) cover retrieval, dream prompts, SQLite files and SQL.

## Differences from Lyntai for .NET

- One ES module package exposes functions, string choices, options and plain objects. TypeScript interfaces describe the contracts. Pass stores and functions directly in place of service registration, provider clients and builders. The PostgreSQL adapter has a separate entry point and accepts a driver owned by the application.
- The application owns service lifetimes, policy precedence and provider discovery. Pass one verifier per graph. There is no service collection to check duplicate registrations or validate a future provider before constructing it. Pass an embedder to `semanticStore` before using it to embed text. See [provider selection](policies.md) for named providers and fallback.
- Use promises, async iterables, `{ signal }`, JavaScript `Date` and millisecond durations. Times carried as `Date` have millisecond precision. Numeric IDs use JavaScript safe integers. Policy bits use numbers or bigints through bit 62. Synchronous store operations check cancellation at call boundaries. Public references use string IDs. Vector data uses `Float32Array`.
- Call the [dream journal](dreaming.md) explicitly. It has no scheduler. Choose `v2` or `v7` for the measured settings, or supply each switch and check separately.
- A dream graph's `lookup` returns the available originals behind a matching dream. A dream can stand in when its originals are gone. The raw engine result remains available for inspection.
