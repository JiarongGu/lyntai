// An engine over a store that finds texts by their words, and what every engine without a graph refuses.

import type { MemoryEngine, Pruning } from './engine.ts'
import { ArgumentError, UnsupportedError } from './errors.ts'
import { contentId } from './keys.ts'
import { isStopped, warn, type Cancel, type Log } from './models.ts'
import { onlyKnown, requireCount } from './options.ts'
import { emptyRecall, type Grade, type MemoryItem, type MemoryQuery, type MemoryRecall, type MemoryRef, type MemoryWrite, type MemoryWriteResult } from './records.ts'
import type { WordStore } from './stores.ts'

export const statesValidity = ({ validFrom, validTo, supersedes = [] }: MemoryWrite): boolean => validFrom !== undefined || validTo !== undefined || supersedes.length > 0

/** Refuse what an engine that keeps one plain text per entry would drop without a word. */
export function refuseUnheld(write: MemoryWrite, engine: string): void {
  if (statesValidity(write)) {
    throw new UnsupportedError(`Memory engine '${engine}' cannot hold valid time, so the write would be stored without it and an ended fact would be returned as current. Route it to a graph engine, or add one to the composite.`)
  }
  if (write.operationKey !== undefined) {
    throw new UnsupportedError(`Memory engine '${engine}' cannot hold a receipt, so a write carrying an operation key could not be settled after a lost answer. Route it to a graph engine over a store that keeps receipts, or send it without a key.`)
  }
  if (write.occurrence !== undefined) {
    throw new UnsupportedError(`Memory engine '${engine}' keeps one entry per text, so a write stating an occurrence would land on whatever is already in those words. Route it to a graph engine, or add one to the composite.`)
  }
}

/** Refused and not stored as something that can fade. */
export function refuseAuthoritative({ grade }: MemoryWrite, engine: string): void {
  if (grade !== 'authoritative') return
  throw new UnsupportedError(`Memory engine '${engine}' stores associative material only and cannot hold an authoritative write. Route it to an engine whose \`supported\` includes 'authoritative', or add one to the composite.`)
}

/** An entry that is all text. */
export const plainItem = (reference: MemoryRef, content: string, relevance: number, grade: Grade = 'associative'): MemoryItem =>
  ({ reference, headline: content, content, grade, relevance, retrievability: 1, degree: 0 })

export interface LexicalOptions {
  /** Told when the store fails a recall, which then finds nothing. Defaults to a process warning. */
  log?: Log
}

export class LexicalMemory implements MemoryEngine {
  readonly name: string
  readonly supported: readonly Grade[] = ['associative']
  readonly #store: WordStore
  readonly #log: Log

  constructor(name: string, store: WordStore, options: LexicalOptions = {}) {
    if (!store) throw new ArgumentError(`Lexical engine '${name}' needs a WordStore.`)
    onlyKnown('lexicalMemory', options, ['log'] satisfies (keyof LexicalOptions)[])
    this.name = name
    this.#store = store
    this.#log = options.log ?? warn
  }

  async remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
    refuseUnheld(write, this.name)
    refuseAuthoritative(write, this.name)
    cancel?.signal?.throwIfAborted()
    await this.#store.remember(write.taskKey, write.scope, write.content, undefined, cancel)
    return { reference: this.#refOf(write), ran: ['lexical'] }
  }

  async recall({ taskKey, scope, query, limit, spanChars }: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall> {
    requireCount(spanChars ?? 400, 1, 'MemoryQuery', 'spanChars', 'a passage of no characters shows nothing.')
    cancel?.signal?.throwIfAborted()
    // whatever a store makes of a zero
    if (limit !== undefined && limit <= 0) return emptyRecall()
    try {
      const entries = await this.#store.recall(taskKey, scope, query, limit, cancel)
      return entries.length === 0 ? emptyRecall() : { items: entries.map((entry) => plainItem(this.#refOf(entry), entry.content, 1)), ran: ['lexical'] }
    } catch (error) {
      if (isStopped(cancel)) throw error
      this.#log({ level: 'warning', message: `lexical recall failed for ${this.name}/${taskKey}; returning nothing`, error })
      return emptyRecall()
    }
  }

  /** Unlike a recall it fails with the store, or it would report as deleted what is still there. */
  async forget(taskKey: string, scope?: string, cancel?: Cancel): Promise<void> {
    cancel?.signal?.throwIfAborted()
    await this.#store.forget(taskKey, scope, cancel)
  }

  /** Deletes by age alone. With a scope or a retention, which the store can't tell apart, it deletes nothing and returns 0. */
  async prune(taskKey: string, { scope, minRetrievability, olderThan }: Pruning = {}, cancel?: Cancel): Promise<number> {
    if (scope !== undefined || minRetrievability !== undefined) {
      const criteria = scope !== undefined && minRetrievability !== undefined ? 'scope nor minRetrievability' : scope !== undefined ? 'scope' : 'minRetrievability'
      this.#log({ level: 'info', message: `lexical prune on ${this.name}/${taskKey} removed nothing: the word store filters on task and age only, and honouring neither ${criteria} would delete more than was asked for` })
      return 0
    }
    cancel?.signal?.throwIfAborted()
    return cancel ? this.#store.prune(taskKey, olderThan, cancel) : this.#store.prune(taskKey, olderThan)
  }

  // the store gives no ID back, and knows an entry by its exact text
  #refOf({ taskKey, scope, content }: Pick<MemoryWrite, 'taskKey' | 'scope' | 'content'>): MemoryRef {
    return { engine: this.name, id: contentId(taskKey, scope, content) }
  }
}

/** An engine that finds by words. Holds associative entries only, each text once per scope, and none of them fades. */
export const lexicalMemory = (name: string, store: WordStore, options?: LexicalOptions): LexicalMemory => new LexicalMemory(name, store, options)
