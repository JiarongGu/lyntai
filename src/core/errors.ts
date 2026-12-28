/** An argument that can't be used. Nothing was written. */
export class ArgumentError extends TypeError {}

/** An argument outside its range, or a name that isn't there. Nothing was written. */
export class ArgumentRangeError extends RangeError {}

/** The engine or its store can't do what was asked. Nothing was written. */
export class UnsupportedError extends Error {
  override name = 'UnsupportedError'
}

/** Data that doesn't have the form it should, such as a line of an import. Nothing was imported. */
export class InvalidDataError extends Error {
  override name = 'InvalidDataError'
}

/** An operation key that already answered a different call in this task. Nothing was applied. */
export class KeyConflictError extends Error {
  override name = 'KeyConflictError'
  readonly key: string

  constructor(key: string, taskKey: string, answered: string) {
    super(`The operation key '${key}' already answered a ${answered} call with other content in task '${taskKey}'; a key names one call. Nothing was applied.`)
    this.key = key
  }
}

/**
 * Whether an error is the caller's own mistake, such as an unknown lens. Whoever goes on without a part that failed passes
 * these on, or the mistake would read as an empty recall. Other type errors come from what failed, such as a request.
 */
export const isCallerMistake = (error: unknown): boolean => error instanceof ArgumentError || error instanceof ArgumentRangeError
