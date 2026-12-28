// What the stores need of a PostgreSQL driver, and the little they put on top of it.

/** Text, numbers, booleans and null. Times, lists and JSON are passed as text, since drivers write these in different ways. */
export type PostgresValue = string | number | boolean | null

export interface PostgresResult {
  rows: Record<string, unknown>[]
  /** Rows that the statement inserted, updated or deleted. */
  rowCount?: number | null
}

export interface PostgresConnection {
  /** Run one statement with `$1`, `$2` and so on for the values. */
  query(text: string, values?: PostgresValue[]): Promise<PostgresResult>
  /** Give the connection back. `broken` is true for one that shouldn't be used again. */
  release(broken?: boolean): void
}

/**
 * The part of a PostgreSQL driver that the stores use. A `Pool` of `pg` fits as it is:
 *
 * ```ts
 * import { Pool } from 'pg'
 * import { postgresStores } from 'lyntai/postgres'
 *
 * const pool = new Pool({ connectionString: process.env.DATABASE_URL })
 * const { graph, words, curated, vectors } = postgresStores(pool)
 * ```
 *
 * For another driver, write two functions: `query` runs one statement on any connection, and `connect` reserves a connection for a
 * transaction until it is released. A failed statement should reject with an error that has the SQLSTATE as its `code`. What the
 * driver makes of numbers, times and JSON in a row doesn't matter. The client stays yours, so close it yourself.
 */
export interface PostgresClient {
  query(text: string, values?: PostgresValue[]): Promise<PostgresResult>
  connect(): Promise<PostgresConnection>
}

/** A store with every method it can have, each of which answers with a promise. */
export type Promised<S> = { [K in keyof S]-?: NonNullable<S[K]> extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never }

export type Row = Record<string, unknown>
export type Values = Record<string, string | number | bigint | boolean | Date | readonly number[] | readonly string[] | null | undefined>

/** Runs statements with named parameters such as `@engine`. */
export interface Sql {
  all(sql: string, values?: Values): Promise<Row[]>
  /** Returns how many rows it wrote or deleted. */
  run(sql: string, values?: Values): Promise<number>
}

export interface Transaction extends Sql {
  /** Undo everything now. What runs after it is no longer part of a transaction. */
  rollback(): Promise<void>
}

export interface Database extends Sql {
  /** Commit all that `work` does, or nothing if it throws. */
  transaction<T>(work: (within: Transaction) => Promise<T>, begin?: string): Promise<T>
}

// ——— parameters ———

// The type is stated with every parameter, since the server can't infer one from `@scope IS NULL`. A name that isn't here is text.
// Where a driver would convert a value for a parameter of that type, the parameter is text and the server converts it.
const types = new Map(Object.entries({
  bigint: ['id', 'from', 'to', 'by', 'expected', 'nodeId', 'writtenId', 'beforeId', 'revision', 'ordinal', 'chars', 'contentLength', 'provenanceRetrievability', 'provenanceSalience', 'limit', 'limitPerKind', 'max', 'cap', 'least'],
  integer: ['grade', 'authoritative', 'recallCount', 'accumulate', 'connects', 'operation', 'outcome'],
  float8: ['advance', 'position', 'salience', 'stability', 'difficulty', 'weight', 'cut', 'unset', 'preAge', 'preStability', 'preDifficulty', 'preStrength', 'preStrengthAge', 'reviewGrade', 'postStability', 'postDifficulty'],
  boolean: ['headlineStated', 'gradeStated', 'keepMetadata', 'metadataStated', 'hasDifficulty', 'signalsStated', 'reasonStated', 'enabled', 'enabledOnly', 'verified', 'derived'],
  'text::timestamptz': ['now', 'at', 'since', 'validFrom', 'validFromIfUnset', 'validTo', 'createdAt', 'createdBefore', 'supersededAt', 'confirmedAt', 'expiresAt', 'encodedAt'],
  'text::jsonb': ['signals'],
  'text::bigint[]': ['ids'],
  'text::text[]': ['kinds', 'excluded', 'scopes', 'vectorIds', 'excludedIds'],
}).flatMap(([type, names]) => names.map((name) => [name, type] as const)))

function bind(sql: string, values: Values): [string, PostgresValue[]] {
  const places = new Map<string, number>()
  const text = sql.replace(/@(\w+)/g, (_, name: string) => {
    if (!places.has(name)) places.set(name, places.size + 1)
    return `$${places.get(name)}::${types.get(name) ?? 'text'}`
  })
  return [text, Array.from(places.keys(), (name) => valueOf(values[name]))]
}

function valueOf(value: Values[string]): PostgresValue {
  if (value === undefined || value === null) return null
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return timeText(value)
  if (typeof value === 'object') return `{${value.map((each) => (typeof each === 'number' ? String(each) : `"${each.replace(/["\\]/g, '\\$&')}"`)).join(',')}}`
  return value
}

// ——— times ———

// what the .NET library can hold, which reads and writes everything beyond as infinity
const earliest = Date.parse('0001-01-01T00:00:00.000Z')
const latest = Date.parse('9999-12-31T23:59:59.999Z')

const timeText = (at: Date): string => (at.getTime() > latest ? 'infinity' : at.getTime() < earliest ? '-infinity' : at.toISOString())

/** SQL for a time as milliseconds, which no driver or setting of the session writes in a form of its own. Read it with `timeOf`. */
export const milliseconds = (column: string): string => `(EXTRACT(EPOCH FROM ${column}) * 1000)::float8`

/** A `Date` has no microseconds, so these are cut off. */
export const timeOf = (value: unknown): Date => new Date(Math.min(Math.max(Math.floor(Number(value) + 0.0005), earliest), latest))
export const timeOrNone = (value: unknown): Date | undefined => (value === null ? undefined : timeOf(value))

// ——— rows ———

export const textOrNone = (value: unknown): string | undefined => (value === null ? undefined : (value as string))
export const numberOrNone = (value: unknown): number | undefined => (value === null ? undefined : Number(value))

/** The object without fields that are `undefined`. */
export const present = <T extends object>(fields: T): T => Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as T

// ——— connections ———

const over = (connection: Pick<PostgresClient, 'query'>): Sql => ({
  all: async (sql, values = {}) => (await connection.query(...bind(sql, values))).rows,
  run: async (sql, values = {}) => (await connection.query(...bind(sql, values))).rowCount ?? 0,
})

export async function inTransaction<T>(client: PostgresClient, work: (within: Transaction) => Promise<T>, begin = 'BEGIN'): Promise<T> {
  const connection = await client.connect()
  let isOpen = false
  const end = async (how: 'COMMIT' | 'ROLLBACK'): Promise<void> => {
    await connection.query(how)
    isOpen = false
  }
  try {
    await connection.query(begin)
    isOpen = true
    const result = await work({ ...over(connection), rollback: () => end('ROLLBACK') })
    if (isOpen) await end('COMMIT')
    return result
  } catch (error) {
    // the caller has to see what failed, and not that the connection was lost with it
    if (isOpen) await end('ROLLBACK').catch(() => undefined)
    throw error
  } finally {
    connection.release(isOpen)
  }
}

/** The database after `ready`, which every call waits for. */
export function databaseOf(client: PostgresClient, ready: () => Promise<void>): Database {
  const { all, run } = over(client)
  return {
    all: async (sql, values) => { await ready(); return all(sql, values) },
    run: async (sql, values) => { await ready(); return run(sql, values) },
    transaction: async (work, begin) => { await ready(); return inTransaction(client, work, begin) },
  }
}

/** Run `work` once for all callers. If it fails, the next call tries again. */
export function once(work: () => Promise<void>): () => Promise<void> {
  let done: Promise<void> | undefined
  return () => (done ??= work().catch((error: unknown) => {
    done = undefined
    throw error
  }))
}
