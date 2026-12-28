// How the stores over one connection run their statements, and the form values have in the columns.

import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite'
import { InvalidDataError } from '../../core/errors.ts'
import { foldCase, substringTerms, trim } from '../../core/text/search-terms.ts'

// SQLite LIKE in the reference uses invariant uppercase, including long s.
const sqliteFold = (text: string): string => foldCase(text.replaceAll('ſ', 'S'))

/**
 * Tells how many of some folded terms, given as JSON, are in any of the texts. It finds what a LIKE for each term finds, but
 * those would fold every text anew for each of them, and again to order by the count.
 */
function termCounter(): (terms: SQLOutputValue, ...texts: SQLOutputValue[]) => number {
  let given: SQLOutputValue = null, terms: string[] = []
  return (json, ...texts) => {
    // all rows of a search come with the same
    if (json !== given) {
      terms = JSON.parse(String(json)) as string[]
      given = json
    }
    // up to a NUL, where LIKE stops too
    const folded = [...new Set(texts)].map((text) => sqliteFold(String(text).split('\0', 1)[0]!))
    let count = 0
    for (const term of terms) if (folded.some((text) => text.includes(term))) count++
    return count
  }
}

export type Values = Record<string, SQLInputValue | boolean | Date | undefined>

/** One connection. `T` is what the statement selects, by its column names. */
export interface Sql {
  readonly database: DatabaseSync
  all<T>(sql: string, values?: Values): T[]
  get<T>(sql: string, values?: Values): T | undefined
  /** Row by row, for more than should be held at once. */
  each<T>(sql: string, values?: Values): Iterable<T>
  /** Returns how many rows it wrote. */
  run(sql: string, values?: Values): number
  /**
   * Write all that `work` does, or nothing if it throws or `keeps` says no to its result. The file is locked for writing from
   * the first read. Within another call it becomes part of that one.
   */
  whole<T>(work: () => T, keeps?: (result: T) => boolean): T
  /** Read several times from one state of the file. */
  reading<T>(work: () => T): T
}

/** Statements to keep prepared. Those that filter by metadata differ by the number of keys, so all of them would be too many. */
const kept = 200

export function sqlOf(database: DatabaseSync): Sql {
  // SQLite's own LIKE folds the letters of ASCII alone
  database.function('lyntai_matches', { deterministic: true, varargs: true }, termCounter())
  const statements = new Map<string, StatementSync>()

  function prepare(sql: string): StatementSync {
    const held = statements.get(sql)
    // of a closed connection it would say that a statement was finalized, which nobody understands
    if (held && database.isOpen) return held
    const statement = database.prepare(sql)
    statement.setAllowUnknownNamedParameters(true)
    if (statements.size >= kept) statements.delete(statements.keys().next().value!)
    statements.set(sql, statement)
    return statement
  }

  function whole<T>(work: () => T, keeps: (result: T) => boolean = () => true): T {
    const isWithin = database.isTransaction
    const undo = () => database.exec(isWithin ? 'ROLLBACK TO lyntai; RELEASE lyntai' : 'ROLLBACK')
    database.exec(isWithin ? 'SAVEPOINT lyntai' : 'BEGIN IMMEDIATE')
    try {
      const result = work()
      if (keeps(result)) database.exec(isWithin ? 'RELEASE lyntai' : 'COMMIT')
      else undo()
      return result
    } catch (error) {
      // some errors, such as a full disk, have ended the transaction already
      if (database.isTransaction) undo()
      throw error
    }
  }

  function reading<T>(work: () => T): T {
    if (database.isTransaction) return work()
    database.exec('BEGIN')
    try {
      return work()
    } finally {
      if (database.isTransaction) database.exec('COMMIT')
    }
  }

  return {
    database, whole, reading,
    all: <T>(sql: string, values: Values = {}) => prepare(sql).all(bound(values)) as T[],
    get: <T>(sql: string, values: Values = {}) => prepare(sql).get(bound(values)) as T | undefined,
    each: <T>(sql: string, values: Values = {}) => prepare(sql).iterate(bound(values)) as Iterable<T>,
    run: (sql, values = {}) => {
      const statement = prepare(sql)
      // with the changes comes the number of the last row, and the full-text indexes have some beyond what a number holds
      statement.setReadBigInts(true)
      return Number(statement.run(bound(values)).changes)
    },
  }
}

const bound = (values: Values): Record<string, SQLInputValue> =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name, typeof value === 'boolean' ? Number(value) : value instanceof Date ? timeText(value) : (value ?? null)]))

/** A list as one value, to be read by `json_each`: SQLite takes only so many values in a statement. */
export const listed = (values: Iterable<string | number>): string => JSON.stringify([...values])

/** A limit that SQLite can count to. */
export const atMost = (limit: number): number => Math.min(limit, Number.MAX_SAFE_INTEGER)

/**
 * SQL for how many terms of a query these columns contain, whatever the case, with `@terms` from `foldedTerms`. It reads the texts
 * of a row each time it is worked out, so write it once, in a materialized subquery.
 */
export const matchesIn = (...columns: string[]): string => `lyntai_matches(@terms, ${columns.join(', ')})`

/** What a search one by one looks for: the terms of a query, short ones too, or the whole of it where it has none. */
export function foldedTerms(query = ''): string {
  const terms = substringTerms(query)
  return JSON.stringify((terms.length > 0 ? terms : [trim(query.replaceAll('\0', ' '))]).map((term) => sqliteFold(term.toWellFormed())))
}

// ——— times ———

// The .NET library knows no year before 1 and none after 9999, and with more digits the texts would sort wrongly.
const first = Date.parse('0001-01-01T00:00:00Z')
const last = Date.parse('9999-12-31T23:59:59.999Z')

/** The text the .NET library writes, `2026-01-31 09:30:00.25+00:00`. In this form the order of the texts is that of the times. */
export const timeText = (time: Date): string => new Date(Math.min(Math.max(time.getTime(), first), last)).toISOString().replace('T', ' ').replace(/\.?0*Z$/, '+00:00')

/** So many milliseconds after a time, or before it. `Infinity` is as far as a `Date` goes. */
export const shifted = (time: Date, by: number): Date => new Date(Math.min(Math.max(time.getTime() + by, -8.64e15), 8.64e15))

/** A stored time. One without an offset is in UTC. */
export function timeOf(text: string): Date {
  const time = new Date(/(?:Z|[+-]\d\d:?\d\d)$/i.test(text) ? text.replace(' ', 'T') : `${text.replace(' ', 'T')}Z`)
  if (Number.isNaN(time.getTime())) throw new InvalidDataError(`A stored time can't be read: '${text}'.`)
  return time
}
export const timeIn = (text: string | null): Date | undefined => (text === null ? undefined : timeOf(text))

// ——— errors ———

/** SQLite's own code for an error, without what it adds for the details. `undefined` for an error of another kind. */
export function codeOf(error: unknown): number | undefined {
  const { code, errcode } = error as { code?: string; errcode?: number }
  return code === 'ERR_SQLITE_ERROR' ? (errcode ?? 1) % 256 : undefined
}
export const codes = { busy: 5, locked: 6, readOnly: 8, corrupt: 11, cannotOpen: 14, notADatabase: 26 } as const
