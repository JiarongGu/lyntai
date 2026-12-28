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
