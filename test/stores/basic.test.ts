// What every store has to do, for the stores in memory and in files.

import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { after } from 'node:test'
import { fileCurated, fileGraph, fileWords } from '../../src/stores/files/index.ts'
import { memoryCurated, memoryGraph, memoryWords } from '../../src/stores/memory.ts'
import { curatedStoreContract } from './curated-contract.ts'
import { graphStoreContract } from './graph-contract.ts'
import { wordStoreContract } from './word-contract.ts'

const scratch = resolve(import.meta.dirname, '../../.tmp')
mkdirSync(scratch, { recursive: true })
const folders = mkdtempSync(join(scratch, 'contracts-'))
after(() => rmSync(folders, { recursive: true, force: true }))
let count = 0
const folder = (): string => join(folders, String(++count))

graphStoreContract('memory', (now) => memoryGraph({ now }))
wordStoreContract('memory', (eviction, now) => memoryWords({ eviction, now }))
curatedStoreContract('memory', () => memoryCurated())

graphStoreContract('files', (now) => fileGraph(folder(), { now }))
wordStoreContract('files', (eviction, now) => fileWords(folder(), { eviction, now }))
curatedStoreContract('files', () => fileCurated(folder()))
