import type { CuratedEntry } from './stores.ts'
// What was recalled, written into a prompt: the exact facts in one section and what may be stale in another.

import type { MemoryEngine } from './engine.ts'
import { ArgumentError, isCallerMistake } from './errors.ts'
import { isStopped, type Cancel } from './models.ts'
import { onlyKnown } from './options.ts'
import type { Grade, MemoryItem, MemoryQuery, MemoryRecall } from './records.ts'
import { flatten, relationNote, validityNote } from './text/line.ts'

export interface CompositionOptions {
  /** Most characters of both sections together, without their headings. Defaults to 4,000. */
  budget?: number
  /** Characters of the budget that are kept for authoritative items, which come first. Defaults to 1,000. */
  authoritativeCharacters?: number
  /** Defaults to `'## Known facts (authoritative)'`. */
  authoritativeHeading?: string
  /** Defaults to `'## Recalled context (associative — may be stale or partial)'`. */
  associativeHeading?: string
}
const optionNames = ['budget', 'authoritativeCharacters', 'authoritativeHeading', 'associativeHeading'] satisfies (keyof CompositionOptions)[]

/** What became of an item. `duplicate` is one whose line is there already. */
export interface CompositionEntry {
  item: MemoryItem
  section: Grade
  outcome: 'rendered' | 'cut-by-budget' | 'duplicate'
  /** Length of its line, whether or not it was written. */
  characters: number
}

export interface Composition {
  text: string
  /** One for each item, in the order given. */
  entries: CompositionEntry[]
}

/**
 * Append items to a prompt, one line each and authoritative ones first. An authoritative item is told in full or not at all, and the
 * text says how many didn't fit. Pass `''` as the prompt for the sections alone.
 */
export function renderMemory(basePrompt: string, items: readonly MemoryItem[], options: CompositionOptions = {}): Composition {
  if (!Array.isArray(items)) throw new ArgumentError('renderMemory needs the items to render.')
  onlyKnown('renderMemory', options, optionNames)
  const {
    budget = 4000, authoritativeCharacters = 1000, authoritativeHeading = '## Known facts (authoritative)', associativeHeading = '## Recalled context (associative — may be stale or partial)',
  } = options
  const entries: CompositionEntry[] = [], rendered = new Set<string>()

  const fill = (section: Grade, room: number): { text: string; omitted: number } => {
    const isExact = section === 'authoritative'
    let text = '', omitted = 0
    for (const [index, item] of items.entries()) {
      if ((item.grade === 'authoritative') !== isExact) continue
      // on one line, or what somebody wrote could begin a section of its own
      const line = `- ${flatten(isExact ? item.content ?? item.headline : item.headline)}${validityNote(item.validity)}${relationNote(item.relations)}\n`
      const outcome = rendered.has(line) ? 'duplicate' : line.length > room ? 'cut-by-budget' : 'rendered'
      if (outcome === 'cut-by-budget') omitted++
      if (outcome === 'rendered') {
        rendered.add(line)
        text += line
        room -= line.length
      }
      entries[index] = { item, section, outcome, characters: line.length }
    }
    return { text, omitted }
  }
  const exact = fill('authoritative', Math.min(authoritativeCharacters, budget)), recalled = fill('associative', Math.max(0, budget - exact.text.length))
  if (exact.text === '' && recalled.text === '') return { text: basePrompt, entries }

  let text = basePrompt
  const append = (heading: string, lines: string) => { text += `${text === '' ? '' : '\n\n'}${heading}\n${lines}` }
  if (exact.text !== '') append(authoritativeHeading, `${exact.text}${exact.omitted > 0 ? `… ${exact.omitted} further authoritative facts omitted (budget)\n` : ''}`)
  if (recalled.text !== '') append(associativeHeading, recalled.text)
  return { text: text.trimEnd(), entries }
}

/** Recall and append what was found to a prompt. An engine that fails leaves the prompt as it is; an unknown lens or ranking throws. */
export async function composeMemory(engine: MemoryEngine, basePrompt: string, query: MemoryQuery, options?: CompositionOptions, cancel?: Cancel): Promise<string> {
  onlyKnown('composeMemory', options, optionNames)
  let recall: MemoryRecall
  try {
    recall = await engine.recall(query, cancel)
  } catch (error) {
    if (isStopped(cancel) || isCallerMistake(error)) throw error
    return basePrompt
  }
  return renderMemory(basePrompt, recall.items, options).text
}

export interface PromptComposer {
  compose(basePrompt: string, query: Pick<MemoryQuery, 'taskKey' | 'scope' | 'query' | 'limit'>, cancel?: Cancel): Promise<string>
  /** Does nothing where the engine is only read. */
  remember(taskKey: string, scope: string, content: string, cancel?: Cancel): Promise<void>
}

/** Prompts with what one engine recalls. `lens` names the way it reads, such as `'lookup'`, which changes nothing in the memory. */
export function promptComposer(engine: MemoryEngine, options: CompositionOptions & { lens?: string } = {}): PromptComposer {
  onlyKnown('promptComposer', options, ['lens', ...optionNames])
  const { lens, ...rendering } = options
  return {
    compose: (basePrompt, { taskKey, scope, query, limit }, cancel) => composeMemory(engine, basePrompt, { taskKey, scope, query, limit, lens }, rendering, cancel),
    async remember(taskKey, scope, content, cancel) {
      if (engine.supported.length > 0) await engine.remember({ taskKey, scope, content }, cancel)
    },
  }
}

export interface CuratedSectionOptions {
  header?: (kind: string) => string
  bullet?: string
  taskKey?: string
  scopes?: readonly string[]
}

/** Render enabled catalog entries, ordered by kind, creation time and ID. */
export function composeCurated(entries: Iterable<CuratedEntry>, options: CuratedSectionOptions = {}): string {
  onlyKnown('composeCurated', options, ['header', 'bullet', 'taskKey', 'scopes'] satisfies (keyof CuratedSectionOptions)[])
  const { taskKey, scopes = [], header = kind => '## ' + kind, bullet = '- ' } = options
  const groups = new Map<string, CuratedEntry[]>()
  for (const entry of entries) {
    if (!entry.enabled) continue
    if (taskKey !== undefined && ((entry.taskKey !== undefined && entry.taskKey !== taskKey) ||
      (scopes.length && entry.scope && !scopes.includes(entry.scope)))) continue
    if (!groups.has(entry.kind)) groups.set(entry.kind, [])
    groups.get(entry.kind)!.push(entry)
  }
  return [...groups.keys()].sort().map(kind => {
    const group = groups.get(kind)!.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id)
    return [header(flatten(kind)), ...group.map(entry => bullet + flatten(entry.content))].join('\n')
  }).join('\n\n').replace(/\n+$/, '')
}
