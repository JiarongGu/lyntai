// What an entry is about, as short names. Two entries under one name are tied, and a query that says the name finds both, whatever words they are in.

import { narrow, startsSpaceless } from '../search-terms.ts'
import type { Ask } from '../types.ts'

/** Says what a new entry is about, in at most a few names, or that it is about nothing. Asked once for every write, when the entry is in the file already. */
export type Annotate = (asked: {
  content: string
  /** The names in use, the most used first: one of these where it fits, or nothing connects. */
  known: string[]
  /** What was written before it, for whom "she" is. */
  recent: string[]
}) => Promise<string[]>

const system = `You label a fact with the entities or topics it is about, so that later facts about the same thing
can be connected.

Reply with ONLY a JSON object: {"subjects":["..."]}

Rules:
- REUSE an existing subject whenever the fact concerns the same thing. Copy it EXACTLY. Inventing a
  new name for something already listed is the main way this fails: two facts connect only when
  their subjects are identical.
- Only invent a subject when the fact is about something not already listed.
- Each subject is a SHORT, STABLE handle for one entity or topic — the same handle you would produce
  again for any other fact about that same thing. Prefer the enduring thing over the passing detail:
  a fact about a person's job is about the PERSON, not the job; a fact about where two people met is
  about the PEOPLE, not the place.
- Write each subject in the SAME LANGUAGE as the fact. Never translate.
- Resolve pronouns using the earlier facts when they are given.
- Return an empty list if the fact is about nothing worth connecting.`

/** Has a language model say it, in the words of the .NET library. A small model invents a new name for most facts, so take a good one. */
export const subjectsBy = (ask: Ask, { most = 4 } = {}): Annotate => async ({ content, known, recent }) => {
  const list = (title: string, lines: string[]) => (lines.length > 0 ? [`${title}\n${lines.map((l) => `- ${l}`).join('\n')}`] : [])
  const reply = await ask({
    system,
    user: [
      ...list('Existing subjects — reuse one of these when it fits, copied exactly:', known),
      ...list('Earlier facts, oldest last:', recent),
      `Fact:\n${content}`,
    ].join('\n\n'),
  })
  // the answer may stand among other words
  const { subjects } = JSON.parse(reply.match(/\{[^{}]*\}/)?.[0] ?? '{}') as { subjects?: unknown[] }
  const told = Array.isArray(subjects) ? subjects.filter((s) => typeof s === 'string') : []
  if (told.length === 0 && subjects?.length !== 0) throw new Error('the reply holds no list of subjects')
  return named(told).slice(0, most)
}

/** One name for however it is written. */
export const named = (subjects: string[]): string[] => [...new Set(subjects.map((s) => s.trim().toLowerCase()).filter(Boolean))]

/** Whether the query says the subject: as words of its own, where the script has words. */
export function names(query: string, about: string): boolean {
  const said = narrow(query).toLowerCase(), subject = narrow(about)
  if (startsSpaceless(subject)) return said.includes(subject)
  const letter = /[\p{L}\p{Nd}]/u
  for (let at = said.indexOf(subject); at >= 0; at = said.indexOf(subject, at + 1)) {
    if (!letter.test(said[at - 1] ?? '') && !letter.test(said[at + subject.length] ?? '')) return true
  }
  return false
}
