// What the memory asks of a model. The application passes these in: no client comes with the package.

/** A value now or later. Stores that keep their data in this process answer at once. */
export type Awaitable<T> = T | Promise<T>

/** Cancel a call. What was already written stays written. */
export interface Cancel {
  signal?: AbortSignal
}

/** Vector provider used for semantic search and similarity links. */
export interface Embedder {
  /** Name for provider selection. Defaults to `model`. */
  id?: string
  /** Read for each call. A getter can report an outage and later recovery. Defaults to true. */
  readonly available?: boolean
  /** Vector model identifier. Change this when the vector space changes, then re-embed. */
  model: string
  /** Return one finite, nonempty vector per text in input order. The role distinguishes stored documents from queries. */
  embed: (texts: string[], role: 'document' | 'query', cancel?: Cancel) => Promise<ArrayLike<number>[]>
}

export interface Prompt {
  system: string
  user: string
  /** Annotation and verification request a direct answer and identify memory usage. */
  consumer?: 'memory'
  reasoning?: 'suppress'
  model?: string
  /** JSON Schema of the reply, for providers that can hold a model to one. */
  schema?: string
  /** Most tokens the reply may take. */
  maxTokens?: number
  temperature?: number
}

/** Send both messages to your model and return its reply as a string. */
export type Ask = (prompt: Prompt, cancel?: Cancel) => Promise<string>

/** An annotation or verification callback may also report a failed request. A failed reply's text is ignored. */
export type PolicyAsk = (...args: Parameters<Ask>) => Promise<string | { failure: string; text?: string }>

export function memoryPrompt(system: string, user: string, model?: string): Prompt {
  return { system, user, consumer: 'memory', reasoning: 'suppress', ...(model !== undefined && { model }) }
}

/** Score how well each text answers the query, one number per text in input order. */
export type Score = (query: string, texts: string[], cancel?: Cancel) => Promise<ArrayLike<number>>

export interface Notice {
  level: 'info' | 'warning' | 'error'
  message: string
  error?: unknown
}

/** Receives what an engine went on without. Defaults to a process warning for warnings and errors. */
export type Log = (notice: Notice) => void

export const warn: Log = ({ level, message, error }) => {
  if (level !== 'info') process.emitWarning(`lyntai: ${message}${error === undefined ? '' : ` (${error})`}`)
}

/** Whether the caller stopped the call, in which case the error is theirs to see. */
export const isStopped = (cancel?: Cancel): boolean => cancel?.signal?.aborted === true

/** Keep cancellation details from a cooperating store. An unrelated failure cannot mask a caller's cancellation. */
export function propagateStop(error: unknown, cancel?: Cancel): void {
  if (!cancel?.signal?.aborted) return
  if (error instanceof Error && error.name === 'AbortError') throw error
  cancel.signal.throwIfAborted()
}
