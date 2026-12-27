// A language model as one who says which of the best that were found answer a question.

import { objectIn } from './dream.ts'
import { headlineOf } from './items.ts'
import { dayOf } from './notes.ts'
import type { Ask, Decide } from './types.ts'

// The words of the .NET library's judge (its commit 9e0f2c3cb), as they stand there, for they were measured, there and here.
const judging = `You decide which stored notes actually answer a question.

You are given a question and a numbered list of one-line notes. Reply with ONLY a JSON object:
{"relevant":[1,4,7]}

Rules:
- List the numbers of the notes that genuinely help answer the question, best first.
- Judge the NOTE against the QUESTION only. Do not use the order they are given in — that order is
  what you are correcting.
- Be selective. A note that merely shares words with the question, or is about the same general
  area without answering it, is NOT relevant.
- Return an empty list if none of them answer the question. That is a useful answer, not a failure.
- Never invent a number that is not in the list.
- The question and the notes may be in any language, and may be in different ones. Judge meaning,
  never spelling.`

/** The number of an entry in the list, which a model may put in quotes; none where it is anything else. */
const numberIn = (said: unknown): number => (Number.isInteger(said) ? said as number : typeof said === 'string' && /^\s*\d+\s*$/.test(said) ? Number(said) : 0)

/**
 * Each entry is told in one line, with who said it and when, so that nothing in it can pass for another; and with its headline, where it is told in part and has
 * one of its own.
 */
export const byModel = (ask: Ask): Decide => async ({ query, found }) => {
  const titled = found.map(({ headline, content, passage }) => passage !== content && headline !== headlineOf(content))
  const notes = found.map(({ at, by, headline, passage }, i) => [`${i + 1}.`, at && `(${dayOf(at)})`, by && `${by}:`, titled[i] && `${headline} —`, passage].filter(Boolean).join(' ').replace(/\s+/g, ' '))
  // one that says first in what form it is to answer does so by the example it was given
  const { relevant } = objectIn(await ask({ system: judging, user: `Question:\n${query}\n\nNotes:\n${notes.join('\n')}` }), ['relevant'], true)
  const named = Array.isArray(relevant) ? relevant.flatMap((n) => found[numberIn(n) - 1]?.id ?? []) : []
  // that nothing answers is an answer, and numbers that are not in the list are none
  if (!Array.isArray(relevant) || (relevant.length > 0 && named.length === 0)) throw new Error('the model did not say which of them answer')
  return named
}
