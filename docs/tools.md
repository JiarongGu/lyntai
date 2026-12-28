# Offer memory tools

Call `engineTools(engine, options)` for reading and `engineWriteTools(engine, options)` for writing. Each returns an array of tools with `name`, `description`, `parameters` and an asynchronous `run(arguments, { signal })` returning a string. The second argument is optional. Cancellation propagates to the underlying call. Register only the tools your application intends to offer.

Use ISO 8601 for tool dates. The write and open-matter tools also accept forms such as `2026/01/01`, `January 2, 2026` and `2026年1月1日`. A missing offset means UTC. In JSON text an exponent or fraction in `limit` or `hops` leaves the field unset. A nonnumeric value throws `TypeError`. An embedding service failure during a semantic write returns a JSON `error` to the model. A composite may already have written to another member.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph, engineTools, engineWriteTools } from 'lyntai'

const memory = graphMemory('notes', memoryGraph())
const place = { taskKey: 'me', scope: 'work' }
const write = engineWriteTools(memory, { ...place, metadata: { source: 'chat' } })
await write.find(t => t.name === 'notes_remember').run({ content: 'Use the north gate' })
const read = engineTools(memory, { ...place, lookupTool: true })
const result = await read.find(t => t.name === 'notes_lookup').run({ query: 'gate' })
assert.match(result, /north gate/)
```

## Bind the task

Supply `taskKey` in the host. `withToolScope(taskKey, scope, work)` binds a call and asynchronous work it starts to a task and scope. The read tool's default scope can be changed by the caller. Restrict access at the application boundary. `showMetadata` lists the keys that may be returned and defaults to none.

The names use the engine prefix by default. Set `prefix` to change it. Set `recallLens` and `expandLens` separately. `lookupTool: true` adds a read-only lookup with relevance. Recall tools return at most 50 results. Use `refText` and `refIn` for reference strings.

## Decide who can change a fact

Write tools require `scope`. Supply host metadata in `metadata`. Existing entries keep their stored metadata. The default `maxContentChars` is 2,000 and `maxRefs` is 20 per list. `modelMayNameScope` and `modelMayStateValidity` default to false. Enabling model-supplied validity can end or revive a statement without approval.

Provide `approvers` for ending or replacing entries. Every approver must agree. Without one, neither change is allowed. A revision change can invalidate approval. An approver receives a `ChangeRequest` and returns a promise for a `ChangeDecision` or `undefined`. Use the same change gate directly for an application review flow.

## Compose a prompt

`renderMemory(basePrompt, items, options)` returns a composition including `text`. `composeMemory(engine, basePrompt, query, options)` retrieves the items and returns the composed string. `promptComposer` exposes `compose` and `remember`. The default budget is 4,000 characters excluding headings, reserving 1,000 for authoritative entries. Each entry occupies one line.
