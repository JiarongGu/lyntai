# API reference

[Start here](../README.md) · [Write](#remember) · [Correct](#amend-and-end) · [Search](#recall) ·
[Results](#memoryitem) · [Navigate](#expand-and-walk) · [List](#entries-and-around) ·
[Ties](#link-and-ties) · [Review](#due-and-confirm) · [Transactions](#change) · [Maintenance](#maintenance)

Import the core from `lyntai`. The tables give **resolved** values. Use `await` for
`Memory` methods except `walk` (async generator) and `close` (synchronous).
`?` marks an optional parameter or field. Dates in the JavaScript API are `Date` objects.
Character budgets use JavaScript string lengths.

**An unknown option or field is an error.** The calls on this page, `retrace`, dreams and open
matters throw a `TypeError` that names it, for example `remember: unknown name 'followUp'`.
TypeScript misses such names inside a spread like `...(open && { followUp: true })`. A name
whose value is `undefined` is fine.

| Other entry point | Functions and options |
| --- | --- |
| `lyntai` | [Policies, callbacks, sizes and models](policies.md) |
| `lyntai/retrace` | [retrace, stories, tellStories](reading.md#reconstruct-a-story), [retraceTool](tools.md) |
| `lyntai/dreaming` | [dreaming, dreamOf, dreamNumbers](dreaming.md), [model reply formats](dreaming.md#match-the-reply-to-the-prompt) |
| `lyntai/tools`, `lyntai/telling` | [readingTools, writingTools, tellItems](tools.md) |
| `lyntai/matters`, `lyntai/feelings`, `lyntai/companions` | [openMatters, tellMatters, matterOf, matterTool, feelings, sharedWords, companionNumbers](extensions.md) |
| `lyntai/carry` | [exportTask, importTask](files.md#move-one-task) |

## openMemory

`openMemory(kept, options = {}) → Memory` opens or creates a SQLite file synchronously.
Pass a path, `':memory:'` for a temporary database, a [read-only URI](migration.md)
or a `MemoryStore`. `new SqliteStore(path, engine = 'memory')` is the built-in store.
`memory.close() → void` closes the store. Finish pending work first.

`MemoryOptions` includes `engine` (default `'memory'` for a path), `threadKey` (no
conversation key), `apart` (keep stored settings) and `now` (defaults to the system clock).
See [all policy defaults](policies.md#memoryoptions) for the rest.
[List the engine names and task keys](files.md#find-engine-names-and-task-keys) in an existing file.

## remember

`remember(write: MemoryWrite) → WriteResult` inserts or refreshes an entry.
[How repeat writes work](writing.md#decide-what-counts-as-a-repeat).

| Field | Type or default | Meaning |
| --- | --- | --- |
| `taskKey` | required string | Task that owns the entry. Use a distinct task per independent memory. |
| `scope` | required string | Group within the task, for example a conversation. |
| `content` | required nonblank string | Original text. Limit with `sizes.longest`. |
| `kind` | optional string | Application category such as `'promise'`. |
| `occurrence` | optional string | Event ID that distinguishes identical text. |
| `by`, `at` | string, Date | Speaker and event time. |
| `source`, `story` | strings | Origin reference and story name. |
| `note` | string | Unindexed comment shown with the entry. |
| `metadata` | string-to-string object | Application data. Replaced as a unit. `{}` clears it. |
| `internal` | string | Bookkeeping for the code that writes the entry, for example JSON with IDs. Search ignores it, and reads with `where` leave it out. |
| `headline` | first 120 characters, approximately | Display text. Defaults to full content for an authoritative insert. |
| `foundBy` | string array | Extra searchable wordings. Replaces the list. `[]` clears it. |
| `grade` | `'associative'` | `'authoritative'` entries never fade and appear in full when selected. An optional annotator can grade a new ungraded entry. |
| `ifNew` | object | Insertion defaults for `grade`, `metadata`, `headline`, `note`, `recheck`. Top-level values win. |
| `recheck` | string | Your review instruction. The library doesn't interpret it. |
| `validFrom`, `validTo` | Dates | First valid and first invalid instant. Normally unbounded. |
| `supersedes` | number array | IDs that end when this version begins. A derived entry can only replace derived ones. Set `validFrom` for an exact boundary. [When omitted](writing.md#show-why-the-answer-changed), a new replacement uses an eligible `at` or now. |
| `reason` | string | Why this version replaces those IDs. Requires nonempty `supersedes`. |
| `from` | number array | Source entry IDs in the same task. |
| `derived` | omitted or `true` | Generated content that depends on `from`. Requires at least one source. |
| `links` | `MemoryLink[]` | [Explicit ties](#link-and-ties) to other entries. |

The result has `id: number`, `embedded: boolean` and `annotated: boolean`.
The flags report successful work on **this write**. A successful annotation may name
zero subjects. The entry commits before either model runs. The promise waits for both.

## amend and end

| Call | Result | Effect |
| --- | --- | --- |
| `amend(id, stated)` | `void` | Requires `taskKey`. Changes only supplied `by`, `at`, `source`, `story`, `note`, `foundBy`, `headline`, `grade` or `metadata`. Rejects an event identity collision. |
| `findUpdates(write, limit = 10)` | `UpdateCandidate[]` | Suggests current originals in the same task and scope. Each has a full `item`, `byWords` and `byMeaning`. Uses `sizes.page` and `sizes.alike`. No write. |
| `end(id, { taskKey, reason, at?, by? })` | boolean | Requires a nonblank reason. Defaults to now or the existing successor's start if `by` names its ID. Returns `false` if a reason already exists. |
| `reopen(id, { taskKey })` | `void` | Clears an explicit end or replacement. A separate validity bound can still apply. |

## recall

`recall(query: MemoryQuery) → MemoryRecall` returns a page. All fields except `taskKey` are optional.

| Field | Default | Meaning |
| --- | --- | --- |
| `taskKey` | required | Task to search. |
| `scope` | all | Restricts initial matches. Ties can cross scopes. |
| `query` | recent entries | Words to search for. Blank text also selects recent writes or uses. |
| `kind` | all except kinds kept apart | Select this kind only, including an isolated kind. |
| `where` | allow all | Synchronous `(entry: MemoryEntry) => boolean`. [Visibility limits](reading.md#what-a-search-can-show). |
| `validity` | `'current'` | A Date selects that instant. `'history'` includes ended and future entries. |
| `limit` | 10 (`sizes.page`) | Maximum items. `Infinity` removes the page limit. Channel limits can still apply. |
| `detail` | `'headline'` | `'matching'` adds a matching passage when available. `'full'` includes content. |
| `passageLength` | 400 (`sizes.passage`) | Maximum passage length. |
| `charBudget` | unlimited | Counts returned text including earlier versions and reasons. Keeps the first and authoritative items even over budget. A later short item may fit. |
| `lens` | none, or `'lookup'` with `kind` | `'lookup'`, `'wander'` or a configured lens name. With `'wander'`, `recall` returns only the starting matches. Use [`walk`](#expand-and-walk) to follow their ties. |
| `channels` | lens selection | Array of configured channel names. Overrides the lens filter. |
| `ranking` | lens ranking, then memory ranking | Name from `options.rankings`. Overrides both. |
| `derived` | `'sources'` in `lookup`, otherwise `'itself'` unless configured | [Choose originals, derived entries or neither derived entries nor derived paths](dreaming.md#read-the-results). |
| `explain` | `false` | Include candidate diagnostics. |

### MemoryRecall

- `items: MemoryItem[]` contains results in display order. No hits gives `[]`.
- `channels?: string[]` lists active search channels. Missing `meaning` means there
  was no usable semantic search. A listed channel may have found nothing.
- `answered?: boolean` records whether the optional judge selected any candidates.
- `candidates?: RecallCandidate[]` appears with `explain: true` on a positive limit.
  Each has `id`, `headline`, `hop`, `places` (channel ranks starting at 1),
  `measures` (channel-specific values), optional `verified` and `outcome`.
  [Diagnose missing results](policies.md#explain-a-result).

### MemoryItem

Each result includes the following fields from `MemoryEntry`.

| Fields | Meaning |
| --- | --- |
| `id`, `revision` | Stable numeric ID and version for a [conditional write](#change). Deleted IDs stay retired. |
| `taskKey`, `scope`, `headline`, `grade` | Owner, group, display text and retention grade. |
| `written`, `days` | Initial write time and sorted local `YYYY-MM-DD` dates from events and sources. |
| `by?`, `at?`, `source?`, `story?`, `kind?`, `occurrence?`, `metadata?`, `note?` | Details supplied on the entry. |
| `internal?` | Bookkeeping supplied on the entry. Absent on every result of a read with `where`. |
| `apart?`, `derived?` | Present as `true` when applicable. |
| `recheck?`, `confirmed?` | Review instruction and last confirmation date. |
| `validity?` | `{ from?, end?, supersededBy?, endedReason? }`. The successor is an ID, absent if `where` hides it. |

`MemoryEntry.content` is always available to `where`. On a `MemoryItem` the following
fields depend on how you read it.

| Fields | Meaning |
| --- | --- |
| `content?`, `foundBy?` | Full text and any extra wordings on full items. Authoritative items and an opened entry always have content. |
| `passage?` | `{ text, start, contentLength }` with a zero-based offset. A match outside the content may have no passage. |
| `score?` | Weighted word coverage from 0 to 1. Rare words count more. |
| `relevance`, `retrievability`, `degree` | Match signal, retention from 0 to 1, and tie count. A tie or subject alone gives zero relevance. A substituted original can inherit the match signal. |
| `from?`, `changed?` | Source IDs and the subset that ended or changed attribution, day, story or note. Neither lists a source that `where` hides. An empty `changed` means that only hidden ones changed. |
| `earlier?` | Replaced entries, direct predecessors first, up to 100 levels in SQLite. Each has `id`, `headline`, `at`, `end`, optional `reason` and, for full results, `content`. |
| `reach?` | `{ steps, origin?, from?, kind, weight, note? }` describes the distance, starting ID and last tie. An ID that `where` hides is absent, and so is the note of a tie to it. |
| `links?`, `linkedBy?` | Outgoing and incoming links within the result. Incoming links name `from`. A reciprocal link appears in `links`. |

## expand and walk

`expand(id, options = {}) → MemoryRecall` opens the entry in full, even if it ended.
An unknown ID or mismatched `taskKey` returns `{ items: [] }`.

| Option | Default | Meaning |
| --- | --- | --- |
| `taskKey`, `where` | unrestricted | Check the task when opening an external ID. Filter displayed entries. |
| `lens`, `kinds` | default traversal | Select a lens or specify an array of tie kinds. |
| `hops` | 1 | Distance for normal traversal, capped by the lens or `sizes.hops` (2). `0` opens just the entry. |
| `detail`, `validity` | `'headline'`, `'current'` | Use `'full'` for neighbors. With positive `hops` and no `kinds`, a derived entry also opens its direct sources, even under `lookup`. These can include history and isolated kinds. `where` still applies. |
| `charBudget` | `sizes.expand` (`Infinity`) | Same text rules as `recall`. |
| `chosen`, `via` | `true`, absent | Use `false` for an automatic open. Pass the item's `reach` as `via` for `learning.walked`. |

`walk(query, options = {})` yields `WalkStep` objects. Step `number` starts at 1 with
the recall. `items` holds the running collection, `newItems` the additions and `opened`
the count upgraded from headlines to full text. Stop iterating to stop work.

- `seedsPerStep = 3` opens the first three new items. `hops = 1` applies per opening.
- `maxItems` defaults to twice the initial result count.
- `choose(step)` can return an iterable of items to open instead. Explicit choices
  can teach the memory. Automatic expansions don't.

## entries and around

| Call | Result |
| --- | --- |
| `entries({ taskKey, ...filters })` | Full `MemoryItem[]` in event order. All supplied filters must match. Use `ids`, `scope`, exact `content`, `kind`, `occurrence`, `story` (a name, or `true` for any), `source`, `metadata` (all supplied pairs), `where` or `validity` (default `'history'`). Includes isolated kinds. |
| `around(id, { taskKey?, before?, after?, where? } = {})` | Full `MemoryItem[]` including the entry and up to 3 visible neighbors each side by default. Uses a shared `threadKey` value, then a shared source, then scope. Skips derived and isolated neighbors. |
| `texts(ids)` | `{ id, text, vector?, model? }[]`, every text that finds these entries: the content of each, then its `foundBy` wordings in order. `vector` is a `Float32Array` as stored, made by `model`. Absent if the text wasn't embedded. No model call. |
| `sources(taskKey, scope?)` | `{ scope, source?, entries, latest }[]` by recency. Counts current originals. Isolated, derived, ended and future entries don't count. |

`whenOf(entry)` returns `at ?? written`. `dayOf(date)` returns a local date string.
`inTime(entries)` sorts a copy by event time then ID. [`inPieces(text, most)`](writing.md#keep-long-text-searchable)
splits long text. All four helpers are synchronous.

## link and ties

`link(from, to, { kind, symmetric?, derived?, note?, weight? }) → void` connects
two distinct entries in one task. Use your own kind. A link is one-way by default.
`symmetric: true` adds the reverse. Weight defaults to 1 and repeated calls add weight.
An explicit link takes precedence over a generated link of the same kind.

`MemoryWrite.links` accepts the same fields with `to` and without `weight`.
`ties(ids, kinds?) → MemoryTie[]` lists both directions, including automatic ties.
Each has `from`, `to`, `kind`, `weight`, optional `note` and optional `derived`.

## due and confirm

`due({ taskKey, scope?, since?, where?, limit? }) → MemoryItem[]` lists current
entries with `recheck`, unconfirmed first, then oldest confirmation first. The default
includes all. `since` excludes confirmations at or after that date.
`confirm(id, { taskKey, at? }) → void` records a review (default now) without refreshing
the entry. [Open matters](extensions.md#open-matters) have a separate `due` method.

## change

`change(work) → T` commits the synchronous callback's changes together and returns
its result after model work finishes. A throw or a returned promise rolls back the
transaction. The `Changes` object expires when the callback exits.

Inside the callback use synchronous `remember` (returns an ID), `amend`, `link`,
`end`, `reopen`, `confirm`, `forget`, `note`, `notes` and `ties`.
`unlink(from, to, { kind, symmetric? })` removes a link. `entry(id)` returns the
latest `MemoryEntry` or `undefined`. `entries(query)` and `due(query)` list full items like the
methods above, including what this change has written. `derivedFrom(ids)` returns dependent IDs.
[Open matters](extensions.md#write-a-batch-as-one) can take part too.
Compare `revision` here after any wait. [Worked example](extensions.md#build-an-extension).

`note(taskKey, name, value?) → void` stores a JSON value or deletes the named note
when omitted. `notes(taskKey, prefix = '')` returns `{ name, value }[]`.
These task notes are separate from an entry's `note` and never appear in search.

## Maintenance

| Call | Result and defaults |
| --- | --- |
| `count(taskKey, scope?, below = 0.05)` | `{ entries, authoritative, faded, links, subjects }`. [Pruning deletes fewer](files.md#delete-data) than `faded` counts. |
| `reindex(taskKey?, scope?)` | `{ embedded, failed }` counts. Requires an embedder. Rebuilds missing vectors for the current model. Defaults to all tasks. |
| `relink(taskKey, { scope?, kinds? } = {})` | `void`. Rebuilds automatic ties for selected policies. Defaults to all configured linking policies. |
| `prune(taskKey, { scope?, below?, before? } = {})` | Number deleted. `below` defaults to `sizes.faded` (0.05). An entry goes only once it would be below that even with the largest boost from ties and novelty. `before` adds a separate age criterion. |
| `forget(taskKey, what?)` | Number deleted. Pass an ID array or scope string. **Omitting `what` deletes the entire task.** |
| `scrub()` | Boolean. [Rewrites the database](files.md#delete-data) and attempts to truncate the write-ahead log. |
