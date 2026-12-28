// What writes to a store is told step by step, so that the same code runs over a store that answers with promises and inside one
// synchronous transaction.

import { UnsupportedError } from '../errors.ts'
import type { Awaitable } from '../models.ts'

export type Steps<T> = Generator<unknown, T, unknown>

/** `yield* wait(store.get(...))` gives what the store answers, now or later. */
export function* wait<T>(value: Awaitable<T>): Steps<T> {
  return (yield value) as T
}

const isLater = (value: unknown): value is PromiseLike<unknown> => typeof (value as { then?: unknown } | undefined)?.then === 'function'

export async function run<T>(steps: Steps<T>): Promise<T> {
  let next = steps.next()
  while (!next.done) {
    let answer = next.value
    if (isLater(answer)) {
      try { answer = await answer } catch (error) {
        next = steps.throw(error)
        continue
      }
    }
    next = steps.next(answer)
  }
  return next.value
}

/** Runs all steps at once. Only a store that keeps its data in this process allows it. */
export function runNow<T>(steps: Steps<T>): T {
  let next = steps.next()
  while (!next.done) {
    const answer = next.value
    if (isLater(answer)) {
      answer.then(undefined, () => {})
      next = steps.throw(new UnsupportedError('This store answers later, so it can\'t make several changes as one.'))
    } else next = steps.next(answer)
  }
  return next.value
}
