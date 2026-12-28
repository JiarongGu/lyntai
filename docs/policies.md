# Choose graph policies

Pass numeric and behavioral settings as the third argument to `graphMemory`. Supply functions and policy objects as the fourth. An array replaces the corresponding defaults. For example, `linking: []` turns off automatic links. The exported `GraphOptions` and `GraphParts` types describe all settings.

```js
import assert from 'node:assert/strict'
import { graphMemory, memoryGraph, lexicalSeeds, rankFusion, perWrite } from 'lyntai'

const engine = graphMemory('notes', memoryGraph(), { defaultLimit: 1 }, {
  seeds: [lexicalSeeds()], ranking: rankFusion(), aging: [perWrite()], linking: [],
})
const place = { taskKey: 't', scope: 's' }
for (const content of ['Library key', 'Library card']) await engine.remember({ ...place, content })
const page = await engine.recall({ ...place, query: 'Library', explain: true })
assert.equal(page.items.length, 1)
assert.ok(page.candidates.length >= 2)
```

## Parts

| Part | Default and alternatives |
| --- | --- |
| `seeds` | `lexicalSeeds()` and `subjectSeeds()`. Add `identifierSeeds()` or `semanticSeeds()` for other channels. |
| `linking` | `defaultLinking()` combines `similarityLinking`, `subjectLinking`, `sequenceLinking` and `threadLinking`. |
| `traversal` | `defaultTraversal()`. Use `kindWeighted` to choose which edge kinds to follow. |
| `aging` | `burstDampened()`. Also `contentSize`, `elapsed`, `perWrite` and `summedAges` for composition. At most one part may accumulate age. |
| `forgetting` | `dsr()`. Use `modulated` for a modified curve. |
| `salience` | `structuralSalience()`. Also `neutralSalience` and `maximalSalience`. |
| `retention` | Empty in a bare graph. `defaultParts()` and `defaultMemory` include `salienceRetention()`. In `defaultMemory`, `retention: undefined` keeps this default and `retention: []` disables it. `multipliedRetention` combines contributions. |
| `ranking` | `rankFusion()`. Also `multiplicative` and `compositeRanking`. Register named choices under `rankings`. |
| `lenses` | `lookupLens` and `wanderLens`. Add or override by name. |
| `annotate`, `verify` | Off. Supply `askAnnotation`, `askVerification`, `scoringVerification` or your own policy. |

Custom policies can implement the exported contracts. Supply `ageComposition`, `salienceComposition` and `retentionComposition` to control how contributions combine. Use `checkProvenance` for bit assignments, `packProvenance` and `fitsProvenance` for stored contributions. Bits 0 through 31 are reserved for the package. Use bits 32 through 62 for your policies. Use a bigint such as `1n << 62n` for high bits. The stores and `unpackProvenance` return a number for safe integers and a bigint for larger combinations.

## Defaults that affect cost

- Recall uses `defaultLimit: 10`, `hops: 2`, `candidateMultiplier: 4`, `widenedCandidateLimit: 1000`, `minRetrievability: 0.05` and `expansionRetrievabilityFloor: 0`. Set `expandCharBudget` for a bound on expanded neighbors. `headlineChars` is 120. `maxContentChars` is unset.
- Similarity uses `similarityK: 5`, `minSimilarity: 0.6` and `similarCountFloor: 0.6`. Edge weight has a half-life of 100. Co-recall uses at most five entries.
- Recall and expansion both reinforce by default, resetting age and growing stability. `logReviews` is true. `reviewLogCap` is 10,000. `receiptRetention` is 30 days in milliseconds.
- An annotation policy gets up to eight context items and 24 known subjects. `skipAnnotationWithoutVector` is false. Verification defaults to `verdictCombination: 'partition'` and `verificationFilters: false`. Use `verificationDepth` to set the size of the judged page.

## Supply a model

An `Embedder` has a `model` name and an asynchronous `embed(texts, role, cancel)` function. Return one array of numbers per text. The role is `'document'` or `'query'`. Supply both `embedder` and `vectors` for graph indexing. Add `semanticSeeds()` to use the vectors at recall. Keep model spaces separate. `reindex` uses batches of 32 by default.

For several providers, pass the same ordered array as `embedder` to the graph, `semanticStore` and `semanticSeeds`. Set `GraphOptions.vectorProviderId` to a provider's `id` (defaults to its `model`). Matching ignores case. Only that provider handles writes, queries and reindexing. An unknown ID fails at construction. `inspectWiring` reports a selected provider without a vector store. An absent or blank ID tries providers in order on failure, which can mix incompatible vectors if the models differ.

Routing tries the next available provider after a failure and warns about the change. A refusal or unsupported request stops the search. With several providers the default cooldown is 30 seconds after three consecutive failures, or after one authentication or rate-limit failure. Pass `routing: { threshold, cooldown }` on the graph parts, semantic store, seed channel or scorer to adjust the count and duration in milliseconds. Zero cooldown disables the wait. Instances using the same provider array share the failure history. A callback can throw an error with a `verdict` such as `'Refused'` or `'RateLimited'`. An unavailable semantic channel provider at query time produces a warning and no candidates. `reindex` reports failed model batches. Invalid vector components rejected by a store cause the operation to throw.

A successful embedding reply must have one vector per input. A count mismatch ends the call without trying another provider. A graph keeps the entry without a vector. A `semanticStore` write throws.

Set `available` to false on an embedder to skip calls during an outage. A getter can report availability as it changes. When a graph expects a vector and all selected providers are unavailable, `skipAnnotationWithoutVector` still applies.

Custom seed sources can omit `matched` on matches. By-ID reads carry an explicit `matched: undefined`. Set it to `true` when using those entries as matches. Set `matched: false` on extra entries that should receive no rank. Omit `seeds` to get the default channels. A bare graph also accepts an empty list for this. When building a graph through `defaultMemory`, an explicit empty selection throws.

A `PolicyAsk` callback receives a prompt and optional cancellation. Annotation and verification send `system`, `user`, `consumer: 'memory'`, `reasoning: 'suppress'` and the optional `model` set on the policy. A plain `Ask` returns a promise for text. A `PolicyAsk` may also return a promise for `{ failure, text? }`. A failed reply gives no opinion even if its text parses. Verification logs `Failed`, `Timeout` and `RateLimited` at info level and warns for other failure codes.

Annotation records returned failure codes at info level. Both policies warn when `ask` throws, except for recognized transient errors such as a connection reset, timeout or rate limit. A host `verify` or `annotate` function that throws also triggers a warning. Recall continues without a verdict and a write continues without subjects. Caller cancellation propagates. The default logger emits process warnings and ignores info messages.

Use `rankingCandidate(node, retrievability, hop, ranks)` to supply a candidate to a ranking policy. Null or omitted ranks give an empty list. Use `decayState(age, recallCount, stability, options)` to supply a state to a forgetting policy. The default `strength` and `strengthAge` are zero, `difficulty` is 5 and `signals` is empty.

Pass a `Score` function to `scoringVerification` as `score`. It receives a query and an array of texts and returns a promise for their scores. You can also supply an ordered array of `{ id, score }` objects. The first scorer that answers wins. Set `providerId` to select just one by name, ignoring case. An unknown name throws at construction. Without a usable answer the verifier leaves the ranking unchanged. Use `verificationCandidate(id, headline, relevance, content)` for manual calls. The last two arguments default to zero and absent content.

These policies can add model calls to writes or reads. No model runs by default. [Dreaming](dreaming.md) has its own explicit call.
