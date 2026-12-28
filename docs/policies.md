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
| `retention` | Empty in a bare graph. `defaultParts()` and `defaultMemory` include `salienceRetention()`. `multipliedRetention` combines contributions. |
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

For several providers, pass the same ordered array as `embedder` to the graph and to `semanticSeeds`. Set `GraphOptions.vectorProviderId` to a provider's `id` (defaults to its `model`). Matching ignores case. Only that provider handles writes, queries and reindexing. An unknown ID fails at construction. `inspectWiring` reports a selected provider without a vector store. An absent or blank ID tries providers in order on failure, which can mix incompatible vectors if the models differ.

Set `available` to false on an embedder to skip calls during an outage. A getter can report availability as it changes. When a graph expects a vector and all selected providers are unavailable, `skipAnnotationWithoutVector` still applies.

Omit `seeds` to get the default channels. A bare graph also accepts an empty list for this. When building a graph through `defaultMemory`, an explicit empty selection throws.

A `PolicyAsk` callback receives a prompt and optional cancellation. Annotation and verification send `system`, `user`, `consumer: 'memory'`, `reasoning: 'suppress'` and the optional `model` set on the policy. A plain `Ask` returns a promise for text. A `PolicyAsk` may also return a promise for `{ failure, text? }`. A failed reply gives no opinion even if its text parses. Verification logs `Failed`, `Timeout` and `RateLimited` at info level and warns for other failure codes.

Use `rankingCandidate(node, retrievability, hop, ranks)` to supply a candidate to a ranking policy. Null or omitted ranks give an empty list. Use `decayState(age, recallCount, stability, options)` to supply a state to a forgetting policy. The default `strength` and `strengthAge` are zero, `difficulty` is 5 and `signals` is empty.

Pass a `Score` function to `scoringVerification` as `score`. It receives a query and an array of texts and returns a promise for their scores. You can also supply an ordered array of `{ id, score }` objects. The first scorer that answers wins. Set `providerId` to select just one by name, ignoring case. An unknown name throws at construction. Without a usable answer the verifier leaves the ranking unchanged. Use `verificationCandidate(id, headline, relevance, content)` for manual calls. The last two arguments default to zero and absent content.

These policies can add model calls to writes or reads. No model runs by default. [Dreaming](dreaming.md) has its own explicit call.
