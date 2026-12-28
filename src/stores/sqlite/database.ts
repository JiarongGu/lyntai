// Opens a file and sees to it that it has today's tables.
//
// The tables, columns, indexes and triggers are those of the .NET library, and so is the record of the steps that made them. So
// either of the two opens what the other made. Our own are the columns `note`, `seen` and `derived` of a link, the table
// `lyntai_memory_note` and three indexes. The library neither needs nor minds them.

import { existsSync, mkdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue } from 'node:sqlite'
import { ArgumentError } from '../../core/errors.ts'
import { countEntries, countLinks, countPositions, featureOf, listMetadata, migrations, stepsFor } from './migrations.ts'
import { codeOf, codes, timeText } from './sql.ts'

/** Milliseconds to wait for another connection that is writing. */
const patience = 30_000

export type SqliteFeature = 'Memory' | 'CuratedMemory' | 'Governance'
const allFeatures: readonly SqliteFeature[] = ['Memory', 'CuratedMemory', 'Governance']

/** The last step of the shape a new file starts from. A file with data that lacks one up to here is carried into a new file, and not changed where it is. */
const newDatabase = 202612250725

export interface OpenOptions {
  /** Read only. Also what `mode=ro` or `immutable=1` in a `file:` URI says. Defaults to false. */
  readOnly?: boolean
  features?: readonly SqliteFeature[]
  migrate?: boolean
}

export interface Opened {
  database: DatabaseSync
  /** Whether it was opened here, and is ours to close and to set. */
  isOurs: boolean
}

/**
 * Open a file or make one, with the tables of the memory in it. A connection of your own is taken as it is, but its foreign keys
 * and `secure_delete` are turned on. A file that can't be written and isn't up to date is read through an upgraded copy in
 * memory. The copy doesn't follow what others write to the file later.
 */
export function openDatabase(at: string | DatabaseSync, options: OpenOptions = {}): Opened {
  const { features = allFeatures, migrate = true } = options
  for (const feature of features) if (!allFeatures.includes(feature)) throw new ArgumentError(`Unknown SQLite feature '${feature}'.`)
  const managed = migrate && features.length > 0
  if (typeof at !== 'string') {
    const file = at.location() ?? ':memory:'
    refuseEarlier(at, file, managed && !options.readOnly)
    const database = prepared(at, file, !options.readOnly, options)
    return { database, isOurs: database !== at }
  }
  if (/^file:[^?]*#/i.test(at)) throw new ArgumentError(`'${at}' would open another file, for '#' ends the path of a URI. Make it with \`pathToFileURL(path).href\`, or write %23.`)
  const isUri = /^file:/i.test(at)
  const readOnly = options.readOnly === true || (isUri && /[?&](?:mode=ro|immutable=1)\b/i.test(at))
  if (!readOnly && !isUri && at !== ':memory:') mkdirSync(dirname(resolve(at)), { recursive: true })
  const opened = new DatabaseSync(at, { timeout: patience, readOnly })
  try {
    const file = opened.location() ?? at
    refuseEarlier(opened, file, managed && !readOnly)
    const database = prepared(opened, file, managed && !readOnly && turnToLog(opened), options)
    if (database !== opened) opened.close()
    return { database, isOurs: true }
  } catch (error) {
    if (opened.isOpen) opened.close()
    if (codeOf(error) !== codes.cannotOpen) throw error
    throw new Error(`'${at}' can't be opened here. To read a file, SQLite may have to make another beside it. If it may not, copy the file, or open it as 'file:<path>?immutable=1' while nobody writes to it.`, { cause: error })
  }
}

/** The connection with today's tables, or a copy in memory that has them. */
function prepared(database: DatabaseSync, file: string, isWritable: boolean, { features, migrate }: OpenOptions): DatabaseSync {
  // a deleted entry takes along what refers to it, and what is deleted is overwritten and not only let go
  database.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
  if (migrate === false || features?.length === 0 || isCurrent(database, features)) return database
  if (isWritable) {
    try {
      // whoever else opens the file waits, and finds it done
      inTransaction(database, 'BEGIN IMMEDIATE', () => { if (!isCurrent(database, features)) upgrade(database, { features }) })
      return database
    } catch (error) {
      if (codeOf(error) !== codes.readOnly) throw error
    }
  }
  if (!holdsMemory(database)) throw new Error(`There is no memory in '${file}' yet, and it can't be written. Open it once for writing, which makes one.`)
  return copyOf(database, features)
}

/** Run `work` in a transaction, all or nothing. */
export function inTransaction(database: DatabaseSync, begin: 'BEGIN' | 'BEGIN IMMEDIATE', work: () => void): void {
  database.exec(begin)
  try {
    work()
    database.exec('COMMIT')
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    throw error
  }
}

/**
 * Have others read while one writes. The file keeps this. Of several that open a new file at once each may find it locked at
 * this, where SQLite doesn't wait by itself. Returns false for a file that can't be written.
 */
function turnToLog(database: DatabaseSync): boolean {
  for (const until = Date.now() + patience; ;) {
    try {
      database.exec('PRAGMA journal_mode = WAL')
      return true
    } catch (error) {
      if (codeOf(error) === codes.readOnly) return false
      if (codeOf(error) !== codes.busy || Date.now() > until) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
}

// ——— what a file says of itself ———

const names = (database: DatabaseSync, sql: string, ...values: string[]): string[] => database.prepare(sql).all(...values).map((row) => String(row.name))
const hasTable = (database: DatabaseSync, table: string): boolean => names(database, "SELECT name FROM main.sqlite_master WHERE type = 'table' AND name = ?", table).length > 0
export const columnsOf = (database: DatabaseSync, table: string): string[] => names(database, "SELECT name FROM pragma_table_info(?, 'main')", table)
const hasColumn = (database: DatabaseSync, table: string, column: string): boolean => columnsOf(database, table).includes(column)

/** The tables of the .NET library and our own, without the record of its steps and what a full-text index keeps for itself. */
export const tablesIn = (database: DatabaseSync, schema = 'main'): string[] =>
  names(database, "SELECT name FROM pragma_table_list WHERE schema = ? AND type = 'table' AND name LIKE 'lyntai\\_%' ESCAPE '\\' AND name <> 'lyntai_version_info' ORDER BY name", schema)

/** The steps a file has had, or `undefined` for one that keeps no record of them. */
export const appliedIn = (database: DatabaseSync): Set<number> | undefined =>
  hasTable(database, 'lyntai_version_info') ? new Set(database.prepare('SELECT Version AS version FROM main.lyntai_version_info').all().map((row) => Number(row.version))) : undefined

export const holdsMemory = (database: DatabaseSync): boolean => appliedIn(database) !== undefined || hasTable(database, 'lyntai_memory_node')

/** Whether the earlier Node package made the file, or wrote to it. */
const isLegacy = (database: DatabaseSync): boolean => hasColumn(database, 'lyntai_memory_node', 'entry_kind') || hasTable(database, 'lyntai_memory_node_pairs')

function selected(applied?: ReadonlySet<number>, features?: readonly SqliteFeature[]) {
  return features ? migrations.filter(step => features.some(feature => step.feature === feature)) : stepsFor(applied)
}

function isCurrent(database: DatabaseSync, features?: readonly SqliteFeature[]): boolean {
  const applied = appliedIn(database)
  if (!applied || !selected(applied, features).every((step) => applied.has(step.version))) return false
  if (features && !features.includes('Memory')) return true
  if (!hasTable(database, 'lyntai_memory_note')) return false
  const link = columnsOf(database, 'lyntai_memory_edge')
  return ['note', 'seen', 'derived'].every((column) => link.includes(column))
}

/** Detect earlier Node layouts before changing a journal mode, migrating or importing. */
export function refuseNode(database: DatabaseSync, file: string): void {
  if (isLegacy(database)) throw new Error(`'${file}' uses an unreleased Node layout (1ef85b2 or earlier). This package cannot open it. Use commit 1ef85b2 to read it. Nothing was changed.`)
}

function refuseEarlier(database: DatabaseSync, file: string, checkAge: boolean): void {
  // Even a read-only query against a closed WAL database can create -wal and -shm.
  // Check the standalone file without sidecars first. Never use that view to approve a migration.
  const hasLog = existsSync(`${file}-wal`)
  if (!hasLog && file !== ':memory:' && existsSync(file) && !existsSync(`${file}-journal`)) {
    const standalone = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true })
    try { refuseNode(standalone, file) } finally { standalone.close() }
  }
  // Avoid checkpointing an existing log when closing a refused database.
  const looking = hasLog ? new DatabaseSync(file, { readOnly: true, timeout: patience }) : database
  try {
    refuseNode(looking, file)
    if (!checkAge) return
    const applied = appliedIn(looking)
    if (!applied) return
    const had = new Set([...applied].map((version) => featureOf.get(version)))
    if ([...featureOf].every(([version, feature]) => version > newDatabase || applied.has(version) || !had.has(feature))) return
    if (tablesIn(looking).every((table) => looking.prepare(`SELECT 1 FROM "${table}" LIMIT 1`).get() === undefined)) return
  } finally {
    if (looking !== database) looking.close()
  }
  throw new Error(`'${file}' was made by an earlier version of Lyntai for .NET and holds data. This version starts from a new file: carry the data over with importDatabase('${file}', <a new path>) and use the new one. The old one is not changed. Opened with 'mode=ro' it can be read as it is.`)
}

// ——— bringing a file up to date ———

/** Take the steps a file lacks. Within a transaction of the caller's. */
export function upgrade(database: DatabaseSync, { features, isCopy = false }: Pick<OpenOptions, 'features'> & { isCopy?: boolean } = {}): void {
  const applied = appliedIn(database)
  const lacking = selected(applied, features).filter((step) => !applied?.has(step.version))
  // without a record of the steps nobody knows which of them a file has had, so what it lacks is told by its tables
  const isUnrecorded = !applied && tablesIn(database).length > 0
  if (!isUnrecorded) for (const step of lacking) step.up(database)
  complete(database, isUnrecorded || isCopy, features)
  database.exec(`CREATE TABLE IF NOT EXISTS "lyntai_version_info" ("Version" INTEGER NOT NULL, "AppliedOn" DATETIME, "Description" TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS "ux_lyntai_version_info" ON "lyntai_version_info" ("Version" ASC)`)
  const record = database.prepare('INSERT INTO lyntai_version_info (Version, AppliedOn, Description) VALUES (?, ?, ?)')
  for (const { version, name } of lacking) record.run(version, timeText(new Date()).slice(0, 19), name)
}

const own = `ALTER TABLE lyntai_memory_edge ADD COLUMN note TEXT NULL;
ALTER TABLE lyntai_memory_edge ADD COLUMN seen TEXT NULL;
ALTER TABLE lyntai_memory_edge ADD COLUMN derived INTEGER NULL;
CREATE TABLE lyntai_memory_note (
    engine TEXT NOT NULL,
    task_key TEXT NOT NULL,
    name TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (engine, task_key, name)
);
CREATE INDEX ix_lyntai_memory_node_occurrence ON lyntai_memory_node(engine, occurrence) WHERE occurrence IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_successor ON lyntai_memory_node(superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_recheck ON lyntai_memory_node(engine, task_key) WHERE recheck IS NOT NULL`

interface Column { name: string; type: string; notnull: number; dflt_value: string | null }
interface Part { type: 'table' | 'virtual' | 'index' | 'trigger'; name: string; sql: string; columns: Column[] }
const order: Part['type'][] = ['table', 'virtual', 'index', 'trigger']
const layouts = new Map<string, Part[]>()

/** Everything a file has today, tables first. Read from one that all steps were taken in, so that nothing is said twice. */
function partsOfToday(features: readonly SqliteFeature[]): Part[] {
  const key = [...new Set(features)].sort().join(',')
  const cached = layouts.get(key)
  if (cached) return cached
  const database = new DatabaseSync(':memory:')
  try {
    for (const step of selected(undefined, features)) step.up(database)
    if (features.includes('Memory')) database.exec(own)
    const all = database.prepare(`SELECT CASE l.type WHEN 'virtual' THEN 'virtual' ELSE m.type END AS type, m.name, m.sql
      FROM sqlite_master m LEFT JOIN pragma_table_list l ON l.schema = 'main' AND l.name = m.name
      WHERE m.sql IS NOT NULL AND COALESCE(l.type, '') <> 'shadow' AND m.name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY m.rowid`).all() as unknown as Omit<Part, 'columns'>[]
    const columns = database.prepare('SELECT name, type, "notnull", dflt_value FROM pragma_table_info(?)')
    const parts = all.map((part) => ({ ...part, columns: columns.all(part.name) as unknown as Column[] })).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type))
    layouts.set(key, parts)
    return parts
  } finally {
    database.close()
  }
}

const plain = (sql: string | null | undefined): string | undefined => sql?.replace(/\s+/g, ' ')

/**
 * Add what is there today and not in the file. For a file made otherwise than by the steps (`isForeign`) this also puts the
 * triggers right, makes the full-text indexes anew, and works out what its new columns should hold.
 */
function complete(database: DatabaseSync, isForeign: boolean, features = allFeatures): void {
  const there = new Map((database.prepare('SELECT name, sql FROM main.sqlite_master').all() as unknown as { name: string; sql: string | null }[]).map(({ name, sql }) => [name, sql]))
  const added = new Set<string>()
  for (const { type, name, sql, columns } of partsOfToday(features)) {
    const isOutdated = isForeign && there.has(name) && (type === 'virtual' || (type === 'trigger' && plain(there.get(name)) !== plain(sql)))
    if (isOutdated) database.exec(`DROP ${type === 'virtual' ? 'TABLE' : 'TRIGGER'} "${name}"`)
    if (isOutdated || !there.has(name)) {
      database.exec(sql)
      added.add(name)
    } else if (type === 'table') {
      const held = columnsOf(database, name)
      for (const column of columns.filter((c) => !held.includes(c.name))) {
        database.exec(`ALTER TABLE "${name}" ADD COLUMN ${column.name} ${column.type} ${column.notnull ? 'NOT NULL' : 'NULL'}${column.dflt_value === null ? '' : ` DEFAULT ${column.dflt_value}`}`)
        added.add(`${name}.${column.name}`)
      }
    }
  }
  if (!isForeign) return
  if (added.has('lyntai_memory_node.encoding_ordinal')) database.exec(countEntries)
  if (added.has('lyntai_memory_position.ordinal')) database.exec(countPositions)
  if (added.has('lyntai_memory_edge.strengthened_ordinal')) database.exec(countLinks)
  if (added.has('lyntai_memory_node_meta')) database.exec(listMetadata)
  for (const { name } of partsOfToday(features).filter(({ type }) => type === 'virtual')) database.exec(`INSERT INTO ${name}(${name}) VALUES ('rebuild')`)
}

/** The memory of a file in memory, brought up to date. The full-text indexes aren't copied, since they are made from the texts. */
function copyOf(from: DatabaseSync, features?: readonly SqliteFeature[]): DatabaseSync {
  const to = new DatabaseSync(':memory:')
  try {
    // a table may come before the one it refers to
    to.exec('PRAGMA foreign_keys = OFF')
    inTransaction(from, 'BEGIN', () => inTransaction(to, 'BEGIN', () => {
      const tables = tablesIn(from).filter((table) => /^lyntai_(?:memory|curated|vector)/.test(table))
      const copy = (table: string, where?: string): void => {
        to.exec(String(from.prepare("SELECT sql FROM main.sqlite_master WHERE type = 'table' AND name = ?").get(table)!.sql))
        copyRows(from, to, table, where)
      }
      for (const table of tables) copy(table)
      // a step for a table that isn't copied would have a later one look for the table
      if (appliedIn(from)) copy('lyntai_version_info', `WHERE Version IN (${migrations.map((step) => step.version).join(', ')})`)
      if (hasTable(from, 'sqlite_sequence')) {
        to.exec('DELETE FROM sqlite_sequence')
        copyRows(from, to, 'sqlite_sequence', `WHERE name IN (${tables.map((table) => `'${table}'`).join(', ')})`)
      }
    }))
    // A migration can remove an old placeholder. Its links must cascade here just as they do on disk.
    to.exec('PRAGMA foreign_keys = ON')
    inTransaction(to, 'BEGIN', () => upgrade(to, { features, isCopy: true }))
    to.exec('PRAGMA query_only = ON')
    return to
  } catch (error) {
    to.close()
    throw error
  }
}

function copyRows(from: DatabaseSync, to: DatabaseSync, table: string, where = ''): void {
  const columns = columnsOf(from, table).map((column) => `"${column}"`)
  const read = from.prepare(`SELECT ${columns.join(', ')} FROM main."${table}" ${where}`)
  read.setReadBigInts(true)
  read.setReturnArrays(true)
  const write = to.prepare(`INSERT INTO "${table}" (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
  for (const row of read.iterate() as unknown as Iterable<SQLInputValue[]>) write.run(...row)
}
