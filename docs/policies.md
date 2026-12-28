# Change how memory works

[API](api.md) · [Options](#memoryoptions) · [Models](#add-models) · [Diagnostics](#explain-a-result) · [Sizes](#sizes)

## Put pinned entries first

Run the usual ranking first, then move pinned matches to the front. Keep the
order within each group. Ordinary recall and `wander` use `usualRanking()`.
Wrap `lookup().ranking` separately for `lookup` so freshness doesn't reorder its hits.

**A ranking can only move candidates it receives.** Here the jar matches only
“blue” and ranks behind 12 cups. For a three-item page the word channel starts
with `limit × sizes.candidates` ordinary matches. The default gives 3 × 4 = 12,
so the ranking would never see the jar. Raise `sizes.candidates` to 5 for this example.

```js
import { lookup, openMemory, usualRanking } from 'lyntai'

function pinnedFirst(rank) {
  const pinned = c => c.entry.metadata?.pinned === 'yes'
  return (found, asked) => {
    const order = rank(found, asked)
    return [...order.filter(pinned), ...order.filter(c => !pinned(c))]
  }
}

const search = lookup()
const options = {
  sizes: { candidates: 5 },
  ranking: pinnedFirst(usualRanking()),
  lenses: { lookup: { ...search, ranking: pinnedFirst(search.ranking) } },
  rankings: { byMatch: search.ranking }, // Keep the original for comparison.
}
const memory = openMemory(':memory:', options)
const here = { taskKey: 'home', scope: 'shelf' }
const jar = await memory.remember({
  ...here, content: 'Blue jar on the left.', metadata: { pinned: 'yes' },
})
for (let i = 1; i <= 12; i++) {
  await memory.remember({ ...here, content: `Blue cup number ${i}.` })
}

const query = { taskKey: 'home', query: 'blue cup', lens: 'lookup', limit: 3 }
const comparison = await memory.recall({ ...query, ranking: 'byMatch' })
const page = await memory.recall({ ...query, explain: true })
console.log(page.items[0].id === jar.id) // true
console.log(page.items[1].id === comparison.items[0].id) // true
memory.close()
```

- **Still missing?** Look for the ID in [`page.candidates`](#explain-a-result).
  Reducing `limit` to 2 gives just 10 candidates here, so the jar disappears.
  `sizes: { candidates: Infinity }` lets the word channel consider every match at
  greater cost. Other channels can have their own caps.
- **Pinned and `authoritative`?** Recall puts selected authoritative entries in
  [separate slots](#choose-a-ranking) after all ordinary results, even when pinned.
  Leave the grade `'associative'` to compete for the first ordinary slot.
- **Which ranking runs?** A name such as `'byMatch'` on a query selects a function
  from `rankings`. Otherwise the lens ranking takes priority over the memory-wide
  `ranking`. A channel with `leads: true` or a verification step can still change the order.

## Write a ranking

A `Ranking` is a synchronous
`(found: Candidate[], asked: { limit: number, channels?: string[] }) => Candidate[]`.
`channels` names the channels configured in the memory.
Return the original candidate objects in the desired order. You can omit weak ordinary
matches. Let recall apply the page limit after ranking.

A candidate exposes `entry`, channel `places` and `measures`, `relevance`,
`retrievability`, `hop`, `degree`, `salience` and `madeOf` (direct source IDs).

## MemoryOptions

Pass these to `openMemory(pathOrStore, options)`. All are optional. Import the
factories on this page from `lyntai`.

| Option | Default | Use it to |
| --- | --- | --- |
| `engine` | `'memory'` | Select a separate set of entries within a SQLite file. |
| `now` | `() => new Date()` | Supply a clock for tests. |
| `apart` | existing file settings | Set or clear isolation by entry kind. |
| `threadKey` | absent | Name the metadata key for a conversation. |
| `channels` | `usualChannels()` | Choose candidate sources. |
| `ranking`, `rankings` | `usualRanking()`, no named alternatives | Choose a default function and register per-query functions. |
| `lenses` | `lookup()`, `wander()` | Add or replace a named lens. |
| `reserve` | adaptive | Cap authoritative slots. |
| `linking` | `usualLinking(threadKey)` | Connect entries automatically on writes. |
| `traversal` | `associations()` | Choose which ties to follow and in what order. |
| `aging` | `inBursts(perWrite())` | Define a unit of age. |
| `forgetting` | `powerLaw()` | Convert age to retrievability. |
| `salience` | `novelty()` | Slow fading for unusual entries. `false` disables this. |
| `learning` | [defaults below](#learning-and-retention) | Control which reads strengthen entries and ties. |
| `sizes` | [usualSizes](#sizes) | Override individual numeric limits. |
| `embedder`, `annotate`, `verify` | absent | Supply vectors, subject labels or a judge. |
| `onModelError` | process warning | Observe failures of optional steps. |
| `onUsed` | absent | Record usage for later analysis. |

## Choose a ranking

- `usualRanking(options)` is `derivedFirst(fusion(options))`. `derivedFirst(rank)`
  moves a directly matched derived entry ahead of its sources when both are ranked.
- `fusion({ k: 60, relevance: 1, fresh: 1, near: 1, salience: 0, few: 0, floor: 0 })`
  combines ranks. Each signal contributes its weight divided by `k + place`.
  `relevance` counts channel ranks, `fresh` favors retained entries and `near` fewer hops.
  Pass an object to [weigh channels separately](#count-words-more-than-meaning).
  `salience` favors novelty and `few` fewer ties. Both hurt in the original measurements.
- `product({ hop: 0.5, salience: 0, floor: 0.02 })` multiplies relevance by retention,
  a novelty factor and `hop` raised to the number of hops.
- `blend(one, other, { k: 60, weights: [1, 1], floor: 0 })` combines the ranks from
  two functions. A missing candidate ranks last in that function.
- `floor` drops scores below a fraction of the best. Use a value from 0 up to
  but excluding 1. Fusion scores can be close together.

An `'authoritative'` entry never fades. Recall considers it even without a match.
It appears in full **after** ordinary results, regardless of its `score`. By default,
direct ordinary matches can keep half the page (rounded down). At limit 1 a direct
ordinary match beats an unmatched authoritative entry. `reserve: 0` excludes authoritative
items from the page. `Infinity` lets them take the whole page. To get every current rule,
use `memory.entries({ taskKey, validity: 'current', where: e => e.grade === 'authoritative' })`.

### Count words more than meaning

People who search for something they once said often remember its exact words. By default an
entry that is somewhat alike in both words and meaning can rank above one that holds the words.
`lookup(options)` accepts the options of `fusion`, so you can weigh the channels.

```js
import { lookup, openMemory } from 'lyntai'

// Stand-in vectors: only the last two are about a car.
const embedder = {
  model: 'demo-v1',
  embed: async texts => texts.map(text => [/car|vehicle/i.test(text) ? 1 : 0, 0.1]),
}
const memory = openMemory(':memory:', {
  embedder,
  lenses: { exact: lookup({ relevance: { words: 2 } }) },
})
const here = { taskKey: 'home', scope: 'notes' }
for (const content of ['Blue, blue.', 'The car is blue, and much more is said of it here.', 'A car.']) {
  await memory.remember({ ...here, content })
}
const query = { taskKey: 'home', query: 'blue vehicle' }
const even = await memory.recall({ ...query, lens: 'lookup' })
const exact = await memory.recall({ ...query, lens: 'exact' })
console.log(even.items[0].headline) // The car is blue, and much more is said of it here.
console.log(exact.items[0].headline) // Blue, blue.
memory.close()
```

Use `lenses: { lookup: lookup({ relevance: { words: 2 } }) }` to change every lookup, or
`ranking: usualRanking({ relevance: { words: 2 } })` for ordinary recall and `wander`. Channels
that you don't name count 1. A search fails if you weigh a channel that the memory doesn't have.
A lower `k` gives the first places more say. **Nothing here is a recommended value.** Try your own searches.

## Configure an archive or a project

In the archive, promote the exact identifier `D123` over a longer code that also
matches the search words. In the project, let notes fade with time and keep promises
at full strength.

```js
import {
  byCalendar, fusion, identifiers, openMemory, paced, powerLaw, usualChannels,
} from 'lyntai'

const archive = openMemory(':memory:', {
  channels: [...usualChannels(), identifiers()],
  ranking: fusion({ fresh: 0, near: 0 }),
  learning: { recall: false, expand: false },
})
const work = { taskKey: 'work', scope: 'decisions' }
await archive.remember({ ...work, content: 'D123 sets the fee.' })
await archive.remember({ ...work, content: 'D1230 sets the storage fee.' })
const decision = await archive.recall({ taskKey: 'work', query: 'D123 storage fee' })
console.log(decision.items[0].headline) // D123 sets the fee.
archive.close()

let day = 1
const project = openMemory(':memory:', {
  now: () => new Date(Date.UTC(2026, 0, day)),
  aging: byCalendar(),
  forgetting: paced(powerLaw(), entry => entry.kind === 'promise' ? 0 : 1),
})
await project.remember({ ...work, kind: 'promise', content: 'Send the fee.' })
await project.remember({ ...work, content: 'The office takes cash.' })
day = 21
const later = await project.entries({ taskKey: 'work' })
console.log(later.map(item => item.retrievability)) // [1, 0.5]
project.close()
```

### Channels and lenses

A **channel** finds candidates. A **lens** groups search and learning options under
a name such as `lookup`.

`channels` and `linking` each replace the entire array. Spread the usual array to extend it.
Duplicate channel names and competing owners of a tie kind are rejected.

| Channel | Behavior |
| --- | --- |
| `words()` | Searches words and character pairs. Without a query, selects recent entries. |
| `meaning({ most: 20 })` | Finds nearest vectors. Requires `embedder`. Even a poor match can be the nearest. |
| `subjects({ each: 5, among: 256 })` | Scans known subject names and picks recent entries for each name in the query. |
| `identifiers({ most: 8, probe: 200, leads: true })` | Optional. Searches once per identifier such as D123 or README.md. Matches whole names with case preserved and promotes hits. |

`usualChannels()` includes the first three. A custom `Channel` needs `name` and synchronous
`find({ query, vector, model, among, limit, told, prepared, store })`. Return ordered
`{ id, relevance? }[]` within `among`. Support larger limits and `Infinity`.
Pass your matches to `told?(ids)`, best first. It returns the `Set` of those that become
candidates. Entries that ended or that `where` hides aren't in it, and neither are matches past
the size of the pool. If you score matches by place or against the best one, skip the rest.
**The pool keeps its size.** When ended or hidden entries fill places, recall asks again with
a larger `limit` and takes only as many visible matches as it wanted at first.
Optional `prepare(query)` runs asynchronously before the read. Set `embeds: true` to request
a query vector, `leads: true` to promote hits or `most` to cap the initial window.

A `Lens` can override `channels` (a predicate on each channel), `ranking`, `traversal`,
`derived`, `recallHops`, `expandHops` and `learns`. Omitted policies inherit the memory
settings. A lens can only reduce learning. Both built-ins skip `subjects` and start with
zero recall hops. `lookup(options)` uses `usualRanking({ fresh: 0, near: 0, ...options })`, substitutes
originals, disables learning and sets `expandHops` to 0. Opening a derived entry
can still [show its direct sources](api.md#expand-and-walk). `wander()` uses `everything()`
and allows learning on chosen opens only.

### Linking and traversal

```js
import { openMemory } from 'lyntai'

const byPlace = {
  kinds: ['same-place'],
  links({ entry }, read) {
    const value = entry.metadata?.place
    const to = value && read.before({ key: 'place', value })
    return to ? [{ to, kind: 'same-place', back: 'same-place' }] : []
  },
}
const memory = openMemory(':memory:', { linking: [byPlace] })
const shelf = { taskKey: 'home', scope: 'shelf', metadata: { place: 'left' } }
await memory.remember({ ...shelf, content: 'A blue jar.' })
await memory.remember({ ...shelf, content: 'A green plate.', metadata: { place: 'right' } })
const cup = await memory.remember({ ...shelf, content: 'A red cup.' })
const neighbors = await memory.expand(cup.id)
console.log(neighbors.items.map(i => i.headline)) // ['A red cup.', 'A blue jar.']
memory.close()
```

`usualLinking(threadKey)` combines the following policies.

| Factory | Automatic ties |
| --- | --- |
| `bySequence({ connects: false })` | Previous entry in the scope. |
| `byThread(key, { connects: false })` | Previous entry with the same metadata value, across scopes. Included only with `threadKey`. |
| `bySimilarity({ least: 0.6, most: 5, connects: true })` | Nearby vectors in the scope. |
| `bySubject({ most: 3, connects: true })` | Recent entries per shared subject. |

`connects` lets ties slow fading. A custom policy declares `kinds`. Its `links` receives
`{ entry, nearest, subjects }` and a reader with `before`, `about`, `entry`, `ties`
and `near`. Set `waits: true` to run after model results arrive. Return an array of
`{ to, kind?, back?, weight?, connects? }`. Use `kind` for the outgoing direction
and `back` for the reverse. New settings affect future writes. `relink` rebuilds existing
automatic ties without model calls. With vectors it can cost roughly one search per entry.

`byKind(weights = {}, { others: 1, halfLife: 100, together: false, remembered: 0 })`
follows positive weights first, strongest first. Set `others: 0` to follow only named kinds.
`remembered` sets a minimum retrievability. `together` limits all kinds as a group.
`associations()` skips writing order and defaults `together` to true. `everything()`
skips similarity. Both accept the same options. A custom traversal implements
`reads(limit)`, `weigh(tie)` and optionally `follows(entry, retrievability)`.

## Learning and retention

`learning` defaults to `{ recall: true, expand: true, most: Infinity, together: 5,
weight: 1, walked: false }`. Recall resets the age of up to `most` eligible associative
items. It connects the first `together` eligible results in both directions.
Each repeat adds `weight`. With a verdict, only endorsed results learn. Entries with an
end date don't learn. `walked: true` strengthens an existing tie when you follow it
with `via` or a walk's `choose`.

- `inBursts(aging = perWrite(), window = 5000)` discounts consecutive writes within
  5,000 ms. Create one instance per memory. `perWrite()` counts one unit per write,
  `perLength(characters = 200)` counts text length and `byCalendar()` counts elapsed days,
  including idle time. `together(...policies)` adds their advances.
- Fading lowers rank. Only an explicit deletion such as `prune` removes an entry.
  `paced(curve, entry => rate)` scales age. Use 1 for normal speed and 0 to prevent fading.
  `novelty({ weight: 1.5, least: 3 })` needs at least three vector neighbors.
- With the [`powerLaw` defaults](#powerlaw-defaults), using an entry resets its age
  without permanently extending stability. Its difficulty is still updated, so a `gain` you set
  later starts from what was observed. Increasing `gain` can amplify ranking errors.
- A curve of your own implements `past(floor)`, the age in units of stability up to which
  `prune` keeps every entry. `powerLaw` allows for the largest boost from ties and novelty,
  16 times the age with the defaults.
- To fit your own curve, record `onUsed(used, by)` from the start. `by` is `'recall'`
  or `'expand'`. Each record has `id`, prior `retrievability`, `before` (age, stability,
  difficulty, salience, strength and strengthAge), optional `after` and `verified`.
  The memory keeps no usage log. `lookup` doesn't trigger this callback.

## Add models

```js
import { openMemory, subjectsBy } from 'lyntai'

// Both notes are about Mei. The example vectors group car and automobile.
const ask = async ({ system, user }) => JSON.stringify({ subjects: ['Mei'] })
const embedder = {
  model: 'demo-v1',
  async embed(texts, role) {
    return texts.map(text => [/car|automobile/i.test(text) ? 1 : 0, 0.1])
  },
}
const memory = openMemory(':memory:', { embedder, annotate: subjectsBy(ask) })
const here = { taskKey: 'home', scope: 'notes' }
const saved = await memory.remember({ ...here, content: 'Mei has a car.' })
await memory.remember({ ...here, content: 'Mei likes pears.' })
const semantic = await memory.recall({
  taskKey: 'home', query: 'automobile', lens: 'lookup', channels: ['meaning'], limit: 1,
})
console.log(semantic.items[0].id === saved.id) // true
memory.close()
```

Supply `embed(texts, role)` with role `'document'` or `'query'`. Return a promise for one
finite, nonempty vector per input, in order. Keep dimensions consistent. Change `model`
when you change models (for example to `'bge-m3'`). Run `reindex` to fill missing vectors
or rebuild after a change. It can resume after interruption. Run `relink` separately for ties.

`annotate({ content, known, recent })` returns a promise for subject names or
`{ subjects, grade? }`. Without it, different names for one person may stay disconnected.
`subjectsBy(ask, { most: 4, grades: false })` uses an [Ask function](dreaming.md).
Reliable name reuse matters. Enable `grades` to let the model mark a new ungraded entry
authoritative. Isolated and derived writes skip annotation and automatic linking.

Model work starts after commit. Give your clients timeouts. You can defer awaiting
`remember`, but handle rejection and finish before closing. A semantic query waits for
its embedding. Custom channel preparation and verification can add more latency.

## Explain a result

Use `explain: true` to inspect `candidates`. `returned` made the page. `cut` missed
the limit. `budget` missed the character budget. `dropped` means the ranking removed it.
`unanswering` means the judge's `'only'` rule excluded it. `outside` includes entries
outside the requested validity. `sources` means originals stood in for a derived result.
Hidden entries and entries outside the candidate pool may be absent altogether.

`measures.meaning` is similarity on a 0–1 scale. Calibrate a threshold with questions
your memory can't answer. Other channels use their own scales.

`verify: { judge, depth: 4, verdict: 'first' }` is optional. For a text query,
`await judge({ query, found })` receives up to `depth × limit` ordinary candidates with
`id`, `headline`, `content` and `relevance`. Return IDs in order, `[]` for no answer
or `undefined` to abstain. `'first'` promotes them, `'vote'` blends rankings, `'only'`
keeps only selected ordinary results. No judge ships with the package.

`onModelError(error, during)` reports recoverable failures during `embed`, `annotate`,
`verify`, `link`, `find` or `learn`. Other steps can still succeed. Repeat a write to
retry annotation. Errors in functions such as a custom ranking can reject the call.

## Sizes

Set individual fields in `sizes`. Defaults come from `usualSizes`.

| Key | Default | Controls |
| --- | ---: | --- |
| `page` | 10 | Recall limit, update suggestions and expansion fan-out |
| `headline` | 120 | Generated headline length before ellipsis |
| `passage` | 400 | Matching passage length |
| `expand` | Infinity | Expansion character budget |
| `longest` | Infinity | Maximum accepted content length |
| `candidates` | 4 | Initial candidates per requested item |
| `hops` | 2 | Default recall distance and normal expansion cap |
| `nearest` | 12 | Vector neighbors considered on write |
| `alike` | 0.6 | Minimum similarity for update suggestions |
| `recent` | 8 | Recent entries for annotation |
| `known` | 24 | Known subjects for annotation |
| `faded` | 0.05 | Retrievability threshold for counts and pruning |
| `batch` | 32 | Embedding batch size and relinking batch size |

## powerLaw defaults

Pass individual options to `powerLaw(options)`. Without boosts, retention reaches
one half when age equals stability.

| Option | Default | Controls |
| --- | ---: | --- |
| `initialStability` | 20 | Starting stability before the aging policy adjusts it |
| `decay` | -0.5 | Tail exponent. Values closer to zero slow the decline. |
| `tiesBoost` | 0.5 | Strength of the boost from ties |
| `mostBoost` | 4 | Maximum tie multiplier |
| `tiesHalfLife` | 100 | Age units for tie strength to halve |
| `mostSalience` | 4 | Maximum novelty multiplier |
| `gain` | 0 | Permanent stability growth from use |
| `mostStability` | 2,000 | Cap on growth |

Positive `gain` enables FSRS-6 coefficients in `options.laws`. The defaults are
`hard: 0.08`, `held: 0.4`, `spacing: 1.5`, `change: 3.0194`, `back: 0.001` and
`backTo: -4.77`.
