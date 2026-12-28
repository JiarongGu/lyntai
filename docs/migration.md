# Open older files and migrate code

[SQLite and backups](files.md) · [0.2 changes](#upgrade-from-02) · [0.1 changes](#upgrade-from-01) · [.NET API differences](#differences-from-lyntai-for-net)

## Open a .NET database read-only

Open a **SQLite graph memory from Lyntai for .NET 3.6 or later** directly with
`mode=ro`. The database file stays unchanged. Any schema upgrade needed for
reading happens in memory. A database from 3.5.3 or earlier needs an upgrade
by a newer .NET library first.

Replace `archive #1.db`, `'memory'` and `'me'` with your file, the .NET engine name
and the original task key. The engine selects a memory inside the file.
[List the engine names and task keys](files.md#find-engine-names-and-task-keys)
if you don't know them or the page is unexpectedly empty.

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

`page` can include [authoritative entries](policies.md#choose-a-ranking) even when
they don't match “Mei”. `all` loads the entire task including history into memory.

`pathToFileURL` escapes a literal `#` in the path. `mode=ro` also disables learning.
An ordinary path allows a **writable** open, which can upgrade the file even if
you only use `lookup`. Back up the file before a writable upgrade if you need the
old format.

- Later reads see writes by other processes. While the on-disk schema is old,
  an external change can trigger another in-memory copy. Copying 36,000 rows took
  about 0.4 seconds.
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

## Upgrade from 0.2

Version 0.3 reads files from 0.2 directly. **Your data needs no conversion.** The first
writable open rewrites two things that version 0.2 stored with entry IDs in plain sight. A
read-only open does the same in memory.

- The reason `entry 12 says otherwise` on a disproved dream becomes `something said later
  speaks against it`. A generated `'disputes'` link names the entry instead.
- The references of a [companion's interpretation](extensions.md#shared-words-and-separate-interpretations)
  move from `metadata.understanding` to `internal`. Version 0.2 can still open the file
  afterwards, but it no longer finds these references. Back up the file if you may go back.

### Check these places in your code

| If you… | In 0.2 | In 0.3, do this |
| --- | --- | --- |
| pass an option or field that doesn't exist, for example a misspelled one or an old name | Ignored without a word. | It throws a `TypeError` that names it. Remove or correct it. If you spread a `MemoryItem` into `remember`, pick the fields you want to write. |
| name a channel in `recall({ channels })` that the memory doesn't have | Skipped. | It throws a `RangeError`. |
| call `due` of a matter book without `quietDays` from JavaScript | Failed once a matter had been raised. | It throws at once. Pass a number of days or a function. |
| read `reach.from` or `reach.origin` | Always a number. | It is `undefined` if `where` hides that entry. Check before you open or print it. TypeScript reports these places. |
| read `from`, `changed`, `validity.supersededBy` or `reach.note` after a call with `where` | Could name a hidden entry. | Hidden IDs and notes are gone. Test `item.changed !== undefined` to learn whether a source changed. An empty array means that only hidden ones did. |
| use `where` only to pick entries, then follow their references | Worked. | Leave `where` out and filter the returned array. |
| let a derived entry replace an original, by `supersedes` or by `end` with `by` | Accepted for an original that wasn't one of its sources. | It throws a `RangeError`. End the original with `end(id, { taskKey, reason })` and keep both entries. |
| show `tellMatters` output to people or compare it | `- Call Mei.` | `- [7] Call Mei.`, so that a model can end it. For the old form pass `matters.map(({ headline, content }) => ({ headline, content }))`. |
| parse the reason of a corrected hunch | `entry 12 says otherwise` | Call `memory.ties([hunchId], ['disputes'])`. The `from` of the tie is the entry. |
| read or show `metadata.understanding` of a companion | JSON with IDs. | Use `trace` or `recall` of the companion. The raw text is in `internal`. |
| rely on how many entries `prune` deletes | Everything `count` calls faded, unless protected. | It deletes fewer. An entry stays while ties or novelty [could have kept one of its age](files.md#delete-data). Raise `below` to delete more. |
| call `end` with `by` for an entry that was already replaced by another | `false` if a reason was stored. | It throws and names the replacement, with or without a reason. |
| call `due` exactly `quietDays` after a mention | Due. | Due from the next millisecond, as in the .NET library. |
| build a `Dream` object yourself in TypeScript | No `dropped`. | Add `dropped: []`. Drafts you got from `dream`, even ones saved by 0.2, work as they are. |
| cache or script replies in `ask` or `checkedBy` | One call per request. | An unreadable reply gets the same request once more, so don't return the bad one from a cache. A batch of checks takes at most four calls. |
| read the reply of `memory_remember` or `note_unsettled` when the tool has `where` | Always an `id`. | There is a `message` and no `id` if `where` hides the entry just written. |
| rely on how the tools read dates | `2026-03-02` meant midnight UTC. | It means local midnight. As `at` of `memory_end`, today means now. An impossible date is an error. |
| count upcoming entries with `sources` | Included. | Only entries that hold now count. List others with `entries({ taskKey, validity: 'history' })`. |
| implement `MemoryStore` | No `internal`, no `texts`. | Store and return `internal` like `note`. Leave entries that start later out of `origins`. Add `texts(ids)`, and let `list` accept `story: true` for entries that name any story. Let `supersede` record the time when `by` is `undefined`: `importTask` calls it so for an entry whose replacement isn't in the export. |

### New, and no change needed

- `dream.dropped` lists the proposals that were set aside before the check, with the reason.
  A new dream can repeat an earlier one in other words. See [Find a missing result](dreaming.md#find-a-missing-result).
- [`book.within(change)`](extensions.md#write-a-batch-as-one) opens, raises and settles matters inside
  `memory.change`. `change` also gained `entries` and `due`.
- `memory.texts(ids)` reads the content and `foundBy` wordings of entries with their vectors.
- `fusion` and `lookup` can [weigh channels separately](policies.md#count-words-more-than-meaning).
- `retrace` no longer reads everything that is connected when no story has a name, and
  `stories` reads only entries that name one.
- `remember` takes `internal` for your own bookkeeping. `where` hides it from every result.
- `matterTool` and `open` of a matter book take `where`. Pass the filter you give to the
  other tools.
- A channel's `find` gets an optional `told`. [Custom channels](policies.md#channels-and-lenses) that ignore it
  work as before.
- A single ended or hidden match used to double the number of candidates, which could push an
  exact match off the page. It no longer affects how the other entries rank, in any lens.
  Order can change where such entries match.
- A single character such as `了` that is too common in your entries to count no longer counts in
  their `foundBy` wordings either. Entries used to rank high for holding just that character in a wording.
- A lookup in Chinese now ranks the visible matches when `where` hides the best one. Dreams use
  this to find earlier messages about the same thing.
- The built-in dream prompt and the tool descriptions say more. A `wording` of your own stays as
  it is. Its records can now carry `known: true`.

## Upgrade from 0.1

You can [read the file directly](#open-a-net-database-read-only) before conversion.
**Back up the file before the first writable open.** It upgrades the file in place
and version 0.1 can't use the upgraded file. Both paths preserve stored text,
attribution, dates, kinds, stories, alternate search terms, open matters,
isolated kinds and dream results.

To back up a file that is in use, [copy it in one step](files.md#back-up-while-others-write). A
copy in several steps may never finish while something writes.

**Old names stop with an error.** `remember` with `followUp` and `openMemory` with `beside`,
`fades`, `weight`, `ask` or `scrubOnClose` throw a `TypeError` that says what to use instead, even where
TypeScript doesn't notice, as in `...(open && { followUp: true })`. Nothing can warn you about
old names that you only **read**: `item.followUp`, `item.dream` and `page.beside` are `undefined` now, so a
filter such as `where: e => !e.dream` lets everything through. TypeScript reports these, plain
JavaScript doesn't. Search your code for them.

The table leads to the names of 0.2, which 0.3 kept. Then read [what 0.3 changed](#upgrade-from-02).

| In 0.1 | Since 0.2 |
| --- | --- |
| `memory.retrace(query)`, `memory.stories(taskKey)` | [`retrace(memory, query)`, `stories(memory, taskKey)`](reading.md#reconstruct-a-story) from `lyntai/retrace`. |
| `memory.dream`, `acceptDream`, `undoDream`, `item.dream` | [`dreaming(memory, { ask })`](dreaming.md) exposes `dream`, `accept`, `undo` and single-entry `judge`. Use `dreamOf(item)`. |
| `remember({ followUp })`, `followUps`, `raised`, `item.followUp` | [`openMatters(memory)`](extensions.md#open-matters) exposes `open(write, { from })`, `due({ taskKey, quietDays: 3 })` and `raised(matter)`. Supply the old 3-day default explicitly. Use `matterOf(item)`. |
| `item.occurrence` of a follow-up was your own ID | It reads back [with the prefix `open-matter/`](extensions.md#find-a-matter-by-your-own-event-id), and `entries({ occurrence })` needs the prefix too. Pass your ID without it to `open`. |
| `wording: 'full'`, `'brief'` for a dream | Leave `wording` out for the usual prompt, or pass your own instructions in full. The old names are an error. |
| `beside: { feeling: 3, log: 0 }` | `apart: { feeling: true, log: true }`. Query a `kind` or call `feelings(memory).beside` separately. |
| `lookup` returned dream text | It now returns originals by default. Request `derived: 'itself'` for dream text. |
| `ask` on `openMemory` | `annotate: subjectsBy(ask)`. |
| `fades`, `weight` | [`forgetting: paced(powerLaw(), pace)` and a ranking function](policies.md). |
| `ranking: 'words'`, `'meaning'`, `'model'`, `wanderFrom` | Use functions for ranking, `channels` for search methods and `verify` for a judge. `wander` starts from its own search again. |
| Dream corrections | Existing corrections remain. New dreams can revise earlier dreams only. |
| `originals: 'replace'` | Removed. See below. [Folding](dreaming.md#fold-only-if-you-can-lose-the-originals) deletes sources irreversibly. |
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
| Ranking everything that a widened search finds | When ended entries fill places, both libraries read further. Here the candidate pool keeps its size, so ended entries don't change how the others rank. |
| Chinese and other scripts without spaces searched by three characters | [Pairs of characters](reading.md#what-a-search-can-show) are indexed instead, so results come in another order. In 80 queries of four characters up to a whole sentence, 78 had the same first result and 271 of 591 results were shared. In 89 queries of two characters with fewer than ten matches, both found the same entries. |
| A sixth similarity tie on a first write | `SimilarityK` is 5 there, but the search asks for one more to leave out the entry itself, and a new entry ties to that one too. Here `bySimilarity` ties the five nearest on every write. |
| Text budgets that count only the current text | `charBudget` also counts earlier versions and reasons, since they are returned as well. An entry with a long history can take the place of a neighbor. |
| The reason `settled` where none is given for settling a matter | Pass `reason` in the outcome of `settle`. Without one, none is stored. |
| Stories led by a conversation (`FeelingWander`) | `retrace` goes by story names and [stated relationships](reading.md#reconstruct-a-story). A conversation is often about many things. Use `entries` with the `metadata` of the conversation to read it whole. |
| Dreams in a view of their own | Dreams are entries here. Ordinary recall and walks follow their ties within the same limit, where the .NET recall skips these ties and its walk adds up to two results beyond the limit. Set `derived: 'nothing'` to leave dreams out. |
| One changed source hides a whole series of dreams until you undo it | Only results made from that source disappear. The next night goes on without an undo. |
| Dream replies that can't be read come back as a status | [`dream` rejects](dreaming.md#find-a-missing-result) after a second try. Neither library loses the entries it was reading. |
| Ranking points per candidate | Rankings return order. `explain` exposes `places` and `measures` without a comparable final score. |
| Defer subject labeling after a failed embedding for a joint retry | Annotation runs independently. `reindex` retries vectors only. |
| Hunch confirmation counts as of a date | `hunches` reports present groups. Inspect `validity` to see when a hunch was rejected. |
| Earlier dream recipes and selectable parallel copies | Only the seventh recipe ships here. Use [`direction` and `where`](dreaming.md#choose-what-to-read) for separate goals. |
| Assistant queue, turns, application tools and agent handover | The host supplies the agent. Store a cited answer with `derived: true` and `from` so it depends on its evidence. |
