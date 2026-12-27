import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import { openMemory, type Embedder, type Memory, type MemoryOptions } from '../src/index.ts'

export const day = 24 * 60 * 60 * 1000
export const home = { taskKey: 'me', scope: 'home' }

/** What a test leaves behind, to be cleared up after it, the last first: a file can only be deleted once it is closed. */
const left = new WeakMap<TestContext, (() => void)[]>()
function after(t: TestContext, clear: () => void): void {
  const all = left.get(t)
  if (all) return void all.push(clear)
  const first = [clear]
  left.set(t, first)
  t.after(() => { for (const one of first.reverse()) one() })
}

/** A folder for the files of one test, gone after it. */
export function folder(t: TestContext): string {
  const parent = join(import.meta.dirname, '../.tmp')
  mkdirSync(parent, { recursive: true })
  const path = mkdtempSync(join(parent, 'test-'))
  after(t, () => rmSync(path, { recursive: true, force: true }))
  return path
}

/** A memory whose clock goes on by a minute at each look, and further when it is told to. */
export function memoryOf(t: TestContext, options: MemoryOptions = {}, path = ':memory:'): Memory & { pass: (time: number) => void; now: () => Date } {
  let at = Date.UTC(2026, 0, 1, 12)
  const now = () => new Date((at += 60_000)), memory = openMemory(path, { now, ...options })
  after(t, () => { try { memory.close() } catch { /* closed by the test itself */ } })
  return Object.assign(memory, { pass: (time: number) => void (at += time), now: () => new Date(at) })
}

// stands in for a model that knows these words mean the same
const meanings = [/car|automobile|vehicle/i, /cat|kitten/i, /rent|lease/i, /garden|yard/i]
export const embedder: Embedder = { model: 'stand-in', embed: async (texts) => texts.map((text) => [...meanings.map((m) => Number(m.test(text))), 0.1]) }

export const ids = (items: { id: number }[]): number[] => items.map((i) => i.id)
