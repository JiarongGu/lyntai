# Find an entry or follow a lead

[Quick start](../README.md) · [Query fields and results](api.md#recall) · [Ranking](policies.md)

All these calls read the same entries. Pick the next call based on what you learn.

| You have | Use | You get |
| --- | --- | --- |
| Search terms | `memory.recall({ taskKey, query, lens: 'lookup' })` | Matches in rank order, with headlines by default. Ask for `detail: 'full'` to read them. |
| A conversation topic | `memory.walk({ taskKey, query, lens: 'wander' })` | A few leads, then entries connected to them. |
| One interesting ID | `memory.expand(id, { taskKey, lens: 'wander' })` | The full entry followed by related headlines. |
| A story name, topic or original entry ID | `retrace(memory, { taskKey, id })` or `retrace(memory, { taskKey, query })` | The story in chronological order, including past versions. |
| An exact filter | `memory.entries({ taskKey, source })` | Full entries in chronological order, including history. No search. |

With neither `lens` nor `kind`, `recall` also follows associations up to two steps.
It refreshes eligible results and links the first five. Supplying `kind` alone selects
`lookup`. Both `lookup` and the initial `wander` search skip learning. Opening a lead
you chose with `wander` can refresh it.

**To wander, call `walk`, not `recall`.** `recall` with `lens: 'wander'` runs only the
initial search and follows no ties, so its results look much like those of `lookup`.

## From a missed ferry to a bank loan

A search for ferries won't find a bakery. A walk can reach it through the next entry
and a link someone added. Try short words from the conversation. Skip unrelated leads,
look up promising words and use an ID to read the whole story.

```js
import { openMemory } from 'lyntai'
import { retrace } from 'lyntai/retrace'

const memory = openMemory(':memory:')
const diary = { taskKey: 'home', scope: 'diary' }
const plan = { ...diary, story: 'the bakery' }
await memory.remember({ ...diary, content: 'We missed the last ferry and slept at the harbour.' })
const cafe = await memory.remember({ ...diary, content: 'The harbour cafe opens at five.' })
await memory.remember({ ...diary, content: 'It rained all week.' })
const bakery = await memory.remember({ ...plan, content: 'Lin dreams of a bakery.' })
await memory.link(cafe.id, bakery.id, {
  kind: 'reminds-of', symmetric: true, note: 'Both open before sunrise.',
})
await memory.remember({ ...plan, content: 'The bank said yes to the loan.' })
await memory.remember({ ...diary, content: 'A good oven costs as much as a car.' })
await memory.remember({ ...plan, content: 'Lin ordered the oven.' })

const start = { taskKey: 'home', query: 'ferry times', lens: 'wander', limit: 3 }
const leads = []
for await (const { newItems } of memory.walk(start, { maxItems: 4 })) {
  for (const item of newItems) {
    leads.push(item)
    console.log(item.headline, item.reach?.note ?? item.reach?.kind ?? '')
  }
}
// The walk reaches the cafe, the bakery and the rain.
const lead = leads.find(item => item.headline.includes('bakery'))
const opened = await memory.expand(lead.id, { taskKey: 'home', lens: 'wander' })

const found = []
for (const query of ['Lin', 'oven']) {
  const { items } = await memory.recall({ taskKey: 'home', query, lens: 'lookup' })
  found.push(items.map(item => item.headline))
}
const [story] = await retrace(memory, { taskKey: 'home', id: lead.id })
console.log(story.items.map(item => item.content))
// Lin dreams of a bakery. / The bank said yes to the loan. / Lin ordered the oven.
memory.close()
```

Searching for Lin turns up the oven. Searching for the oven finds the price.
Only the story includes the loan among those three reads. The application or agent
chooses each step. A walk is useful if it suggests a new lead, even when it misses the answer.

- Keep walks small. `limit` defaults to 10 initial results. `maxItems` defaults to twice
  the number actually returned by the initial search, which leaves as many places for
  connected entries as for matches. If you set both, keep `limit` well below `maxItems`.
- A **tie** connects two entries. `reach` explains which tie led to a result.
  For multiple ties between the same entries, the display prefers one with a `note`,
  otherwise the strongest. This choice doesn't reorder the results. `memory.ties([id])` lists them all.
- `wander` follows writing order, explicit links and dream links, among others.
  It skips `resembles` ties. Similarity often leads back to the same matches.

## What a search can show

`taskKey` isolates tasks. If nothing matches, [check the engine and task names](files.md#find-engine-names-and-task-keys).
`scope` narrows the starting search. Following ties can cross
scopes within that task. Built-in `lookup` stays in scope. SQLite counts word rarity
across the file, so another task can affect close rankings.

Use a synchronous `where(entry)` predicate to filter results. Search can continue through
a hidden entry to find a visible one. It reads further when hidden or ended entries match, and
then considers as many visible candidates as it would without them. Neither changes the order
of the others, apart from the word statistics that SQLite counts over all stored text.
The filter also applies to earlier versions, explanations and story entries.
A result names no hidden entry. `from`, `changed`, `supersededBy` and `reach` leave its ID
out, and a tie to it loses its note. `reach.steps` still counts it. An empty `changed`
array means that only hidden sources changed. `internal` is absent from every result of a
filtered read, since it can name any entry. The [model tools](tools.md) keep to the same rule in
refusals and write replies. Your own `metadata`, `note`, `reason` and text come back as written.
To select entries and keep every reference, filter the returned array instead.

An error in `where` rejects the call. A predicate that returns a promise is an error too.

**Use separate tasks for separate readers' private data.** `where` filters display.
Generated text can repeat source material. Outside `lookup` a derived entry can appear
although `where` hides one of its sources.
See [how lookup handles derived entries](dreaming.md#read-the-results).

Keep a noisy kind out of normal searches with `apart: { log: true }` at open time.
Request `kind: 'log'` or use `entries` to read it. The file remembers the setting.
Use `apart: { log: false }` to include it again.

[Authoritative entries](policies.md#choose-a-ranking) can appear in full after the
ordinary results even without matching the query. Set `reserve: 0` when opening the
memory to exclude them from recall.

Word search recognizes full-width Latin letters and digits such as ＮＯＶＡ and NOVA.
It indexes overlapping character pairs for Chinese and other scripts written without spaces.
A single Chinese character also works. For example, `怯` finds `怯场` even in
[an extra search wording](writing.md#record-a-conversation). SQLite scans the selected
texts for a single character, so a pair is cheaper on a large task.
For synonyms such as “car” and “automobile”, add `foundBy` wordings or [an embedder](policies.md#add-models).

## Reconstruct a story

Import these functions from `lyntai/retrace`. No extra copy of a story is stored.

- `await retrace(memory, { taskKey, id?, query?, limit?, where?, links? })` returns
  `Story[]`. An ID wins over a query. An exact story name wins over topic search.
  A topic search considers up to 20 matches. An isolated entry is available by ID.
- Each story has `name?`, full `items` oldest first and `more` (the number omitted).
  `limit` applies across stories and defaults to `Infinity`. It prioritizes matches,
  endings, named entries and nearby context.
- Use `story`, `from`, `supersedes`, matter resolutions or a `same-story` link to record
  membership. Writing order alone doesn't count. An unnamed follow-up based only on that
  story can join it. One based on several stories doesn't automatically join each.
  Retrace skips `derived` entries. Pass an original ID. Add `links: ['reminds-of']`
  to include related stories after the direct matches.
- `await stories(memory, taskKey, { where }?)` lists `{ name, entries, first, latest }`
  by latest event first. `tellStories(stories, heading?)` returns dated prompt lines.
  See the [conversation example](writing.md#record-a-conversation) and [model tool](tools.md).
