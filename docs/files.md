# Manage a SQLite file

[Quick start](../README.md) · [Open an older database read-only](migration.md) · [Maintenance API](api.md#maintenance)

## Share or back up a file

`openMemory(path)` can use your application's own SQLite file. The default engine
is `'memory'`. Separate engines can share the file. Use the same engine name to
read what another process wrote. If a search unexpectedly returns an empty page,
[check both names in the file](#find-engine-names-and-task-keys).

- SQLite runs on the calling thread. A write waits up to 5 seconds for a lock.
  A read can still return results if the attempt to record learning times out
  (100 ms) or the file is read-only.
- Vector search scans the eligible vectors on that thread. One observed search over
  36,000 vectors of 1,024 numbers took about half a second. Measure with your own data.
- To move the whole database, close all connections and copy the file. While it is
  open the adjacent `-wal` file may hold the newest writes, so copying the main file
  alone can lose them. Use a live backup instead.
- `openMemory('file:memory.db?mode=ro')` opens an existing database without recording
  learning. Writes fail. Use [a file URL](migration.md#open-a-net-database-read-only)
  for paths with special characters.

### Back up while others write

**Copy all pages in one step.** Node's `backup` copies 100 pages at a time by default.
SQLite starts over whenever another connection writes between two steps, so with a busy
writer the copy may never finish. In a test with a 34 MB file and a write every few
milliseconds, the default was still running after 5 seconds. One step took 0.14 seconds.

```js
import { backup, DatabaseSync } from 'node:sqlite'
import { openMemory } from 'lyntai'

const memory = openMemory('home.db')
await memory.remember({ taskKey: 'home', scope: 'people', content: 'Mei has the spare key.' })

const db = new DatabaseSync('home.db', { readOnly: true, timeout: 5000 })
await backup(db, 'home-backup.db', { rate: 2 ** 31 - 1 }) // More pages than any file has here.
db.close()
memory.close()

const copy = openMemory('home-backup.db')
const kept = await copy.entries({ taskKey: 'home' })
console.log(kept.map(item => item.content)) // ['Mei has the spare key.']
copy.close()
```

The copy holds what was committed when it began. Others can go on writing meanwhile.
`VACUUM INTO 'home-backup.db'` also makes one consistent copy and compacts it, but it blocks the
calling thread.

## Find engine names and task keys

Run this against an existing SQLite file. It lists each `engine` and `taskKey`
pair with at least one entry, including history and isolated kinds. Copy both
values from the same row. Pass `engine` to `openMemory` and `taskKey` to `recall`
or `entries`. A typo in either can give an empty result.

`lyntai_memory_node` also holds internal rows such as extra search wordings
under an engine ending in `/own`. The filter skips them. Older files without
the `standing` column store only entries in this table.

```js
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('archive #1.db', { readOnly: true })
const columns = db.prepare('PRAGMA table_info(lyntai_memory_node)').all()
const entries = columns.some(c => c.name === 'standing')
  ? "WHERE standing IS NULL OR standing = 'beside'"
  : ''
const names = db.prepare(`
  SELECT engine, task_key AS taskKey, count(*) AS entries
  FROM lyntai_memory_node ${entries}
  GROUP BY engine, task_key ORDER BY engine, task_key
`).all()
db.close()
console.table(names)
```

## Move one task

Use `lyntai/carry` with **stores**. These two functions run synchronously.
Run the example in a fresh directory. It creates two files and imports the
same data twice to show what happens on a retry.

```js
import { openMemory, SqliteStore } from 'lyntai'
import { exportTask, importTask } from 'lyntai/carry'
import { dreamNumbers } from 'lyntai/dreaming'
import { companionNumbers } from 'lyntai/companions'

const from = new SqliteStore('source.db')
const memory = openMemory(from)
const here = { taskKey: 'home', scope: 'people' }
const old = await memory.remember({ ...here, content: 'Mei lives in Paris.' })
await memory.remember({ ...here, content: 'She asked us to water the plants.' })
await memory.remember({
  ...here, content: 'Mei lives in Berlin.',
  supersedes: [old.id], reason: 'She found work there.',
})

const lines = exportTask(from, { taskKey: 'home' })
const to = new SqliteStore('others.db')
const options = { taskKey: 'mei', renumbering: [dreamNumbers, companionNumbers] }
const moved = importTask(to, lines, options)
const repeated = importTask(to, lines, options)
console.log(moved.entries, repeated.there) // 3 3
memory.close()
to.close()
```

`exportTask(store, { taskKey, scope? })` returns an array of JSON lines. It includes
an origin record, entries, outgoing ties and task notes. Exporting one scope omits
task notes. Treat the export like a backup. It can restore data you later forgot.

`importTask(store, lines, options)` takes an iterable of lines. It commits all changes
together. Identical entries with overlapping validity stay as they were. Import preserves
attribution, history, reasons, search wordings, subjects and retention without aging
other entries. Vectors are omitted. Run `memory.reindex()` with an embedder afterward.

| Option | Use |
| --- | --- |
| `taskKey` | Required destination task. |
| `scope` | Force all entries into this scope. Omit it to preserve scopes. |
| `aging` | Pass the same policy as `openMemory` if age also advances while idle, for example `byCalendar()`. |
| `numbers` | Map from an earlier import, for example the shared words a companion refers to. |
| `renumbering` | Array of adapters, default `[]`. Supply `dreamNumbers`, `companionNumbers` or your own `note(name, value, numberOf)` and `entry(entry, numberOf)` functions. `entry` can return new `metadata`, `internal` and `recheck`. |

A new file can preserve the first task's IDs. Later imports can preserve IDs above
the highest previously assigned number. Always check the result's `numbers` map
from old IDs to new ones. The other fields count new `entries`, entries already `there`,
new `ties` and `loose` ties missing an endpoint. `left` lists skipped note names.
A note can conflict with an existing name or lack a renumbering adapter.

## Delete data

Fading alone never deletes content. These operations do.

- `await memory.forget(taskKey, [id])` deletes those entries, their associated
  history records, ties, wordings, vectors and recursively derived content.
  A string selects a scope. **Omit the second argument to erase the entire task,
  including its task notes.** An entry ID is never assigned to another entry.
- Independent entries that referred to a deleted source survive. So can subject
  labels on other entries, previous versions and application notes. A reason supplied
  with a replacement goes away with that replacement. Deleting a derived replacement
  releases its predecessor. [Legacy dream replacements](migration.md#upgrade-from-01)
  have special handling.
- `await memory.prune(taskKey, { below: 0.05, before })` removes eligible entries
  surely below the retention threshold **or** last written before an optional Date.
  An entry stays for as long as ties or novelty could have kept one of its age above the
  threshold. So `prune` deletes fewer entries than `count` reports as `faded`. On a personal
  memory of 4,440 entries, 2,516 had faded and 354 were deleted.
  It protects authoritative, isolated, ended and reviewable entries and sources
  of other entries. Add `scope` to narrow the operation.
- SQLite overwrites deleted rows and the library cleans the search indexes.
  Fragments of moved rows may remain. `await memory.scrub()` rebuilds the file
  and attempts to truncate the write-ahead log. Check the boolean result and retry
  later on `false`. It can block other writers and takes roughly a second per 100 MB
  on the caller's thread. For files over 100 MiB SQLite can use temporary disk space.
  The store refuses to rebuild if an application's rowid table lacks an
  `INTEGER PRIMARY KEY`, since row numbers could change.

Backups and exported text remain unchanged.
