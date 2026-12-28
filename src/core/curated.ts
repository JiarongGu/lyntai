// An engine over a catalog that somebody keeps by hand: rules and facts in sections, told exactly.

import type { MemoryEngine } from './engine.ts'
import { ArgumentError, UnsupportedError } from './errors.ts'
import { plainItem, refuseUnheld } from './lexical.ts'
import { isStopped, warn, type Cancel, type Log } from './models.ts'
import { onlyKnown, requireCount } from './options.ts'
import { fieldsOf, inKeyOrder, mapIn, portableLine, portableRecord, readPortable, refuseLine, stringIn, whole } from './portable.ts'
import { emptyRecall, type ExportResult, type Grade, type ImportResult, type MemoryQuery, type MemoryRecall, type MemoryWrite, type MemoryWriteResult } from './records.ts'
import type { CuratedEntry, CuratedStore, CuratedWrite } from './stores.ts'
import { isBlank } from './text/search-terms.ts'

export interface CuratedOptions {
  /** Section of the catalog to read and write. Defaults to `'memory'`. `null` reads every section and can't write. */
  kind?: string | null
  /**
   * Grade an entry as it is read, such as by who wrote it. Defaults to authoritative for all, and `undefined` means the same. If it
   * throws, a recall finds nothing and an export fails. What can be written stays authoritative.
   */
  grade?: (entry: CuratedEntry) => Grade | undefined
  /** Told when a recall fails, which then finds nothing. Defaults to a process warning. */
  log?: Log
}

/** One value of an entry's metadata. */
export const metadataValue = ({ metadata }: Pick<CuratedEntry, 'metadata'>, key: string): string | undefined => (metadata && Object.hasOwn(metadata, key) ? metadata[key] : undefined)

const gradeNames: Record<Grade, string> = { associative: 'Associative', authoritative: 'Authoritative' }

export class CuratedMemory implements MemoryEngine {
  readonly name: string
  readonly supported: readonly Grade[]
  readonly #store: CuratedStore
  readonly #kind: string | undefined
  readonly #gradeOf: (entry: CuratedEntry) => Grade
  readonly #log: Log

  constructor(name: string, store: CuratedStore, options: CuratedOptions = {}) {
    if (!store) throw new ArgumentError(`Curated engine '${name}' needs a CuratedStore.`)
    onlyKnown('curatedMemory', options, ['kind', 'grade', 'log'] satisfies (keyof CuratedOptions)[])
    const { kind = 'memory', grade, log = warn } = options
    this.name = name
    this.supported = kind === null ? [] : ['authoritative']
    this.#store = store
    this.#kind = kind ?? undefined
    this.#gradeOf = (entry) => grade?.(entry) ?? 'authoritative'
    this.#log = log
  }

  /** Repeating a text returns the entry that is there. */
  async remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
    refuseUnheld(write, this.name)
    const { taskKey, scope, content, grade, metadata } = write
    if (this.#kind === undefined) {
      throw new UnsupportedError(`Memory engine '${this.name}' reads every section of the catalog (kind: null) and cannot write: there is no section to put the entry in. Bind this engine to one kind, or add through the store directly.`)
    }
    if (grade === 'associative') {
      throw new UnsupportedError(`Memory engine '${this.name}' is a curated catalog and stores every write as an exact fact. Route associative material to an engine whose \`supported\` includes 'associative' — or, to keep it in this catalog, write it without a grade, carrying your provenance in \`metadata\`, and pass a \`grade\` function that reads it back.`)
    }
    cancel?.signal?.throwIfAborted()
    const id = await this.#store.add({ kind: this.#kind, content, enabled: true, taskKey, scope, dedup: true, ...(metadata && { metadata }) }, cancel)
    return { reference: { engine: this.name, id: String(id) }, ran: ['curated'] }
  }

  /** Without a query it returns everything that holds in the task. */
  async recall({ taskKey, scope, query, limit, spanChars }: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall> {
    requireCount(spanChars ?? 400, 1, 'MemoryQuery', 'spanChars', 'a passage of no characters shows nothing.')
    cancel?.signal?.throwIfAborted()
    if (limit !== undefined && limit <= 0) return emptyRecall()
    try {
      const entries = query === undefined || isBlank(query)
        // reads the whole catalog, so the section and the limit are applied here
        ? (await this.#store.forComposition(taskKey, scope === undefined ? [] : [scope], true, cancel)).filter(({ kind }) => this.#kind === undefined || kind === this.#kind).slice(0, limit)
        : await this.#store.search(query, { kind: this.#kind, taskKey, scope, enabledOnly: true, limit }, cancel)
      if (entries.length === 0) return emptyRecall()
      const items = entries.map((entry) => ({ ...plainItem({ engine: this.name, id: String(entry.id) }, entry.content, 1, this.#gradeOf(entry)), ...(entry.metadata && { metadata: entry.metadata }) }))
      return { items, ran: ['curated'] }
    } catch (error) {
      if (isStopped(cancel)) throw error
      this.#log({ level: 'warning', message: `curated recall failed for ${this.name}/${taskKey}; returning nothing`, error })
      return emptyRecall()
    }
  }

  /** Writes what belongs to the task, switched off or not. What holds in every task belongs to none, and isn't written. */
  async export(taskKey: string, scope: string | undefined, write: (line: string) => void | Promise<void>, cancel?: Cancel): Promise<ExportResult> {
    if (isBlank(taskKey)) throw new ArgumentError('An export names a task that isn\'t blank.')
    cancel?.signal?.throwIfAborted()
    const entries = await this.#store.list({ kind: this.#kind, enabledOnly: false, taskKey, scope }, cancel)
    for (const entry of entries) {
      cancel?.signal?.throwIfAborted()
      const { kind, content, enabled, metadata, createdAt, updatedAt, revision } = entry
      await write(portableLine(portableRecord.curated, this.name, fieldsOf({
        taskKey: entry.taskKey ?? null, scope: entry.scope ?? null, kind, content, enabled, grade: gradeNames[this.#gradeOf(entry)],
        metadata: metadata && Object.keys(metadata).length > 0 ? inKeyOrder(metadata) : undefined, createdAt, updatedAt, revision: whole(revision),
      })))
    }
    return { exported: entries.length, links: 0, skipped: [] }
  }

  /**
   * Adds what isn't there. An entry that is stays as it is, and a new one gets its own times and revision. `scope` takes the place of
   * the one each line names. Nothing is added if a line can't be read or belongs to another section.
   */
  async import(taskKey: string, scope: string | undefined, lines: Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<ImportResult> {
    if (isBlank(taskKey)) throw new ArgumentError('An import names a task that isn\'t blank.')
    if (scope !== undefined && isBlank(scope)) throw new ArgumentError('An import names a scope that isn\'t blank, or none.')
    const entries: CuratedWrite[] = []
    for (const line of await readPortable(lines, cancel)) {
      const { number, record, body } = line
      if (record !== portableRecord.curated) throw refuseLine(number, `is a '${record}' record, and engine '${this.name}' takes only '${portableRecord.curated}' records`)
      const kind = stringIn(body, 'kind'), content = stringIn(body, 'content'), own = scope ?? stringIn(body, 'scope'), enabled = Object.hasOwn(body, 'enabled') ? body.enabled : undefined
      if (kind === undefined) throw refuseLine(number, 'names no "kind"')
      if (this.#kind !== undefined && kind !== this.#kind) throw refuseLine(number, `belongs to section '${kind}', and engine '${this.name}' holds only '${this.#kind}'`)
      if (content === undefined) throw refuseLine(number, 'carries no "content"')
      if (typeof enabled !== 'boolean') throw refuseLine(number, 'carries no boolean "enabled"')
      const metadata = mapIn(line, 'metadata')
      entries.push({ kind, content, enabled, taskKey, dedup: true, ...(own !== undefined && { scope: own }), ...(metadata && { metadata }) })
    }
    // only for the count: it is `dedup` that keeps an entry from being added twice
    const keyOf = ({ kind, content, scope: of }: Pick<CuratedWrite, 'kind' | 'content' | 'scope'>) => JSON.stringify([kind, content, of ?? null])
    const held = new Set((await this.#store.list({ kind: this.#kind, enabledOnly: false, taskKey, scope }, cancel)).map(keyOf))
    let imported = 0
    for (const entry of entries) {
      if (held.has(keyOf(entry))) continue
      cancel?.signal?.throwIfAborted()
      held.add(keyOf(entry))
      await this.#store.add(entry, cancel)
      imported++
    }
    return { imported, alreadyPresent: entries.length - imported, links: 0, linksDropped: 0 }
  }
}

/** An engine over a catalog of rules and facts. Its entries are authoritative and never fade. */
export const curatedMemory = (name: string, store: CuratedStore, options?: CuratedOptions): CuratedMemory => new CuratedMemory(name, store, options)
