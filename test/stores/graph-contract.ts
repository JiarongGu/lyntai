// What every store of a graph engine has to do, however it keeps its data. A test file calls `graphStoreContract` once for
// each store. No fact may be left out for one of them: an engine relies on all of it.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { ArgumentError, KeyConflictError } from '../../src/core/errors.ts'
import { graphMemory, type GraphMemory } from '../../src/core/graph/engine.ts'
import type { Awaitable } from '../../src/core/models.ts'
import { endOf, isValidAt, type OperationKind, type Reading } from '../../src/core/records.ts'
import {
  validityOf, type GraphExport, type GraphLink, type GraphNode, type GraphNodeImport, type GraphNodeWrite, type GraphPredecessor, type GraphStore, type OperationKey,
  type ReviewWrite,
} from '../../src/core/store.ts'

/** With all that is optional: a store of this package has every part, and a fact fails on one that is missing. */
type Store = Required<GraphStore>

interface Given {
  store: Store
  /** Task of this fact. */
  key: string
  /** Move the store's clock on, in milliseconds. Only for `timed`. */
  pass: (ms: number) => void
}
interface Fact {
  title: string
  isTimed: boolean
  run: (given: Given) => Promise<void>
}

const facts: Fact[] = []
export const graphFacts: readonly Fact[] = facts
const fact = (title: string, run: Fact['run']): void => void facts.push({ title, isTimed: false, run })
/** On a clock that stands still until it is moved. The others run on the real one. */
const timed = (title: string, run: Fact['run']): void => void facts.push({ title, isTimed: true, run })

export interface GraphContractOptions {
  /** Task key of a fact. Defaults to its title. A store that holds data from one run to the next needs a new one each time. */
  key?: (title: string) => string
}

/** Register one test for each fact. `open` returns an empty store, or one where the task keys are new. */
export function graphStoreContract(name: string, open: (now: () => Date) => Awaitable<GraphStore>, options: GraphContractOptions = {}): void {
  for (const { title, isTimed, run } of facts) test(`${name}: ${title}`, async () => {
    let at = Date.UTC(2026, 6, 18, 12)
    const store = await open(isTimed ? () => new Date(at) : () => new Date())
    try {
      await run({ store: store as Store, key: options.key?.(title) ?? title, pass: (ms) => { at += ms } })
    } finally {
      await store.close?.()
    }
  })
}

const day = 24 * 60 * 60 * 1000
const stability = 7
const utc = (year: number, month: number): Date => new Date(Date.UTC(year, month - 1))
const [jan, mar, jun] = [utc(2026, 1), utc(2026, 3), utc(2026, 6)]
const after = (at: Date, ms: number): Date => new Date(at.getTime() + ms)

const write = (engine: string, taskKey: string, content: string, more: Partial<GraphNodeWrite> = {}): GraphNodeWrite =>
  ({ engine, taskKey, scope: 's', headline: content, content, grade: 'associative', initialStability: stability, advance: 1, ...more })

/** Age what an engine holds by writing something else in another scope. */
async function crowd(store: Store, engine: string, key: string, writes: number): Promise<void> {
  for (let i = 0; i < writes; i++) await store.upsert(write(engine, key, `filler ${i}`, { scope: 'filler' }))
}
const crowdAtOnce = (store: Store, engine: string, key: string, advance: number): Awaitable<number> =>
  store.upsert(write(engine, key, 'one large filler', { scope: 'filler', advance }))

const link = (store: Store, engine: string, from: number, to: number, kind: string | undefined, weight: number, symmetric = false): Awaitable<void> =>
  store.linkMany(engine, [{ from, to, ...(kind !== undefined && { kind }), weight, symmetric }])
const around = (store: Store, engine: string, key: string, ids: number[], limitPerKind = 10): ReturnType<Store['neighbours']> =>
  store.neighbours(engine, key, { ids, limitPerKind })

async function held(store: Store, engine: string, id: number): Promise<GraphNode> {
  const node = await store.get(engine, id)
  assert.ok(node, `the store no longer has ${id}`)
  return node
}
const contents = (nodes: readonly GraphNode[]): string[] => nodes.map((n) => n.content)
const idsOf = (nodes: readonly { id: number }[]): number[] => nodes.map((n) => n.id)

function only<T>(items: readonly T[], is: (item: T) => boolean = () => true): T {
  const found = items.filter(is)
  assert.equal(found.length, 1, `there should be one, and there are ${found.length} among ${items.length}`)
  return found[0]!
}
function close(actual: number | undefined, expected: number, digits = 6): void {
  assert.ok(actual !== undefined && Math.abs(actual - expected) < 0.5 * 10 ** -digits, `${actual} should be ${expected} to ${digits} digits`)
}
const refused = (call: () => unknown, error: new (...args: never[]) => Error): Promise<void> => assert.rejects(async () => call(), error)

// ——— what a query finds ———

fact('a write naming no engine is refused', async ({ store, key }) => {
  await refused(() => store.upsert(write(undefined as unknown as string, key, 'no engine')), ArgumentError)
  assert.deepEqual(await store.seed('e', key, 's', 'engine', 10), [])
})

fact('an entry is found by a part of a single word', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the deploy pipeline requires manual approval'))
  await store.upsert(write('e', key, 'rollbacks must page the on-call'))
  assert.match(only(await store.seed('e', key, 's', 'pipeline', 10)).content, /manual approval/)
})

fact('a short cue folds case beyond ASCII', async ({ store, key }) => {
  await store.upsert(write('e', key, 'да, конечно'))
  await store.upsert(write('e', key, 'unrelated entry'))
  assert.deepEqual(contents(await store.seed('e', key, 's', 'Да', 10)), ['да, конечно'])
})

fact('seeding matches any term of a query of several words', async ({ store, key }) => {
  await store.upsert(write('e', key, "the user's spouse is Alice"))
  await store.upsert(write('e', key, 'rollbacks must page the on-call'))
  assert.ok(contents(await store.seed('e', key, 's', 'what is the spouse called', 10)).includes("the user's spouse is Alice"))
})

fact('seeding ignores punctuation at the edge of a word', async ({ store, key }) => {
  await store.upsert(write('e', key, 'my spouse is Alice'))
  await store.upsert(write('e', key, 'rollbacks must page the on-call'))
  assert.ok(contents(await store.seed('e', key, 's', 'Who is the spouse?', 10)).includes('my spouse is Alice'))
})

fact('seeding matches a Chinese query without spaces', async ({ store, key }) => {
  await store.upsert(write('e', key, '用户的配偶是爱丽丝'))
  await store.upsert(write('e', key, '回滚必须通知值班人员'))
  const hits = contents(await store.seed('e', key, 's', '爱丽丝是谁', 10))
  assert.ok(hits.includes('用户的配偶是爱丽丝'))
  assert.ok(!hits.includes('回滚必须通知值班人员'))
})

fact('seeding matches a Chinese word of two characters', async ({ store, key }) => {
  await store.upsert(write('e', key, '我的配偶是爱丽丝'))
  await store.upsert(write('e', key, '回滚必须通知值班人员'))
  // These two share 配偶 alone, which is shorter than anything a trigram index holds.
  const hits = contents(await store.seed('e', key, 's', '配偶叫什么名字', 10))
  assert.ok(hits.includes('我的配偶是爱丽丝'))
  assert.ok(!hits.includes('回滚必须通知值班人员'))
})

fact('seeding a query of short words finds an entry holding one as well as the one with the phrase', async ({ store, key }) => {
  await store.upsert(write('e', key, '配偶 客户 备注'))
  await store.upsert(write('e', key, '客户资料'))
  const matched = contents((await store.seed('e', key, 's', '配偶 客户', 10)).filter((n) => n.matched))
  assert.ok(matched.includes('配偶 客户 备注'))
  assert.ok(matched.includes('客户资料'))
})

// ——— subjects ———

fact('subjects round trip and are scoped to their task', async ({ store, key }) => {
  const mine = await store.upsert(write('e', key, 'a fact about the owner'))
  const theirs = await store.upsert(write('e', `${key}-other`, "someone else's fact"))
  await store.recordSubjects('e', mine, ['owner'])
  await store.recordSubjects('e', theirs, ['owner'])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'owner', 10), [mine])
  assert.deepEqual(await store.nodesBySubject('e', `${key}-other`, 's', 'owner', 10), [theirs])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'nobody', 10), [])
})

fact('recording subjects replaces the previous set', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact whose annotation changes'))
  await store.recordSubjects('e', id, ['first'])
  await store.recordSubjects('e', id, ['second'])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'first', 10), [])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'second', 10), [id])
  await store.recordSubjects('e', id, [])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'second', 10), [])
})

fact('racing recordings of one entry leave exactly one set', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact two annotators describe at once'))
  for (let round = 0; round < 40; round++) {
    await Promise.all(['left', 'right'].map(async (subject) => store.recordSubjects('e', id, [subject])))
    const left = await store.nodesBySubject('e', key, 's', 'left', 10)
    const right = await store.nodesBySubject('e', key, 's', 'right', 10)
    assert.equal(left.length + right.length, 1)
  }
})

fact('subjects match in any case, and with blanks around them on either side', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact'))
  await store.recordSubjects('e', id, ['Spouse'])
  for (const asked of ['spouse', 'SPOUSE', '  spouse\t']) assert.deepEqual(await store.nodesBySubject('e', key, 's', asked, 10), [id], asked)
  const padded = await store.upsert(write('e', key, 'a second fact'))
  await store.recordSubjects('e', padded, ['  Client  '])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'client', 10), [padded])
})

fact('deleting an entry takes its subjects with it', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact that will be deleted'))
  await store.recordSubjects('e', id, ['owner'])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'owner', 10), [id])
  await store.delete('e', [id])
  assert.deepEqual(await store.nodesBySubject('e', key, 's', 'owner', 10), [])
  // The other reader may not join the entries, so it is the one to show a subject left behind.
  assert.ok(!(await store.knownSubjects('e', key, 's', 50)).includes('owner'))
})

fact('tied subjects are ordered and cut by byte', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact with two handles'))
  // A collation of any language puts é beside e, before z.
  await store.recordSubjects('e', id, ['zeta', 'état'])
  assert.deepEqual(await store.knownSubjects('e', key, 's', 10), ['zeta', 'état'])
  assert.deepEqual(await store.knownSubjects('e', key, 's', 1), ['zeta'])
})

fact("subjects on another engine's entry are not recorded", async ({ store, key }) => {
  const theirs = await store.upsert(write('e1', key, 'a fact owned by e1'))
  await store.recordSubjects('e2', theirs, ['owner'])
  assert.deepEqual(await store.knownSubjects('e2', key, 's', 10), [])
  assert.deepEqual(await store.nodesBySubject('e2', key, 's', 'owner', 10), [])
})

// ——— whose entries, and how an entry fades ———

fact('a link to a deleted entry is skipped, and the rest of the batch is written', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'the node that stays'))
  const b = await store.upsert(write('e', key, 'its live neighbour'))
  const gone = await store.upsert(write('e', key, 'a node pruned mid-write'))
  await store.delete('e', [gone])
  await link(store, 'e', a, gone, 'k', 1, true)
  await store.linkMany('e', [{ from: gone, to: a, kind: 'k', weight: 1, symmetric: false }, { from: a, to: b, kind: 'k', weight: 1, symmetric: false }])
  assert.equal((await held(store, 'e', a)).degree, 1)
  assert.deepEqual((await around(store, 'e', key, [a])).map((n) => n.node.id), [b])
})

fact('storing identical content refreshes an entry rather than adding another', async ({ store, key }) => {
  const first = await store.upsert(write('e', key, 'one fact'))
  assert.equal(await store.upsert(write('e', key, 'one fact')), first)
  assert.equal((await store.seed('e', key, 's', undefined, 10)).length, 1)
})

fact('engines are isolated from one another', async ({ store, key }) => {
  await store.upsert(write('engine-a', key, 'belongs to a'))
  await store.upsert(write('engine-b', key, 'belongs to b'))
  assert.deepEqual(contents(await store.seed('engine-a', key, 's', undefined, 10)), ['belongs to a'])
})

fact("a busy engine does not age a quiet one's memories", async ({ store, key }) => {
  await store.upsert(write('quiet', key, 'a fact nobody disturbs'))
  await crowdAtOnce(store, 'busy', key, 200)
  assert.equal(only(await store.seed('quiet', key, 's', undefined, 10)).age, 0)
})

fact('seeding never leaves out a faint entry, and says how faint it is', async ({ store, key }) => {
  await store.upsert(write('e', key, 'a note nobody has used in a long time'))
  await store.upsert(write('e', key, 'an exact fact', { grade: 'authoritative' }))
  await crowdAtOnce(store, 'e', key, 5000)
  const hits = await store.seed('e', key, 's', undefined, 10)
  assert.ok(contents(hits).includes('an exact fact'))
  assert.ok(only(hits, (n) => n.content.includes('long time')).age > 4000)
})

const kestrel = { headline: 'kestrel deployment notes', content: 'the service listens on port 5001 behind a reverse proxy' }

fact('a word that only the headline has is matched', async ({ store, key }) => {
  await store.upsert(write('e', key, kestrel.content, kestrel))
  assert.ok(contents(await store.seed('e', key, 's', 'kestrel', 10)).includes(kestrel.content))
})

fact('a word of the content is matched', async ({ store, key }) => {
  await store.upsert(write('e', key, kestrel.content, kestrel))
  assert.ok(contents(await store.seed('e', key, 's', 'proxy', 10)).includes(kestrel.content))
})

// ——— exact facts ———

fact('seeding admits an authoritative entry that the query does not match', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the user is vegetarian', { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'restaurant bookings need confirming'))
  const hits = contents(await store.seed('e', key, 's', 'restaurant', 10))
  assert.ok(hits.includes('the user is vegetarian'))
  assert.ok(hits.includes('restaurant bookings need confirming'))
})

fact('an exact fact that was admitted without a match reports no relevance', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the user is vegetarian', { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'restaurant bookings need confirming'))
  const hits = await store.seed('e', key, 's', 'restaurant', 10)
  close(only(hits, (n) => n.content === 'the user is vegetarian').relevance, 0)
  assert.ok(only(hits, (n) => n.content === 'restaurant bookings need confirming').relevance > 0, 'and what did match keeps its own')
})

fact('an exact fact that was admitted without a match reports no relevance for a short query either', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the user is vegetarian', { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'ab testing notes'))
  const hits = await store.seed('e', key, 's', 'ab', 10)
  close(only(hits, (n) => n.content === 'the user is vegetarian').relevance, 0)
  assert.ok(only(hits, (n) => n.content === 'ab testing notes').relevance > 0, 'and what did match keeps its own')
})

fact('a fetch by ID reports that nobody asked', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a fact fetched by its id'))
  const node = await held(store, 'e', id)
  assert.equal(node.relevance, 0)
  assert.equal(node.matched, undefined)
})

fact('a seed without a query reports every entry matched', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the first note'))
  await store.upsert(write('e', key, 'the second note', { grade: 'authoritative' }))
  assert.deepEqual((await store.seed('e', key, 's', undefined, 10)).map((n) => n.matched), [true, true])
})

fact('a seed reports which entries the query matched', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the user is vegetarian', { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'restaurant ab bookings need confirming'))
  for (const query of ['restaurant', 'ab']) {
    const hits = await store.seed('e', key, 's', query, 10)
    assert.equal(only(hits, (n) => n.content === 'the user is vegetarian').matched, false, query)
    assert.equal(only(hits, (n) => n.content.startsWith('restaurant')).matched, true, query)
  }
})

fact('a limit of zero or less returns nothing', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'an ab note about recall'))
  const b = await store.upsert(write('e', key, 'its neighbour', { grade: 'authoritative' }))
  await link(store, 'e', a, b, 'k', 1, true)
  for (const limit of [0, -1]) {
    for (const query of [undefined, 'recall', 'ab']) assert.deepEqual(await store.seed('e', key, 's', query, limit), [], `${query} ${limit}`)
    assert.deepEqual(await around(store, 'e', key, [a], limit), [])
  }
})

fact('under the limit, more matched terms beat recency', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the deploy pipeline requires manual approval'))
  await store.upsert(write('e', key, 'the pipeline is unrelated to this'))
  assert.match(only(await store.seed('e', key, 's', 'deploy pipeline', 1)).content, /manual approval/)
})

fact('seeding admits a long quiet exact fact over fresher material', async ({ store, key }) => {
  await store.upsert(write('e', key, "the user's spouse is Alice", { grade: 'authoritative' }))
  for (let i = 0; i < 60; i++) await store.upsert(write('e', key, `fresher note ${i}`))
  const hits = await store.seed('e', key, 's', undefined, 10)
  assert.equal(hits.length, 10)
  assert.ok(contents(hits).includes("the user's spouse is Alice"))
})

fact('seeding cannot admit more exact facts than the limit', async ({ store, key }) => {
  for (let i = 0; i < 8; i++) await store.upsert(write('e', key, `an exact fact numbered ${i}`, { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'the meeting notes need filing'))
  await store.upsert(write('e', key, 'the meeting ran long'))
  assert.deepEqual((await store.seed('e', key, 's', 'meeting', 5)).map((n) => n.grade), Array(5).fill('authoritative'))
})

fact('an exact fact that matches survives a page of ones that do not', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the meeting room is booked on fridays', { grade: 'authoritative' }))
  for (let i = 0; i < 4; i++) await store.upsert(write('e', key, `an exact fact numbered ${i}`, { grade: 'authoritative' }))
  await store.upsert(write('e', key, 'the meeting notes need filing'))
  await store.upsert(write('e', key, 'the meeting ran long'))
  const hits = await store.seed('e', key, 's', 'meeting', 3)
  assert.deepEqual(hits.map((n) => n.grade), Array(3).fill('authoritative'))
  assert.equal(hits[0]!.content, 'the meeting room is booked on fridays')
  assert.equal(hits[0]!.matched, true)
  assert.ok(hits[0]!.relevance > 0)
})

fact('an exact fact that matches weakly is still reported matched', async ({ store, key }) => {
  await store.upsert(write('e', key, 'quarterly planning covers the budget, the hiring plan, the office move, the vendor review, the release calendar, the security audit and, near the end, one meeting', { grade: 'authoritative' }))
  for (let i = 0; i < 3; i++) await store.upsert(write('e', key, `meeting meeting meeting ${i}`))
  const hits = await store.seed('e', key, 's', 'meeting', 3)
  assert.equal(hits.length, 3)
  assert.equal(hits[0]!.grade, 'authoritative')
  assert.equal(hits[0]!.matched, true)
  assert.ok(hits[0]!.relevance > 0)
})

// ——— signals ———

fact('signals round trip', async ({ store, key }) => {
  const signals = { salience: 2.5, negative: -1.25, 'very.small': 0.000001, 'unicode-名前': 3 }
  await store.upsert(write('e', key, 'signals ride along', { headline: 'h', signals }))
  const node = only(await store.seed('e', key, 's', undefined, 10))
  assert.equal(Object.keys(node.signals).length, 4)
  for (const [name, value] of Object.entries(signals)) close(node.signals[name], value, 9)
})

fact('an entry with no signals reads back empty ones', async ({ store, key }) => {
  await store.upsert(write('e', key, 'no signals here', { headline: 'h' }))
  assert.deepEqual(Object.keys(only(await store.seed('e', key, 's', undefined, 10)).signals), [])
})

fact('seeding admits a long quiet salient entry over fresher material', async ({ store, key }) => {
  await store.upsert(write('e', key, 'a salient note nobody has used in a long time', { headline: 'a salient note', signals: { salience: 5 } }))
  for (let i = 0; i < 60; i++) await store.upsert(write('e', key, `fresher note ${i}`))
  const hits = await store.seed('e', key, 's', undefined, 10)
  assert.equal(hits.length, 10)
  assert.ok(contents(hits).includes('a salient note nobody has used in a long time'))
})

fact('seeding takes a salience that is no number as the neutral one', async ({ store, key }) => {
  await store.upsert(write('e', key, 'a genuinely salient note', { headline: 'h', signals: { salience: 5 } }))
  for (let i = 0; i < 12; i++) await store.upsert(write('e', key, `fresher note ${i}`))
  // Written last: as a neutral one it comes second, which shows both a NaN sorted below all others and one sorted above.
  await store.upsert(write('e', key, 'a non-finite judgement', { headline: 'h', signals: { salience: NaN } }))
  const hits = contents(await store.seed('e', key, 's', undefined, 5))
  assert.ok(hits.includes('a non-finite judgement'))
  assert.ok(hits.indexOf('a genuinely salient note') < hits.indexOf('a non-finite judgement'), hits.join(' | '))
})

fact('seeding takes a salience below the neutral one as the neutral one', async ({ store, key }) => {
  for (let i = 0; i < 12; i++) await store.upsert(write('e', key, `fresher note ${i}`))
  await store.upsert(write('e', key, 'a half-judged note', { headline: 'h', signals: { salience: 0.5 } }))
  assert.equal((await store.seed('e', key, 's', undefined, 5))[0]!.content, 'a half-judged note')
})

fact('remembering again with no signals keeps the ones there are', async ({ store, key }) => {
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', signals: { salience: 5 } }))
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', signals: {} }))
  close(only(await store.seed('e', key, 's', undefined, 10)).signals.salience, 5, 9)
})

fact('remembering again with new signals replaces the ones there are', async ({ store, key }) => {
  await store.upsert(write('e', key, 'rejudged fact', { headline: 'h', signals: { salience: 5 } }))
  await store.upsert(write('e', key, 'rejudged fact', { headline: 'h', signals: { salience: 2 } }))
  close(only(await store.seed('e', key, 's', undefined, 10)).signals.salience, 2, 9)
})

// ——— which policy computed it ———

fact('provenance round trips', async ({ store, key }) => {
  await store.upsert(write('e', key, 'provenance rides along', { headline: 'h', signals: { salience: 2 }, provenanceRetrievability: 0x2, provenanceSalience: 0x1 }))
  const node = only(await store.seed('e', key, 's', undefined, 10))
  assert.equal(node.provenanceRetrievability, 0x2)
  assert.equal(node.provenanceSalience, 0x1)
})

fact('a policy in bit 62 can share an integer with a low bit through writes and reviews', async ({ store, key }) => {
  const high = 1n << 62n
  const id = await store.upsert(write(key, key, 'a high bit', { provenanceRetrievability: high, provenanceSalience: high + 1n, signals: { salience: 1 } }))
  const node = await held(store, key, id)
  assert.equal(node.provenanceSalience, high + 1n)
  assert.equal(node.provenanceRetrievability, high)
  await store.touch(key, [{ id, stability: 5, provenanceRetrievability: high + 3n }])
  assert.equal((await held(store, key, id)).provenanceRetrievability, high + 3n)
  await store.recordReviews(key, [review(id, { provenanceRetrievability: high + 7n })], 10)
  assert.equal(only(await store.reviews(key)).provenanceRetrievability, high + 7n)
})

fact('an entry with no provenance reads back as none', async ({ store, key }) => {
  await store.upsert(write('e', key, 'no provenance here'))
  const node = only(await store.seed('e', key, 's', undefined, 10))
  assert.equal(node.provenanceRetrievability, 0)
  assert.equal(node.provenanceSalience, 0)
})

fact('plainly remembering again leaves the provenance of the retrievability', async ({ store, key }) => {
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', provenanceRetrievability: 0x1 }))
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', provenanceRetrievability: 0x2 }))
  assert.equal(only(await store.seed('e', key, 's', undefined, 10)).provenanceRetrievability, 0x1)
})

fact('remembering again with no signals keeps the provenance of the salience', async ({ store, key }) => {
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', signals: { salience: 5 }, provenanceSalience: 0x1 }))
  await store.upsert(write('e', key, 'reinforced fact', { headline: 'h', signals: {}, provenanceSalience: 0x2 }))
  assert.equal(only(await store.seed('e', key, 's', undefined, 10)).provenanceSalience, 0x1)
})

fact('remembering again with new signals replaces the provenance of the salience', async ({ store, key }) => {
  await store.upsert(write('e', key, 'rejudged fact', { headline: 'h', signals: { salience: 5 }, provenanceSalience: 0x1 }))
  await store.upsert(write('e', key, 'rejudged fact', { headline: 'h', signals: { salience: 2 }, provenanceSalience: 0x2 }))
  assert.equal(only(await store.seed('e', key, 's', undefined, 10)).provenanceSalience, 0x2)
})

fact('a touch updates the provenance of the retrievability', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'reinforced', { headline: 'h', provenanceRetrievability: 0x1 }))
  await crowd(store, 'e', key, 3)
  await store.touch('e', [{ id, stability: 10.5, provenanceRetrievability: 0x2 }])
  assert.equal((await held(store, 'e', id)).provenanceRetrievability, 0x2)
})

// ——— difficulty ———

fact('the difficulty of a new entry comes from its signal', async ({ store, key }) => {
  await store.upsert(write('e', key, 'a judged-difficult note', { headline: 'h', signals: { difficulty: 7 } }))
  close(only(await store.seed('e', key, 's', undefined, 10)).difficulty, 7, 9)
})

fact('an entry with no difficulty signal reads back the neutral one', async ({ store, key }) => {
  await store.upsert(write('e', key, 'no difficulty judged here'))
  close(only(await store.seed('e', key, 's', undefined, 10)).difficulty, 5, 9)
})

fact('remembering again with no signals keeps the difficulty', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a difficulty-tracked fact', { headline: 'h', signals: { difficulty: 8 } }))
  await store.touch('e', [{ id, stability, provenanceRetrievability: 0, difficulty: 3.5 }])
  await store.upsert(write('e', key, 'a difficulty-tracked fact', { headline: 'h', signals: {} }))
  close(only(await store.seed('e', key, 's', undefined, 10)).difficulty, 3.5, 9)
})

fact('remembering again with another signal leaves the difficulty', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a difficulty-tracked fact', { headline: 'h', signals: { difficulty: 8 } }))
  await store.touch('e', [{ id, stability, provenanceRetrievability: 0, difficulty: 3.5 }])
  await store.upsert(write('e', key, 'a difficulty-tracked fact', { headline: 'h', signals: { salience: 2 } }))
  close(only(await store.seed('e', key, 's', undefined, 10)).difficulty, 3.5, 9)
})

fact('remembering again with a new difficulty signal replaces the difficulty', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a rejudged fact', { headline: 'h', signals: { difficulty: 8 } }))
  await store.touch('e', [{ id, stability, provenanceRetrievability: 0, difficulty: 2 }])
  await store.upsert(write('e', key, 'a rejudged fact', { headline: 'h', signals: { difficulty: 4 } }))
  close(only(await store.seed('e', key, 's', undefined, 10)).difficulty, 4, 9)
})

fact('a touch updates the difficulty', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'reinforced'))
  await crowd(store, 'e', key, 3)
  await store.touch('e', [{ id, stability: 10.5, provenanceRetrievability: 0, difficulty: 6.25 }])
  close((await held(store, 'e', id)).difficulty, 6.25, 9)
})

fact('a difficulty signal that is out of range is clamped, and one that is no number is the neutral one', async ({ store, key }) => {
  await store.upsert(write('e', key, 'an absurdly hard note', { headline: 'h', signals: { difficulty: 1e9 } }))
  await store.upsert(write('e', key, 'a negative-difficulty note', { headline: 'h', signals: { difficulty: -5 } }))
  await store.upsert(write('e', key, 'a non-finite judgement', { headline: 'h', signals: { difficulty: NaN } }))
  const hits = await store.seed('e', key, 's', undefined, 10)
  close(only(hits, (n) => n.content === 'an absurdly hard note').difficulty, 10, 9)
  close(only(hits, (n) => n.content === 'a negative-difficulty note').difficulty, 1, 9)
  close(only(hits, (n) => n.content === 'a non-finite judgement').difficulty, 5, 9)
})

// ——— age ———

fact('a bigger write ages more', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the entry being crowded'))
  await store.upsert(write('e', key, 'one very large document', { advance: 40 }))
  close(only(await store.seed('e', key, 's', 'crowded', 10)).age, 40)
})

fact('the ordinal age counts the writes since the last use, however large', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the entry being crowded'))
  await store.upsert(write('e', key, 'one very large document', { advance: 40 }))
  close(only(await store.seed('e', key, 's', 'crowded', 10)).ages.ordinal, 1)
})

fact('the volume age counts the characters written since the last use', async ({ store, key }) => {
  await store.upsert(write('e', key, 'the entry being crowded'))
  const document = 'a document of a known, exact length'
  await store.upsert(write('e', key, document))
  close(only(await store.seed('e', key, 's', 'crowded', 10)).ages.volume, document.length)
})

timed('the elapsed age moves on by the time between writes', async ({ store, key, pass }) => {
  await store.upsert(write('e', key, 'the entry being aged'))
  pass(3 * day)
  await store.upsert(write('e', key, 'a later write'))
  close(only(await store.seed('e', key, 's', 'aged', 10)).ages.elapsedDays, 3)
})

timed('the elapsed age of a link moves on by the time since it was strengthened', async ({ store, key, pass }) => {
  const a = await store.upsert(write('e', key, 'the connected entry being aged'))
  const b = await store.upsert(write('e', key, 'its neighbour across the edge'))
  await link(store, 'e', a, b, undefined, 1, true)
  pass(3 * day)
  await store.upsert(write('e', key, 'a later unrelated write'))
  close((await held(store, 'e', a)).strengthAges.elapsedDays, 3)
  close(only(await around(store, 'e', key, [a])).ages.elapsedDays, 3)
})

fact('a quiet engine does not age by any of the three measures', async ({ store, key }) => {
  await store.upsert(write('quiet', key, 'a fact nobody disturbs'))
  await crowd(store, 'busy', key, 3)
  const { ages } = only(await store.seed('quiet', key, 's', undefined, 10))
  for (const age of [ages.ordinal, ages.volume, ages.elapsedDays]) close(age, 0)
})

fact('a touch records the reinforcement', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'reinforced'))
  await crowd(store, 'e', key, 3)
  await store.touch('e', [{ id, stability: 10.5 }])
  const node = await held(store, 'e', id)
  close(node.stability, 10.5)
  assert.equal(node.recallCount, 1)
  assert.equal(node.age, 0)
})

fact('a touch does not move the position on', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'the touched one'))
  const other = await store.upsert(write('e', key, 'the untouched one'))
  const before = (await held(store, 'e', other)).age
  await store.touch('e', [{ id, stability: 10 }])
  assert.equal((await held(store, 'e', other)).age, before)
})

fact('a touch resets all three measures together with the position', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'reinforced'))
  await crowd(store, 'e', key, 3)
  await store.touch('e', [{ id, stability: 10.5 }])
  const { ages } = await held(store, 'e', id)
  for (const age of [ages.ordinal, ages.volume, ages.elapsedDays]) close(age, 0)
})

fact('a touch does not move any of the three measures on', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'the touched one'))
  const other = await store.upsert(write('e', key, 'the untouched one'))
  const before = (await held(store, 'e', other)).ages
  await store.touch('e', [{ id, stability: 10 }])
  const now = (await held(store, 'e', other)).ages
  close(now.ordinal, before.ordinal)
  close(now.volume, before.volume)
  close(now.elapsedDays, before.elapsedDays)
})

// ——— links ———

fact('linked entries are reached as neighbors', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, undefined, 1, true)
  assert.equal(only(await around(store, 'e', key, [a])).node.id, b)
})

fact('linking the same pair again strengthens the link', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, undefined, 1)
  await link(store, 'e', a, b, undefined, 1)
  close(only(await around(store, 'e', key, [a])).weight, 2)
})

fact('two kinds of link between one pair come back as two rows', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, 'k1', 1)
  await link(store, 'e', a, b, 'k2', 3)
  const rows = await around(store, 'e', key, [a])
  assert.deepEqual(rows.map((r) => [r.kind, r.weight, r.from, r.node.id]).sort(), [['k1', 1, a, b], ['k2', 3, a, b]])
})

async function linkedTwice(store: Store, key: string): Promise<number> {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, 'k1', 1)
  await link(store, 'e', a, b, 'k2', 1)
  return a
}

fact('a filter by kind returns only these kinds', async ({ store, key }) => {
  const a = await linkedTwice(store, key)
  assert.deepEqual((await store.neighbours('e', key, { ids: [a], limitPerKind: 10, includedKinds: ['k1'] })).map((r) => r.kind), ['k1'])
})

fact('an excluded kind is never returned', async ({ store, key }) => {
  const a = await linkedTwice(store, key)
  assert.deepEqual((await store.neighbours('e', key, { ids: [a], limitPerKind: 10, excludedKinds: ['k2'] })).map((r) => r.kind), ['k1'])
})

fact('the limit applies to each kind', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'hub'))
  for (let i = 0; i < 5; i++) await link(store, 'e', a, await store.upsert(write('e', key, `many ${i}`)), 'many', 1)
  await link(store, 'e', a, await store.upsert(write('e', key, 'the one')), 'one', 1)
  const kinds = (await around(store, 'e', key, [a], 2)).map((r) => r.kind)
  assert.deepEqual(kinds.sort(), ['many', 'many', 'one'])
})

fact('the limit for all kinds together keeps the heaviest', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'hub'))
  for (let i = 1; i <= 20; i++) await link(store, 'e', a, await store.upsert(write('e', key, `leaf ${i}`)), `kind${i}`, i)
  const rows = await store.neighbours('e', key, { ids: [a], limitPerKind: 10, maxNeighbours: 5 })
  assert.deepEqual(rows.map((r) => r.weight), [20, 19, 18, 17, 16])
})

fact('a neighbor reports the entry it was reached from', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  const c = await store.upsert(write('e', key, 'gamma'))
  await link(store, 'e', a, b, 'k', 1)
  await link(store, 'e', c, b, 'k', 2)
  const row = only(await around(store, 'e', key, [a, c]))
  assert.deepEqual([row.node.id, row.from, row.weight], [b, c, 2])
})

fact('neighbors never come from another task', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const across = await store.upsert(write('e', `${key}-other`, 'beta'))
  const inside = await store.upsert(write('e', key, 'gamma'))
  await link(store, 'e', a, across, 'k', 5)
  await link(store, 'e', a, inside, 'k', 1)
  assert.deepEqual((await around(store, 'e', key, [a], 1)).map((r) => r.node.id), [inside], 'nor do they take a place under the limit')
})

fact('removing links by kind leaves the other kinds', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  const c = await store.upsert(write('e', key, 'gamma'))
  await link(store, 'e', a, b, 'k1', 1)
  await link(store, 'e', a, b, 'k2', 1)
  await link(store, 'e', a, c, 'k1', 1, true)
  assert.equal(await store.removeEdges('e', key, undefined, ['k1']), 3)
  assert.deepEqual((await around(store, 'e', key, [a, c])).map((r) => [r.kind, r.node.id]), [['k2', b]])
})

fact('removing links never reaches another task', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  const x = await store.upsert(write('e', `${key}-other`, 'alpha'))
  const y = await store.upsert(write('e', `${key}-other`, 'beta'))
  await link(store, 'e', a, b, 'k', 1)
  await link(store, 'e', x, y, 'k', 1)
  assert.equal(await store.removeEdges('e', key, undefined, ['k']), 1)
  assert.deepEqual((await around(store, 'e', `${key}-other`, [x])).map((r) => r.node.id), [y])
})

// ——— the entry before ———

fact('the preceding entry is the one with the highest ID below, in its scope', async ({ store, key }) => {
  const first = await store.upsert(write('e', key, 'first'))
  await store.upsert(write('e', key, 'elsewhere', { scope: 'other' }))
  const third = await store.upsert(write('e', key, 'third'))
  const fourth = await store.upsert(write('e', key, 'fourth'))
  assert.equal((await store.preceding('e', key, { beforeId: fourth, scope: 's' }))?.id, third)
  assert.equal((await store.preceding('e', key, { beforeId: third, scope: 's' }))?.id, first)
  assert.equal(await store.preceding('e', key, { beforeId: first, scope: 's' }), undefined)
  assert.equal(await store.preceding('e', `${key}-other`, { beforeId: fourth }), undefined)
})

const threaded = async (store: Store, key: string, content: string, thread: string): Promise<number> => store.upsert(write('e', key, content, { metadata: { thread } }))
const inThread = (beforeId: number, thread: string) => ({ beforeId, metadataKey: 'thread', metadataValue: thread })

fact('the preceding entry by metadata skips other values', async ({ store, key }) => {
  const a1 = await threaded(store, key, 'a1', 'a')
  const b1 = await threaded(store, key, 'b1', 'b')
  const a2 = await threaded(store, key, 'a2', 'a')
  const b2 = await threaded(store, key, 'b2', 'b')
  assert.equal((await store.preceding('e', key, inThread(b2, 'b')))?.id, b1)
  assert.equal((await store.preceding('e', key, inThread(a2, 'a')))?.id, a1)
  assert.equal(await store.preceding('e', key, inThread(a1, 'a')), undefined)
  assert.equal(await store.preceding('e', `${key}-other`, inThread(b2, 'b')), undefined)
  await refused(() => store.preceding('e', key, { beforeId: b2, metadataKey: 'thread' }), TypeError)
})

fact('a refreshed metadata value moves the entry between threads', async ({ store, key }) => {
  const x = await threaded(store, key, 'x', 'a')
  const y = await threaded(store, key, 'y', 'b')
  const z = await threaded(store, key, 'z', 'a')
  assert.equal(await threaded(store, key, 'x', 'b'), x)
  assert.equal(await store.preceding('e', key, inThread(z, 'a')), undefined)
  assert.equal((await store.preceding('e', key, inThread(y, 'b')))?.id, x)
})

// ——— several writes in one call ———

fact('a link without a kind reads as the empty one', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, undefined, 1)
  assert.equal(only(await around(store, 'e', key, [a])).kind, '')
})

fact('linking many writes what linking one at a time would', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  const c = await store.upsert(write('e', key, 'gamma'))
  await store.linkMany('e', [[a, b], [a, c], [b, c], [a, a], [a, b]].map(([from, to]) => ({ from: from!, to: to!, weight: 1, symmetric: true })))
  const neighbours = await around(store, 'e', key, [a])
  assert.equal(neighbours.length, 2)
  close(only(neighbours, (n) => n.node.id === b).weight, 2)
  close(only(neighbours, (n) => n.node.id === c).weight, 1)
  assert.ok((await around(store, 'e', key, [b])).some((n) => n.node.id === a))
})

const review = (nodeId: number, more: Partial<ReviewWrite> = {}): ReviewWrite =>
  ({ nodeId, batchId: randomUUID(), preAge: 1, preStability: stability, preDifficulty: 5, preStrength: 0, preStrengthAge: 0, postStability: stability, postDifficulty: 5, ...more })

fact('writing back writes what the three separate calls would', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await crowd(store, 'e', key, 3)
  await store.writeBack('e', {
    touches: [{ id: a, stability: 10.5, provenanceRetrievability: 0x2, difficulty: 6.25 }],
    edges: [{ from: a, to: b, weight: 1, symmetric: true }],
    reviews: [review(a, { preAge: 3, reviewGrade: 3, postStability: 10.5, postDifficulty: 6.25 })],
    reviewLogCap: 100,
  })
  const node = await held(store, 'e', a)
  close(node.stability, 10.5)
  close(node.difficulty, 6.25)
  assert.equal(node.provenanceRetrievability, 0x2)
  assert.equal(node.recallCount, 1)
  assert.equal(node.age, 0)
  assert.ok((await around(store, 'e', key, [a])).some((n) => n.node.id === b))
  assert.ok((await around(store, 'e', key, [b])).some((n) => n.node.id === a))
  assert.equal(only(await store.reviews('e'), (r) => r.nodeId === a).reviewGrade, 3)
})

fact('writing back skips the parts that are empty', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'untouched'))
  await crowd(store, 'e', key, 3)
  const before = await held(store, 'e', id)
  await store.writeBack('e', { touches: [], edges: [], reviews: [review(id, { preAge: 3 })], reviewLogCap: 100 })
  const now = await held(store, 'e', id)
  close(now.age, before.age)
  assert.equal(now.recallCount, 0)
  assert.equal(now.degree, 0)
  only(await store.reviews('e'), (r) => r.nodeId === id)
  await store.writeBack('e', { touches: [], edges: [], reviews: [], reviewLogCap: 100 })
  only(await store.reviews('e'), (r) => r.nodeId === id)
})

// ——— how strongly an entry is held ———

fact('a link ages as the memory moves on', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, undefined, 1, true)
  await crowd(store, 'e', key, 12)
  close((await around(store, 'e', key, [a]))[0]!.age, 12)
})

fact('the degree counts the links', async ({ store, key }) => {
  const hub = await store.upsert(write('e', key, 'hub'))
  for (const spoke of ['one', 'two', 'three']) await link(store, 'e', hub, await store.upsert(write('e', key, spoke)), undefined, 1, true)
  assert.equal((await held(store, 'e', hub)).degree, 3)
})

fact('a link that does not connect adds no degree and no strength', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await store.linkMany('e', [{ from: a, to: b, kind: 'seq', weight: 1, connects: false }])
  const node = await held(store, 'e', a)
  assert.deepEqual([node.degree, node.strength], [0, 0])
  assert.equal(only(await around(store, 'e', key, [a])).node.id, b, 'though it is followed')
})

fact('a link that does not accumulate keeps its weight when it is written again', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await store.linkMany('e', [{ from: a, to: b, kind: 'k', weight: 1, accumulate: false }])
  await crowd(store, 'e', key, 3)
  await store.linkMany('e', [{ from: a, to: b, kind: 'k', weight: 1, accumulate: false }])
  const edge = only(await around(store, 'e', key, [a]))
  assert.deepEqual([edge.weight, edge.ages.ordinal], [1, 0])
})

const unaged = { ordinal: 0, volume: 0, elapsedDays: 0 }
const imported = (content: string, more: Partial<GraphNodeImport> = {}): GraphNodeImport => ({
  scope: 's', headline: content, content, grade: 'associative', createdAt: new Date(0), recallCount: 0, stability, difficulty: 5, signals: {}, provenanceRetrievability: 0, provenanceSalience: 0,
  subjects: [], age: 0, ages: unaged, ...more,
})
const edge = (from: number, to: number, more: Partial<GraphLink> = {}): GraphLink => ({ from, to, kind: '', weight: 1, age: 0, ages: unaged, connects: true, ...more })

/** Import what was exported, and tell which entry each became. */
async function carry(store: Store, engine: string, taskKey: string, { nodes, subjects }: GraphExport): Promise<{ results: { id: number; inserted: boolean }[]; ids: Map<number, number> }> {
  const results = await store.importNodes(engine, taskKey, nodes.map((n) => ({
    scope: n.scope, headline: n.headline, content: n.content, grade: n.grade, createdAt: n.createdAt, recallCount: n.recallCount, stability: n.stability, difficulty: n.difficulty, signals: n.signals,
    provenanceRetrievability: n.provenanceRetrievability, provenanceSalience: n.provenanceSalience, metadata: n.metadata, subjects: subjects.get(n.id) ?? [], age: n.age, ages: n.ages,
    validFrom: n.validFrom, validTo: n.validTo, supersededAt: n.supersededAt,
  })))
  return { results, ids: new Map(nodes.map((n, i) => [n.id, results[i]!.id])) }
}
const between = (links: readonly GraphLink[], ids: ReadonlyMap<number, number>): GraphLink[] => links.map((l) => ({ ...l, from: ids.get(l.from)!, to: ids.get(l.to)! }))

fact('an export carries whether a link connects', async ({ store, key }) => {
  const a = await store.upsert(write('port-c', key, 'alpha'))
  const b = await store.upsert(write('port-c', key, 'beta'))
  await store.linkMany('port-c', [{ from: a, to: b, kind: 'seq', weight: 1, connects: false }])
  const exported = await store.exportTask('port-c', key, 's')
  const { ids } = await carry(store, 'port-c-to', key, exported)
  await store.importLinks('port-c-to', between(exported.links, ids))
  assert.equal(only(exported.links).connects, false)
  assert.equal((await held(store, 'port-c-to', ids.get(a)!)).degree, 0)
})

fact('an entry reports how strong its links are and how old the latest is', async ({ store, key }) => {
  const hub = await store.upsert(write('e', key, 'hub'))
  const one = await store.upsert(write('e', key, 'one'))
  const two = await store.upsert(write('e', key, 'two'))
  await link(store, 'e', hub, one, undefined, 3)
  await crowd(store, 'e', key, 5)
  await link(store, 'e', hub, two, undefined, 2)
  await crowd(store, 'e', key, 2)
  const node = await held(store, 'e', hub)
  close(node.strength, 5)
  close(node.strengthAge, 2)
})

/** Three writes that each move the position by 40, so that it can't be taken for the number of writes. Returns their characters. */
async function crowdWidely(store: Store, key: string): Promise<number> {
  let chars = 0
  for (let i = 0; i < 3; i++) {
    const content = `crowding write number ${i}`
    chars += content.length
    await store.upsert(write('e', key, content, { scope: 'filler', advance: 40 }))
  }
  return chars
}

fact('an entry reports the age of its links by every measure', async ({ store, key }) => {
  const hub = await store.upsert(write('e', key, 'hub'))
  const one = await store.upsert(write('e', key, 'one'))
  await link(store, 'e', hub, one, undefined, 3)
  const chars = await crowdWidely(store, key)
  const node = await held(store, 'e', hub)
  close(node.strengthAge, 120)
  close(node.strengthAges.ordinal, 3)
  close(node.strengthAges.volume, chars)
  assert.ok(node.strengthAges.elapsedDays >= 0)
})

fact('a neighbor reports the age of its link by every measure', async ({ store, key }) => {
  const hub = await store.upsert(write('e', key, 'hub'))
  const spoke = await store.upsert(write('e', key, 'spoke'))
  await link(store, 'e', hub, spoke, undefined, 3)
  const chars = await crowdWidely(store, key)
  const neighbour = only(await around(store, 'e', key, [hub]))
  close(neighbour.age, 120)
  close(neighbour.ages.ordinal, 3)
  close(neighbour.ages.volume, chars)
  assert.ok(neighbour.ages.elapsedDays >= 0)
})

fact('an entry without links reports none of their ages', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'alone'))
  await crowd(store, 'e', key, 3)
  const { strength, strengthAge, strengthAges } = await held(store, 'e', id)
  assert.equal(strength, 0)
  for (const age of [strengthAge, strengthAges.ordinal, strengthAges.volume, strengthAges.elapsedDays]) close(age, 0)
})

// ——— removing ———

fact('a prune removes only what it is told to', async ({ store, key }) => {
  await store.upsert(write('e', key, 'faded note'))
  await store.upsert(write('e', key, 'exact note', { grade: 'authoritative' }))
  await crowd(store, 'e', key, 40)
  assert.equal(await store.prune('e', key, 's', 4.32, undefined), 1)
  only(await store.seed('e', key, 's', undefined, 10))
})

fact('an entry that states an end is neither pruned nor touched', async ({ store, key }) => {
  const engine = 'tv-prune'
  const superseded = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const next = await store.upsert(write(engine, key, 'lives in Berlin', { validFrom: mar }))
  const bounded = await store.upsert(write(engine, key, 'worked at the bank', { validFrom: jan, validTo: mar }))
  const ended = await store.upsert(write(engine, key, 'owns a bicycle'))
  const ordinary = await store.upsert(write(engine, key, 'likes tea'))
  await store.supersede(engine, [{ superseded, by: next, at: mar }])
  await store.end(engine, { id: ended, reason: 'sold it', at: mar })
  await crowd(store, engine, key, 3)

  const use = async (id: number) => {
    const node = await held(store, engine, id)
    return [node.recallCount, node.stability, node.age]
  }
  const over = [superseded, bounded, ended]
  const before = await Promise.all(over.map(use))
  const [recalls] = await use(ordinary)
  await store.touch(engine, [...over, ordinary].map((id) => ({ id, stability: 99, provenanceRetrievability: 0, difficulty: 5 })))
  assert.deepEqual(await Promise.all(over.map(use)), before)
  assert.equal((await use(ordinary))[0], recalls! + 1)

  assert.equal(await store.prune(engine, key, 's', -1, undefined), 2)
  assert.deepEqual(idsOf(await store.seed(engine, key, 's', undefined, 10)).sort((a, b) => a - b), over)
})

fact('the ordinal age counts what was written, not what is left after a prune', async ({ store, key }) => {
  await store.upsert(write('e', key, 'anchor', { grade: 'authoritative' }))
  for (let i = 0; i < 5; i++) await store.upsert(write('e', key, `doomed ${i}`))
  assert.equal(await store.prune('e', key, 's', -1, undefined), 5)
  await store.upsert(write('e', key, 'after'))
  close(only(await store.seed('e', key, 's', 'anchor', 10)).ages.ordinal, 6)
})

fact('a delete removes exactly the given IDs', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  await store.upsert(write('e', key, 'beta'))
  const c = await store.upsert(write('e', key, 'gamma'))
  assert.equal(await store.delete('e', [a, c]), 2)
  assert.equal(only(await store.seed('e', key, 's', undefined, 10)).content, 'beta')
})

/** More than SQLite takes as parameters of one statement, which are 32,766. */
const absent = Array.from({ length: 33_000 }, (_, i) => 1_000_000_001 + i)

fact('a delete takes a list longer than a statement has parameters', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await store.upsert(write('e', key, 'gamma'))
  assert.equal(await store.delete('e', [a, b, ...absent]), 2)
  assert.equal(only(await store.seed('e', key, 's', undefined, 10)).content, 'gamma')
})

fact('reads of a list longer than a statement has parameters answer', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, 'cites', 1)
  assert.deepEqual((await around(store, 'e', key, [a, ...absent])).map((n) => n.node.id), [b])
  const found = only(await store.linksAmong('e', key, [a, b, ...absent], ['cites']))
  assert.deepEqual([found.from, found.to], [a, b])
})

fact('a delete takes the links of the entries', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  const b = await store.upsert(write('e', key, 'beta'))
  await link(store, 'e', a, b, undefined, 1, true)
  await store.delete('e', [a])
  assert.equal((await held(store, 'e', b)).degree, 0)
})

fact('a delete stays within the named engine', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'mine'))
  assert.equal(await store.delete('some-other-engine', [id]), 0)
  only(await store.seed('e', key, 's', undefined, 10))
})

fact('a delete of no IDs removes nothing', async ({ store, key }) => {
  await store.upsert(write('e', key, 'untouched'))
  assert.equal(await store.delete('e', []), 0)
  only(await store.seed('e', key, 's', undefined, 10))
})

fact('an ID is never given again after its entry was removed', async ({ store, key }) => {
  const first = await store.upsert(write('e', key, 'the first entry'))
  const highest = await store.upsert(write('e', key, 'the second entry'))
  await store.delete('e', [highest])
  const afterDelete = await store.upsert(write('e', key, 'written after a delete'))
  await store.forget('e', key, 's')
  const afterForget = await store.upsert(write('e', key, 'written after a forget'))
  assert.equal(new Set([first, highest, afterDelete, afterForget]).size, 4)
})

fact('forgetting clears a scope', async ({ store, key }) => {
  await store.upsert(write('e', key, 'gone'))
  await store.forget('e', key, 's')
  assert.deepEqual(await store.seed('e', key, 's', undefined, 10), [])
})

fact('forgetting a scope takes its links with it', async ({ store, key }) => {
  const gone = await store.upsert(write('e', key, 'alpha'))
  const keep = await store.upsert(write('e', key, 'beta', { scope: 'keep' }))
  await link(store, 'e', gone, keep, undefined, 1, true)
  assert.equal((await held(store, 'e', keep)).degree, 1)
  await store.forget('e', key, 's')
  assert.equal((await held(store, 'e', keep)).degree, 0)
  assert.deepEqual(await around(store, 'e', key, [keep]), [])
})

// ——— the log of uses ———

fact('cancellation propagates before reading seeds', async ({ store, key }) => {
  const signal = AbortSignal.abort()
  await assert.rejects(async () => store.seed('e', key, 's', undefined, 10, { signal }), { name: 'AbortError' })
})

fact('reviews round trip, oldest first', async ({ store, key }) => {
  const id = await store.upsert(write(key, 't', 'reviewed'))
  const batchId = randomUUID()
  await store.recordReviews(key, [
    { nodeId: id, batchId, preAge: 12, preStability: 20, preDifficulty: 3, preStrength: 5, preStrengthAge: 2, reviewGrade: 3.5, postStability: 22, postDifficulty: 3.2, provenanceRetrievability: 0x2 },
    { nodeId: id, batchId, preAge: 0, preStability: 22, preDifficulty: 3.2, preStrength: 0, preStrengthAge: 0, postStability: 22, postDifficulty: 3.2, provenanceRetrievability: 0x2 },
  ], 100)
  const rows = await store.reviews(key)
  assert.equal(rows.length, 2)
  const first = rows[0]!
  assert.equal(first.nodeId, id)
  assert.equal(first.batchId, batchId)
  close(first.preAge, 12, 9)
  close(first.preStability, 20, 9)
  close(first.preDifficulty, 3, 9)
  close(first.preStrength, 5, 9)
  close(first.preStrengthAge, 2, 9)
  close(first.reviewGrade, 3.5, 9)
  close(first.postStability, 22, 9)
  close(first.postDifficulty, 3.2, 9)
  assert.equal(first.provenanceRetrievability, 0x2)
  assert.equal(rows[1]!.reviewGrade, undefined)
})

fact('reviews keep a verdict of true, one of false and the absence of one apart', async ({ store, key }) => {
  const id = await store.upsert(write(key, 't', 'judged'))
  const batchId = randomUUID()
  const row = (verified?: boolean) => review(id, { batchId, preStability: 20, preDifficulty: 3, reviewGrade: 3, postStability: 20, postDifficulty: 3, provenanceRetrievability: 0x2, ...(verified !== undefined && { verified }) })
  await store.recordReviews(key, [row(true), row(false), row()], 100)
  assert.deepEqual((await store.reviews(key)).map((r) => r.verified), [true, false, undefined])
})

fact('recording no reviews does nothing', async ({ store, key }) => {
  await store.recordReviews(key, [], 10)
  assert.deepEqual(await store.reviews(key), [])
})

fact('recording reviews drops the oldest beyond the cap', async ({ store, key }) => {
  for (let i = 0; i < 10; i++) await store.recordReviews(key, [review(i, { preAge: i, preStability: 20, preDifficulty: 1, postStability: 20, postDifficulty: 1 })], 3)
  assert.deepEqual((await store.reviews(key)).map((r) => r.preAge), [7, 8, 9])
})

// ——— what a write states, and what it leaves ———

fact('a stability under the floor is raised to it when pruning', async ({ store, key }) => {
  const engine = 'floor'
  await store.upsert(write(engine, key, 'faint', { initialStability: 1e-7 }))
  await crowd(store, engine, key, 1)
  // At an age of 1 this is 1e6 times the floor of 1e-6, and 1e7 times the stability itself.
  assert.equal(await store.prune(engine, key, undefined, 5e6, undefined), 0)
  assert.equal(await store.prune(engine, key, undefined, 5e5, undefined), 1)
})

fact('a grade that is not stated keeps the stored one, and a stated one overwrites it', async ({ store, key }) => {
  const engine = 'grades'
  const exact = 'the recovery key is on the blue card'
  const id = await store.upsert(write(engine, key, exact, { grade: 'authoritative' }))
  await store.upsert(write(engine, key, exact, { grade: 'associative', gradeStated: false }))
  assert.equal((await held(store, engine, id)).grade, 'authoritative')
  await store.upsert(write(engine, key, exact, { grade: 'associative', gradeStated: true }))
  assert.equal((await held(store, engine, id)).grade, 'associative')
  await store.upsert(write(engine, key, exact, { grade: 'authoritative' }))
  assert.equal((await held(store, engine, id)).grade, 'authoritative')
})

fact('a headline that is not stated keeps the stored one, and a stated one overwrites it', async ({ store, key }) => {
  const engine = 'headlines'
  const content = 'the production database is db-prod-1 and reachable from the deploy subnet'
  const id = await store.upsert(write(engine, key, content, { headline: 'prod DB' }))
  await store.upsert(write(engine, key, content, { headlineStated: false }))
  assert.equal((await held(store, engine, id)).headline, 'prod DB')
  await store.upsert(write(engine, key, content, { headline: 'prod DB (subnet only)' }))
  assert.equal((await held(store, engine, id)).headline, 'prod DB (subnet only)')
})

fact('a restated headline no longer matches words that only the old one had', async ({ store, key }) => {
  const engine = 'reheadline'
  const content = 'the release train leaves every other thursday'
  await store.upsert(write(engine, key, content, { headline: 'zebra crossing' }))
  only(await store.seed(engine, key, 's', 'zebra', 10))
  await store.upsert(write(engine, key, content, { headline: 'giraffe schedule' }))
  assert.deepEqual(await store.seed(engine, key, 's', 'zebra', 10), [])
  only(await store.seed(engine, key, 's', 'giraffe', 10))
})

fact('no read reaches another task', async ({ store, key }) => {
  const engine = 'tenants'
  const other = `${key}-other`
  const mine = await store.upsert(write(engine, key, 'the deploy pipeline needs approval'))
  await store.upsert(write(engine, other, 'the deploy pipeline needs approval'))
  await store.recordSubjects(engine, mine, ['shared-handle'])
  assert.deepEqual(idsOf(await store.seed(engine, key, 's', 'deploy', 50)), [mine])
  assert.deepEqual(idsOf(await store.seed(engine, key, 's', undefined, 50)), [mine])
  assert.deepEqual(idsOf(await store.seed(engine, key, undefined, undefined, 50)), [mine], 'no scope is every scope of this task')
  assert.deepEqual(await store.nodesBySubject(engine, other, 's', 'shared-handle', 50), [])
  assert.ok(!(await store.knownSubjects(engine, other, 's', 50)).includes('shared-handle'))
})

fact('no removal reaches another task', async ({ store, key }) => {
  const engine = 'tenants'
  const other = `${key}-keep`
  await store.upsert(write(engine, key, 'the withdrawn fact about widgets'))
  const kept = await store.upsert(write(engine, other, 'the retained fact about widgets'))
  await store.forget(engine, key, undefined)
  assert.deepEqual(idsOf(await store.seed(engine, other, 's', undefined, 50)), [kept])
  await store.prune(engine, key, undefined, -1, undefined)
  assert.deepEqual(idsOf(await store.seed(engine, other, 's', undefined, 50)), [kept])
})

fact('metadata round trips through both readers', async ({ store, key }) => {
  const engine = 'meta'
  const metadata = { 'lyntai.canonical_key': 'project:phoenix:production-database', 'lyntai.valid_from': '2026-07-01T00:00:00Z' }
  const id = await store.upsert(write(engine, key, 'the production database is db-prod-1', { metadata }))
  const byId = (await held(store, engine, id)).metadata
  assert.equal(byId?.['lyntai.canonical_key'], 'project:phoenix:production-database')
  assert.equal(byId?.['lyntai.valid_from'], '2026-07-01T00:00:00Z')
  assert.equal(only(await store.seed(engine, key, 's', 'production', 10)).metadata?.['lyntai.canonical_key'], 'project:phoenix:production-database')
})

fact('metadata stays where none is given, and is replaced where some is', async ({ store, key }) => {
  const engine = 'meta'
  const content = 'the production database is db-prod-1'
  const first = await store.upsert(write(engine, key, content, { metadata: { source: 'runbook-v1', stale: 'yes' } }))
  assert.equal(await store.upsert(write(engine, key, content)), first)
  assert.equal((await held(store, engine, first)).metadata?.source, 'runbook-v1')
  await store.upsert(write(engine, key, content, { metadata: { source: 'runbook-v2' } }))
  const { metadata } = await held(store, engine, first)
  assert.equal(metadata?.source, 'runbook-v2')
  assert.ok(!Object.hasOwn(metadata!, 'stale'))
})

// ——— numbers that are none ———

fact('an advance that is not finite does not move the position', async ({ store, key }) => {
  const a = await store.upsert(write('e', key, 'alpha'))
  await store.upsert(write('e', key, 'beta', { advance: NaN }))
  await store.upsert(write('e', key, 'gamma', { advance: Infinity }))
  await store.upsert(write('e', key, 'delta', { advance: -Infinity }))
  assert.equal((await held(store, 'e', a)).age, 0)
  const e = await store.upsert(write('e', key, 'epsilon'))
  assert.equal((await held(store, 'e', a)).age, 1)
  assert.equal((await held(store, 'e', e)).age, 0)
})

fact('a signal that is not finite is dropped and the rest are kept', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a judged note', { headline: 'h', signals: { salience: 2.5, nan: NaN, inf: Infinity, 'neg-inf': -Infinity } }))
  const { signals } = await held(store, 'e', id)
  assert.deepEqual(Object.keys(signals), ['salience'])
  close(signals.salience, 2.5, 9)
  await store.upsert(write('e', key, 'a judged note', { headline: 'h', signals: { nan: NaN } }))
  assert.deepEqual(Object.keys((await held(store, 'e', id)).signals), ['salience'])
})

const operation = (key: string, taskKey: string, kind: OperationKind, fingerprint: string, at: Date, days = 30): OperationKey => ({ key, taskKey, kind, fingerprint, at, expiresAt: after(at, days * day) })

fact('a link weight that is not finite counts as one that is not stated', async ({ store, key }) => {
  const [a, b, c, d] = [await store.upsert(write('e', key, 'alpha')), await store.upsert(write('e', key, 'beta')), await store.upsert(write('e', key, 'gamma')), await store.upsert(write('e', key, 'delta'))]
  await link(store, 'e', a, b, undefined, NaN)
  await link(store, 'e', a, b, undefined, Infinity)
  await store.linkMany('e', [{ from: a, to: c, weight: -Infinity }])
  await store.writeBack('e', { touches: [], edges: [{ from: b, to: c, weight: NaN, symmetric: true }], reviews: [], reviewLogCap: 0 })
  await store.linkKeyed('e', a, d, 'cites', NaN, operation('link-nan', key, 'relate', 'fp', jun))
  assert.equal(await store.importLinks('e', [edge(c, d, { weight: Infinity })]), 1)

  const { links } = await store.exportTask('e', key, undefined)
  const weightOf = (from: number, to: number, kind = '') => only(links, (l) => l.from === from && l.to === to && l.kind === kind).weight
  close(weightOf(a, b), 2, 9)
  for (const weight of [weightOf(a, c), weightOf(b, c), weightOf(c, b), weightOf(a, d, 'cites'), weightOf(c, d)]) close(weight, 1, 9)
  close((await held(store, 'e', a)).strength, 4, 9)
})

fact('a difficulty that is not finite is the neutral one', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'alpha'))
  const touch = (difficulty: number) => ({ id, stability, provenanceRetrievability: 0, difficulty })
  await store.touch('e', [touch(8)])
  close((await held(store, 'e', id)).difficulty, 8, 9)
  await store.touch('e', [touch(NaN)])
  close((await held(store, 'e', id)).difficulty, 5, 9)
  await store.touch('e', [touch(8)])
  await store.writeBack('e', { touches: [touch(Infinity)], edges: [], reviews: [], reviewLogCap: 0 })
  close((await held(store, 'e', id)).difficulty, 5, 9)
  const brought = only(await store.importNodes('e', key, [imported('imported', { difficulty: -Infinity })]))
  close((await held(store, 'e', brought.id)).difficulty, 5, 9)
})

fact('a difficulty in a review that is not finite is the neutral one', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'alpha'))
  await store.writeBack('e', {
    touches: [{ id, stability, provenanceRetrievability: 0, difficulty: NaN }], edges: [], reviews: [review(id, { preDifficulty: Infinity, reviewGrade: 3, postDifficulty: NaN })], reviewLogCap: 100,
  })
  await store.recordReviews('e', [review(id, { preDifficulty: -Infinity, postDifficulty: NaN })], 100)
  const reviews = (await store.reviews('e')).filter((r) => r.nodeId === id)
  assert.deepEqual(reviews.map((r) => [r.preDifficulty, r.postDifficulty]), [[5, 5], [5, 5]])
  close((await held(store, 'e', id)).difficulty, 5, 9)
})

fact('a stability of a touch that is not finite keeps the stored one', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'alpha'))
  await store.touch('e', [{ id, stability: 12, provenanceRetrievability: 0, difficulty: 6 }])
  await store.touch('e', [{ id, stability: NaN, provenanceRetrievability: 0, difficulty: 8 }])
  let node = await held(store, 'e', id)
  assert.deepEqual([node.stability, node.difficulty], [12, 8])
  await store.writeBack('e', { touches: [{ id, stability: Infinity, provenanceRetrievability: 0, difficulty: 7 }], edges: [], reviews: [], reviewLogCap: 0 })
  await store.touch('e', [{ id, stability: -Infinity, provenanceRetrievability: 0, difficulty: 7 }])
  node = await held(store, 'e', id)
  assert.deepEqual([node.stability, node.difficulty], [12, 7])
  assert.equal(node.recallCount, 4)
})

fact('a stability of a write, an import or a review that is not finite is unset', async ({ store, key }) => {
  const ids: number[] = []
  for (const [content, initialStability] of [['nan', NaN], ['inf', Infinity], ['neg-inf', -Infinity]] as const) ids.push(await store.upsert(write('e', key, content, { initialStability })))
  ids.push(only(await store.importNodes('e', key, [imported('imported', { stability: Infinity })])).id)
  for (const id of ids) assert.equal((await held(store, 'e', id)).stability, 0)

  const reviewed = ids[0]!
  await store.writeBack('e', { touches: [], edges: [], reviews: [review(reviewed, { preStability: NaN, reviewGrade: 3, postStability: Infinity })], reviewLogCap: 100 })
  await store.recordReviews('e', [review(reviewed, { preStability: -Infinity, postStability: NaN })], 100)
  const reviews = (await store.reviews('e')).filter((r) => r.nodeId === reviewed)
  assert.deepEqual(reviews.map((r) => [r.preStability, r.postStability]), [[0, 0], [0, 0]])
})

fact('a prune takes an unset stability as the one it is given', async ({ store, key }) => {
  const unset = await store.upsert(write('e', key, 'unset', { initialStability: NaN }))
  await crowdAtOnce(store, 'e', key, 10)
  close((await held(store, 'e', unset)).age, 10, 9)
  assert.equal(await store.prune('e', key, 's', 1e-3, undefined), 0)
  assert.equal(await store.prune('e', key, 's', 1e-3, undefined, NaN), 0)
  assert.equal(await store.prune('e', key, 's', 1, undefined, 20), 0)
  await held(store, 'e', unset)
  assert.equal(await store.prune('e', key, 's', 0.25, undefined, 20), 1)
  assert.equal(await store.get('e', unset), undefined)
})

// ——— metadata ———

fact('metadata that a caller changes after writing or reading it stays as it was stored', async ({ store, key }) => {
  const written = { source: 'runbook-v1' }
  const id = await store.upsert(write('e', key, 'written', { metadata: written }))
  const brought = { source: 'runbook-v1' }
  const { id: other } = only(await store.importNodes('e', key, [imported('imported', { metadata: brought })]))
  written.source = 'changed'
  brought.source = 'changed'
  // Reading may return a frozen object, which this leaves as it is.
  for (const { metadata } of [await held(store, 'e', id), ...await store.seed('e', key, 's', undefined, 10)]) Reflect.set(metadata!, 'source', 'changed')
  for (const each of [id, other]) assert.equal((await held(store, 'e', each)).metadata?.source, 'runbook-v1')
})

fact('a metadata value with a NUL character is stored', async ({ store, key }) => {
  const id = await store.upsert(write('e', key, 'a note', { headline: 'h', metadata: { source: 'a\0b' } }))
  assert.equal((await held(store, 'e', id)).metadata?.source, 'a\0b')
  await store.upsert(write('e', key, 'a note', { headline: 'h', metadata: { source: 'c\0d' } }))
  assert.equal((await held(store, 'e', id)).metadata?.source, 'c\0d')
})

fact('a write that keeps the stored metadata uses its own for a new entry only', async ({ store, key }) => {
  const engine = 'keepmeta'
  const hosts = 'the production database is db-prod-1'
  const bare = 'the staging database is db-stage-2'
  const stamped = (content: string) => write(engine, key, content, { metadata: { by: 'agent-7' }, keepStoredMetadata: true })
  const marked = await store.upsert(write(engine, key, hosts, { metadata: { source: 'runbook', owner: 'ops' } }))
  const unmarked = await store.upsert(write(engine, key, bare))
  assert.equal(await store.upsert(stamped(hosts)), marked)
  assert.equal(await store.upsert(stamped(bare)), unmarked)
  const fresh = await store.upsert(stamped('the archive database is db-old-3'))
  assert.deepEqual({ ...(await held(store, engine, marked)).metadata }, { source: 'runbook', owner: 'ops' })
  assert.deepEqual(Object.keys((await held(store, engine, unmarked)).metadata ?? {}), [])
  assert.equal((await held(store, engine, fresh)).metadata?.by, 'agent-7')
  await store.upsert({ ...stamped(hosts), keepStoredMetadata: false })
  assert.deepEqual(Object.keys((await held(store, engine, marked)).metadata!), ['by'])
})

// ——— counting ———

const counted = async (store: Store, engine: string, key: string, scope?: string): Promise<number[]> => {
  const { entries, authoritative, links, subjects } = await store.count(engine, key, scope)
  return [entries, authoritative, links, subjects]
}

fact('counts cover one engine and task, and all scopes where none is named', async ({ store, key }) => {
  const engine = 'count'
  const a = await store.upsert(write(engine, key, 'the spouse is Alice'))
  const b = await store.upsert(write(engine, key, 'Alice runs the deploy'))
  const c = await store.upsert(write(engine, key, 'the production database is db-prod-2', { grade: 'authoritative' }))
  const elsewhere = await store.upsert(write(engine, key, 'a note in another scope', { scope: 't' }))
  await store.upsert(write(engine, `${key}-other`, "another task's fact"))
  await store.upsert(write('count-other', key, "another engine's fact"))
  await link(store, engine, a, b, undefined, 1, true)
  await link(store, engine, a, b, undefined, 1, true)
  await link(store, engine, b, c, 'about', 1)
  await store.recordSubjects(engine, a, ['alice', 'family'])
  await store.recordSubjects(engine, b, ['alice'])
  await store.recordSubjects(engine, elsewhere, ['notes'])
  assert.deepEqual(await counted(store, engine, key, 's'), [3, 1, 3, 2])
  assert.deepEqual(await counted(store, engine, key), [4, 1, 3, 3])
  assert.equal((await store.knownSubjects(engine, key, undefined, 2 ** 31 - 1)).length, 3)
  assert.deepEqual(await counted(store, engine, `${key}-none`), [0, 0, 0, 0])
})

fact('counts leave out what a forget removed', async ({ store, key }) => {
  const engine = 'count-forget'
  const a = await store.upsert(write(engine, key, 'the spouse is Alice'))
  const b = await store.upsert(write(engine, key, 'Alice runs the deploy'))
  const kept = await store.upsert(write(engine, key, 'kept', { scope: 't' }))
  await link(store, engine, a, b, undefined, 1, true)
  await store.recordSubjects(engine, a, ['alice'])
  await store.recordSubjects(engine, kept, ['kept'])
  await store.forget(engine, key, 's')
  assert.deepEqual(await counted(store, engine, key), [1, 0, 0, 1])
})

// ——— carrying a task to another engine ———

fact('an import carries the state, the links and the subjects, each as far behind as it was', async ({ store, key }) => {
  const [source, target, into] = ['port-src', 'port-dst', `${key}-to`]
  const a = await store.upsert(write(source, key, 'the spouse is Alice', {
    headline: 'alice', initialStability: 3, metadata: { from: 'chat' }, signals: { salience: 2 }, provenanceRetrievability: 4, provenanceSalience: 8,
  }))
  const b = await store.upsert(write(source, key, 'Alice runs the deploy'))
  const c = await store.upsert(write(source, key, 'the production database is db-prod-2', { grade: 'authoritative' }))
  await link(store, source, a, b, undefined, 2, true)
  await link(store, source, b, c, 'about', 1)
  await store.recordSubjects(source, a, ['alice', 'family'])
  await crowdAtOnce(store, source, key, 5)
  await store.touch(source, [{ id: b, stability: 11, provenanceRetrievability: 2, difficulty: 6.5 }])
  await crowd(store, source, key, 3)
  // The target stands somewhere else by every measure.
  await crowdAtOnce(store, target, key, 40)
  await crowd(store, target, key, 2)
  const agesOf = async () => (await store.exportTask(target, key, 'filler')).nodes.map((n) => [n.id, n.age, n.ages.ordinal, n.ages.volume])
  const targetBefore = await agesOf()

  const exported = await store.exportTask(source, key, 's')
  assert.equal(exported.nodes.length, 3)
  assert.equal(exported.links.length, 3)
  const { results, ids } = await carry(store, target, into, exported)
  assert.ok(results.every((r) => r.inserted))
  assert.ok([...ids.values()].every((id) => !ids.has(id)))
  assert.equal(await store.importLinks(target, between(exported.links, ids)), 3)

  const arrived = await store.exportTask(target, into, undefined)
  for (const before of exported.nodes) {
    const now = only(arrived.nodes, (n) => n.id === ids.get(before.id))
    const plain = (n: GraphNode) => [n.headline, n.content, n.grade, n.recallCount, n.scope, { ...n.signals }, n.provenanceRetrievability, n.provenanceSalience, Math.floor(n.createdAt.getTime() / 1000), n.degree, n.metadata?.from]
    assert.deepEqual(plain(now), plain(before))
    const measured = (n: GraphNode) => [n.stability, n.difficulty, n.age, n.ages.ordinal, n.ages.volume, n.strength, n.strengthAge, n.strengthAges.ordinal]
    measured(now).forEach((value, i) => close(value, measured(before)[i]!, 9))
    close(now.ages.elapsedDays, before.ages.elapsedDays, 4)
    assert.deepEqual([...arrived.subjects.get(now.id) ?? []].sort(), [...exported.subjects.get(before.id) ?? []].sort())
  }
  const row = (l: GraphLink) => [l.from, l.to, l.kind, l.weight, l.age, l.ages.ordinal].join()
  assert.deepEqual(arrived.links.map(row).sort(), between(exported.links, ids).map(row).sort())
  assert.deepEqual(await agesOf(), targetBefore, 'and the import itself aged nothing')
})

fact('an import never refreshes an entry that is there and never strengthens a link', async ({ store, key }) => {
  const engine = 'port-dedup'
  const mine = await store.upsert(write(engine, key, 'the spouse is Alice'))
  const other = await store.upsert(write(engine, key, 'Alice runs the deploy'))
  await link(store, engine, mine, other, undefined, 1)
  await store.recordSubjects(engine, mine, ['mine'])
  await crowd(store, engine, key, 4)
  const state = async () => {
    const n = await held(store, engine, mine)
    return [n.headline, n.grade, n.recallCount, n.stability, n.age, { ...n.signals }]
  }
  const before = await state()

  const stranger = imported('the spouse is Alice', { headline: 'imported headline', grade: 'authoritative', recallCount: 9, stability: 99, difficulty: 9, signals: { salience: 3 }, metadata: { from: 'file' }, subjects: ['theirs'] })
  const fresh = { ...stranger, content: 'a new fact', headline: 'a new fact', subjects: [] }
  const results = await store.importNodes(engine, key, [stranger, fresh, stranger])
  assert.deepEqual(results.map((r) => r.inserted), [false, true, false])
  assert.deepEqual([results[0]!.id, results[2]!.id], [mine, mine])
  assert.deepEqual(await state(), before)
  assert.equal((await held(store, engine, mine)).metadata, undefined)
  assert.deepEqual(await store.nodesBySubject(engine, key, undefined, 'mine', 10), [mine])
  assert.deepEqual(await store.nodesBySubject(engine, key, undefined, 'theirs', 10), [])

  const links = [edge(mine, other, { weight: 5 }), edge(mine, results[1]!.id, { weight: 5 })]
  assert.equal(await store.importLinks(engine, links), 1)
  assert.equal(await store.importLinks(engine, links), 0)
  close((await held(store, engine, mine)).strength, 6, 9)
})

/** An ID as high as they go. */
const nobody = Number.MAX_SAFE_INTEGER - 1

fact('an import writes no link to an entry that the engine does not hold', async ({ store, key }) => {
  const mine = await store.upsert(write('port-links', key, 'mine'))
  const theirs = await store.upsert(write('port-links-other', key, 'theirs'))
  assert.equal(await store.importLinks('port-links', [edge(mine, theirs), edge(mine, mine), edge(mine, nobody)]), 0)
  assert.equal((await held(store, 'port-links', mine)).degree, 0)
})

// ——— when an entry holds ———

const isValid = (node: GraphNode, at: Date): boolean => isValidAt(validityOf(node)!, at)

fact('what a write states about its time round trips, and nothing stated is no bound', async ({ store, key }) => {
  const engine = 'tv-roundtrip'
  const bounded = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan, validTo: jun }))
  const open = await store.upsert(write(engine, key, 'likes tea', { validFrom: new Date('2026-03-01T08:00:00+08:00') }))
  const untimed = await store.upsert(write(engine, key, 'is called Alice'))
  const seeded = await store.seed(engine, key, 's', undefined, 10)
  for (const node of [await held(store, engine, bounded), only(seeded, (n) => n.id === bounded)]) {
    assert.deepEqual([node.validFrom, node.validTo, node.supersededAt, node.supersededBy], [jan, jun, undefined, undefined])
    assert.deepEqual([after(jan, -1), jan, after(jun, -1), jun].map((at) => isValid(node, at)), [false, true, true, false])
  }
  const started = await held(store, engine, open)
  assert.deepEqual([started.validFrom, started.validTo], [mar, undefined])
  for (const node of [await held(store, engine, untimed), only(seeded, (n) => n.id === untimed)]) {
    assert.deepEqual([node.validFrom, node.validTo, validityOf(node)], [undefined, undefined, undefined])
  }
})

fact('a refresh replaces a stated bound and keeps one that it does not state', async ({ store, key }) => {
  const engine = 'tv-refresh'
  const bounds = async (id: number) => {
    const { validFrom, validTo } = await held(store, engine, id)
    return [validFrom, validTo]
  }
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan, validTo: jun }))
  await store.upsert(write(engine, key, 'lives in Paris'))
  assert.deepEqual(await bounds(id), [jan, jun])
  await store.upsert(write(engine, key, 'lives in Paris', { validTo: mar }))
  assert.deepEqual(await bounds(id), [jan, mar])
  await store.upsert(write(engine, key, 'lives in Paris', { validFromIfUnset: jun }))
  assert.deepEqual((await bounds(id))[0], jan)

  const bare = await store.upsert(write(engine, key, 'likes tea'))
  await store.upsert(write(engine, key, 'likes tea', { validFromIfUnset: mar }))
  await store.upsert(write(engine, key, 'likes tea', { validFromIfUnset: jun }))
  assert.deepEqual((await bounds(bare))[0], mar)
})

/** What neither an end nor a confirmation may change. */
const settled = (n: GraphNode) => [n.age, n.ages.ordinal, n.ages.volume, n.stability, n.recallCount, n.content]

fact('superseding ends an entry, records by which one and changes nothing of its state', async ({ store, key }) => {
  const engine = 'tv-supersede'
  const old = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const next = await store.upsert(write(engine, key, 'lives in Berlin', { validFrom: mar }))
  const other = await store.upsert(write(engine, key, 'lives in Rome', { validFrom: jun }))
  await crowd(store, engine, key, 3)
  const taken = async (id: number) => {
    const { supersededBy, supersededAt } = await held(store, engine, id)
    return [supersededBy, supersededAt]
  }
  const before = await held(store, engine, old)
  const position = (await held(store, engine, other)).age
  assert.equal(await store.supersede(engine, [{ superseded: old, by: next, at: mar }]), 1)
  const ended = await held(store, engine, old)
  assert.deepEqual([ended.supersededBy, ended.supersededAt, ended.validFrom, ended.validTo], [next, mar, jan, undefined])
  assert.deepEqual(endOf(validityOf(ended)!), mar)
  assert.deepEqual([isValid(ended, after(mar, -1)), isValid(ended, mar)], [true, false])
  assert.deepEqual(settled(ended), settled(before))
  assert.equal((await held(store, engine, other)).age, position)

  // The same successor can state another time, and a different one is not written.
  assert.equal(await store.supersede(engine, [{ superseded: old, by: next, at: after(mar, day) }]), 1)
  assert.deepEqual((await taken(old))[1], after(mar, day))
  assert.equal(await store.supersede(engine, [{ superseded: old, by: other, at: jun }]), 0)
  assert.deepEqual(await taken(old), [next, after(mar, day)])

  // An end without a successor can take one later, and keeps it.
  const orphan = await store.upsert(write(engine, key, 'lives in Oslo'))
  assert.equal(await store.supersede(engine, [{ superseded: orphan, at: jun }]), 1)
  assert.deepEqual(await taken(orphan), [undefined, jun])
  assert.equal(await store.supersede(engine, [{ superseded: orphan, by: other, at: jun }]), 1)
  assert.equal((await taken(orphan))[0], other)
  assert.equal(await store.supersede(engine, [{ superseded: orphan, at: jun }]), 1)
  assert.equal((await taken(orphan))[0], other)
  assert.ok(idsOf(await store.seed(engine, key, 's', 'Paris', 10)).includes(old), 'and what ended is still found')
})

fact('an end records its reason, changes nothing of the state, and the first one stays', async ({ store, key }) => {
  const engine = 'tv-end'
  const end = async (id: number, reason: string, at: Date, by?: number) => (await store.end(engine, { id, reason, at, ...(by !== undefined && { by }) })).outcome
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const other = await store.upsert(write(engine, key, 'lives in Rome', { validFrom: jun }))
  await crowd(store, engine, key, 3)
  const before = await held(store, engine, id)
  const first = await store.end(engine, { id, reason: 'moved away', at: mar })
  assert.equal(first.outcome, 'ended')
  const ended = await held(store, engine, id)
  assert.deepEqual([ended.endedReason, ended.validTo, ended.supersededAt, ended.revision], ['moved away', mar, undefined, first.revision])
  assert.ok(ended.revision! > before.revision!)
  assert.deepEqual([endOf(validityOf(ended)!), validityOf(ended)!.endedReason], [mar, 'moved away'])
  assert.deepEqual(settled(ended), settled(before))
  assert.equal(await end(id, 'a different reason', jun), 'already-ended')
  const kept = await held(store, engine, id)
  assert.deepEqual([kept.endedReason, kept.validTo, kept.revision], ['moved away', mar, ended.revision])

  // The earlier of the stated end and this one holds.
  const closed = await store.upsert(write(engine, key, 'lives in Oslo', { validFrom: jan, validTo: mar }))
  assert.equal(await end(closed, 'stated', jun), 'ended')
  assert.deepEqual((await held(store, engine, closed)).validTo, mar)
  const planned = await store.upsert(write(engine, key, 'lives in Bern', { validFrom: jan, validTo: jun }))
  assert.equal(await end(planned, 'stated', mar), 'ended')
  assert.deepEqual((await held(store, engine, planned)).validTo, mar)

  // An entry that another one already replaced is refused to a third.
  const replaced = await store.upsert(write(engine, key, 'lives in Lima', { validFrom: jan }))
  assert.equal(await end(replaced, 'replaced', mar, other), 'ended')
  const successor = await held(store, engine, replaced)
  assert.deepEqual([successor.supersededBy, successor.supersededAt, successor.endedReason], [other, mar, 'replaced'])
  assert.equal(await end(replaced, 'again', jun, id), 'refused')
  assert.equal(await end(replaced, 'again', jun, other), 'already-ended')
  const superseded = await store.upsert(write(engine, key, 'lives in Nice'))
  await store.supersede(engine, [{ superseded, by: other, at: mar }])
  assert.equal(await end(superseded, 'replaced', jun, id), 'refused')
  assert.equal((await held(store, engine, superseded)).endedReason, undefined)

  assert.equal(await end(987654, 'x', mar), 'missing')
  assert.equal((await store.end('another-engine', { id, reason: 'x', at: mar })).outcome, 'missing')
})

fact('links of a kind are read among a set, within one task', async ({ store, key }) => {
  const engine = 'tv-typed'
  const a = await store.upsert(write(engine, key, 'alpha claim'))
  const b = await store.upsert(write(engine, key, 'beta claim'))
  const c = await store.upsert(write(engine, key, 'gamma claim'))
  const outside = await store.upsert(write(engine, `${key}-elsewhere`, 'delta claim'))
  await link(store, engine, a, b, 'disputes', 1)
  await link(store, engine, c, a, 'amends', 1)
  await link(store, engine, b, c, undefined, 1, true)
  await link(store, engine, a, c, 'other-kind', 1)
  await link(store, engine, a, outside, 'disputes', 1)
  const among = async (ids: number[], kinds: string[], by = engine) => (await store.linksAmong(by, key, ids, kinds)).map((l) => [l.kind, l.from, l.to]).sort()
  assert.deepEqual(await among([a, b, c, outside], ['disputes', 'amends']), [['amends', c, a], ['disputes', a, b]])
  assert.deepEqual(await among([a, c], ['disputes', 'amends']), [['amends', c, a]])
  assert.deepEqual(await among([a, b, c], []), [])
  assert.deepEqual(await among([], ['disputes']), [])
  assert.deepEqual(await among([a, b, c], ['disputes'], 'another-engine'), [])
  await link(store, engine, a, b, undefined, 5, true)
  assert.equal((await among([a, b, c], ['disputes', 'amends'])).length, 2)
})

fact('a confirmation only moves forward, stays through a refresh and changes nothing of the state', async ({ store, key }) => {
  const engine = 'tv-confirm'
  const confirm = async (id: number, at: Date) => (await store.confirm(engine, { id, at })).outcome
  const checked = async (id: number) => {
    const { recheck, confirmedAt } = await held(store, engine, id)
    return [recheck, confirmedAt]
  }
  const id = await store.upsert(write(engine, key, 'the vault door is red', { recheck: 'check-17' }))
  await crowd(store, engine, key, 2)
  const before = await held(store, engine, id)
  assert.deepEqual(await checked(id), ['check-17', undefined])
  const stamped = await store.confirm(engine, { id, at: mar })
  assert.equal(stamped.outcome, 'stamped')
  const node = await held(store, engine, id)
  assert.deepEqual([node.confirmedAt, node.revision], [mar, stamped.revision])
  assert.ok(node.revision! > before.revision!)
  assert.deepEqual(settled(node), settled(before))
  assert.equal(await confirm(id, jan), 'unchanged')
  assert.equal(await confirm(id, mar), 'unchanged')
  assert.deepEqual(await checked(id), ['check-17', mar])
  assert.equal(await confirm(id, jun), 'stamped')

  await store.upsert(write(engine, key, 'the vault door is red'))
  assert.deepEqual(await checked(id), ['check-17', jun])
  await store.upsert(write(engine, key, 'the vault door is red', { recheck: 'check-18' }))
  assert.deepEqual(await checked(id), ['check-18', jun])
  const stale = await store.confirm(engine, { id, at: after(jun, 30 * day), expectedRevision: before.revision })
  assert.deepEqual([stale.outcome, stale.revision], ['changed', (await held(store, engine, id)).revision])
  assert.deepEqual(await checked(id), ['check-18', jun])

  await store.end(engine, { id, reason: 'stale', at: after(jun, day) })
  assert.equal(await confirm(id, after(jun, 60 * day)), 'ended')
  assert.equal(await confirm(987654, mar), 'missing')
  assert.equal((await store.confirm('another-engine', { id, at: mar })).outcome, 'missing')
})

// ——— the same words more than once ———

fact('the same words are one entry for each stated occurrence', async ({ store, key }) => {
  const engine = 'tv-occurrence'
  const words = '晚安  '
  const night = (occurrence?: string, felt?: string, more: Partial<GraphNodeWrite> = {}) =>
    write(engine, key, words, { ...(occurrence !== undefined && { occurrence }), ...(felt !== undefined && { metadata: { felt } }), ...more })
  const plain = await store.upsert(night(undefined, 'tired'))
  const monday = await store.upsert(night('chat/1', 'calm', { recheck: 'a', validFrom: jan }))
  const tuesday = await store.upsert(night('chat/2', 'sad', { recheck: 'b', validFrom: mar }))
  assert.equal(new Set([plain, monday, tuesday]).size, 3)
  assert.ok(![plain, monday, tuesday].includes(await store.upsert(write(engine, key, '晚安'))), 'blanks at the end are content like any other')
  assert.equal(await store.upsert(night()), plain)
  assert.equal(await store.upsert(night('chat/1', 'happy', { recheck: 'c' })), monday)
  await store.end(engine, { id: tuesday, reason: 'over', at: jun })

  const read = async (id: number) => {
    const n = await held(store, engine, id)
    return [n.content, n.occurrence, n.metadata?.felt, n.recheck, n.validFrom, n.endedReason]
  }
  assert.deepEqual(await read(plain), [words, undefined, 'tired', undefined, undefined, undefined])
  assert.deepEqual(await read(monday), [words, 'chat/1', 'happy', 'c', jan, undefined])
  assert.deepEqual(await read(tuesday), [words, 'chat/2', 'sad', 'b', mar, 'over'])
  assert.deepEqual((await store.seed(engine, key, 's', undefined, 10)).flatMap((n) => n.occurrence ?? []).sort(), ['chat/1', 'chat/2'])

  assert.equal((await store.find(engine, key, 's', words, undefined))?.id, plain)
  const found = await store.find(engine, key, 's', words, 'chat/2')
  assert.deepEqual([found?.id, found?.endedReason], [tuesday, 'over'])
  assert.equal(await store.find(engine, key, 's', words, 'chat/3'), undefined)
  assert.equal(await store.find(engine, key, 'elsewhere', words, 'chat/1'), undefined)
})

fact('an import tells occurrences apart', async ({ store, key }) => {
  const engine = 'tv-occurrence-port'
  const there = await store.upsert(write(engine, key, 'good night', { occurrence: 'chat/1' }))
  const night = (occurrence?: string) => imported('good night', { stability: 9, ...(occurrence !== undefined && { occurrence }) })
  const results = await store.importNodes(engine, key, [night('chat/1'), night(), night('chat/2'), night('chat/2')])
  assert.deepEqual(results.map((r) => r.inserted), [false, true, true, false])
  assert.deepEqual([results[0]!.id, results[3]!.id], [there, results[2]!.id])
  assert.deepEqual((await store.exportTask(engine, key, 's')).nodes.map((n) => n.occurrence ?? 'none').sort(), ['chat/1', 'chat/2', 'none'])
})

fact('what is due are current entries that can be checked, never confirmed ones first', async ({ store, key }) => {
  const engine = 'tv-due'
  const never = await store.upsert(write(engine, key, 'never checked', { recheck: 'a' }))
  const old = await store.upsert(write(engine, key, 'checked long ago', { recheck: 'b' }))
  const recent = await store.upsert(write(engine, key, 'checked lately', { recheck: 'c' }))
  await store.upsert(write(engine, key, 'no re-check at all'))
  const ended = await store.upsert(write(engine, key, 'ended', { recheck: 'd' }))
  await store.upsert(write(engine, key, 'starts later', { recheck: 'e', validFrom: utc(2031, 6) }))
  await store.upsert(write(engine, `${key}-elsewhere`, 'another task', { recheck: 'f' }))
  await store.confirm(engine, { id: old, at: jan })
  await store.confirm(engine, { id: recent, at: jun })
  await store.end(engine, { id: ended, reason: 'stale', at: mar })
  const state = async () => {
    const { recallCount, revision, confirmedAt } = await held(store, engine, never)
    return [recallCount, revision, confirmedAt]
  }
  const before = await state()

  const july = utc(2026, 7)
  const due = await store.due(engine, key, 's', mar, july, 10)
  assert.deepEqual(idsOf(due), [never, old])
  assert.deepEqual([due[0]!.recheck, due[0]!.confirmedAt], ['a', undefined])
  assert.deepEqual(idsOf(await store.due(engine, key, 's', mar, july, 1)), [never])
  assert.deepEqual(await store.due(engine, key, 's', mar, july, 0), [])
  assert.deepEqual(await store.due(engine, key, 'other-scope', mar, july, 10), [])
  assert.equal((await store.due(engine, key, undefined, utc(2027, 6), july, 10)).length, 3)
  assert.deepEqual(await state(), before)
})

// ——— revisions ———

const revisionOf = async (store: Store, engine: string, id: number): Promise<number> => (await held(store, engine, id)).revision!

fact('an end applies only to the revision it was decided on', async ({ store, key }) => {
  const engine = 'tv-revision'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const other = await store.upsert(write(engine, key, 'lives in Rome'))
  const reviewed = await revisionOf(store, engine, id)
  await store.touch(engine, [{ id, stability: 5 }])
  await link(store, engine, id, other, undefined, 1, true)
  assert.equal(await revisionOf(store, engine, id), reviewed, 'a use does not move it on')
  await store.upsert(write(engine, key, 'lives in Paris', { headline: 'reviewed claim, since reworded' }))
  const rewritten = await held(store, engine, id)
  assert.ok(rewritten.revision! > reviewed)
  assert.deepEqual([rewritten.validFrom, rewritten.validTo], [jan, undefined])

  const stale = await store.end(engine, { id, reason: 'outdated', at: mar, expectedRevision: reviewed })
  assert.deepEqual([stale.outcome, stale.revision], ['changed', rewritten.revision])
  const untouched = await held(store, engine, id)
  assert.deepEqual([untouched.endedReason, untouched.validTo, untouched.revision], [undefined, undefined, rewritten.revision])
  assert.equal((await store.end(engine, { id, reason: 'outdated', at: mar, expectedRevision: rewritten.revision })).outcome, 'ended')

  const before = await revisionOf(store, engine, other)
  await store.supersede(engine, [{ superseded: other, by: id, at: mar }])
  assert.ok(await revisionOf(store, engine, other) > before)
})

fact('a refresh that changes nothing leaves the revision', async ({ store, key }) => {
  const engine = 'tv-revision-repeat'
  const said = write(engine, key, 'lives in Paris', { validFrom: jan, metadata: { a: '1', b: '2' } })
  const id = await store.upsert(said)
  const reviewed = await revisionOf(store, engine, id)
  await store.upsert(said)
  await store.upsert({ ...said, metadata: { b: '2', a: '1' } })
  await store.upsert({ ...said, signals: { salience: 3 } })
  await store.upsert({ ...said, metadata: undefined, validFrom: undefined, gradeStated: false, headlineStated: false })
  assert.equal(await revisionOf(store, engine, id), reviewed)

  const other = await store.upsert(write(engine, key, 'likes tea'))
  const before = await revisionOf(store, engine, other)
  await store.upsert(write(engine, key, 'likes tea', { headline: 'reworded' }))
  const changed = await revisionOf(store, engine, other)
  assert.ok(changed > before)
  await store.upsert(write(engine, key, 'likes tea', { headline: 'reworded', validTo: jun }))
  assert.ok(await revisionOf(store, engine, other) > changed)
  assert.equal((await store.end(engine, { id, reason: 'moved away', at: mar, expectedRevision: reviewed })).outcome, 'ended')
})

fact('a conditional delete keeps an entry that changed since it was judged', async ({ store, key }) => {
  const engine = 'tv-delete-judged'
  const id = await store.upsert(write(engine, key, 'lives in Paris'))
  const other = await store.upsert(write(engine, key, 'likes tea'))
  await crowd(store, engine, key, 3)
  const deletedAfter = async (change: () => Awaitable<unknown>) => {
    const judged = await held(store, engine, id)
    await change()
    return store.deleteIfUnchanged(engine, [judged])
  }
  assert.deepEqual(await deletedAfter(() => store.touch(engine, [{ id, stability }])), [])
  assert.deepEqual(await deletedAfter(() => link(store, engine, id, other, undefined, 1, true)), [])
  assert.deepEqual(await deletedAfter(() => store.upsert(write(engine, key, 'lives in Paris'))), [])
  assert.deepEqual(await deletedAfter(() => store.upsert(write(engine, key, 'lives in Paris', { headline: 'reworded' }))), [])
  assert.deepEqual(await store.deleteIfUnchanged('another engine', [await held(store, engine, id)]), [])
  assert.deepEqual(await store.deleteIfUnchanged(engine, [await held(store, engine, id)]), [id])
  assert.equal(await store.get(engine, id), undefined)
  assert.equal((await held(store, engine, other)).degree, 0)
  assert.deepEqual(await around(store, engine, key, [other]), [])
  assert.deepEqual(await store.deleteIfUnchanged(engine, []), [])
})

fact('a supersession without a reason or a revision ends entries as remembering their successor would', async ({ store, key }) => {
  const engine = 'tv-supersede-plain'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const london = await store.upsert(write(engine, key, 'works in London', { validFrom: jan }))
  await store.end(engine, { id: london, reason: 'contract ended', at: mar })
  await store.upsert(write(engine, key, 'lives in Paris', { headline: 'reworded' }))
  const rome = write(engine, key, 'lives and works in Rome', { validFromIfUnset: jun })
  const first = await store.supersedeWith(rome, [{ id: paris }, { id: london }], undefined, jun, undefined)
  const again = await store.supersedeWith(rome, [{ id: paris }, { id: london }], undefined, jun, undefined)
  assert.deepEqual([first.applied, again.applied], [true, true])
  assert.equal(again.successorId, first.successorId)
  assert.deepEqual([...first.predecessors, ...again.predecessors].map((p) => p.standing), Array(4).fill('ended'))
  const endedParis = await held(store, engine, paris)
  assert.deepEqual([endedParis.supersededBy, endedParis.supersededAt, endedParis.endedReason], [first.successorId, jun, undefined])
  const endedLondon = await held(store, engine, london)
  assert.deepEqual([endedLondon.supersededBy, endedLondon.endedReason], [first.successorId, 'contract ended'])
  assert.equal((await held(store, engine, first.successorId!)).endedReason, undefined)
})

fact('a keyed supersession without a reason answers a repeat with its predecessors ended', async ({ store, key }) => {
  const engine = 'tv-supersede-plain-key'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const rome = write(engine, key, 'lives in Rome', { validFrom: mar })
  const op = operation('plain-1', key, 'supersede', 'fp-plain', jun)
  const first = await store.supersedeWith(rome, [{ id: paris }], undefined, mar, op)
  const again = await store.supersedeWith(rome, [{ id: paris }], undefined, mar, { ...op, at: after(jun, day) })
  assert.deepEqual([first.applied, again.applied, again.replayed], [true, true, true])
  assert.equal(again.successorId, first.successorId)
  assert.equal((await held(store, engine, paris)).endedReason, undefined)
  assert.equal(only(again.predecessors).standing, 'ended')
})

fact('an end survives a refresh and a touch', async ({ store, key }) => {
  const engine = 'tv-end-sticks'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  await store.end(engine, { id, reason: 'moved away', at: mar })
  await store.upsert(write(engine, key, 'lives in Paris'))
  await store.touch(engine, [{ id, stability: 50 }])
  const node = await held(store, engine, id)
  assert.deepEqual([node.endedReason, node.validTo, isValid(node, mar)], ['moved away', mar, false])
})

fact('a refresh of an ended entry keeps its end', async ({ store, key }) => {
  const engine = 'tv-refresh-ended'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const untimed = await store.upsert(write(engine, key, 'likes tea'))
  await store.end(engine, { id, reason: 'moved away', at: mar })
  await store.end(engine, { id: untimed, reason: 'stopped', at: mar })
  await store.upsert(write(engine, key, 'lives in Paris', { validFrom: mar, validTo: utc(2026, 12) }))
  await store.upsert(write(engine, key, 'likes tea', { validFromIfUnset: jun }))
  const paris = await held(store, engine, id)
  assert.deepEqual([paris.validFrom, paris.validTo, paris.endedReason, isValid(paris, jun)], [jan, mar, 'moved away', false])
  const tea = await held(store, engine, untimed)
  assert.deepEqual([tea.validFrom, tea.validTo], [undefined, mar])
})

const times = <T>(count: number, call: (i: number) => Awaitable<T>): Promise<T[]> => Promise.all(Array.from({ length: count }, async (_, i) => call(i)))

fact('of ends that race, one applies', async ({ store, key }) => {
  const engine = 'tv-end-race'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const expectedRevision = await revisionOf(store, engine, id)
  const outcomes = (await times(6, (i) => store.end(engine, { id, reason: `reason ${i}`, at: mar, expectedRevision }))).map((r) => r.outcome)
  only(outcomes, (o) => o === 'ended')
  assert.ok(outcomes.every((o) => o === 'ended' || o === 'already-ended' || o === 'changed'), outcomes.join())
  assert.match((await held(store, engine, id)).endedReason!, /^reason /)
})

fact('superseding writes nothing for an entry that the engine does not hold', async ({ store, key }) => {
  const mine = await store.upsert(write('tv-mine', key, 'mine'))
  const theirs = await store.upsert(write('tv-theirs', key, 'theirs'))
  assert.equal(await store.supersede('tv-mine', [{ superseded: theirs, by: mine, at: mar }, { superseded: nobody, by: mine, at: mar }]), 0)
  assert.equal((await held(store, 'tv-theirs', theirs)).supersededAt, undefined)
})

fact('removing a successor leaves the entry it superseded ended', async ({ store, key }) => {
  const engine = 'tv-removed'
  const old = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const next = await store.upsert(write(engine, key, 'lives in Berlin', { validFrom: mar }))
  await store.supersede(engine, [{ superseded: old, by: next, at: mar }])
  assert.equal(await store.delete(engine, [next]), 1)
  const ended = await held(store, engine, old)
  assert.deepEqual([ended.supersededAt, isValid(ended, jun)], [mar, false])
  // The place of a successor that is gone can be taken.
  const later = await store.upsert(write(engine, key, 'lives in Rome'))
  assert.notEqual(later, next)
  assert.equal(await store.supersede(engine, [{ superseded: old, by: later, at: jun }]), 1)
  const retaken = await held(store, engine, old)
  assert.deepEqual([retaken.supersededBy, retaken.supersededAt], [later, jun])
})

fact('an import carries when an entry holds and what replaced it', async ({ store, key }) => {
  const [source, target] = ['tv-port-src', 'tv-port-dst']
  const old = await store.upsert(write(source, key, 'lives in Paris', { validFrom: jan, validTo: jun }))
  const next = await store.upsert(write(source, key, 'lives in Berlin', { validFrom: mar }))
  await store.supersede(source, [{ superseded: old, by: next, at: mar }])
  const exported = await store.exportTask(source, key, 's')
  const carriedOld = only(exported.nodes, (n) => n.id === old)
  assert.deepEqual([carriedOld.supersededBy, carriedOld.supersededAt], [next, mar])

  // The end comes with the entry, so an import that stops here leaves it ended rather than current.
  const { ids } = await carry(store, target, `${key}-to`, exported)
  const ended = await held(store, target, ids.get(old)!)
  assert.deepEqual([ended.supersededAt, ended.supersededBy, isValid(ended, jun)], [mar, undefined, false])
  await store.supersede(target, exported.nodes.filter((n) => n.supersededBy !== undefined).map((n) => ({ superseded: ids.get(n.id)!, by: ids.get(n.supersededBy!)!, at: n.supersededAt! })))
  const arrived = await held(store, target, ids.get(old)!)
  assert.deepEqual([arrived.validFrom, arrived.validTo, arrived.supersededAt, arrived.supersededBy], [jan, jun, mar, ids.get(next)])
  const successor = await held(store, target, ids.get(next)!)
  assert.deepEqual([successor.validFrom, successor.validTo, successor.supersededAt], [mar, undefined, undefined])
})

// ——— calls with a key ———

fact('a keyed write that is repeated leaves one revision', async ({ store, key }) => {
  const engine = 'tv-keyed-remember'
  const probe = await store.upsert(write(engine, key, 'an unrelated probe'))
  const op = operation('remember-1', key, 'remember', 'fp-a', jun)
  const first = await store.upsertKeyed(write(engine, key, 'lives in Paris'), op)
  assert.deepEqual([first.replayed, first.receipt?.outcome], [false, 'created'])
  const revision = await revisionOf(store, engine, first.value)
  assert.deepEqual([first.receipt!.nodeId, first.receipt!.revision], [first.value, revision])
  const probeAge = (await held(store, engine, probe)).ages.ordinal
  const again = await store.upsertKeyed(write(engine, key, 'lives in Paris'), { ...op, at: after(jun, 2 * day) })
  assert.deepEqual([again.replayed, again.value, again.receipt?.outcome], [true, first.value, 'created'])
  assert.equal(await revisionOf(store, engine, first.value), revision)
  assert.equal((await held(store, engine, probe)).ages.ordinal, probeAge)
})

fact('a keyed write of content that is there reports it refreshed', async ({ store, key }) => {
  const engine = 'tv-keyed-refresh'
  const other = await store.upsert(write(engine, key, "another writer's fact"))
  const landed = await store.upsertKeyed(write(engine, key, "another writer's fact"), operation('remember-2', key, 'remember', 'fp-a', jun))
  assert.deepEqual([landed.value, landed.receipt?.outcome], [other, 'refreshed'])
})

fact('a keyed link that is repeated adds no weight', async ({ store, key }) => {
  const engine = 'tv-keyed-relate'
  const from = await store.upsert(write(engine, key, 'the claim'))
  const to = await store.upsert(write(engine, key, 'the doubt'))
  const op = operation('relate-1', key, 'relate', 'fp-r', jun)
  const first = await store.linkKeyed(engine, from, to, 'disputes', 1, op)
  const again = await store.linkKeyed(engine, from, to, 'disputes', 1, { ...op, at: after(jun, day) })
  assert.deepEqual([first.value, first.replayed, again.replayed], [true, false, true])
  assert.equal(only(await around(store, engine, key, [from])).weight, 1)
  assert.equal(first.receipt?.nodeId, from)
})

fact('a keyed link across engines writes no link and no receipt', async ({ store, key }) => {
  const [engine, other] = ['tv-link-a', 'tv-link-b']
  const mine = await store.upsert(write(engine, key, 'held by the first engine'))
  const mate = await store.upsert(write(engine, key, 'also held by the first engine'))
  const theirs = await store.upsert(write(other, key, 'held by the second engine'))
  const toOther = await store.linkKeyed(engine, mine, theirs, 'disputes', 1, operation('link-to', key, 'relate', 'fp-a', jun))
  const fromOther = await store.linkKeyed(engine, theirs, mine, 'disputes', 1, operation('link-from', key, 'relate', 'fp-b', jun))
  assert.deepEqual([toOther.value, toOther.receipt, fromOther.value, fromOther.receipt], [false, undefined, false, undefined])
  assert.equal((await counted(store, engine, key))[2], 0)
  assert.equal((await counted(store, other, key))[2], 0)
  assert.equal(await store.receipt(engine, key, 'link-to', jun), undefined)
  assert.equal((await store.linkKeyed(engine, mine, mate, 'disputes', 1, operation('link-in', key, 'relate', 'fp-c', jun))).value, true)
  assert.equal((await counted(store, engine, key))[2], 1)
})

fact('a keyed confirmation that is repeated stamps once', async ({ store, key }) => {
  const engine = 'tv-keyed-confirm'
  const id = await store.upsert(write(engine, key, 'the deploy key is in the vault', { recheck: 'ask the vault' }))
  const op = operation('confirm-1', key, 'confirm', 'fp-c', jun)
  const first = await store.confirmKeyed(engine, { id, at: mar }, op)
  const revision = await revisionOf(store, engine, id)
  const again = await store.confirmKeyed(engine, { id, at: jun }, { ...op, at: after(jun, day) })
  assert.equal(first.value.outcome, 'stamped')
  assert.deepEqual([again.replayed, again.value.outcome, again.value.revision], [true, 'unchanged', revision])
  const node = await held(store, engine, id)
  assert.deepEqual([node.confirmedAt, node.revision], [mar, revision])
})

fact('a keyed end that is repeated answers from its receipt that it had ended', async ({ store, key }) => {
  const engine = 'tv-keyed-end'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const end = { id, reason: 'moved away', at: mar, expectedRevision: await revisionOf(store, engine, id) }
  const op = operation('end-1', key, 'end', 'fp-e', jun)
  const first = await store.endKeyed(engine, end, op)
  const again = await store.endKeyed(engine, end, { ...op, at: after(jun, day) })
  assert.equal(first.value.outcome, 'ended')
  assert.deepEqual([again.replayed, again.value.outcome, again.value.revision], [true, 'already-ended', first.value.revision])
  assert.equal(await revisionOf(store, engine, id), first.value.revision)
})

fact('a key that is used again for something else is refused', async ({ store, key }) => {
  const engine = 'tv-keyed-conflict'
  const { value: id } = await store.upsertKeyed(write(engine, key, 'lives in Paris'), operation('shared', key, 'remember', 'fp-a', jun))
  const revision = await revisionOf(store, engine, id)
  await refused(() => store.upsertKeyed(write(engine, key, 'lives in Rome'), operation('shared', key, 'remember', 'fp-b', jun)), KeyConflictError)
  await refused(() => store.endKeyed(engine, { id, reason: 'moved', at: mar }, operation('shared', key, 'end', 'fp-a', jun)), KeyConflictError)
  const node = await held(store, engine, id)
  assert.deepEqual([node.revision, node.endedReason], [revision, undefined])
  only(await store.seed(engine, key, 's', undefined, 10))
})

fact('a call that took no effect leaves no receipt', async ({ store, key }) => {
  const engine = 'tv-keyed-noeffect'
  const id = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const current = await revisionOf(store, engine, id)
  const op = operation('end-2', key, 'end', 'fp-e', jun)
  const stale = await store.endKeyed(engine, { id, reason: 'moved', at: mar, expectedRevision: current + 5 }, op)
  assert.deepEqual([stale.value.outcome, stale.receipt], ['changed', undefined])
  assert.equal(await store.receipt(engine, key, 'end-2', jun), undefined)
  const landed = await store.endKeyed(engine, { id, reason: 'moved', at: mar, expectedRevision: current }, op)
  assert.equal(landed.value.outcome, 'ended')
  assert.ok(landed.receipt)
})

fact('a receipt is read without effect and belongs to its task', async ({ store, key }) => {
  const engine = 'tv-keyed-read'
  const another = `${key}-another-task`
  const { value: id } = await store.upsertKeyed(write(engine, key, 'lives in Paris'), operation('read-1', key, 'remember', 'fp-a', jun, 7))
  const revision = await revisionOf(store, engine, id)
  const read = await store.receipt(engine, key, 'read-1', after(jun, day))
  await store.receipt(engine, key, 'read-1', after(jun, day))
  assert.deepEqual([read?.kind, read?.nodeId, read?.expiresAt], ['remember', id, after(jun, 7 * day)])
  assert.equal(await revisionOf(store, engine, id), revision)
  assert.equal(await store.receipt(engine, another, 'read-1', after(jun, day)), undefined)
  assert.equal(await store.receipt('another-engine', key, 'read-1', after(jun, day)), undefined)
  assert.equal((await store.upsertKeyed(write(engine, another, 'lives in Paris'), operation('read-1', another, 'remember', 'fp-z', jun))).replayed, false)
})

fact('a receipt that has expired is removed, and its key is new', async ({ store, key }) => {
  const engine = 'tv-keyed-expiry'
  await store.upsertKeyed(write(engine, key, 'lives in Paris'), operation('old', key, 'remember', 'fp-a', jan, 30))
  const later = after(jan, 31 * day)
  assert.equal(await store.receipt(engine, key, 'old', later), undefined)
  await store.upsertKeyed(write(engine, key, 'lives in Rome'), operation('newer', key, 'remember', 'fp-b', later))
  assert.equal(await store.receipt(engine, key, 'old', after(jan, 5 * day)), undefined, 'the next keyed write removed it')
  const again = await store.upsertKeyed(write(engine, key, 'lives in Paris'), operation('old', key, 'remember', 'fp-a', later))
  assert.deepEqual([again.replayed, again.receipt?.outcome, again.receipt?.expiresAt], [false, 'refreshed', after(later, 30 * day)])
})

fact('of keyed writes that race, one is written', async ({ store, key }) => {
  const engine = 'tv-keyed-race'
  const op = operation('race', key, 'remember', 'fp-a', jun)
  const results = await times(6, () => store.upsertKeyed(write(engine, key, 'lives in Paris'), op))
  const winner = only(results, (r) => !r.replayed)
  assert.equal(new Set(results.map((r) => r.value)).size, 1)
  assert.equal(await revisionOf(store, engine, winner.value), winner.receipt?.revision)
  only(await store.seed(engine, key, 's', undefined, 10))
})

fact("keyed ends and confirmations that race answer with the first one's receipt", async ({ store, key }) => {
  const engine = 'tv-keyed-race-guard'
  const ending = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const end = { id: ending, reason: 'moved', at: mar, expectedRevision: await revisionOf(store, engine, ending) }
  const ends = await times(8, () => store.endKeyed(engine, end, operation('race-end', key, 'end', 'fp-e', jun)))
  only(ends, (r) => !r.replayed)
  assert.ok(ends.every((r) => r.receipt && r.value.outcome === (r.replayed ? 'already-ended' : 'ended')))

  const checking = await store.upsert(write(engine, key, 'the deploy key is in the vault', { recheck: 'ask the vault' }))
  const confirm = { id: checking, at: mar, expectedRevision: await revisionOf(store, engine, checking) }
  const confirms = await times(8, () => store.confirmKeyed(engine, confirm, operation('race-confirm', key, 'confirm', 'fp-c', jun)))
  only(confirms, (r) => !r.replayed)
  assert.ok(confirms.every((r) => r.receipt && r.value.outcome === (r.replayed ? 'unchanged' : 'stamped')))
})

// ——— a successor stored together with the ends of what it replaces ———

const judged = async (store: Store, engine: string, ...ids: number[]): Promise<GraphPredecessor[]> => Promise.all(ids.map(async (id) => ({ id, expectedRevision: await revisionOf(store, engine, id) })))

fact('a supersession stores the successor and ends every predecessor', async ({ store, key }) => {
  const engine = 'tv-atomic'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const london = await store.upsert(write(engine, key, 'works in London', { validFrom: jan }))
  const state = async () => {
    const { stability: s, recallCount, content } = await held(store, engine, paris)
    return [s, recallCount, content]
  }
  const before = await state()
  const result = await store.supersedeWith(write(engine, key, 'lives and works in Rome', { validFrom: mar }), await judged(store, engine, paris, london), 'relocated', mar, undefined)
  assert.equal(result.applied, true)
  assert.deepEqual(result.predecessors.map((p) => p.standing), ['ended', 'ended'])
  const rome = await held(store, engine, result.successorId!)
  assert.deepEqual([rome.validFrom, rome.endedReason, rome.revision], [mar, undefined, result.successorRevision])
  for (const id of [paris, london]) {
    const ended = await held(store, engine, id)
    assert.deepEqual([ended.endedReason, ended.supersededBy, ended.supersededAt], ['relocated', rome.id, mar])
    assert.equal(ended.revision, only(result.predecessors, (p) => p.id === id).revision)
  }
  assert.deepEqual(await state(), before)
  assert.equal(result.receipt, undefined)
})

fact('one predecessor that changed stores nothing and is named', async ({ store, key }) => {
  const engine = 'tv-atomic-stale'
  const fresh = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const stale = await store.upsert(write(engine, key, 'works in London', { validFrom: jan }))
  const predecessors = await judged(store, engine, fresh, stale)
  await store.upsert(write(engine, key, 'works in London', { headline: 'reworded since the review' }))
  const current = await revisionOf(store, engine, stale)
  const { revision: freshRevision, ages: { ordinal: age } } = await held(store, engine, fresh)
  const result = await store.supersedeWith(write(engine, key, 'lives and works in Rome', { validFrom: mar }), predecessors, 'relocated', mar, operation('atomic-stale', key, 'supersede', 'fp-s', jun))
  assert.deepEqual([result.applied, result.successorId, result.receipt], [false, undefined, undefined])
  assert.deepEqual(result.predecessors.map((p) => [p.id, p.standing, p.revision]), [[fresh, 'unmoved', freshRevision], [stale, 'changed', current]])
  const now = await held(store, engine, fresh)
  assert.deepEqual([now.revision, now.ages.ordinal], [freshRevision, age])
  assert.deepEqual((await store.seed(engine, key, 's', undefined, 10)).map((n) => n.endedReason), [undefined, undefined])
  assert.equal(await store.receipt(engine, key, 'atomic-stale', jun), undefined)
})

fact('a keyed supersession that is repeated answers with the receipt that names the successor', async ({ store, key }) => {
  const engine = 'tv-atomic-key'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const predecessors = await judged(store, engine, paris)
  const op = operation('atomic-1', key, 'supersede', 'fp-s', jun)
  const successor = write(engine, key, 'lives in Rome', { validFrom: mar })
  const first = await store.supersedeWith(successor, predecessors, 'moved', mar, op)
  const rome = await held(store, engine, first.successorId!)
  const again = await store.supersedeWith(successor, predecessors, 'moved', mar, { ...op, at: after(jun, day) })
  assert.equal(first.applied, true)
  assert.deepEqual([first.receipt?.kind, first.receipt?.nodeId, first.receipt?.outcome], ['supersede', rome.id, 'applied'])
  assert.deepEqual([again.applied, again.replayed, again.successorId, again.successorRevision], [true, true, rome.id, first.successorRevision])
  assert.equal(only(again.predecessors).standing, 'ended')
  assert.equal(await revisionOf(store, engine, rome.id), rome.revision)
  assert.equal((await store.seed(engine, key, 's', undefined, 10)).length, 2)

  const unkeyed = await store.supersedeWith(successor, predecessors, 'moved', mar, undefined)
  assert.deepEqual([unkeyed.applied, only(unkeyed.predecessors).standing], [false, 'changed'])
  await refused(() => store.supersedeWith(write(engine, key, 'lives in Oslo', { validFrom: mar }), predecessors, 'moved', mar, { ...op, fingerprint: 'another call' }), KeyConflictError)
})

fact('a supersession refuses what an end refuses', async ({ store, key }) => {
  const engine = 'tv-atomic-refuse'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const london = await store.upsert(write(engine, key, 'works in London', { validFrom: mar }))
  const count = async () => (await store.seed(engine, key, 's', undefined, 10)).length
  const rome = write(engine, key, 'lives in Rome', { validFrom: mar })
  const first = await store.supersedeWith(rome, await judged(store, engine, paris), 'moved', mar, undefined)
  assert.equal(first.applied, true)
  const before = await count()
  const taken = await store.supersedeWith(write(engine, key, 'lives in Oslo', { validFrom: jun }), await judged(store, engine, paris), 'moved again', jun, undefined)
  assert.equal(only(taken.predecessors).standing, 'changed')
  // One that would end before it began, and one that isn't there.
  const early = await store.supersedeWith(write(engine, key, 'works in Madrid', { validFrom: jan }), [...await judged(store, engine, london), { id: 987654, expectedRevision: 0 }], 'moved', jan, undefined)
  assert.equal(early.applied, false)
  assert.deepEqual(early.predecessors.map((p) => p.standing), ['refused', 'missing'])
  assert.equal(await count(), before)

  const romeId = first.successorId!
  const itself = await store.supersedeWith(rome, await judged(store, engine, romeId), 'x', mar, undefined)
  assert.deepEqual([itself.applied, only(itself.predecessors).standing], [false, 'refused'])
  assert.equal((await held(store, engine, romeId)).endedReason, undefined)
})

fact('a supersession whose successor has ended applies nothing', async ({ store, key }) => {
  const engine = 'tv-atomic-ended-successor'
  const open = await store.upsert(write(engine, key, 'status open', { validFrom: jan }))
  const closing = await store.supersedeWith(write(engine, key, 'status closed', { validFrom: mar }), await judged(store, engine, open), 'closed', mar, undefined)
  assert.equal(closing.applied, true)
  const closed = closing.successorId!
  const openRevision = await revisionOf(store, engine, open)
  const state = async () => {
    const { endedReason, supersededBy, revision } = await held(store, engine, closed)
    return [endedReason, supersededBy, revision]
  }
  const before = await state()
  // The same words are the entry that ended, not a new one.
  const reopening = await store.supersedeWith(write(engine, key, 'status open', { validFrom: jun }), await judged(store, engine, closed), 'reopened', jun, operation('reopen', key, 'supersede', 'fp-s', jun))
  assert.deepEqual([reopening.applied, reopening.successorId, only(reopening.predecessors).standing], [false, undefined, 'refused'])
  assert.deepEqual(await state(), before)
  const openNow = await held(store, engine, open)
  assert.deepEqual([openNow.validFrom, openNow.endedReason, openNow.supersededBy, openNow.supersededAt, openNow.revision], [jan, 'closed', closed, mar, openRevision])
  assert.equal(await store.receipt(engine, key, 'reopen', jun), undefined)
})

fact('a supersession of nothing, or of one entry twice, is refused and stores nothing', async ({ store, key }) => {
  const engine = 'tv-atomic-names'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const [predecessor] = await judged(store, engine, paris)
  const op = operation('atomic-names', key, 'supersede', 'fp-s', jun)
  const successor = write(engine, key, 'lives in Rome', { validFrom: mar })
  await refused(() => store.supersedeWith(successor, [], 'moved', mar, op), ArgumentError)
  await refused(() => store.supersedeWith(successor, [predecessor!, predecessor!], 'moved', mar, op), ArgumentError)
  only(await store.seed(engine, key, 's', undefined, 10))
  assert.equal(await store.receipt(engine, key, 'atomic-names', jun), undefined)
})

fact('a receipt that expires at the end of time is stored and answers', async ({ store, key }) => {
  const engine = 'tv-keyed-forever'
  const op = { ...operation('forever', key, 'remember', 'fp-a', jun), expiresAt: new Date('9999-12-31T23:59:59.999Z') }
  const first = await store.upsertKeyed(write(engine, key, 'lives in Paris'), op)
  const again = await store.upsertKeyed(write(engine, key, 'lives in Paris'), { ...op, at: utc(2076, 6) })
  assert.deepEqual([first.replayed, again.replayed, again.value], [false, true, first.value])
  assert.ok(await store.receipt(engine, key, 'forever', utc(3026, 6)))
})

fact('of keyed supersessions that race, one is written', async ({ store, key }) => {
  const engine = 'tv-atomic-race'
  const paris = await store.upsert(write(engine, key, 'lives in Paris', { validFrom: jan }))
  const predecessors = await judged(store, engine, paris)
  const op = operation('atomic-race', key, 'supersede', 'fp-s', jun)
  const results = await times(6, () => store.supersedeWith(write(engine, key, 'lives in Rome', { validFrom: mar }), predecessors, 'moved', mar, op))
  assert.ok(results.every((r) => r.applied))
  only(results, (r) => !r.replayed)
  assert.equal(new Set(results.map((r) => r.successorId)).size, 1)
  assert.equal((await store.seed(engine, key, 's', undefined, 10)).length, 2)
})

fact('removing an entry removes its receipts', async ({ store, key }) => {
  const engine = 'tv-keyed-forget'
  await store.upsertKeyed(write(engine, key, 'lives in Paris'), operation('gone', key, 'remember', 'fp-a', jun))
  assert.ok(await store.receipt(engine, key, 'gone', jun))
  await store.forget(engine, key, undefined)
  assert.equal(await store.receipt(engine, key, 'gone', jun), undefined)
})

// ——— reading ———

fact('reads change nothing that is stored', async ({ store, key }) => {
  const engine = 'tv-reads'
  const stored = async () => {
    const { nodes, links } = await store.exportTask(engine, key, undefined)
    return [
      ...nodes.map((n) => [n.id, n.recallCount, n.stability, n.difficulty, n.age, n.strengthAge, { ...n.ages }, n.degree, n.revision, n.confirmedAt]),
      ...links.map((l) => [l.from, l.to, l.kind, l.weight, l.age, { ...l.ages }, l.connects]),
    ]
  }
  const a = await store.upsert(write(engine, key, 'Alice runs the deploy'))
  const b = await store.upsert(write(engine, key, 'the deploy needs approval'))
  await link(store, engine, a, b, undefined, 2, true)
  await store.touch(engine, [{ id: b, stability: 11, provenanceRetrievability: 2, difficulty: 6.5 }])
  await crowd(store, engine, key, 2)
  const before = await stored()
  assert.ok(before.length > 0)
  await store.seed(engine, key, 's', 'deploy', 10)
  await store.seed(engine, key, undefined, undefined, 10)
  await store.get(engine, a)
  await around(store, engine, key, [a])
  await store.linksAmong(engine, key, [a, b], ['disputes', 'amends'])
  assert.deepEqual(await stored(), before)
})

fact('a scope full of ended entries still returns its current ones', async ({ store, key }) => {
  const engine = 'tv-dense'
  const now = () => jun
  const recall = graphMemory(engine, store, undefined, { now })
  const fill = async (task: string, ended: number) => {
    for (let i = 0; i < 5; i++) await store.upsert(write(engine, task, `the client lives in current-${i}`, { validFrom: jan }))
    for (let i = 0; i < ended; i++) {
      const id = await store.upsert(write(engine, task, `the client lives in ended-${i} and lives`, { validFrom: jan }))
      assert.equal((await store.end(engine, { id, reason: 'moved', at: mar })).outcome, 'ended')
    }
    return task
  }
  const returned = async (taskKey: string, validity: Reading = 'current', by: GraphMemory = recall) =>
    (await by.recall({ taskKey, scope: 's', query: 'client lives', validity })).items.map((i) => i.headline).sort()

  const alone = await returned(await fill(`${key}-0`, 0))
  assert.equal(alone.length, 5)
  for (const ended of [100, 500]) {
    const task = await fill(`${key}-${ended}`, ended)
    assert.deepEqual(await returned(task), alone)
    assert.equal((await returned(task, 'history')).length, 10)
  }
  // In a scope of its own, since a recall refreshes what it returns.
  const capped = graphMemory(engine, store, { widenedCandidateLimit: 0 }, { now })
  assert.ok((await returned(await fill(`${key}-off`, 100), 'current', capped)).every((h) => !h.includes('current-')))
})

fact('a metadata value of null is stored beside the others', async ({ store, key }) => {
  const id = await store.upsert(write('meta', key, 'an entry with a null value', { metadata: { thread: null as unknown as string, kept: 'yes' } }))
  assert.equal((await held(store, 'meta', id)).metadata?.kept, 'yes')
})
