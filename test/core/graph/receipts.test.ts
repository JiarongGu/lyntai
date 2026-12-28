// Calls with a key: repeated after a lost answer, they give their receipt and write nothing twice.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositeMemory } from '../../../src/core/composite.ts'
import { ArgumentError, ArgumentRangeError, KeyConflictError, UnsupportedError } from '../../../src/core/errors.ts'
import { graphMemory, type GraphMemory, type GraphOptions } from '../../../src/core/graph/engine.ts'
import { bagText, fingerprint } from '../../../src/core/keys.ts'
import { lexicalMemory } from '../../../src/core/lexical.ts'
import { perWrite, type Linking } from '../../../src/core/policies/index.ts'
import { limits, type MemoryRef, type MemoryWrite, type Supersession } from '../../../src/core/records.ts'
import type { EntryStore, GraphStore } from '../../../src/core/store.ts'
import { memoryGraph } from '../../../src/stores/memory.ts'
import { fakeWords, say } from '../engine-fakes.ts'
import { idOf, nodeAt, only, withoutSequence } from '../recall/helpers.ts'
import { abilities, day, jan, later, linksFrom, mar, pick, plainStore, thrown } from './helpers.ts'

const name = 'receipts'
interface Setting { store?: GraphStore; name?: string; now?: () => Date; options?: GraphOptions; linking?: Linking[] }
const build = ({ store = memoryGraph(), name: called = name, now = () => jan, options, linking = withoutSequence() }: Setting = {}): GraphMemory => graphMemory(called, store, options, { aging: [perWrite()], now, linking, log: () => {} })
const keyed = (content: string, operationKey: string, write: Partial<MemoryWrite> = {}): MemoryWrite => say(content, { operationKey, ...write })
const remembered = async (engine: GraphMemory, content: string, write?: Partial<MemoryWrite>): Promise<MemoryRef> => (await engine.remember(say(content, write))).reference
const conflict = thrown(KeyConflictError)
const lives = { taskKey: 't', scope: 's', query: 'lives' }
const allIn = (store: GraphStore) => store.seed(name, 't', 's', undefined, 10)

// ——— writing ———

test('a repeated write with a key answers its receipt and moves no revision', async () => {
  const store = memoryGraph(), engine = build({ store }), first = await engine.remember(keyed('lives in Paris', 'k1')), { revision } = await nodeAt(store, first.reference), again = await engine.remember(keyed('lives in Paris', 'k1'))
  const { replayed, outcome, kind, reference } = first.receipt!
  assert.deepEqual({ replayed, outcome, kind, reference }, { replayed: false, outcome: 'created', kind: 'remember', reference: first.reference })
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual(again.reference, first.reference)
  assert.deepEqual(again.ran, ['graph'])
  assert.equal((await nodeAt(store, first.reference)).revision, revision)
  assert.equal((await allIn(store)).length, 1)
})

test('a write with a key in the words of another writer says that it refreshed them', async () => {
  const engine = build()
  await engine.remember(say('lives in Paris'))
  assert.equal((await engine.remember(keyed('lives in Paris', 'k1'))).receipt!.outcome, 'refreshed')
})

test('a write that keeps the stored metadata is another call than one that doesn\'t', async () => {
  const store = memoryGraph(), engine = build({ store }), metadata = { by: 'agent-7' }, keeping = keyed('lives in Paris', 'k1', { metadata, keepStoredMetadata: true })
  await engine.remember(keeping)
  assert.equal((await engine.remember(keeping)).receipt!.replayed, true)
  await assert.rejects(engine.remember({ ...keeping, keepStoredMetadata: false }), conflict)
  await engine.remember(keyed('lives in Rome', 'k2', { metadata }))
  assert.equal(store.receipt(name, 't', 'k2', jan)!.fingerprint, fingerprint('remember', name, 't', 's', 'lives in Rome', undefined, 'Inherit', bagText(metadata), undefined, undefined, undefined))
})

test('a key used again for other content or another call is refused, and nothing is applied', async () => {
  const store = memoryGraph(), engine = build({ store }), { reference } = await engine.remember(keyed('lives in Paris', 'shared'))
  await assert.rejects(engine.remember(keyed('lives in Rome', 'shared')), (error: Error) => error instanceof KeyConflictError && error.key === 'shared')
  await assert.rejects(engine.end('t', reference, { reason: 'moved', operationKey: 'shared' }), conflict)
  assert.equal((await allIn(store)).length, 1)
  assert.equal((await nodeAt(store, reference)).endedReason, undefined)
  assert.equal((await engine.remember(keyed('lives in Rome', 'shared', { taskKey: 'u' }))).receipt!.replayed, false)
})

test('a write with a key states nothing of other entries, and a key that isn\'t one is refused', async () => {
  const engine = build(), paris = await remembered(engine, 'lives in Paris')
  const wrong = [keyed('lives in Rome', 'k', { supersedes: [paris] }), keyed('lives in Rome', 'k', { disputes: [paris] }), keyed('lives in Rome', ' '), keyed('lives in Rome', 'k'.repeat(limits.operationKeyChars + 1))]
  for (const write of wrong) await assert.rejects(engine.remember(write), thrown(ArgumentError))
  assert.equal((await engine.recall(lives)).items.length, 1)
})

test('an engine that can\'t keep a receipt refuses the key, and doesn\'t drop it', async () => {
  const engine = build({ store: plainStore() })
  assert.equal(engine.holdsReceipts, false)
  await assert.rejects(engine.remember(keyed('lives in Paris', 'k')), thrown(UnsupportedError))
  await assert.rejects(engine.receipt('t', 'k'), thrown(UnsupportedError))
  assert.deepEqual((await engine.recall(lives)).items, [])
  await engine.remember(say('lives in Paris'))
  assert.equal((await engine.recall(lives)).items.length, 1)
  await assert.rejects(lexicalMemory('lex', fakeWords()).remember(keyed('lives in Paris', 'k')), thrown(UnsupportedError))
})

// ——— relating ———

const vault = 'the deploy key is in the vault', rotated = 'the deploy key was rotated'
const claimAndDoubt = async (engine: GraphMemory): Promise<[claim: MemoryRef, doubt: MemoryRef]> => [await remembered(engine, vault), await remembered(engine, rotated)]

test('a repeated relation with a key adds no weight, and its receipt can be read', async () => {
  const store = memoryGraph(), engine = build({ store }), [claim, doubt] = await claimAndDoubt(engine), relate = () => engine.relate('t', doubt, claim, 'disputes', 'relate-1')
  assert.equal((await relate())!.replayed, false)
  const again = await relate()
  assert.equal(again!.replayed, true)
  assert.deepEqual(again!.reference, doubt)
  assert.equal(only(await linksFrom(store, doubt)).weight, 1)
  const read = await engine.receipt('t', 'relate-1')
  assert.deepEqual([read!.kind, read!.replayed], ['relate', false])
  assert.equal(await engine.receipt('t', 'never-used'), undefined)
  await assert.rejects(engine.relate('t', doubt, claim, 'amends', 'relate-1'), conflict)
})

test('a relation repeated after one of its entries ended answers its receipt, where a new one is refused', async () => {
  let now = jan
  const engine = build({ now: () => now }), [claim, doubt] = await claimAndDoubt(engine), relate = (key: string) => engine.relate('t', doubt, claim, 'disputes', key), first = await relate('relate-1')
  await engine.end('t', claim, { reason: 'rotated', at: later(jan, day) })
  now = later(jan, 2 * day)
  const again = await relate('relate-1')
  assert.equal(again!.replayed, true)
  assert.deepEqual(again!.reference, first!.reference)
  await assert.rejects(relate('relate-2'), thrown(ArgumentError))
})

test('a relation repeated after its target was deleted is refused', async () => {
  const store = memoryGraph(), engine = build({ store }), [claim, doubt] = await claimAndDoubt(engine), relate = () => engine.relate('t', doubt, claim, 'disputes', 'relate-1')
  await relate()
  store.delete(name, [idOf(claim)])
  await assert.rejects(relate(), thrown(ArgumentError))
})

// ——— how long a receipt is kept ———

test('a receipt kept for longer than there are dates never expires', async () => {
  let now = jan
  const engine = build({ now: () => now, options: { receiptRetention: Infinity } }), first = await engine.remember(keyed('lives in Paris', 'k1'))
  now = new Date('2226-01-01T00:00:00Z')
  const again = await engine.remember(keyed('lives in Paris', 'k1'))
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual(again.reference, first.reference)
})

test('a receipt expires as the option says, and a later write with a key deletes it', async () => {
  let now = jan
  const engine = build({ now: () => now, options: { receiptRetention: 2 * day } })
  assert.deepEqual((await engine.remember(keyed('lives in Paris', 'k1'))).receipt!.expiresAt, later(jan, 2 * day))
  now = later(jan, 3 * day)
  assert.equal(await engine.receipt('t', 'k1'), undefined)
  const again = await engine.remember(keyed('lives in Paris', 'k1'))
  assert.deepEqual([again.receipt!.replayed, again.receipt!.outcome], [false, 'refreshed'])
  assert.throws(() => build({ options: { receiptRetention: 0 } }), thrown(ArgumentRangeError))
})

// ——— ending and checking ———

test('an end repeated after its successor was deleted answers that the entry has ended', async () => {
  const store = memoryGraph(), engine = build({ store }), paris = await remembered(engine, 'lives in Paris', { validFrom: jan }), rome = await remembered(engine, 'lives in Rome', { validFrom: mar })
  const ending = { reason: 'moved away', at: mar, successor: rome, operationKey: 'end-gone' }, first = await engine.end('t', paris, ending)
  store.delete(name, [idOf(rome)])
  const again = await engine.end('t', paris, ending)
  assert.deepEqual([first.outcome, first.receipt!.replayed], ['ended', false])
  assert.deepEqual([again.outcome, again.receipt!.replayed], ['already-ended', true])
  assert.equal(again.revision, first.revision)
  await assert.rejects(engine.end('t', paris, { ...ending, reason: 'a different reason' }), conflict)
})

test('a repeated check with a key notes the time once, and a failed one ends the entry once', async () => {
  const store = memoryGraph(), engine = build({ store }), sound = await remembered(engine, vault, { recheck: 'ask' }), stale = await remembered(engine, 'the build host is host-a', { recheck: 'ask' })
  const hold = () => engine.confirm('t', sound, { outcome: 'held', at: mar, operationKey: 'confirm-1' }), fail = () => engine.confirm('t', stale, { outcome: 'failed', at: mar, note: 'host-b now', operationKey: 'confirm-2' })
  const held = await hold(), heldAgain = await hold(), failed = await fail(), failedAgain = await fail()
  assert.deepEqual([held.outcome, held.receipt!.replayed], ['stamped', false])
  assert.deepEqual([heldAgain.outcome, heldAgain.receipt!.replayed], ['unchanged', true])
  assert.equal(heldAgain.revision, held.revision)
  assert.deepEqual([failed.outcome, failed.receipt!.kind], ['ended', 'confirm'])
  assert.deepEqual([failedAgain.outcome, failedAgain.receipt!.replayed], ['already-ended', true])
  assert.deepEqual((await nodeAt(store, sound)).confirmedAt, mar)
})

test('a repeated end with a key answers that it has ended, even for the revision it was decided on', async () => {
  const store = memoryGraph(), engine = build({ store }), paris = await remembered(engine, 'lives in Paris', { validFrom: jan }), expectedRevision = String((await nodeAt(store, paris)).revision)
  const ending = { reason: 'moved away', at: mar, expectedRevision }, first = await engine.end('t', paris, { ...ending, operationKey: 'end-1' }), again = await engine.end('t', paris, { ...ending, operationKey: 'end-1' })
  assert.deepEqual([first.outcome, first.receipt!.replayed], ['ended', false])
  assert.deepEqual([again.outcome, again.receipt!.replayed], ['already-ended', true])
  assert.equal(again.revision, first.revision)
  assert.equal((await engine.end('t', paris, ending)).outcome, 'changed')
})

test('a composite sends a write with a key to a member that keeps receipts, and refuses where none does', async () => {
  const words = (called: string) => lexicalMemory(called, fakeWords()), blend = compositeMemory('blend', [words('blend/lex'), build({ name: 'blend/graph' })])
  assert.equal(blend.holdsReceipts, true)
  const first = await blend.remember(keyed('lives in Paris', 'k1')), again = await blend.remember(keyed('lives in Paris', 'k1'))
  assert.equal(first.reference.engine, 'blend/graph')
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual((await blend.receipt('t', 'k1'))!.reference, first.reference)
  assert.equal((await blend.end('t', first.reference, { reason: 'moved', at: mar, operationKey: 'e1' })).outcome, 'ended')
  await assert.rejects(blend.confirm('t', { engine: 'blend/lex', id: '1' }, { outcome: 'held', operationKey: 'c1' }), thrown(UnsupportedError))
  const wordsOnly = compositeMemory('lexonly', [words('lexonly/lex')])
  assert.equal(wordsOnly.holdsReceipts, false)
  await assert.rejects(wordsOnly.remember(keyed('lives in Paris', 'k1')), thrown(UnsupportedError))
  await assert.rejects(wordsOnly.receipt('t', 'k1'), thrown(UnsupportedError))
})

// ——— the links that a call states ———

/** A store in which linking fails while it is told to. */
function failingToLink(): { inner: EntryStore; store: GraphStore; fails(isFailing: boolean): void } {
  const inner = memoryGraph()
  let isFailing = false
  return {
    inner, fails(now) { isFailing = now },
    store: plainStore({
      ...pick(inner, abilities.superseding),
      linkMany(engine, edges) {
        if (isFailing) throw new Error('the store faulted on linkMany')
        inner.linkMany(engine, edges)
      },
    }, inner),
  }
}
const [zurich, basel] = ['the vault is in Zurich', 'the bank is in Basel']
const reminding = (...targets: MemoryRef[]): Partial<MemoryWrite> => ({ links: targets.map((to) => ({ to, kind: 'reminds-of' })) })
const told = async (store: GraphStore, reference: MemoryRef) => (await linksFrom(store, reference)).map(({ node, kind, weight }) => [node.id, kind, weight])

test('where a stated link failed, the retry that the receipt answers writes it', async () => {
  const { inner, store, fails } = failingToLink(), engine = build({ store, linking: [] }), target = await remembered(engine, zurich), write = keyed(vault, 'k1', reminding(target))
  fails(true)
  await assert.rejects(engine.remember(write), thrown(Error, 'faulted'))
  fails(false)
  const again = await engine.remember(write)
  await engine.remember(write)
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual(await told(inner, again.reference), [[idOf(target), 'reminds-of', 1]])
})

test('a write that states other links is another call', async () => {
  const engine = build(), target = await remembered(engine, zurich), other = await remembered(engine, basel), write = keyed(vault, 'k1', reminding(target))
  await engine.remember(write)
  await assert.rejects(engine.remember({ ...write, ...reminding(other) }), conflict)
  await assert.rejects(engine.remember({ ...write, links: undefined }), conflict)
  assert.equal((await engine.remember({ ...write, ...reminding(target) })).receipt!.replayed, true)
  assert.equal((await engine.remember({ ...write, ...reminding({ ...target, id: `0${target.id}` }) })).receipt!.replayed, true)
})

const ageOf = async (store: GraphStore, reference: MemoryRef): Promise<number> => only((await linksFrom(store, reference)).filter(({ kind }) => kind === 'reminds-of')).age

test('a repeated write leaves the links of the first call at their age', async () => {
  const store = memoryGraph(), engine = build({ store }), write = keyed(vault, 'k1', reminding(await remembered(engine, zurich))), { reference } = await engine.remember(write)
  await engine.remember(say(basel))
  const before = await ageOf(store, reference)
  assert.equal((await engine.remember(write)).receipt!.replayed, true)
  assert.ok(before > 0)
  assert.equal(await ageOf(store, reference), before)
})

const replacing = async (store: GraphStore, entry: MemoryRef, links: Partial<MemoryWrite>, operationKey: string): Promise<Supersession> =>
  ({ successor: say('the key is in the vault', links), predecessors: [{ entry, expectedRevision: String((await nodeAt(store, entry)).revision) }], reason: 'moved', operationKey })

test('the same holds for a call that replaces an entry: the retry writes the link, and other links are another call', async () => {
  const { inner, store, fails } = failingToLink(), engine = build({ store, linking: [] }), target = await remembered(engine, zurich), other = await remembered(engine, basel)
  const request = await replacing(inner, await remembered(engine, 'the key is in Paris'), reminding(target), 'sup-links')
  fails(true)
  await assert.rejects(engine.supersede(request), thrown(Error, 'faulted'))
  fails(false)
  const again = await engine.supersede(request)
  assert.equal(again.receipt!.replayed, true)
  assert.deepEqual(await told(inner, again.successor!), [[idOf(target), 'reminds-of', 1]])
  await assert.rejects(engine.supersede({ ...request, successor: { ...request.successor, ...reminding(other) } }), conflict)
  await assert.rejects(engine.supersede({ ...request, successor: { ...request.successor, links: undefined } }), conflict)
})

test('repeating it leaves the links of the first call at their age', async () => {
  const store = memoryGraph(), engine = build({ store }), target = await remembered(engine, zurich), request = await replacing(store, await remembered(engine, 'the key is in Paris'), reminding(target), 'sup-age')
  const { successor } = await engine.supersede(request)
  await engine.remember(say(basel))
  const before = await ageOf(store, successor!)
  assert.equal((await engine.supersede(request)).receipt!.replayed, true)
  assert.ok(before > 0)
  assert.equal(await ageOf(store, successor!), before)
})
