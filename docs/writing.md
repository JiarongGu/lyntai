# Write and correct entries

Supply `taskKey`, `scope` and `content` to `remember`. Graph writes default to `grade: 'associative'` for new entries. Use `'authoritative'` for material that should be given in full. Use `headline` to supply a short description or let the engine derive one.

Put speaker, source, dates mentioned in the text and category in `metadata`, a string-to-string record. The [sample modules](extensions.md) define their own keys. Graph identity within an engine, task and scope depends on the words and optional `occurrence`. Repeating a write refreshes the entry. Use different occurrences for two events with the same words. Use `keepStoredGrade` and `keepStoredMetadata` to preserve existing values on a refresh.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph } from 'lyntai'

const memory = graphMemory('notes', memoryGraph())
const place = { taskKey: 'garden', scope: 'keys' }
const old = await memory.remember({ ...place, content: 'Key in the shed' })
const seen = await memory.find(place.taskKey, place.scope, 'Key in the shed')
const changed = await memory.supersede({
  successor: { ...place, content: 'Key in the greenhouse' },
  predecessors: [{ entry: old.reference, expectedRevision: seen.revision }],
  reason: 'The shed was taken down',
})
assert.equal(changed.applied, true)
const page = await memory.recall({ ...place, query: 'Key', detail: 'full', lens: 'lookup' })
assert.deepEqual(page.items.map(i => i.content), ['Key in the greenhouse'])
```

## Choose how to change a graph

- Use `validFrom` and `validTo` for the interval in which a statement holds. The end is exclusive. Supply `Date` values.
- Use `supersede` to write a successor and retire the predecessors together. Keep the `revision` you read for each predecessor. Inspect `applied` and the individual `predecessors` outcomes on a conflict.
- Use `end(taskKey, reference, { reason, expectedRevision, at })` to end a statement without writing a successor. The result reports `ended`, `already-ended` or `changed`. Ended entries remain in [history](reading.md).
- Set `recheck` when writing. Use `due(taskKey, notConfirmedSince, { scope, limit })` to find items for review and `confirm(taskKey, reference, { outcome, note, expectedRevision })` to record `'held'` or `'failed'`.
- Use `disputes` or `amends` on a write, or `relate(taskKey, from, to, relation)` on two references, to record a disagreement or amendment. Use `links` or `link(from, to, { kind, weight, symmetric })` for other associations.

An `operationKey` identifies a retry of the same graph operation. `receipt(taskKey, key)` returns the stored result when available. Reusing a key for an incompatible operation can raise `KeyConflictError`. Receipts default to 30 days. Occurrences and operation keys each allow 200 characters. A recheck allows 2,000.

`forget(taskKey, scope?)` removes data. Omitting the scope selects the whole task. Export first if you need a copy. See [stores and transfer](files.md).

## Read predecessors

Use `graphMemory(name, store, { includePredecessors: true })` to get `item.earlier` on graph `recall` and `expand` pages and in their engine tools. Each immediate predecessor still in the same task has a `reference`, `headline` and, when recorded, the replacement time `at`, `reason` and `revision`. An item with content includes predecessor content too. An item without predecessors omits the field. Expand an earlier `reference` to go back another step. A reader from `viewOf` doesn't add the field. The default leaves these details on the retired entries.

This costs one reverse lookup per nonempty page. The extra history is outside the page budget and can reveal old wording. Enable it only for readers allowed to see history. It does not affect ranking or learning. Custom stores need `replacedBy`.

## Commit a batch

Call `graphBatch(memory, taskKey, changes, { signal })` on a graph for one task. Supply only changes approved by the host. Each step sees the ones before it. A refusal, stale revision, bad reference, operation key conflict or cancellation before commit rejects the promise and rolls back the group, including receipts. A refused revision or standing is reported as `Batch change 1 refused`, counting from zero. Other errors describe the fault without its place in the list.

```js
import assert from 'node:assert/strict'
import { graphBatch, graphMemory, memoryGraph } from 'lyntai'
import { matterChanges } from 'lyntai/matters'

const memory = graphMemory('notes', memoryGraph(), { includePredecessors: true })
const scope = 'rehearsal'
const old = await memory.remember({ taskKey: 'play', scope, content: 'Hall 3' })
const seen = await memory.find('play', scope, 'Hall 3')
const [move] = await graphBatch(memory, 'play', [
  { kind: 'supersede', successor: { scope, content: 'Hall 2' },
    predecessors: [{ entry: old.reference, expectedRevision: seen.revision }],
    reason: 'Hall 3 has a leak' },
  matterChanges.open({ scope, content: 'Tell the cast' }),
  { kind: 'link', from: { result: 1 }, to: { result: 0 }, how: { kind: 'about' } },
])
const page = await memory.expand({ taskKey: 'play', reference: move.reference, hops: 0, chosen: false })
assert.equal(page.items[0].earlier[0].reason, 'Hall 3 has a leak')
```

Use `remember` with `write`, `supersede` as above, `end` with `entry` and `ending`, or `confirm` with `entry` and `confirmation`. Supply `expectedRevision` for every predecessor, ending and confirmation. Use `link` with optional `how` or `relate` with `relation`. Their `from` and `to` accept references or zero-based indices of earlier results as shown above. See also [matter changes](extensions.md#return-to-open-matters).

The returned array has one `BatchResult` per step, with its `reference` (the starting point for an edge), and `revision` and `receipt` when available at that step. Operation keys apply to individual steps. Replaying the entire list can fail on a step without a key. Put keys on the operation itself, including the outer `supersede` change.

The batch holds the writer for the group and buffers work until commit. Keep lists short. It writes graph data and explicit associations only. It skips model enrichment, embeddings and automatic linking. Run `reindex` or `relink(taskKey)` separately if needed. With the default links `relink` works on the whole task and refuses a `scope`. In-memory, folder, SQLite and PostgreSQL graphs support batches. A custom store must implement `atomic`. A PostgreSQL serialization conflict can require a fresh read and retry.
