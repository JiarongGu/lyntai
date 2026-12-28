// DreamProvider in the .NET tests. The proposal, check and review have separate queues.
import type { Prompt } from '../../src/core/models.ts'
import { memoryCurated } from '../../src/stores/memory.ts'
import { dreamJournal, type DreamAsk, type DreamJournalOptions } from '../../src/dreaming/index.ts'

export const place = { taskKey: 't', scope: 's' }
export const classic = { recipe: {} }
export const cite = (...ids: number[]) => ids.map(source => ({ source }))
export const topic = (text: string, ...ids: number[]) => ({ kind: 'topic', text, evidence: cite(...ids.length ? ids : [1,2]) })
export const lesson = { ...topic('Jobs use queue A'), kind: 'rule', reason: 'both jobs', promote: true }
export const link = { ...topic('Lantern'), kind: 'link', use: 'Check the mend' }
export const row = { id: 1, support: [[1]], contradicts: false, misattributed: false, kept: [1,2] }
export const hunch = { ...row, support: [[]], kept: [] }
export const bytes = ({system,user,schema}: Prompt) => Buffer.byteLength(system + user + schema)
export const range = (first: number, count: number) => Array.from({length:count}, (_,i) => first+i)

export class Provider {
  calls: Prompt[] = []
  checks: Prompt[] = []
  reviews: Prompt[] = []
  replies: string[] = []
  judgments: Awaited<ReturnType<DreamAsk>>[] = []
  verdicts: string[] = []
  propose(...changes: unknown[]) { this.replies.push(JSON.stringify({changes})) }
  check(...checks: unknown[]) { this.judgments.push(JSON.stringify({checks})) }
  ask: DreamAsk = async prompt => {
    if (prompt.schema?.includes('"reviews"')) {
      this.reviews.push(prompt)
      return this.verdicts.shift() ?? ''
    }
    if (!prompt.schema?.includes('"checks"')) {
      this.calls.push(prompt)
      return this.replies.shift() ?? ''
    }
    this.checks.push(prompt)
    return this.judgments.shift() ?? JSON.stringify({ checks: JSON.parse(prompt.user).map(
      ({ id, statements, sources }: { id: number; statements: string[]; sources: string[] }) =>
        ({ id, contradicts: false, support: statements.map(() => [1]), kept: range(1,sources.length) })) })
  }
}

export async function fixture(texts = ['Blue job uses queue A','Red job uses queue A'], options: Partial<DreamJournalOptions> = {}) {
  const provider = new Provider(), notes = memoryCurated()
  const settings = { notes, ask: provider.ask, policy: { grade: () => 'associative' as const }, ...options }
  const journal = dreamJournal(settings)
  const add = (content: string) => settings.notes.add({ ...place, kind:'note', content })
  for (const text of texts) await add(text)
  const book = await journal.create(place)
  const read = () => journal.read(book)
  const propose = async (...changes: unknown[]) => {
    provider.propose(...changes)
    return journal.dream(book, classic)
  }
  return { provider, notes: settings.notes, settings, journal, book, read, add, propose }
}
