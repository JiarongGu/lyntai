// What every store of texts by their words has to do, however it keeps them. A test file calls `wordStoreContract` once for each.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Awaitable } from '../../src/core/models.ts'
import type { Eviction, LogEntry, WordStore } from '../../src/core/stores.ts'

interface Given {
  store: WordStore
  /** Task of this fact. */
  key: string
  /** Move the store's clock on, in milliseconds. */
  pass: (ms: number) => void
}
interface Fact {
  title: string
  eviction: Eviction
  run: (given: Given) => Promise<void>
}

const facts: Fact[] = []
/** On a store that keeps three texts of a scope, unless another bound is given. */
const fact = (title: string, run: Fact['run'], eviction: Eviction = { maxEntriesPerScope: 3 }): void => void facts.push({ title, run, eviction })

export interface WordContractOptions {
  /** Titles of facts that don't hold for this store, each with the reason. */
  excluded?: Readonly<Record<string, string>>
}

/** Register one test for each fact. `open` returns an empty store. */
export function wordStoreContract(name: string, open: (eviction: Eviction, now: () => Date) => Awaitable<WordStore>, { excluded = {} }: WordContractOptions = {}): void {
  for (const title of Object.keys(excluded)) assert.ok(facts.some((f) => f.title === title), `there is no fact '${title}' to exclude`)
  for (const { title, eviction, run } of facts) test(`${name}: ${title}`, { skip: excluded[title] ?? false }, async () => {
    let at = Date.UTC(2026, 6, 18, 12)
    const store = await open(eviction, () => new Date(at))
    try {
      await run({ store, key: 'k', pass: (ms) => { at += ms } })
    } finally {
      await store.close?.()
    }
  })
}

const minute = 60_000
const contents = (entries: readonly LogEntry[]): string[] => entries.map((e) => e.content)

function only<T>(items: readonly T[]): T {
  assert.equal(items.length, 1, `there should be one, and there are ${items.length}`)
  return items[0]!
}

// ——— text that no backend can hold ———

fact('a lone surrogate is stored as U+FFFD', async ({ store, key }) => {
  await store.remember(key, 'notes', 'cut \uD83D')
  assert.deepEqual(contents(await store.recall(key)), ['cut \uFFFD'])
})

fact('a NUL is stored as U+FFFD', async ({ store, key }) => {
  await store.remember(`${key}\0`, 'notes\0', 'nul \0 fact')
  const { taskKey, scope, content } = only(await store.recall(`${key}\0`, 'notes\0'))
  assert.deepEqual([taskKey, scope, content], [`${key}\uFFFD`, 'notes\uFFFD', 'nul \uFFFD fact'])
  only(await store.recall(`${key}\uFFFD`, undefined, 'fact'))
  await store.forget(`${key}\0`, 'notes\0')
  assert.deepEqual(await store.recall(`${key}\uFFFD`), [])
})

fact('a NUL in a query still splits it', async ({ store, key }) => {
  await store.remember(key, 'notes', 'alpha only')
  await store.remember(key, 'notes', 'unrelated')
  assert.deepEqual(contents(await store.recall(key, undefined, 'alpha\0bravo')), ['alpha only'])
})

// ——— what a query finds ———

fact('a short query folds case beyond ASCII', async ({ store, key }) => {
  await store.remember(key, 'notes', 'да, конечно')
  await store.remember(key, 'notes', 'une école publique')
  await store.remember(key, 'notes', 'unrelated entry')
  assert.deepEqual(contents(await store.recall(key, undefined, 'Да')), ['да, конечно'])
  assert.deepEqual(contents(await store.recall(key, undefined, 'ÉC')), ['une école publique'])
})

fact('a text is found by a part of a single word', async ({ store, key }) => {
  await store.remember(key, 'prod', 'the deploy pipeline requires manual approval')
  await store.remember(key, 'prod', 'rollbacks must page the on-call')
  assert.match(only(await store.recall(key, undefined, 'pipeline')).content, /manual approval/)
})

fact('a Chinese text is found by a part of it', async ({ store, key }) => {
  await store.remember(key, 'notes', '灵台平台负责智能代理的记忆存储')
  await store.remember(key, 'notes', '另一条无关的记录')
  assert.match(only(await store.recall(key, undefined, '智能代理')).content, /智能代理/)
})

fact('a query of short words finds a text holding one as well as the one with the phrase', async ({ store, key }) => {
  await store.remember(key, 'notes', '配偶 客户 备注')
  await store.remember(key, 'notes', '客户资料')
  assert.equal((await store.recall(key, undefined, '配偶 客户')).length, 2)
})

fact('a short word does not widen a recall that a longer one answered', async ({ store, key }) => {
  await store.remember(key, 'notes', 'deploy 完成了')
  await store.remember(key, 'notes', '客户回访记录')
  assert.deepEqual(contents(await store.recall(key, undefined, '客户 deploy')), ['deploy 完成了'])
})

fact('a short word finds its text where the longer one found nothing', async ({ store, key }) => {
  await store.remember(key, 'notes', '客户回访记录')
  await store.remember(key, 'notes', '无关的记录')
  assert.deepEqual(contents(await store.recall(key, undefined, '客户 deploy')), ['客户回访记录'])
})

// ——— tasks, scopes and repeated texts ———

fact('a scope narrows a recall', async ({ store, key }) => {
  await store.remember(key, 'alpha', 'fact in alpha scope')
  await store.remember(key, 'beta', 'fact in beta scope')
  assert.equal(only(await store.recall(key, 'alpha')).scope, 'alpha')
  assert.equal((await store.recall(key)).length, 2)
})

fact('tasks are isolated from one another', async ({ store, key }) => {
  await store.remember(`${key}-a`, 's', 'belongs to a')
  await store.remember(`${key}-b`, 's', 'belongs to b')
  assert.equal(only(await store.recall(`${key}-a`)).taskKey, `${key}-a`)
})

fact('remembering the same text again keeps one', async ({ store, key }) => {
  for (let i = 0; i < 3; i++) await store.remember(key, 's', 'the same fact')
  assert.equal(only(await store.recall(key)).content, 'the same fact')
})

fact('the same text in another scope is another one', async ({ store, key }) => {
  await store.remember(key, 'a', 'shared text')
  await store.remember(key, 'b', 'shared text')
  assert.equal((await store.recall(key)).length, 2)
})

// ——— time ———

fact('texts with a time to live expire from recall and are pruned', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'durable')
  await store.remember(key, 's', 'ephemeral', 5 * minute)
  assert.equal((await store.recall(key)).length, 2)
  pass(6 * minute)
  assert.deepEqual(contents(await store.recall(key)), ['durable'])
  assert.ok(await store.prune() >= 1)
  assert.equal(await store.prune(), 0)
})

fact('refreshing a text extends its time to live', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'keep me', 5 * minute)
  pass(3 * minute)
  await store.remember(key, 's', 'keep me', 5 * minute)
  pass(4 * minute)
  only(await store.recall(key))
})

fact('remembering again without a time to live replaces a stated one', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'keep me', 60 * minute)
  await store.remember(key, 's', 'keep me')
  pass(90 * minute)
  only(await store.recall(key))
})

fact('remembering again makes a text the latest', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'important')
  pass(minute)
  await store.remember(key, 's', 'trivial')
  pass(minute)
  await store.remember(key, 's', 'important')
  assert.equal((await store.recall(key))[0]!.content, 'important')
})

fact('a prune by age removes the older texts of a task', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'old fact')
  pass(10 * minute)
  await store.remember(key, 's', 'new fact')
  assert.equal(await store.prune(key, 5 * minute), 1)
  assert.deepEqual(contents(await store.recall(key)), ['new fact'])
})

fact('a prune of one task leaves the others', async ({ store, key, pass }) => {
  await store.remember(`${key}-a`, 's', 'a', 5 * minute)
  await store.remember(`${key}-b`, 's', 'b', 5 * minute)
  pass(6 * minute)
  assert.equal(await store.prune(`${key}-a`), 1)
  assert.equal(await store.prune(`${key}-a`), 0)
  assert.deepEqual(await store.recall(`${key}-a`), [])
  assert.equal(await store.prune(`${key}-b`), 1)
})

fact('the cap keeps the latest texts, and they are recalled latest first', async ({ store, key }) => {
  for (let i = 1; i <= 5; i++) await store.remember(key, 's', `entry ${i}`)
  assert.deepEqual(contents(await store.recall(key)), ['entry 5', 'entry 4', 'entry 3'])
})

// ——— queries of several words ———

fact('words that stand apart find a text, and words it does not have do not', async ({ store, key }) => {
  await store.remember(key, 's', 'You can cancel your subscription anytime.')
  only(await store.recall(key, 's', 'subscription'))
  only(await store.recall(key, 's', 'cancel plan'))
  assert.deepEqual(await store.recall(key, 's', 'refund shipping'), [])
})

fact('the punctuation of a question does not hide its word', async ({ store, key }) => {
  await store.remember(key, 's', 'my spouse is Alice')
  await store.remember(key, 's', 'rollbacks must page the on-call')
  assert.ok(contents(await store.recall(key, 's', 'Who is the spouse?')).includes('my spouse is Alice'))
})

fact('more matched terms outrank a newer, weaker match', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'the deploy pipeline requires manual approval')
  pass(minute)
  await store.remember(key, 's', 'the pipeline is unrelated to this')
  const hits = await store.recall(key, 's', 'deploy pipeline')
  assert.equal(hits.length, 2)
  assert.match(hits[0]!.content, /manual approval/)
})

// ——— how much is kept ———

fact('by least use, the text that was not recalled for longest goes first', async ({ store, key, pass }) => {
  for (const content of ['alpha one', 'beta two', 'gamma three']) {
    await store.remember(key, 's', content)
    pass(minute)
  }
  only(await store.recall(key, undefined, 'alpha'))
  pass(minute)
  await store.remember(key, 's', 'delta four')
  assert.deepEqual(contents(await store.recall(key)).sort(), ['alpha one', 'delta four', 'gamma three'])
}, { maxEntriesPerScope: 3, mode: 'least-used' })

fact('by least use, a recall without a query does not count as use',async ({ store, key, pass }) => {
  await store.remember(key, 's', 'alpha fact')
  pass(minute)
  await store.remember(key, 's', 'beta fact')
  pass(minute)
  only(await store.recall(key, undefined, 'alpha'))
  pass(minute)
  assert.equal((await store.recall(key)).length, 2)
  pass(minute)
  await store.remember(key, 's', 'gamma fact')
  assert.deepEqual(contents(await store.recall(key)).sort(), ['alpha fact', 'gamma fact'])
}, { maxEntriesPerScope: 2, mode: 'least-used' })

fact('a default time to live holds for texts that state none', async ({ store, key, pass }) => {
  await store.remember(key, 's', 'uses default ttl')
  await store.remember(key, 's', 'explicit long', 100 * minute)
  assert.equal((await store.recall(key)).length, 2)
  pass(6 * minute)
  assert.deepEqual(contents(await store.recall(key)), ['explicit long'])
}, { maxEntriesPerScope: Infinity, defaultTtl: 5 * minute })

fact('a budget of characters drops texts until the rest fit', async ({ store, key }) => {
  for (const letter of 'abc') await store.remember(key, 's', letter.repeat(10))
  assert.deepEqual(contents(await store.recall(key)).sort(), ['b'.repeat(10), 'c'.repeat(10)])
}, { maxEntriesPerScope: Infinity, maxCharsPerScope: 25 })

fact('a budget of characters counts code points and not UTF-16 units', async ({ store, key }) => {
  await store.remember(key, 's', '😀')
  await store.remember(key, 's', '🎉')
  assert.equal((await store.recall(key)).length, 2)
}, { maxEntriesPerScope: Infinity, maxCharsPerScope: 2 })

fact('a cap and a budget both hold', async ({ store, key }) => {
  // Four of 5 are within the budget, so only the cap can drop one.
  for (const letter of 'abcd') await store.remember(key, 's', letter.repeat(5))
  assert.deepEqual(contents(await store.recall(key)).sort(), ['b'.repeat(5), 'c'.repeat(5), 'd'.repeat(5)])
  // Two of these are within the cap, so only the budget can have dropped the rest.
  await store.remember(key, 's', 'e'.repeat(20))
  assert.deepEqual(contents(await store.recall(key)).sort(), ['d'.repeat(5), 'e'.repeat(20)])
}, { maxEntriesPerScope: 3, maxCharsPerScope: 25 })

fact('by least use, the one written first goes among those used at the same time', async ({ store, key }) => {
  for (const content of ['first', 'second', 'third']) await store.remember(key, 's', content)
  assert.deepEqual(contents(await store.recall(key)).sort(), ['second', 'third'])
}, { maxEntriesPerScope: 2, mode: 'least-used' })

fact('a store without a bound drops nothing', async ({ store, key }) => {
  for (let i = 1; i <= 12; i++) await store.remember(key, 's', `fact ${i}`)
  assert.equal((await store.recall(key)).length, 12)
}, { maxEntriesPerScope: Infinity })

// ——— limits and forgetting ———

fact('a limit bounds what a recall returns, within its scope', async ({ store, key }) => {
  for (const content of ['alpha fact one', 'alpha fact two', 'alpha fact three']) await store.remember(key, 'a', content)
  await store.remember(key, 'b', 'beta fact')
  assert.deepEqual((await store.recall(key, 'a', undefined, 2)).map((e) => e.scope), ['a', 'a'])
})

fact('a limit of zero or less recalls nothing', async ({ store, key }) => {
  await store.remember(key, 's', 'an ab fact worth recalling')
  for (const limit of [0, -1]) for (const query of [undefined, 'recalling', 'ab']) assert.deepEqual(await store.recall(key, undefined, query, limit), [], `${query} ${limit}`)
})

fact('forgetting clears a task', async ({ store, key }) => {
  await store.remember(key, 's', 'x')
  await store.forget(key)
  assert.deepEqual(await store.recall(key), [])
})

fact('forgetting a scope clears only that one', async ({ store, key }) => {
  await store.remember(key, 'a', 'fact in a')
  await store.remember(key, 'b', 'fact in b')
  await store.forget(key, 'a')
  assert.deepEqual(await store.recall(key, 'a'), [])
  assert.deepEqual(contents(await store.recall(key, 'b')), ['fact in b'])
})

fact('a blank query recalls as none does', async ({ store, key }) => {
  await store.remember(key, 's', 'newest')
  only(await store.recall(key, undefined, '   '))
})

// ——— what has expired ———

fact('expired texts are left out of a recall with a query too', async ({ store, pass }) => {
  await store.remember('task', 'scope', 'the deployment pipeline is fragile', 5 * minute)
  pass(6 * minute)
  assert.deepEqual(await store.recall('task', undefined, 'deployment pipeline'), [])
}, { maxEntriesPerScope: 100 })

fact('a prune removes expired texts and tells how many', async ({ store, pass }) => {
  await store.remember('task', 'scope', 'gone soon', 5 * minute)
  await store.remember('task', 'scope', 'permanent')
  pass(6 * minute)
  assert.equal(await store.prune(), 1)
  only(await store.recall('task'))
}, { maxEntriesPerScope: 100 })

fact('the cap does not drop a text that holds in favor of an expired one', async ({ store, pass }) => {
  await store.remember('t', 's', 'keep-me')
  await store.remember('t', 's', 'expiring', 5 * minute)
  pass(6 * minute)
  await store.remember('t', 's', 'newer')
  assert.deepEqual(contents(await store.recall('t')).sort(), ['keep-me', 'newer'])
}, { maxEntriesPerScope: 2 })

fact('a query of two letters is found by a scan', async ({ store }) => {
  await store.remember('task', 's', 'alpha ab beta')
  await store.remember('task', 's', 'gamma delta')
  assert.deepEqual(contents(await store.recall('task', undefined, 'ab')), ['alpha ab beta'])
})
