import { after, test } from 'node:test'
import { join } from 'node:path'
import { fileCurated, memoryCurated, sqliteStores, type CuratedStore } from '../../src/index.ts'
import { postgresStores } from '../../src/postgres.ts'
import { folder } from '../help.ts'
import { clientOf, startPostgres } from '../stores/postgres-client.ts'
import { overCurated, type Field } from './profile.ts'

export const jan = Date.UTC(2026, 0, 1), feb = Date.UTC(2026, 1, 1), mar = Date.UTC(2026, 2, 1)
export const apr = Date.UTC(2026, 3, 1), may = Date.UTC(2026, 4, 1), jun = Date.UTC(2026, 5, 1), now = Date.UTC(2026, 6, 1)
export const field = (field: string, subject = 'u1', scope?: string): Field => ({ subject, field, scope })
export const city = field('address.city'), zip = field('address.zip'), street = field('address.street')
export type Profile = ReturnType<typeof overCurated>
export const paris = (p: Profile) => p.set(city, 'Paris', jan, 'chat:1')

let pg: Awaited<ReturnType<typeof startPostgres>> | undefined
let postgres: CuratedStore | undefined
after(async () => { await pg?.close() })

export function eachStore(title: string, check: (profile: Profile, raw: CuratedStore) => Promise<void>) {
  for (const backend of ['memory', 'sqlite', 'files', 'postgres']) test(backend + ' profile ' + title, async t => {
    let store: CuratedStore
    let close: () => void = () => {}
    if (backend === 'memory') store = memoryCurated()
    else if (backend === 'sqlite') {
      const db = sqliteStores(join(folder(t), 'catalog.db'))
      close = db.close
      store = db.curated
    } else if (backend === 'files') {
      const files = fileCurated(folder(t))
      close = files.close
      store = files
    } else {
      pg ??= await startPostgres()
      postgres ??= postgresStores(clientOf(pg)).curated
      store = postgres
      // PGlite is private to this test process. Start each case with an empty catalog.
      for (const row of await store.list({ enabledOnly: false })) await store.remove(row.id)
    }
    try { await check(overCurated(store), store) }
    finally { close() }
  })
}

export function recording(store: CuratedStore) {
  const verbs: string[] = []
  const proxy = new Proxy(store, {
    get(target, name, receiver) {
      if (typeof name === 'string') verbs.push(name)
      return Reflect.get(target, name, receiver)
    },
  })
  return { verbs, profile: overCurated(proxy) }
}
