# Open older files and migrate code

[SQLite and backups](files.md) · [0.1 changes](#upgrade-from-01) · [.NET API differences](#differences-from-lyntai-for-net)

## Open a .NET database read-only

Use a **SQLite graph memory from Lyntai for .NET 3.6 or later**. A database from
3.5.3 or earlier needs an upgrade by a newer .NET library first. Work on a copy
if you need to preserve the original format.

Replace `archive #1.db`, `'memory'` and `'me'` with your file, the .NET engine name
and the original task key. The engine selects a memory inside the file.
A wrong engine or task can produce an empty page.

```js
import { pathToFileURL } from 'node:url'
import { openMemory } from 'lyntai'

const url = pathToFileURL('archive #1.db')
url.searchParams.set('mode', 'ro')
const memory = openMemory(url.href, { engine: 'memory' })
const taskKey = 'me'
const page = await memory.recall({
  taskKey, query: 'Mei', lens: 'lookup', detail: 'full',
})
const all = await memory.entries({ taskKey, validity: 'history' })
console.log(page.items.map(item => item.content))
memory.close()
```

Use `pathToFileURL` so a literal `#` in the path is escaped. `mode=ro` prevents
writes to the database, including learning. A `lookup` on an ordinary path alone
doesn't prevent an upgrade during open.

- The first read-only open can upgrade an old schema in memory. Later reads see
  writes by other processes. While the on-disk schema is old, an external change can
  trigger another copy. A copy of 36,000 rows took about 0.4 seconds. A writable
  open upgrades the file once and avoids future copies.
- If a different program adds entries after the file was upgraded, the next read-only
  open can report missing index entries. Open a **copy** for writing with this package
  to build the indexes, then reopen that copy read-only.
- SQLite may need permission to create adjacent files. Move a complete snapshot
  to a writable directory if necessary. Use `immutable=1` only on a static snapshot
  that no process can change.
- [Retrace](reading.md#reconstruct-a-story) recognizes .NET experiences.
  [Open matters](extensions.md#open-matters) recognizes its pending matters.
  The .NET samples kept dreams elsewhere. This package doesn't import those dreams.
  A database created here isn't a supported input to the .NET library.

## Upgrade from 0.1

**Back up the file first.** The first writable open upgrades it in place.
Version 0.1 can't use the upgraded file. Read-only opening also works before
conversion. Both paths preserve stored text, attribution, dates, kinds, stories,
alternate search terms, open matters, isolated kinds and dream results.

| In 0.1 | In 0.2 |
| --- | --- |
| `memory.retrace(query)`, `memory.stories(taskKey)` | [`retrace(memory, query)`, `stories(memory, taskKey)`](reading.md#reconstruct-a-story) from `lyntai/retrace`. |
| `memory.dream`, `acceptDream`, `undoDream`, `item.dream` | [`dreaming(memory, { ask })`](dreaming.md) exposes `dream`, `accept`, `undo` and single-entry `judge`. Use `dreamOf(item)`. |
| `remember({ followUp })`, `followUps`, `raised`, `item.followUp` | [`openMatters(memory)`](extensions.md#open-matters) exposes `open(write, { from })`, `due({ taskKey, quietDays: 3 })` and `raised(matter)`. Supply the old 3-day default explicitly. Use `matterOf(item)`. |
| `beside: { feeling: 3, log: 0 }` | `apart: { feeling: true, log: true }`. Query a `kind` or call `feelings(memory).beside` separately. |
| `lookup` returned dream text | It now returns originals by default. Request `derived: 'itself'` for dream text. |
| `ask` on `openMemory` | `annotate: subjectsBy(ask)`. |
| `fades`, `weight` | [`forgetting: paced(powerLaw(), pace)` and a ranking function](policies.md). |
| `ranking: 'words'`, `'meaning'`, `'model'`, `wanderFrom` | Use functions for ranking, `channels` for search methods and `verify` for a judge. `wander` starts from its own search again. |
| Dream corrections | Existing corrections remain. New dreams can revise earlier dreams only. |
| `originals: 'replace'` | Removed. See below. [Folding](dreaming.md#read-the-results) deletes sources irreversibly. |
| `scrubOnClose` | Call `await memory.scrub()` explicitly before `close()`. |

When a 0.1 dream replaced entries, surviving originals become current again and the
dream becomes derived. If the old version deleted the original text, its replacement
can be the only surviving record. It then acts like an ordinary entry but is removed
when you forget any of those originals. A later human replacement or end still applies
to the old dream and the entries it covered.

## Differences from Lyntai for .NET

This port follows [Lyntai for .NET](https://github.com/JiarongGu/Lyntai.Net) memory
and its samples. The comparison covered public API parameters as well as names.
The Node API uses functions, options and plain data. These are the remaining differences.

| .NET feature | Consequence and Node alternative |
| --- | --- |
| PostgreSQL, file and in-process stores | Only SQLite ships here. Use `':memory:'` for temporary SQLite or implement `MemoryStore` for other backends. |
| Multiple engines behind one interface with write routing | Open memories separately. Your application routes writes and combines pages. |
| Write receipts for lost responses | Calls run in process. Use stable `occurrence` values for retries and `change` for atomic groups. There is no receipt lookup. |
| View of a task owned by another program | Use read-only mode and specify `taskKey`. Use `lookup` and `where` to shape results. |
| Separate word, vector and switchable rule stores with age or count caps | Use channels, `grade: 'authoritative'`, `entries`, `end`, `reopen` and `prune`. Enforce count caps yourself. |
| Ended entries stay ended on repetition without an occurrence | Repeating the words for a new period creates a new entry. The old one remains in history. |
| Engine text export and import | Formats differ because Node carries kinds, derivation and notes. Open the SQLite file and [export a task](files.md#move-one-task) here. |
| Built-in language model or scoring judges | Supply `verify.judge`. It adds latency. A small judge hurt performance in .NET at the usual depth. Try a smaller `depth`. |
| Correction for vectors close to everything | Supply a channel if needed. The measured gain was small and more unrelated entries appeared. |
| Three age measures, use counts, per-policy numbers and their provenance | The port tracks one age position. Changing `aging` doesn't recompute earlier history. Use entry dates, `metadata`, custom `forgetting` and `onUsed`. |
| Ranking points per candidate | Rankings return order. `explain` exposes `places` and `measures` without a comparable final score. |
| Defer subject labeling after a failed embedding for a joint retry | Annotation runs independently. `reindex` retries vectors only. |
| Hunch confirmation counts as of a date | `hunches` reports present groups. Inspect `validity` to see when a hunch was rejected. |
| Assistant queue, turns, application tools and agent handover | The host supplies the agent. Store a cited answer with `derived: true` and `from` so it depends on its evidence. |

The port uses the seventh dream recipe and its checks. The .NET sample reads 12 records
within 32,768 **bytes** including instructions and limits a run to 8 calls. Here the
default is 40 entries, an estimated 32,000 **characters**, and 8 **parts** per night.
The sample rejects a whole dream after a concurrent change. Here acceptance skips
affected findings. A link can simply say what the entries share.

Earlier recipes and selectable parallel copies of a dream aren't included.
Use `direction` and `where` for separate goals. For a walk that starts with lookup's
top matches, supply a custom ranking on the wander lens.
