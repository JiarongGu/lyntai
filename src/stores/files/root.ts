// The folder that stores write to. They hold everything in memory and write through, so only one process may own it. Every file is
// written beside its place, flushed and moved there, so a crash leaves the old one or the new one and never half of one.

import { closeSync, constants, existsSync, fstatSync, fsyncSync, ftruncateSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, truncateSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { ArgumentError } from '../../core/errors.ts'
import { compareOrdinal } from '../../core/keys.ts'
import { warn } from '../../core/models.ts'
import type { Log } from '../../core/models.ts'
import { isBlank } from '../../core/text/search-terms.ts'
import { decode, parseRecord, Unreadable } from './record.ts'
import type { RecordFields } from './record.ts'

/** Whether the file system refused, as opposed to a mistake in the program. */
export const isRefusal = (error: unknown): boolean => error instanceof Error && 'syscall' in error

const temporary = '.tmp'
const highWater = 'next-id'

export class FileRoot {
  readonly path: string
  readonly log: Log
  readonly #release: () => void
  #isClosed = false
  /** Called after each append, for tests of an append that lands and still reports a failure. */
  afterAppend?: ((file: string) => void) | undefined

  /** `part` is what the owner writes, such as `graph`. Stores of one process can share a folder, but not a part of it. */
  constructor(folder: string, { part = '', log = warn }: { part?: string; log?: Log } = {}) {
    if (isBlank(folder)) throw new ArgumentError('A store in files needs a folder; it has no default.')
    this.path = resolve(folder)
    this.log = log
    mkdirSync(this.path, { recursive: true })
    this.#release = own(this.path, part)
  }

  close(): void {
    this.#isClosed = true
    this.#release()
  }

  /** Somebody else may own the folder by now. */
  #own(): void {
    if (this.#isClosed) throw new Error(`The store in '${this.path}' was closed.`)
  }

  /** A path in the folder. Pass names from `nameOf` or fixed ones: nothing that somebody typed may be a path. */
  join(...names: string[]): string { return join(this.path, ...names) }

  write(file: string, content: string | Uint8Array): void {
    this.#own()
    // encoded first, since a text that can't be leaves nothing behind then
    const bytes = bytesOf(content)
    mkdirSync(dirname(file), { recursive: true })
    const beside = file + temporary
    const descriptor = openSync(beside, 'w')
    try {
      writeFileSync(descriptor, bytes)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
    moveOver(beside, file)
  }

  /** Not atomic: a crash can leave the end torn, which a journal sees to when it is read. One that fails leaves nothing, as far as the file system lets it be cut. */
  append(file: string, content: string | Uint8Array): void {
    this.#own()
    const bytes = bytesOf(content)
    mkdirSync(dirname(file), { recursive: true })
    const descriptor = openSync(file, 'a')
    const { size } = fstatSync(descriptor)
    try {
      writeFileSync(descriptor, bytes)
      fsyncSync(descriptor)
    } catch (error) {
      try { truncateSync(file, size) } catch { /* the failure to append is the one to report */ }
      throw error
    } finally {
      closeSync(descriptor)
    }
    this.afterAppend?.(file)
  }

  truncate(file: string, size: number): void {
    this.#own()
    const descriptor = openSync(file, 'r+')
    try {
      ftruncateSync(descriptor, size)
      fsyncSync(descriptor)
    } finally {
      closeSync(descriptor)
    }
  }

  /**
   * Every record in a folder, in the order of the file names. One that can't be read is skipped with a warning and left alone: it
   * may be somebody's unfinished edit. One of a newer version throws.
   */
  load<T>(folder: string, read: (file: string, fields: RecordFields, body: string) => T): T[] {
    deleteStrays(folder)
    return filesIn(folder).filter((name) => /\.md$/i.test(name)).flatMap((name) => {
      const file = join(folder, name)
      try {
        const { fields, body } = parseRecord(decode(readFileSync(file)))
        return [read(file, fields, body)]
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error
        this.log({ level: 'warning', message: `skipping ${file}: it is not a readable record`, error })
        return []
      }
    })
  }

  /**
   * The highest ID ever given out for a folder, which the files alone don't tell once the last of them was deleted. The file has no
   * extension, so that nothing reads it as a record.
   */
  readHighWater(folder: string): number {
    const file = join(folder, highWater)
    if (!isFile(file)) return 0
    const text = readFileSync(file, 'utf8').trim()
    if (/^\d+$/.test(text) && BigInt(text) <= 9223372036854775807n) {
      if (!Number.isSafeInteger(Number(text) + 1)) throw new RangeError('The next ID is outside the safe integer range.')
      return Number(text)
    }
    this.log({ level: 'warning', message: `ignoring ${file}: it does not hold an ID` })
    return 0
  }

  writeHighWater(folder: string, id: number): void { this.write(join(folder, highWater), String(id)) }
}

function bytesOf(content: string | Uint8Array): Uint8Array {
  if (typeof content !== 'string') return content
  if (!content.isWellFormed()) throw new ArgumentError('Half of a surrogate pair can\'t be stored in a file. Nothing was written.')
  return Buffer.from(content)
}

/** Windows refuses this while another process, such as an indexer, has the file open. That passes in moments. */
function moveOver(from: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try { return renameSync(from, to) } catch (error) {
      if (attempt === 8) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5 * attempt)
    }
  }
}

// ——— names and folders ———

export const idFile = (id: number): string => `${String(id).padStart(6, '0')}.md`

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false
function namesIn(folder: string, folders: boolean): string[] {
  if (!isFolder(folder)) return []
  return readdirSync(folder, { withFileTypes: true }).filter((entry) => (entry.isSymbolicLink() ? isFolder(join(folder, entry.name)) : entry.isDirectory()) === folders).map((entry) => entry.name).sort(compareOrdinal)
}
const filesIn = (folder: string): string[] => namesIn(folder, false)
/** Paths of the folders in a folder. */
export const foldersIn = (folder: string): string[] => namesIn(folder, true).map((name) => join(folder, name))
/** Whether there is a file, and not a folder. */
export const isFile = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

/** The IDs that files in a folder are named by, whether or not they can be read. */
export const numberedIds = (folder: string): number[] => filesIn(folder).map((name) => Number(/^(\d+)\.md$/i.exec(name)?.[1] ?? 0)).filter((id) => id > 0)

export function deleteFile(file: string): void {
  if (isFile(file)) unlinkSync(file)
}
/** What an interrupted write of this file left behind. */
export const deleteTemporary = (file: string): void => deleteFile(file + temporary)
/** What interrupted writes of records left behind. Another `.tmp` file is somebody's own. */
function deleteStrays(folder: string): void {
  for (const name of filesIn(folder)) if (name.endsWith(`.md${temporary}`)) unlinkSync(join(folder, name))
}

/**
 * The files that entries were read from. Somebody may have renamed one or copied it. Of several with one ID the last by name counts
 * and is written, and all are deleted with the entry, or it would come back.
 */
export class CopiedFiles {
  readonly #files = new Map<number, string[]>()

  /** Keep the files, and return what counts of each ID. */
  take<T extends { id: number; file: string }>(found: readonly T[]): T[] {
    const byId = Map.groupBy(found.toSorted((a, b) => compareOrdinal(a.file, b.file)), (one) => one.id)
    return Array.from(byId, ([id, copies]) => {
      this.#files.set(id, copies.map((copy) => copy.file))
      return copies.at(-1)!
    })
  }

  of(id: number): string | undefined { return this.#files.get(id)?.at(-1) }

  /** `file` is where it is if it was written since the start. */
  delete(id: number, file: string): void {
    for (const copy of this.#files.get(id) ?? [file]) deleteFile(copy)
    this.#files.delete(id)
  }
}

// ——— ownership ———

const lockName = '.lyntai.lock'
const owned = new Map<string, { parts: Set<string>; unlock: () => void }>()

/** Own a part of a folder until the returned function is called. Throws if a store has it, in this process or another. */
function own(folder: string, part: string): () => void {
  const key = realpathSync.native(folder)
  let held = owned.get(key)
  if (held?.parts.has(part)) throw alreadyOwned(folder)
  if (!held) owned.set(key, held = { parts: new Set(), unlock: lock(folder) })
  const { parts, unlock } = held
  parts.add(part)
  return () => {
    if (!parts.delete(part) || parts.size > 0) return
    owned.delete(key)
    unlock()
  }
}

const alreadyOwned = (folder: string, cause?: unknown): Error => new Error(`'${folder}' is already owned by another store in files; one process and one store of a kind can have it at a time.`, { cause })

/** What libuv opens a file with so that nobody else can. Linux has no such thing. */
const exclusive = process.platform === 'win32' ? 0x1000_0000 : process.platform === 'darwin' || process.platform.endsWith('bsd') ? 0x20 | constants.O_NONBLOCK : undefined

/** The file is empty and stays there. The .NET library opens it in the same way. */
function lock(folder: string): () => void {
  const file = join(folder, lockName)
  if (exclusive === undefined) return lockByName(folder, file)
  try {
    const descriptor = openSync(file, constants.O_RDWR | constants.O_CREAT | exclusive)
    return () => closeSync(descriptor)
  } catch (error) {
    throw alreadyOwned(folder, error)
  }
}

/**
 * Linux lets a process take a name that is gone when it ends, whichever way it ends. The .NET library locks the file there, which
 * is listed but can't be done from here: it doesn't see that this process owns the folder.
 */
function lockByName(folder: string, file: string): () => void {
  closeSync(openSync(file, 'a'))
  const { dev, ino } = statSync(file)
  if (existsSync('/proc/locks') && readFileSync('/proc/locks', 'utf8').split('\n').some((line) => line.includes(' FLOCK ') && line.includes(`:${ino} `))) throw alreadyOwned(folder)
  const server = createServer()
  let refused: unknown
  server.on('error', (error) => { refused = error })
  server.listen({ path: `\0lyntai-${dev}-${ino}`, exclusive: true })
  if (!server.listening) throw alreadyOwned(folder, refused)
  server.unref()
  return () => void server.close()
}
