# Give a model memory tools

[Quick start](../README.md) · [Read tools](#read-tools) · [Write tools](#write-tools) · [Prompt text](#format-a-prompt)

Create tools when a conversation starts. Your application chooses the task, creates the
model request, dispatches calls and sends back results. The package supplies tool
definitions and handlers.

## Read tools

```js
import { openMemory } from 'lyntai'
import { readingTools } from 'lyntai/tools'
import { retraceTool } from 'lyntai/retrace'

const memory = openMemory(':memory:')
const here = { taskKey: 'home', scope: 'people' }
await memory.remember({ ...here, content: 'Mei lives in Berlin.' })

const tools = [...readingTools(memory, here), retraceTool(memory, here)]
const definitions = tools.map(({ name, description, parameters }) => ({
  name, description, parameters,
}))
async function dispatch(name, args) {
  const tool = tools.find(t => t.name === name)
  if (!tool) throw new Error('Unknown tool')
  return tool.run(args)
}

// These calls stand in for the model's requests.
const result = await dispatch('memory_lookup', { query: 'Mei lives' })
const [hit] = JSON.parse(result).items
const opened = await dispatch('memory_open', { id: hit.id, hops: 0 })
console.log(JSON.parse(opened).items[0].content) // Mei lives in Berlin.
memory.close()
```

Send `definitions` in the format your provider expects. `parameters` is a JSON Schema.
The descriptions say when to call each tool, so your own instructions don't have to.
[Three Claude models](measurements.md#an-agent-with-these-tools) used them without a word
about memory in the system prompt.

For each model request, pass the name and arguments to `dispatch`. `Tool.run` accepts
an object or its JSON string and returns a promise for a string. Pass that string back
with the provider's call ID. Let the model ask again within your call and token limits.
Handle file errors in your application.

| Tool | Arguments | Reply |
| --- | --- | --- |
| `memory_lookup` | `query`, optional `limit` (default `sizes.page`, normally 10) | JSON with `lookedBy` and `items`. No learning. |
| `memory_wander` | Optional `about` (default recent entries), `limit` (10) | JSON with `items`. Short leads with `way` when reached via a tie. |
| `memory_open` | `id`, optional `hops` (1, use 0 for just this entry) | JSON with full entry first, then related headlines. Can refresh the opened entry. |
| `look_back` | `topic` or `id` | Dated **plain text** on a match. JSON with `found` if empty. |

Explicit search limits are clamped to 1–50. Without one, a lookup for a name returns only
the best matches, so the model has to raise `limit` to see all of them. In tool JSON, `content: null` is a cue
to open the entry. `meaning` reports similarity when available. With weak evidence
the model can try another word or say it doesn't know. Invalid arguments usually
produce JSON with `error` and guidance.
An inaccessible ID gets the same message as a missing one.

When an item replaced earlier entries, `before` lists visible predecessors, direct
ones first. Each has `id`, `headline`, `until` (local end date as `YYYY-MM-DD`)
and optional `reason`. The tool omits `before` when there are none. Even a full
result omits the predecessor's content and revision from `before`. Use `memory_open`
with the predecessor's `id` to read them.

`readingTools(memory, settings)` returns the first three tools. `taskKey` is required.
`prefix` defaults to `'memory'`. `scope` defaults to all scopes. `scopes: true` allows the
model to override the starting scope of a search. `where` filters results.
`show` lists metadata keys to expose (default none). `detail` controls lookup detail
(default `'headline'`).

`retraceTool(memory, { taskKey, name = 'look_back', limit = 20, where })` comes from
`lyntai/retrace`. It reads across the task. A scope doesn't restrict opening an ID,
following ties or reconstructing stories. Use a dedicated `taskKey` per independent
memory and see [filter limits](reading.md#what-a-search-can-show).

## Write tools

Add these only when the model may store text. A valid `memory_remember` write takes
effect **before** a proposed replacement is approved. With no approval the new entry
remains alongside the old one.

```js
import { openMemory } from 'lyntai'
import { readingTools, writingTools } from 'lyntai/tools'
import { matterTool, openMatters } from 'lyntai/matters'

const memory = openMemory(':memory:', { now: () => new Date(2026, 2, 2, 12) })
const here = { taskKey: 'home', scope: 'people' }
const old = await memory.remember({ ...here, content: 'Mei lives in Berlin.' })

// In this example the application has already verified this one correction.
const tools = [
  ...readingTools(memory, here),
  ...writingTools(memory, {
    ...here, stamp: { by: 'assistant' },
    approve: ({ entries, by, reason }) =>
      entries.length === 1 && entries[0].id === old.id &&
      by?.content === 'Mei lives in Rome.' && reason === 'She moved in with her sister.',
  }),
  matterTool(openMatters(memory), here),
]
async function call(name, args) {
  return JSON.parse(await tools.find(t => t.name === name).run(args))
}
const { items: [known] } = await call('memory_lookup', { query: 'Mei lives' })
const replacement = await call('memory_remember', {
  content: 'Mei lives in Rome.',
  supersedes: [{ id: known.id, revision: known.revision }],
  reason: 'She moved in with her sister.',
})
console.log(replacement.status) // ended
const updated = await call('memory_lookup', { query: 'Mei lives' })
const [previous] = updated.items[0].before
console.log(previous.headline, previous.until) // Mei lives in Berlin. 2026-03-02
console.log(previous.reason) // She moved in with her sister.
memory.close()
```

`writingTools(memory, settings)` requires `taskKey` and `scope`. Set both in application
code. It shares `prefix`, `where` and `scopes` with the read tools. Pass the same `where`
to all of them.

- `memory_remember` accepts `content`, optional `headline`, `disputes` and `amends`
  (ID arrays that create links). It returns `id` and usually `mayReplace` suggestions.
  To propose a change, send the same content with `supersedes` as **objects containing
  both ID and revision**, a `reason` and optional `evidence`. The reviewer gets the
  evidence. The memory doesn't store it. The core [write API](writing.md)
  takes a plain ID array instead. If `where` hides an entry with the same words, the
  tool stores a separate one. If `where` hides the new entry itself, the reply has a
  `message` and no `id`.
- `memory_end` requires `id`, `revision` and `reason`. Supply `by` for an existing
  replacement ID, `at` for a nonfuture date or `evidence` for the reviewer.
- A date without a time, such as `2026-03-02`, starts at local midnight. A date that isn't
  in the calendar, such as `2025-13-04`, is an error. As `at` for `memory_end`, today's
  date means now, with or without `by`. Without `at`, an entry ends now, or when the
  entry in `by` began. If that is still to come, the reply names the day.
- `approve({ entries, by?, reason, evidence?, at? })` receives full target items and
  the proposed successor item, if any. None of them names an entry that `where` hides. Return `true` to approve, `false` or a message
  to decline. A promise works too. Missing or failed approval leaves targets unchanged.
  Target and successor revisions are checked again before applying the decision.
- Proposal `status` is `'ended'`, `'not-approved'`, `'changed'`, `'ended-before'` or
  `'refused'`. On `'changed'`, read again before proposing. Ordinary writes have no status.
- `stamp` supplies application-controlled `by`, `source`, `story`, `kind`, `note` and
  `metadata`. Grade, headline, note and metadata are insertion defaults. `longest`
  defaults to 2,000 characters, `most` to 20 IDs per list, `candidates` to 10 suggestions
  (0 disables them). `now` defaults to the system clock.

**Leave `times` off unless you trust the model with validity dates.** By default
`validFrom` and `validTo` are rejected with guidance to use `memory_end`. With
`times: true` a repeat write can end or extend a matching entry without approval,
even an authoritative one. An explicit end with its own reason is protected.

`matterTool(book, { taskKey, scope, name = 'note_unsettled', stamp?, where? })` creates a separate
write tool. It accepts `matter` and optional `from` (date), returns `{ id, open, from? }`
and can only open [matters](extensions.md#open-matters). With `where`, a hidden matter in
the same words isn't refreshed or named. Its stamp supports `by`,
`source`, `story`, `from` (entry IDs) and `metadata`. The model closes a matter with
`memory_end`. Put `tellMatters(await book.due({ taskKey, quietDays }))` in the prompt when
a conversation starts, so that the model knows what is open and under which ID.

## Format a prompt

```js
import { openMemory } from 'lyntai'
import { tellItems } from 'lyntai/telling'
import { dreamOf } from 'lyntai/dreaming'

const memory = openMemory(':memory:')
const here = { taskKey: 'home', scope: 'people' }
await memory.remember({ ...here, content: 'Mei lives in Berlin.\nShe works in Potsdam.' })
await memory.remember({ ...here, content: 'Use local dates.', grade: 'authoritative' })
const { items } = await memory.recall({ taskKey: 'home', query: 'Mei', lens: 'lookup', detail: 'full' })
const { text, left } = tellItems(items, {
  characters: 4000, exact: 1000,
  remark: item => dreamOf(item)?.hunch ? 'Unconfirmed guess' : undefined,
})
console.log(text)
memory.close()
```

`tellItems(items, options = {})` returns `{ text, left }` synchronously. Recall
places the authoritative date rule last. `tellItems` puts it first, then gives both
sentences about Mei on one line. Embedded line breaks can't create a separate
heading. Lines use content, then passage, then headline, with available speaker,
date, validity, reason and path. Only the first earlier version appears.

`characters` budgets entry lines (default 4,000). Headings and overflow notices
are extra. `exact` caps the authoritative lines at 1,000 by default. Unused space
goes to ordinary items. A shorter line can fit after a skipped one. `left` lists
`{ id, why }` with `'room'` for overflow or `'there'` for duplicate text.
`numbers` defaults to `true`. Customize `headings.exact`, `headings.recalled`
or add a `remark(item)`.
