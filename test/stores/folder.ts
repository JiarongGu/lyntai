// A folder for tests of stores in files, which the test owns until it lets go of it, as a process does until it ends.

import { chmodSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TestContext } from 'node:test'
import type { Log, Notice } from '../../src/core/models.ts'
import type { EntryStoreAtOnce } from '../../src/stores/graph-state.ts'
import { FileGraph } from '../../src/stores/files/graph.ts'
import { FileRoot } from '../../src/stores/files/root.ts'

const scratch = resolve(import.meta.dirname, '../../.tmp')
let count = 0

export class TestFolder {
  readonly path = join(scratch, `files-${process.pid}-${++count}`)
  readonly notices: Notice[] = []
  readonly #log: Log = (notice) => { this.notices.push(notice) }
  root: FileRoot

  constructor(t: TestContext) {
    this.root = new FileRoot(this.path, { log: this.#log })
    t.after(() => {
      this.root.close()
      rmSync(this.path, { recursive: true, force: true })
    })
  }

  /** What a process does that ends and starts again. */
  reopen(): FileRoot {
    this.root.close()
    return this.root = new FileRoot(this.path, { log: this.#log })
  }

  /** Paths of the files with this ending, wherever they are in a part of the folder. */
  files(part: string, ending = '.md'): string[] {
    return readdirSync(join(this.path, part), { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith(ending)).map((name) => join(this.path, part, name)).sort()
  }
  only(part: string, ending?: string): string {
    const files = this.files(part, ending)
    if (files.length !== 1) throw new Error(`there should be one file and there are ${files.length}`)
    return files[0]!
  }

  hasWarned(phrase: string, name: string): boolean {
    return this.notices.some(({ level, message }) => level === 'warning' && message.includes(phrase) && message.includes(name))
  }
}

export const graphIn = (root: FileRoot, now?: () => Date, floor?: number): EntryStoreAtOnce => new FileGraph(root, { now, ...(floor !== undefined && { floor }) }).store()

export const read = (file: string): string => readFileSync(file, 'utf8')
export const linesIn = (file: string): string[] => read(file).split('\n').slice(0, -1)

/** Put a folder where a file goes, so that nothing can be moved there. Returns the text of the file. */
export function block(file: string): string | undefined {
  let text: string | undefined
  try {
    text = read(file)
    unlinkSync(file)
  } catch { /* there was none */ }
  mkdirSync(file)
  return text
}
export function unblock(file: string, text?: string): void {
  rmdirSync(file)
  if (text !== undefined) writeFileSync(file, text)
}

/** Do something while a file can be read only. */
export function whileReadOnly(file: string, work: () => void): void {
  chmodSync(file, 0o444)
  try { work() } finally { chmodSync(file, 0o644) }
}
