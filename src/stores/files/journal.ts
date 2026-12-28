// A file of lines that is only ever appended to, and written anew now and then with what still counts. What can't be read is never
// written over: a torn end is put into a file beside it before it is cut, and a journal with an unreadable line isn't rewritten.

import { reviveBits } from '../../core/provenance.ts'
import { readFileSync, statSync } from 'node:fs'
import { InvalidDataError } from '../../core/errors.ts'
import { journalVersion, lineOf, parseLine } from './lines.ts'
import type { GraphLine } from './lines.ts'
import { decode, parseJson, Unreadable } from './record.ts'
import { deleteTemporary, isFile, isRefusal } from './root.ts'
import type { FileRoot } from './root.ts'

const newline = 0x0a
const parseText = (text: string): GraphLine => parseLine(parseJson(text.replace(/\r+$/, ''), reviveBits))
const parseBytes = (bytes: Uint8Array): GraphLine => parseText(decode(bytes, true))
const isReadable = (bytes: Uint8Array): boolean => {
  try { parseBytes(bytes); return true } catch (error) { if (error instanceof Unreadable) return false; throw error }
}

export class Journal {
  readonly #root: FileRoot
  readonly #path: string
  readonly #floor: number
  #engine?: string
  #highest = 0
  #version = 0
  #lines = 0
  #unreadable = 0
  #isStray = false
  /** Records that counted when it was last read or rewritten, from which its growth is measured. */
  baseline = 0

  /** It is rewritten once it has more than twice the records that count and `floor` more. */
  constructor(root: FileRoot, path: string, floor: number) {
    this.#root = root
    this.#path = path
    this.#floor = floor
  }

  /** The engine that the header names. */
  get engine(): string | undefined { return this.#engine }
  /** The highest ID that was given out as the header was written. */
  get highest(): number { return this.#highest }
  /** Records without the header, also those that can't be read. A commit counts as the records in it. */
  get lines(): number { return this.#lines }
  get unreadable(): number { return this.#unreadable }
  get needsRewrite(): boolean { return this.#lines > 2 * this.baseline + this.#floor }
  /** Whether an append failed and its lines may be in the file all the same. Only a rewrite removes them. */
  get isStray(): boolean { return this.#isStray }

  /** Undefined if it can't be told, which must not pass for unchanged. */
  #size(): number | undefined {
    try { return statSync(this.#path, { throwIfNoEntry: false })?.size ?? 0 } catch { return undefined }
  }

  /** Read every record with its text. Throws `InvalidDataError` for a file of a newer version. */
  load(read: (line: GraphLine, text: string) => void): void {
    deleteTemporary(this.#path)
    if (!isFile(this.#path)) return
    const bytes = this.#mended(readFileSync(this.#path))
    let isFirst = true
    for (let start = 0; start < bytes.length;) {
      const stop = bytes.indexOf(newline, start)
      const part = bytes.subarray(start, stop)
      start = stop + 1
      if (part.every((byte) => byte === 0x0d)) continue
      try {
        const text = decode(part, true).replace(/\r+$/, '')
        const line = parseText(text)
        if (isFirst && line.is === 'header') {
          if (line.version > journalVersion) throw new InvalidDataError(`${this.#path} was written by version ${line.version} of the format, and this package reads up to ${journalVersion}.`)
          this.#take(line.engine, line.highest, line.version)
        } else {
          this.#lines += line.is === 'commit' ? line.lines.length : 1
          read(line, text)
        }
      } catch (error) {
        if (!(error instanceof Unreadable)) throw error
        this.#lines++
        this.#unreadable++
        this.#root.log({ level: 'warning', message: `skipping an unreadable line of ${this.#path}; the file is not rewritten while it remains`, error })
      }
      isFirst = false
    }
  }

  #take(engine: string | undefined, highest: number, version: number): void {
    if (engine !== undefined) this.#engine = engine
    this.#highest = highest
    this.#version = version
  }

  /** The end after the last newline is what a crash tore, or what somebody typed. It is kept if it can be read, and put aside if not. */
  #mended(bytes: Buffer): Buffer {
    const end = bytes.lastIndexOf(newline) + 1
    if (end === bytes.length) return bytes
    const tail = bytes.subarray(end)
    if (tail.every((byte) => byte === 0x0d || byte === 0x09 || byte === 0x20) || isReadable(tail)) {
      this.#root.append(this.#path, '\n')
      return Buffer.concat([bytes, Buffer.from('\n')])
    }
    const torn = `${this.#path}.torn`
    this.#root.append(torn, Buffer.concat([tail, Buffer.from('\n')]))
    this.#root.log({ level: 'warning', message: `set ${tail.length} unterminated byte(s) aside in ${torn} and cut them from ${this.#path}` })
    this.#root.truncate(this.#path, end)
    return bytes.subarray(0, end)
  }

  /** Move an older header to this version and leave every other byte. Needed before a line that the older version would misread. */
  raise(engine: string, highest: number): void {
    this.#isStray = false
    if (this.#version >= journalVersion || !isFile(this.#path)) return
    const bytes = readFileSync(this.#path)
    if (bytes.length === 0) return
    const stop = bytes.indexOf(newline)
    const first = stop < 0 ? undefined : bytes.subarray(0, stop)
    const rest = first && isReadable(first) && parseBytes(first).is === 'header' ? bytes.subarray(stop + 1) : bytes
    const [owner, reached] = [this.#engine ?? engine, Math.max(this.#highest, highest)]
    this.#root.write(this.#path, Buffer.concat([Buffer.from(`${lineOf.header(owner, reached)}\n`), rest]))
    this.#take(owner, reached, journalVersion)
  }

  append(lines: readonly string[], engine: string, highest: number): void {
    if (lines.length === 0) return
    this.#isStray = false
    const size = this.#size()
    if (size !== 0) {
      try { this.#root.append(this.#path, textOf(lines)) } catch (error) {
        const now = this.#size()
        this.#isStray = size === undefined || now === undefined || now !== size
        throw error
      }
    } else {
      this.#root.write(this.#path, textOf([lineOf.header(engine, highest), ...lines]))
      this.#take(engine, highest, journalVersion)
    }
    this.#lines += lines.length
  }

  /** Append them as one line, which is read whole or not at all. */
  appendAsOne(lines: readonly string[], engine: string, highest: number): void {
    if (lines.length === 0) return
    this.append([lineOf.commit(lines)], engine, highest)
    this.#lines += lines.length - 1
  }

  /**
   * Replace everything by these lines. False if there is a line that couldn't be read or if the file system refuses, and then the
   * file is as it was: all it would have done is to shorten it. It is tried again once the file has doubled.
   */
  rewrite(lines: readonly string[], engine: string, highest: number): boolean {
    if (this.#unreadable > 0) {
      this.#root.log({ level: 'warning', message: `not rewriting ${this.#path}: ${this.#unreadable} line(s) in it could not be read; repair or remove them` })
      this.baseline = this.#lines
      return false
    }
    try { this.#root.write(this.#path, textOf([lineOf.header(engine, highest), ...lines])) } catch (error) {
      if (!isRefusal(error)) throw error
      this.#root.log({ level: 'warning', message: `could not rewrite ${this.#path}; it keeps its appended lines, and the rewrite is tried again later`, error })
      this.baseline = this.#lines
      return false
    }
    this.#take(engine, highest, journalVersion)
    this.#lines = this.baseline = lines.length
    this.#isStray = false
    return true
  }
}

const textOf = (lines: readonly string[]): string => lines.map((line) => `${line}\n`).join('')
