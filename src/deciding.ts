// A language model as one who says which of the best that were found answer a question.

import { objectIn } from './dream.ts'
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

/** Each entry is told in one line, with who said it and when, so that nothing in it can pass for another. */
export const byModel = (ask: Ask): Decide => async ({ query, found }) => {
  const notes = found.map(({ at, by, passage }, i) => [`${i + 1}.`, at && `(${dayOf(at)})`, by && `${by}:`, passage].filter(Boolean).join(' ').replace(/\s+/g, ' '))
  const { relevant } = objectIn(await ask({ system: judging, user: `Question:\n${query}\n\nNotes:\n${notes.join('\n')}` }), ['relevant'])
  const named = Array.isArray(relevant) ? relevant.flatMap((n) => found[Number(n) - 1]?.id ?? []) : []
  // that nothing answers is an answer, and numbers that are not in the list are none
  if (!Array.isArray(relevant) || (relevant.length > 0 && named.length === 0)) throw new Error('the model did not say which of them answer')
  return named
}
