# Memory measurements

These results come from Lyntai for .NET's `docs/memory-measurements.md`. They describe the measured .NET implementation and its prompts. The Node tests use fixed replies to check parsing and behavior. They give no estimate of answer quality or model cost. The historical comparison graded notes as `associative`. To reproduce that choice supply `policy: { grade: () => 'associative' }`. A private fixed prompt prefix from that run is unavailable. The current v7 implementation follows the current .NET handling of unread sources. The historical run recorded them differently in five of 40 comparisons. The reported 96.4% used the raw ranking. The current dream `lookup` shows originals and can produce a different page.

## Second and seventh recipes

The independent-reader experiment used 2,182 passages, 60 questions and three readings. The measures below give the share of correct answers and correct answers per 1,000 tokens. Each generation used windows of 200 rows, up to 4,096 output tokens, 240,000 prompt bytes and 80 calls. The two readings are lookup and wander.

| Generation | Lookup | Wander | Model work |
| --- | --- | --- | --- |
| Originals | 93.7%, 1.96 | 88.2%, 1.36 | No generation |
| v2 | 96.4%, 2.13 | 88.1%, 1.68 | One generation, 11 calls. Codex model, effort and token counts unrecorded. |
| v2 with an extra check | 92.6%, 1.99 | 84.8%, 1.54 | 11 check calls, 238,213 input tokens including 125,440 cached, 13,820 output |
| v7 | 91.4–94.9%, 1.96–2.01 | 88.0–92.7%, 1.48–1.63 | Three generations, 22 calls each |

The extra check and v7 used `gpt-6.3-astra` at high effort. The three v7 generations consumed 635,865, 627,563 and 639,186 input tokens including 216,320, 237,056 and 246,272 cached. Output counts were 29,835, 29,663 and 28,183. The extra check lowered all four v2 measures. The spread across v7 generations was as large as the differences between recipes. A single v2 generation cannot establish a consistent gain.

## Incremental work

The .NET replay at `a22eef10` started with 1,091 passages and added 218, 218, 218, 218 and 219 in sequence. It used `gpt-6.3-astra` at high effort and a Claude Sonnet 5.5 reader. With the soft check and only `increment`, the six dreams used 117 calls, 2,592,447 input tokens and 107,263 output tokens. Adding `compactRows`, `linkedRows`, `linkUse` and `nearestOnly` reduced this to 65 calls, 981,105 input and 70,484 output. That is about 38% of the input. This experiment predates later wording changes.

## Retrieval

On 1,536 paired questions across ten LoCoMo conversations, the .NET retrieval experiment measured an evidence hit rate of 64.3% for the default graph, 64.5% for vector search and 70.3% with semantic seeding. It used `all-MiniLM-L6-v2` in process. No generation tokens were required. Hub correction changed the semantic result to 70.6%, losing nine hits and gaining thirteen. The reported paired test gave p = 0.523. The result supplied no reason to enable it by default.

## Earlier port comparisons

The port checks used the compiled .NET library and the TypeScript sources. The original test methods were invoked directly from the .NET test assembly. The nine sample suites passed all 235 expanded cases from 182 methods. The four shared contracts passed all 271 checks against their in-memory stores.

A separate core run passed 1,717 cases, including a source check rerun after supplying the two reference source files and the solution marker. That run selected public classes with parameterless constructors in the main memory test namespace. It covered facts and inline rows, including inherited tests. It excluded the sample suites, live suites, graph store suites, coverage scans, parameter arrays and member data. The full xUnit suite was not run.

Both implementations received the same inputs for these comparisons.

- Five texts and five queries with both lenses gave the same ordered IDs, headlines, relevance and scores. The queries included Chinese and an absent word.
- A content key with an occurrence, mixed-language chunks and four subject inputs agreed. DSR retrievability agreed within `1e-14` at ages 0, 1, 10, 300 and 9,999.
- Forty daily notes, a window of four and three calls gave the same prompts, schemas, changes, citations and skipped counts for 24 valid recipes at all three check levels. A separate four-call run alternated the two ends. Eight raw graph pages agreed across the four readings and two lenses. The public `lookup` substitution is tested separately. The providers returned fixed responses. These checks measure no model quality.
- The .NET SQLite store wrote two entries, a symmetric link and mixed high and low policy bits. Node opened the file read-only, then added a third entry and a directed link. The .NET reader and Node agreed on IDs, texts, policy values, weights and the order of the Chinese search hits. A database from the previous migration was also checked through read-only open and `importDatabase`.
- The 28 shared SQL strings and three generated statements agreed after normalizing line endings.

`test/dreaming/recipe-results.json` records the counts and SHA-256 digests of the reference changes and prompt tuples. The six low-to-high bits of the key select `compactRows`, `linkedRows`, `linkUse`, `increment`, `nearestOnly` and `bothEnds`. Each key ends with the check level. The remaining 40 masks must fail before calling a provider.
