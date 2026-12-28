import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { engineTools, fileGraph, graphBatch, graphMemory, memoryGraph, refText, sqliteStores, type BatchChange, type GraphStore } from '../../src/index.ts'
import { postgresStores } from '../../src/postgres.ts'
import { matterBook, matterChanges, renderMatters } from '../../src/matters.ts'
import { folder } from '../help.ts'
import { clientOf, startPostgres } from './postgres-client.ts'
import { graphIn, read, TestFolder } from './folder.ts'

const now = () => new Date('2026-04-02'), taskKey = 'one', scope = 'work'
const write = (content: string) => ({ scope, content })

for (const backend of ['memory', 'files', 'sqlite', 'postgres']) test(backend + ' commits or rolls back graph and matter changes together', async t => {
  let store: GraphStore
  t.after(async () => { if (sqlite) sqlite.close(); else await store?.close?.(); await pg?.close() })
  const directory = backend === 'files' ? folder(t) : undefined
  const pg = backend === 'postgres' ? await startPostgres() : undefined
  const sqlite = backend === 'sqlite' ? sqliteStores(':memory:', { now }) : undefined
  store = pg ? postgresStores(clientOf(pg), { now }).graph : sqlite?.graph ?? (directory ? fileGraph(directory, { now }) : memoryGraph({ now }))
  const open = () => graphMemory('m', store, { includePredecessors: true }, { now, linking: [] })
  let engine = open()
  const book = matterBook(engine, { now })
  const earlier = async (content: string) => {
    const { reference: entry } = await engine.remember({ taskKey, ...write(content) })
    return { entry, expectedRevision: (await engine.find(taskKey, scope, content))!.revision! }
  }
  const a = await earlier('first desk'), b = await earlier('second desk'), c = await earlier('old key')
  const ask = await book.open({ taskKey, ...write('ask for access') })
  const wait = await book.open({ taskKey, ...write('等邮件') })
  const at = new Date('2026-04-01')
  const changes: BatchChange[] = [
    { kind: 'remember', write: { ...write('门卡'), occurrence: 'one', metadata: { by: 'me' }, operationKey: 'note' } },
    { kind: 'supersede', successor: { ...write('new desk'), validFrom: at }, predecessors: [a, b], reason: 'move', operationKey: 'move' },
    { kind: 'end', entry: c.entry, ending: { expectedRevision: c.expectedRevision, reason: 'lost', operationKey: 'end' } },
    { kind: 'link', from: { result: 0 }, to: { result: 1 }, how: { kind: 'opens', symmetric: true } },
    { kind: 'relate', from: { result: 1 }, to: { result: 0 }, relation: 'amends', operationKey: 'relation' },
    matterChanges.settle(ask, { ...write('access granted'), operationKey: 'settled' }),
    matterChanges.drop(wait, 'cancelled'),
    matterChanges.open({ ...write('还门卡'), occurrence: 'card' }, at),
  ]
  const before = await store.exportTask!('m', taskKey, undefined)
  for (const last of [
    { kind: 'end', entry: a.entry, ending: { reason: 'old read', expectedRevision: a.expectedRevision } },
    matterChanges.settle(ask, write('too late')),
    { kind: 'link', from: { result: 0 }, to: { result: 27 } },
    { kind: 'remember', write: { ...write('conflict'), operationKey: 'note' } },
  ] satisfies BatchChange[]) {
    await assert.rejects(graphBatch(engine, taskKey, [...changes, last]))
    assert.deepEqual(await store.exportTask!('m', taskKey, undefined), before)
    for (const key of ['note', 'move', 'end', 'relation', 'settled']) assert.equal(await engine.receipt(taskKey, key), undefined)
  }
  if (directory) {
    await store.close!()
    store = fileGraph(directory, { now })
    engine = open()
    assert.deepEqual(await store.exportTask!('m', taskKey, undefined), before)
  }
  const results = await graphBatch(engine, taskKey, changes)
  assert.equal(results.length, changes.length)
  const reference = results[1]!.reference
  if (directory) {
    await store.close!()
    store = fileGraph(directory, { now })
    engine = open()
  }
  for (const key of ['note', 'move', 'end', 'relation', 'settled']) assert.ok(await engine.receipt(taskKey, key))
  const [settled] = await graphBatch(engine, taskKey, [changes[5]!])
  assert.ok(settled?.receipt?.replayed)
  const [replay, again] = await graphBatch(engine, taskKey, changes.slice(0, 2))
  assert.ok(replay?.receipt?.replayed && again?.receipt?.replayed)
  const held = await store.exportTask!('m', taskKey, undefined)
  assert.equal(held.links.filter(edge => edge.kind === 'opens').length, 2)
  assert.equal(held.links.filter(edge => edge.kind === 'settles').length, 2)
  assert.equal(held.nodes.find(n => n.content === 'old key')!.endedReason, 'lost')
  assert.equal((await engine.find(taskKey, scope, '门卡', 'one'))?.metadata?.by, 'me')
  const opened = { taskKey, reference, hops: 0, chosen: false }
  const { items: [desk] } = await engine.expand(opened)
  assert.deepEqual(desk?.earlier?.map(e => [e.headline, e.at, e.reason]), [['first desk', at, 'move'], ['second desk', at, 'move']])
  const page = await engine.recall({ taskKey, query: 'desk', lens: 'lookup' })
  const headlines = page.items.find(i => i.reference.id === reference.id)?.earlier
  assert.equal(headlines?.[0]?.content, undefined)
  assert.deepEqual(headlines, desk?.earlier?.map(({ content, ...rest }) => rest))
  assert.equal(desk?.earlier?.[0]?.content, 'first desk')
  assert.deepEqual((await engine.expand({ ...opened, taskKey: 'other' })).items, [])
  assert.equal('earlier' in (await graphMemory('m', store).expand(opened)).items[0]!, false)
  const tool = engineTools(engine, { taskKey })[1]!
  assert.equal(JSON.parse(await tool.run({ ref: refText(reference), hops: 0 })).items[0].earlier[1].ref, refText(b.entry))
  const [matter, ...others] = await matterBook(engine, { now }).all({ taskKey })
  assert.deepEqual(others, [])
  assert.equal(matter?.text, '还门卡')
  assert.deepEqual(matter?.from, at)
  assert.match(renderMatters([matter!], { references: true }), new RegExp(refText(matter!.item.reference)))
  await graphBatch(engine, taskKey, [matterChanges.raised(matter!)])
  await assert.rejects(graphBatch(engine, taskKey, [{ kind: 'remember', write: write('no') }, matterChanges.drop(matter!, 'stale')]))
  assert.equal(await engine.find(taskKey, scope, 'no'), undefined)
  await assert.rejects(graphBatch(engine, 'other', [{ kind: 'link', from: a.entry, to: b.entry }]))
  await assert.rejects(graphBatch(engine, 'other', [matterChanges.drop(matter!, 'foreign')]))
  const [current] = await matterBook(engine, { now }).all({ taskKey })
  await graphBatch(engine, taskKey, [matterChanges.drop(current!, 'done')])
  await assert.rejects(graphBatch(engine, taskKey, [changes[7]!]))
  assert.deepEqual(await matterBook(engine, { now }).all({ taskKey }), [])
  await assert.rejects(graphBatch(engine, taskKey, [{ kind: 'remember', write: { ...write('a'), taskKey: 'other' } } as BatchChange]), /taskKey/)
})

for (const landed of [false, true]) test('folder restart after a refresh with the batch commit ' + (landed ? 'present' : 'torn'), async t => {
  const files = new TestFolder(t)
  const engine = graphMemory('m', graphIn(files.root, now))
  await engine.remember({ taskKey, ...write('desk'), headline: 'before' })
  const journal = files.only('graph', 'journal.jsonl'), prior = read(journal)
  const marker = join(dirname(journal), 'batch-undo.json')
  let saved = ''
  files.root.afterAppend = () => { saved = read(marker) }
  await graphBatch(engine, taskKey, [
    { kind: 'remember', write: { ...write('desk'), headline: 'after', operationKey: 'refresh' } },
    { kind: 'remember', write: write('chair') },
    { kind: 'link', from: { result: 0 }, to: { result: 1 } },
  ])
  assert.ok(saved)
  assert.deepEqual(files.files('graph', 'batch-undo.json'), [])
  // Recreate the disk at either side of the commit, with both updated entry files already present.
  writeFileSync(marker, saved)
  if (!landed) writeFileSync(journal, prior + '{"commit":[')
  for (let i = 0; i < 2; i++) {
    const store = graphIn(files.reopen(), now)
    const snapshot = store.exportTask('m', taskKey, undefined)
    assert.equal(snapshot.nodes.length, landed ? 2 : 1)
    assert.equal(snapshot.nodes[0]?.headline, landed ? 'after' : 'before')
    assert.equal(snapshot.links.length, Number(landed))
    assert.equal(!!await graphMemory('m', store).receipt(taskKey, 'refresh'), landed)
    assert.deepEqual(files.files('graph', 'batch-undo.json'), [])
  }
})

test('an abort during a batch rolls back the first write', async () => {
  const controller = new AbortController()
  let count = 0
  const store = memoryGraph({ now: () => { if (++count === 2) controller.abort(new Error('stop')); return now() } })
  const engine = graphMemory('m', store)
  await assert.rejects(graphBatch(engine, taskKey, ['one', 'two', 'three'].map(content => ({ kind: 'remember', write: write(content) })), controller), /stop/)
  assert.equal(store.exportTask('m', taskKey, undefined).nodes.length, 0)
})

test('matter references distinguish identical lines and stay on one line', async () => {
  const book = matterBook(graphMemory('m', memoryGraph()))
  const both = await Promise.all(['a', 'b'].map(occurrence => book.open({ taskKey, scope, occurrence, content: 'send\nletter' })))
  assert.equal(renderMatters(both, 'Open'), 'Open\n- send letter')
  assert.equal(book.render(both, { heading: 'Open', references: true }), 'Open\n- [m::1] send letter\n- [m::2] send letter')
  assert.equal(book.render([], { references: true }), '')
  assert.throws(() => book.render([], { ids: true } as never))
})
