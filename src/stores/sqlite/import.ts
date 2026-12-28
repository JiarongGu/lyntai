// Carries what an older file holds into a new one, once.

import { upgradeLegacy } from './upgrade.ts'
import { randomBytes } from 'node:crypto'
import { chmodSync, closeSync, constants, copyFileSync, existsSync, linkSync, mkdirSync, openSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ArgumentError, InvalidDataError } from '../../core/errors.ts'
import { compareOrdinal } from '../../core/keys.ts'
import { appliedIn, columnsOf, holdsMemory, inTransaction, openDatabase, tablesIn, upgrade } from './database.ts'
import { featureOf } from './migrations.ts'
import { codeOf, codes } from './sql.ts'

export interface ImportedDatabase {
  /** How many rows came, by table. For a log: the tables may change. */
  imported: Record<string, number>
  /** What stayed behind, by name, and why. */
  left: { name: string; rows: number; why: string }[]
  /** The folder it worked in, if another program held a file of it. It has a copy of the old file in it, so delete it. */
  notDeleted?: string
}

/** Kept by triggers on the entries, so to copy it would write each row twice. */
const kept = 'lyntai_memory_node_meta'

/** What means nothing in another file. */
const behind: Record<string, string> = {
  lyntai_response_cache: 'a cache, which fills again',
  lyntai_usage_reservation: 'held for a call of the old application',
}

const besides = ['-wal', '-shm', '-journal']

/**
 * Make a new file at `to` from an older one at `from`, whether the .NET library made it or this package. Every entry keeps its ID,
 * its metadata, its links, its history and how well it was remembered.
 *
 * The old file is only read. The new one appears whole or not at all, so `if (!existsSync(path))` is a safe way to import once.
 * It is made in a folder beside it, `<to>.importing-<random>`, which is deleted at the end. That takes about three times the size of
 * the old file. Stop the application that uses the old file first. On Windows a file that somebody has open is refused.
 */
export function importDatabase(from: string, to: string): ImportedDatabase {
  for (const path of [from, to]) if (/^\s*(?:file:|:memory:)/i.test(path)) throw new ArgumentError(`'${path}' is no path of a file.`)
  const old = resolve(from)
  const made = resolve(to)
  const isSame = (a: string, b: string): boolean => (process.platform === 'win32' ? a.toUpperCase() === b.toUpperCase() : a === b)
  // SQLite writes to the files it keeps beside another and deletes them
  if (['', ...besides].some((ending) => isSame(old + ending, made) || isSame(made + ending, old))) throw new ArgumentError("The new file needs a name of its own: not that of the old one, nor one SQLite gives a file beside either.")
  if (!existsSync(old)) throw new Error(`There is no file to import at '${old}'.`)
  requireFree(made)

  let folder: string
  do folder = `${made}.importing-${randomBytes(6).toString('hex')}`
  while (existsSync(folder))
  mkdirSync(folder, { recursive: true })
  let result: ImportedDatabase
  try {
    const copy = join(folder, 'old.db')
    const making = join(folder, 'new.db')
    copyWhole(old, copy)
    const left = bringUpToDate(copy, old)
    result = carry(copy, making, left)
    requireFree(made)
    publish(making, made)
  } catch (error) {
    remove(folder)
    throw error
  }
  return { ...result, ...(!remove(folder) && { notDeleted: folder }) }
}

/** SQLite would read a log beside the name into whatever file takes the name. An empty one does nothing. */
function requireFree(path: string): void {
  if (existsSync(path)) throw taken(path)
  for (const log of [`${path}-wal`, `${path}-journal`]) {
    if (existsSync(log) && statSync(log).size > 0) throw new Error(`'${log}' was left by a file that is gone, and SQLite would read it into the new one. Move it away, or import to another path.`)
  }
}
const taken = (path: string): Error => new Error(`'${path}' is there already. An import makes a new file and never writes into another.`)

/** Give the file its name, but never that of another, whoever put it there since. A second name is given in one step or refused, where a rename would replace. */
function publish(making: string, path: string): void {
  try {
    linkSync(making, path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || existsSync(path)) throw taken(path)
    // a disk without second names
    renameSync(making, path)
  }
}

/** False if somebody holds a file of it, such as a virus scanner that looks at a new one. */
function remove(folder: string): boolean {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
    return true
  } catch {
    return false
  }
}

/** The bytes, and not a backup by SQLite, which opens a file and may write to it. The logs come too: after a crash they hold what was last committed. */
function copyWhole(from: string, to: string): void {
  if (process.platform === 'win32') requireUnused(from)
  for (const ending of ['', '-wal', '-journal']) {
    if (ending !== '' && !existsSync(from + ending)) continue
    copyFileSync(from + ending, to + ending, constants.COPYFILE_EXCL)
    // the copy of a file that can only be read could only be read too
    chmodSync(to + ending, 0o600)
  }
}

/** Windows opens a file for one alone, if nobody else has it open. Another import may, for a moment. */
function requireUnused(path: string): void {
  const alone = 0x10000000
  for (let attempt = 0; ; attempt++) {
    try {
      return closeSync(openSync(path, constants.O_RDONLY | alone))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EBUSY') throw error
      if (attempt === 10) throw new Error(`'${path}' is in use. Stop the application that uses it, then import.`, { cause: error })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }
}

/** Returns what stays behind already: rows that refer to an entry which is gone. */
function bringUpToDate(copy: string, old: string): ImportedDatabase['left'] {
  const database = new DatabaseSync(copy)
  try {
    if (!holdsMemory(database)) throw new InvalidDataError(`'${old}' holds no memory.`)
    if ([...appliedIn(database) ?? []].some((version) => !featureOf.has(version))) throw new InvalidDataError(`'${old}' was made by a later version of Lyntai than this one knows.`)
    database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON')
    inTransaction(database, 'BEGIN IMMEDIATE', () => upgrade(database, { upgradeLegacy }))
    return removeStrays(database)
  } catch (error) {
    if (codeOf(error) !== codes.corrupt && codeOf(error) !== codes.notADatabase) throw error
    throw new InvalidDataError(`'${old}' can't be read as a SQLite database.`, { cause: error })
  } finally {
    database.close()
  }
}

/** A connection without foreign keys could leave such rows, and one of them can refer to another. */
function removeStrays(database: DatabaseSync): ImportedDatabase['left'] {
  const gone = new Map<string, number>()
  for (;;) {
    const strays = database.prepare('SELECT DISTINCT "table" AS name, rowid AS row FROM pragma_foreign_key_check').all() as { name: string; row: number }[]
    if (strays.length === 0) break
    inTransaction(database, 'BEGIN IMMEDIATE', () => {
      for (const { name, row } of strays) gone.set(name, (gone.get(name) ?? 0) + Number(database.prepare(`DELETE FROM "${name}" WHERE rowid = ?`).run(row).changes))
    })
  }
  return [...gone].filter(([name]) => name.startsWith('lyntai_')).map(([name, rows]) => ({ name, rows, why: 'refers to an entry that is gone' }))
}

function carry(copy: string, making: string, left: ImportedDatabase['left']): ImportedDatabase {
  const { database } = openDatabase(making)
  try {
    database.prepare('ATTACH DATABASE ? AS old').run(copy)
    const imported: Record<string, number> = {}
    const leave = (table: string, why: string): void => {
      const rows = Number(database.prepare(`SELECT COUNT(*) AS rows FROM old."${table}"`).get()!.rows)
      if (rows > 0) left.push({ name: table, rows, why })
    }
    inTransaction(database, 'BEGIN IMMEDIATE', () => {
      // a table may come before the one it refers to
      database.exec('PRAGMA defer_foreign_keys = ON')
      const tables = tablesIn(database)
      for (const table of tables.filter((name) => name !== kept)) {
        if (Object.hasOwn(behind, table)) {
          leave(table, behind[table]!)
          continue
        }
        const columns = columnsOf(database, table).map((column) => `"${column}"`).join(', ')
        const insert = database.prepare(`INSERT INTO main."${table}" (${columns}) SELECT ${columns} FROM old."${table}"`)
        // the full-text indexes report rows beyond what a number holds
        insert.setReadBigInts(true)
        imported[table] = Number(insert.run().changes)
      }
      for (const table of tablesIn(database, 'old')) if (!tables.includes(table)) leave(table, 'no part of the memory: the .NET library carries it over with an import of its own')
      const others = database.prepare("SELECT name FROM pragma_table_list WHERE schema = 'old' AND type IN ('table', 'virtual') AND name NOT LIKE 'lyntai\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all()
      for (const { name } of others) leave(String(name), "a table of the application's own, which it carries over itself")

      // an ID that was given once is never given again, though its entry was removed: something may still name it
      const numbered = JSON.stringify(Object.keys(imported))
      database.prepare('DELETE FROM main.sqlite_sequence WHERE name IN (SELECT value FROM json_each(?))').run(numbered)
      database.prepare('INSERT INTO main.sqlite_sequence (name, seq) SELECT name, seq FROM old.sqlite_sequence WHERE name IN (SELECT value FROM json_each(?))').run(numbered)
    })
    // the file takes its name without the log beside it, so everything has to be in it
    if (database.prepare('PRAGMA main.wal_checkpoint(TRUNCATE)').get()!.busy !== 0) throw new Error("The new file couldn't be finished: another program has it open.")
    return { imported, left: left.sort((a, b) => compareOrdinal(a.name, b.name)) }
  } finally {
    database.close()
  }
}
