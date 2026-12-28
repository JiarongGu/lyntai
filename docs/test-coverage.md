# Memory test coverage

Search `test/port.tsv` in the source checkout by .NET method or Node test name. Source positions are relative to `tests/Lyntai.Tests` and to this repository respectively. The last column gives a concrete test name for each linked declaration or the reason for an exclusion. One theory counts once, even when its rows run separately. Several methods can share one test.

| Reference methods | Existing tests passed | Added tests passed | Live, skipped | Inapplicable | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| xUnit in 180 memory test files | 1,658 | 60 | 8 | 27 | 1,753 |
| Shared storage checks | 271 | 0 | 0 | 0 | 271 |
| Total | 1,929 | 60 | 8 | 27 | 2,024 |

The map marks passing xUnit counterparts as `pass` or `added`, storage checks as `contract`, model-dependent checks as `live` and exclusions as `n/a`. Of 2,024 methods, 1,989 have passing counterparts. All 271 contract methods are ordinary methods counted separately from the xUnit entry points.

Of the 1,308 methods previously counted only by suite, 1,285 now have passing counterparts (1,229 existing and 56 newly covered), two require live embeddings and 21 are specific to .NET.

| Contract | .NET checks | Node checks per configuration | Node executions |
| --- | ---: | ---: | ---: |
| Graph | 175 | 177 | 708 |
| Text log | 36 | 40 | 160 |
| Curated | 30 | 30 | 120 |
| Vectors | 30 | 30 | 120 |
| Total | 271 | 277 | 1,108 |

The vector configurations cover in-memory search, a filtered adapter, SQLite and PostgreSQL. The folder store has no vector index. The PostgreSQL tests use PGlite with pgvector. They do not test a remote server or a connection pool under network failures.

The Node run registered 4,418 cases, including 37 new cases. It passed 4,406 and skipped 12. The skips cover eight reference methods across annotation, verification, semantic recall and semantic ranking. Set `LYNTAI_TEST_MODELS` to a local ES module exporting `ask` and `embedder` to run them. Calls may incur charges.

## Excluded .NET methods

| Suite | Count | What only the .NET tests exercise |
| --- | ---: | --- |
| `EmbeddingRoleTests` | 2 | Default interface delegation to a role-less overload and the numeric enum default. Callbacks receive a string role. |
| `MemoryDensitySignalTests` | 1 | Compilation of the three-argument `SalienceContext` constructor. Policies receive a context object. |
| `MemoryExpansionRequestTests` | 2 | Delegation and equivalence of positional expansion overloads. Node has one expansion object. |
| `GraphMemoryCurveOverrideTests` | 2 | Resolving the container curve with and without an engine override. The caller supplies the curve. |
| `GraphMemoryRankingOverrideTests` | 2 | Resolution of a container-wide ranking with and without a named engine override. Each engine receives its ranking directly. |
| `GraphMemoryWiringTests` | 3 | Registration order around `AddLyntai` and the default ranking service independent of the engine fallback. The caller selects the policies. |
| `MemoryChangeGateTests` | 1 | Resolution of the change gate and the count of registered approvers. Callers pass approvers to `changeGate`. |
| `MemoryEngineRegistrationOnceTests` | 1 | Singleton service counts. The application owns the registry. |
| `MemoryEngineRegistrationTests` | 1 | Preservation of the host's default composer registration. Callers construct composers explicitly. |
| `MemoryWiringDiagnosticsTests` | 1 | Lazy service construction during inspection. The registry receives existing callbacks. |
| `SemanticMemoryWiringTests` | 5 | Provider discovery, overloads and missing capability declarations during registration. Node receives an embedding function directly. |
| `VectorSpaceTests` | 3 | Container decoration, keyed registrations and scoped lifetimes. Callers choose the wrapped store and own its lifetime. |
| `VerificationRegistrationTests` | 3 | Repeated, competing and pre-existing verifier registrations. A graph takes one `verify` callback. |
