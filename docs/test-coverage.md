# Port and test inventory

Use this map to find the corresponding implementation and its tests. Paths in this table refer to the source checkout.

| Lyntai for .NET | TypeScript | Tests |
| --- | --- | --- |
| Graph engine, reads, changes, retention, tools and views | `src/core/graph/`, `src/core/engine-tools.ts`, `src/core/view.ts` | `test/core/graph/`, `test/core/recall/`, `test/core/engine-tools.test.ts` |
| Lexical, semantic, curated, composite and default engines | `src/core/lexical.ts`, `semantic.ts`, `curated.ts`, `composite.ts`, `factory.ts` | `test/core/plain-engines.test.ts`, `composite.test.ts`, `factory.test.ts`, `engine-contract.test.ts` |
| Policy contracts and built-in implementations | `src/core/policies/` | `test/core/policies/`, `test/core/coverage.test.ts` |
| Text, signals, vector math, policy flags, transfer and prompt composition | `src/core/text/`, `signals.ts`, `vectors.ts`, `provenance.ts`, `portable.ts`, `composition.ts` | `test/core/` |
| Memory stores, common queries and rows | `src/core/store.ts`, `src/core/stores.ts`, `src/stores/` | `test/stores/` |
| In-memory, folder, SQLite and PostgreSQL adapters | `src/stores/memory.ts`, `files/`, `sqlite/`, `postgres/` | `test/stores/` |
| Dreaming | `src/dreaming/` | `test/dreaming/` |
| Open matters, feelings and companions | `src/matters.ts`, `src/feelings.ts`, `src/companions.ts` | `test/matters.test.ts`, `test/feelings.test.ts`, `test/companions.test.ts` |
| Recall corpus, benchmark controls and prototype strategies | Test code only | `test/corpus/`, `test/prototype/` |

## Count tests

The reference checkout has 1,753 xUnit test declarations in 180 files under `tests/Lyntai.Tests/Memory`. Count a fact or a theory once before expanding its rows. The sample suites are already included. The table groups declarations by source file. Node tests can combine several declarations, turn a row into a separate test, run a contract on multiple backends or add a regression. The counts do not establish a one-to-one correspondence between test methods. At suite level, 178 source files with 1,749 declarations have counterparts. Two files with four container tests do not.

| Reference group | Declarations | Node coverage |
| --- | ---: | --- |
| Dreaming | 122 | 154 sample cases plus 112 recipe checks |
| Open matters, including baseline | 27 | 33 cases |
| Feeling wander | 25 | 39 cases |
| Companions | 8 | 11 cases |
| Prototype | 62 | 392 cases including scenario and backend variations |
| Corpus and record corpus | 127 | 253 cases including benchmark controls |
| Live model suites | 6 | 10 opt-in cases and two offline comparisons |
| Engine registration and wiring diagnostics | 41 | 25 factory tests with direct engine and policy arguments. Container-specific setup is omitted. |
| Graph and policy contract coverage, including the required subject channel | 8 | Eight interface and registration checks |
| In-memory graph, SQLite graph and vector suite entry points | 15 | Store-specific tests and shared contracts |
| Verification registration and singleton service lifetimes | 4 | Specific to .NET dependency injection. Supply one verifier directly. |
| Remaining memory suites | 1,308 | Core engines, lifecycle, graph, policies, tools, storage and text tests. Individual method correspondence has not been certified. |

The four reusable storage contracts declare 271 checks as ordinary methods. Count them separately from the xUnit methods that invoke them. Each contract runs in four configurations.

| Contract | .NET checks | Node checks per configuration | Node executions |
| --- | ---: | ---: | ---: |
| Graph | 175 | 177 | 708 |
| Text log | 36 | 40 | 160 |
| Curated | 30 | 30 | 120 |
| Vectors | 30 | 30 | 120 |
| Total | 271 | 277 | 1,108 |

The vector configurations cover in-memory search, a filtered adapter, SQLite and PostgreSQL. The folder store has no vector index. The PostgreSQL tests use PGlite with pgvector. They do not test a remote server or a connection pool under network failures.

Run `npm test` to check types and run the tests from source. The port verification run registered 4,381 Node tests, with 4,371 passes and ten live cases skipped. For live tests set `LYNTAI_TEST_MODELS` to the path of a local ES module exporting an `ask` function and an `embedder`. The tests call the supplied models and may incur charges.

## Compare the implementations

The port checks used the compiled .NET library and the TypeScript sources. The original test methods were invoked directly from the .NET test assembly. The nine sample suites passed all 235 expanded cases from 182 methods. The four shared contracts passed all 271 checks against their in-memory stores.

A separate core run passed 1,717 cases, including a source check rerun after supplying the two reference source files and the solution marker. That run selected public classes with parameterless constructors in the main memory test namespace. It covered facts and inline rows, including inherited tests. It excluded the sample suites, live suites, graph store suites, coverage scans, parameter arrays and member data. The full xUnit suite was not run.

Both implementations received the same inputs for these comparisons.

- Five texts and five queries with both lenses gave the same ordered IDs, headlines, relevance and scores. The queries included Chinese and an absent word.
- A content key with an occurrence, mixed-language chunks and four subject inputs agreed. DSR retrievability agreed within `1e-14` at ages 0, 1, 10, 300 and 9,999.
- Forty daily notes, a window of four and three calls gave the same prompts, schemas, changes, citations and skipped counts for 24 valid recipes at all three check levels. A separate four-call run alternated the two ends. Eight raw graph pages agreed across the four readings and two lenses. The public `lookup` substitution is tested separately. The providers returned fixed responses. These checks measure no model quality.
- The .NET SQLite store wrote two entries, a symmetric link and mixed high and low policy bits. Node opened the file read-only, then added a third entry and a directed link. The .NET reader and Node agreed on IDs, texts, policy values, weights and the order of the Chinese search hits. A database from the previous migration was also checked through read-only open and `importDatabase`.
- The 28 shared SQL strings and three generated statements agreed after normalizing line endings.

`test/dreaming/recipe-results.json` records the counts and SHA-256 digests of the reference changes and prompt tuples. The six low-to-high bits of the key select `compactRows`, `linkedRows`, `linkUse`, `increment`, `nearestOnly` and `bothEnds`. Each key ends with the check level. The remaining 40 masks must fail before calling a provider. See [measurements](measurements.md) for the earlier runs with real models.
