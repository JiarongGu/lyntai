// The stores that an engine can have, each new and gone after its test.

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import type { EntryStore } from '../../src/core/store.ts'
import type { CuratedStore } from '../../src/core/stores.ts'
import { fileCurated, fileGraph } from '../../src/stores/files/index.ts'
import { memoryCurated, memoryGraph } from '../../src/stores/memory.ts'
import { sqliteStores } from '../../src/stores/sqlite/index.ts'

export type StoreName = 'memory' | 'file' | 'sqlite'

/** A store in a folder of its own. It is closed after the test, and the folder deleted. */
export function inFolder<S extends { close?: () => unknown }>(t: TestContext, open: (folder: string) => S): S {
  const scratch = resolve(import.meta.dirname, '../../.tmp')
  mkdirSync(scratch, { recursive: true })
  const folder = mkdtempSync(join(scratch, 'engines-')), store = open(folder)
  t.after(async () => {
    // a file that is still open can't be deleted on Windows
    await store.close?.()
    rmSync(folder, { recursive: true, force: true })
  })
  return store
}

export const graphStores: Record<StoreName, (t: TestContext) => EntryStore> = { memory: () => memoryGraph(), file: (t) => inFolder(t, fileGraph), sqlite: () => sqliteStores(':memory:').graph }
export const curatedStores: Record<StoreName, (t: TestContext) => CuratedStore> = { memory: () => memoryCurated(), file: (t) => inFolder(t, fileCurated), sqlite: () => sqliteStores(':memory:').curated }
