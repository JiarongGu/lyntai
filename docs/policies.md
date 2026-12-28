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

An `Ask` function receives `{ system, user, schema, maxTokens, temperature }` and optional cancellation. Return a promise for text. A `Score` function receives a query and an array of texts and returns a promise for their scores. These policies can add model calls to writes or reads. No model runs by default. [Dreaming](dreaming.md) has its own explicit call.
