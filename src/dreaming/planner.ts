// One dream: window after window is put to the model, and what holds together is proposed. Nothing is written.

import { randomUUID } from 'node:crypto'
import type { Cancel } from '../core/models.ts'
import { isBlank, trim } from '../core/text/search-terms.ts'
import { check, reviewIntuitions, type Judging } from './checks.ts'
import { plainOf, readAs, type Parsed } from './json.ts'
import { displayText, distinctBy, keyOf, outputsOf, type DreamCall, type DreamChange, type DreamGeneration, type DreamSource, type PlanOptions } from './records.ts'
import { asked, candidate, type Candidate, type Model } from './replies.ts'
import { windowsOf, type Ground } from './windows.ts'
import { compactRows, folding, linkedRows, linkUse, rebuilding, suggestion, withUse, wordings, type Asked } from './words.ts'

/** A proposal that came to nothing. */
export interface Rejected {
  /** As the model wrote it. */
  proposal: unknown
  /** What it would have been, if it held together. */
  change?: DreamChange
  /**
   * `form` isn't what was asked for, or cites a number that was not shown. `evidence` breaks a rule for its kind. `there` has the
   * text of something that is there. `check` was refused by the check, or not judged by it.
   */
  why: 'form' | 'evidence' | 'there' | 'check'
}

export interface Planned {
  generation: DreamGeneration
  rejected: Rejected[]
  /** Keys of all that was put to the model. */
  shown: Set<string>
}

/** Longest rule for the context. */
const longestPromoted = 240

export async function plan(ground: Ground, model: Model, options: PlanOptions | undefined, { now = () => new Date(), cancel }: { now?: () => Date; cancel?: Cancel } = {}): Promise<Planned> {
  const { sources, active } = ground, proposedAt = now(), calls: DreamCall[] = [], rejected: Rejected[] = [], shown = new Set<string>()
  let changes: DreamChange[] = []
  const isKept = new Set(sources.filter(({ grade }) => grade === 'authoritative').map(({ key }) => key))
  /** Texts that are there, so that nothing is said twice in the same words. */
  const texts = new Set(sources.map(({ text }) => text))
  const previous = new Map((active ? outputsOf(active) : []).filter((dream) => dream.kind !== 'link' && !texts.has(dream.text)).map((dream) => [keyOf(dream), dream]))
  for (const text of ground.corrected) texts.add(text)
  for (const dream of previous.values()) texts.add(dream.text).add(displayText(dream))

  // the same text several times needs no model
  const merged = new Set<string>(), revised = new Set<string>()
  for (const [text, same] of Map.groupBy(sources, (source) => source.text)) {
    if (same.length < 2 || same.some(({ key }) => isKept.has(key))) continue
    changes.push({ kind: 'merge', text, reason: 'Identical text', evidence: same.map((source) => evidenceOf(source)), parents: [], parentDates: {}, promote: false, accepted: false })
    for (const { key } of same) merged.add(key)
  }

  // without a model nothing is read, so what waits is left to a dream that has one
  const deferred = new Set(options ? waiting(active?.deferred ?? [], ground, options) : ground.unread), bothEnds = options?.recipe.bothEnds === true && options.newestFirst !== true
  let oldestNext = (bothEnds || !options) && active?.oldestNext === true
  if (options) {
    const wording = wordings[options.instructions], words = askedOf(options), room = options.room.beside(words), { maxCalls, deleteOriginals } = options
    for await (const { sources: window, data, rebuild, newest } of windowsOf(ground, previous, options, room, cancel)) {
      cancel?.signal?.throwIfAborted()
      if (calls.length >= maxCalls) break
      for (const { key } of window) shown.add(key)
      const at = calls.length, judging: Judging = { window, previous, model, options, calls, cancel }
      const { call, rows } = await asked(model, false, rebuild === undefined ? words : { ...words, instructions: words.instructions + rebuilding }, 'changes', data, options, cancel)
      calls.push(call)
      const before = rejected.length, pending: { change: DreamChange; proposal: Parsed }[] = []
      const reject = (proposal: Parsed, why: Rejected['why'], change?: DreamChange) => rejected.push({ proposal: plainOf(proposal), ...(change && { change }), why })
      const isMerged = ({ kind, evidence }: DreamChange) => kind === 'merge' && evidence.some(({ key }) => merged.has(key))
      for (const proposal of rows) {
        const change = changeOf(readAs(proposal, candidate), window, previous, options, wording.asksReason === true)
        if (typeof change === 'string') reject(proposal, change)
        else if (texts.has(change.text)) reject(proposal, 'there')
        else if ((rebuild !== undefined && ((change.kind !== 'topic' && change.kind !== 'rule') || keyOf(change) === rebuild)) || (deleteOriginals && change.evidence.some(({ key }) => isKept.has(key))) || isMerged(change)) reject(proposal, 'evidence')
        else pending.push({ change, proposal })
      }

      const needsCheck = ({ kind }: DreamChange) => options.check !== false && kind !== 'link', all = pending.map(({ change }) => change)
      const { verified, refused, isComplete } = await check(all.filter(needsCheck), all.filter(({ kind }) => kind === 'link'), judging)
      // a window is read once its call answered and all that it proposed was checked
      const isRead = call.status === 'readable' && isComplete
      if (isRead) for (const { key } of window) deferred.delete(key)
      // an end that was cut short keeps its turn, unless it had all the calls of this dream
      if (bothEnds && rebuild === undefined) oldestNext = isRead || at === 0 ? newest : !newest
      for (const { change, proposal } of pending) {
        const verdict = verified.get(change), isGuess = verdict?.support?.some((ids) => ids?.length === 0) === true
        const dream: DreamChange = { ...change, callIndex: at, ...(rebuild !== undefined && { rebuilds: rebuild }), ...(isGuess && { intuitionAt: proposedAt }) }
        if ((needsCheck(change) && !verdict) || refused.has(change)) reject(proposal, 'check', dream)
        else if (texts.has(change.text) || texts.has(displayText(dream))) reject(proposal, 'there', dream)
        else if (isMerged(change) || (change.revises !== undefined && revised.has(change.revises))) reject(proposal, 'evidence', dream)
        else {
          if (change.revises !== undefined) revised.add(change.revises)
          texts.add(change.text).add(displayText(dream))
          if (change.kind === 'merge') for (const { key } of change.evidence) merged.add(key)
          changes.push({ ...dream, promote: dream.promote && displayText(dream).length <= longestPromoted })
        }
      }
      if (!deleteOriginals && active && calls.length < maxCalls) await reviewIntuitions(changes, at, revised, active, judging)
      const count = rejected.length - before
      if (count > 0) calls[at] = { ...call, rejected: count, issue: call.issue ?? `Rejected ${count} invalid, unverified or conflicting proposals.` }
      if (calls.length >= maxCalls) break
    }
  }
  cancel?.signal?.throwIfAborted()

  // another proposal of this dream may have retired what one was built on
  for (const [key, { parents }] of previous) if (parents.some((parent) => revised.has(parent))) revised.add(key)
  const isBuiltOnRetired = ({ parents, revises }: DreamChange) => parents.some((parent) => parent !== revises && revised.has(parent))
  for (const change of changes.filter(isBuiltOnRetired)) rejected.push({ proposal: { kind: change.kind, text: change.text }, change, why: 'evidence' })
  changes = changes.filter((change) => !isBuiltOnRetired(change))
  return {
    generation: {
      id: randomUUID(), proposedAt, inputs: Object.fromEntries(ground.fingerprints), changes, calls, skippedSources: deferred.size, deferred: [...deferred], oldestNext, deleteOriginals: options?.deleteOriginals === true, retained: [], rebuilds: [],
    },
    rejected, shown,
  }
}

const evidenceOf = ({ key, text, createdAt, revision }: DreamSource, quote = text) => ({ key, quote, createdAt, ...(revision !== undefined && { revision }) })

/** What waits to be read, in the order .NET has it: what is new takes the places of what is gone, the last of these first. */
function waiting(deferred: readonly string[], { fingerprints, sources, unread }: Ground, { recipe }: PlanOptions): string[] {
  const all: (string | undefined)[] = [...new Set(deferred)], free: number[] = []
  for (const [i, key] of all.entries()) if (!fingerprints.has(key!)) all[i] = undefined, free.push(i)
  const known = new Set(all)
  for (const key of recipe.increment ? unread : sources.map((source) => source.key)) {
    if (known.has(key)) continue
    known.add(key)
    all[free.pop() ?? all.length] = key
  }
  return all.filter((key) => key !== undefined)
}

function askedOf({ recipe, instructions, deleteOriginals, wants }: PlanOptions): Asked {
  const { propose } = wordings[instructions]
  return {
    instructions: [propose.instructions, deleteOriginals && folding, recipe.compactRows && compactRows, recipe.linkedRows && linkedRows, recipe.linkUse && !deleteOriginals && linkUse, wants !== undefined && !isBlank(wants) && `\n\nWhat this dream is for, and what to leave out:\n${trim(wants)}`].filter(Boolean).join(''),
    schema: recipe.linkUse ? withUse(propose.schema) : propose.schema,
  }
}

/** The change a proposal comes to, or why it comes to none. */
function changeOf(said: Candidate | undefined, window: readonly DreamSource[], previous: ReadonlyMap<string, DreamChange>, { recipe, deleteOriginals }: PlanOptions, asksReason: boolean): DreamChange | 'form' | 'evidence' {
  const { kind, text, reason, evidence: cites, use = null, revises = null, promote = false } = said ?? {}
  if ((kind !== 'rule' && kind !== 'topic' && kind !== 'merge' && kind !== 'link') || !cites || isBlank(text) || (asksReason && isBlank(reason))) return 'form'
  if ((use !== null && !recipe.linkUse) || (kind === 'link' && recipe.linkUse && isBlank(use))) return 'form'
  const cited = cites.map((cite) => ({ number: cite?.source ?? 0, source: window[(cite?.source ?? 0) - 1], quote: cite?.quote }))
  if (cited.some(({ source }) => !source)) return 'form'
  if (cited.length < 2 || new Set(cited.map(({ number }) => number)).size < cited.length || (kind === 'link' && (cited.length !== 2 || deleteOriginals))) return 'evidence'

  const evidence: DreamChange['evidence'][number][] = [], parents: string[] = []
  for (const { source: one, quote } of cited) {
    const source = one!, passage = quote ?? source.text, dream = previous.get(source.key)
    // a model that doesn't keep to the schema can give a passage, which then has to be there
    if (isBlank(passage) || !source.text.includes(passage) || ((kind === 'merge' || deleteOriginals) && source.grade === 'authoritative')) return 'evidence'
    if (!dream) evidence.push(evidenceOf(source, passage))
    else if (kind === 'link' || kind === 'merge') return 'evidence'
    else evidence.push(...dream.evidence), parents.push(source.key)
  }
  if (new Set(cited.map(({ source }) => source!.text)).size < 2) return 'evidence'
  const target = revises === null ? undefined : cited.find(({ number }) => number === revises)?.source?.key
  if (revises !== null && (target === undefined || !parents.includes(target))) return 'evidence'
  return {
    // the use goes with the text under the name of who gives this advice, for the sources can tell of somebody's suggestion themselves
    kind, text: kind === 'link' && use !== null ? `${trim(text!)} ${suggestion} ${trim(use)}` : text!, reason: trim(reason ?? ''), evidence: distinctBy(evidence, (e) => e.key), parents,
    parentDates: Object.fromEntries(window.filter(({ key }) => parents.includes(key)).map(({ key, createdAt }) => [key, createdAt])), ...(target !== undefined && { revises: target }), promote: promote && kind === 'rule', accepted: false,
  }
}
