// One dream: window after window is put to the model, and what holds together is proposed. Nothing is written.

import { randomUUID } from 'node:crypto'
import type { Cancel } from '../core/models.ts'
import { isBlank, trim } from '../core/text/search-terms.ts'
import { check, reviewIntuitions, type Judging } from './checks.ts'
import { plainOf, readAs, type Parsed } from './json.ts'
import { displayText, distinctBy, keyOf, outputsOf, type DreamCall, type DreamChange, type DreamGeneration, type DreamSource, type PlanOptions } from './records.ts'
import { asked, candidate, type Candidate, type Models } from './replies.ts'
import { shorten } from './shorten.ts'
import { windowsOf, type Ground } from './windows.ts'
import { compactRows, folding, linkedRows, linkUse, rebuilding, suggestion, withUse, wordings, type Asked } from './words.ts'

/** A proposal that came to nothing. */
export interface DreamRejection {
  /** Zero-based indices in after.calls and the proposal reply. */
  callIndex: number
  rowIndex: number
  detail: string
  /** As the model wrote it. */
  proposal: unknown
  /** What it would have been, if it held together. */
  change?: DreamChange
  /**
   * `form` isn't what was asked for, or cites a number that was not shown. `evidence` breaks a rule for its kind. `there` has the
   * text of something that is there. `check` was refused by the check, or not judged by it.
   */
  why: 'form' | 'evidence' | 'there' | 'check'
  /** For check failures, distinguish a negative verdict from a missing one. */
  judgment?: 'refused' | 'unavailable'
}

export interface Planned {
  generation: DreamGeneration
  rejected: DreamRejection[]
  /** Keys of all that was put to the model. */
  shown: Set<string>
}

/** Longest rule for the context. */
const longestPromoted = 240

export async function plan(ground: Ground, models: Models, options: PlanOptions | undefined, { now = () => new Date(), cancel }: { now?: () => Date; cancel?: Cancel } = {}): Promise<Planned> {
  const { sources, active } = ground, proposedAt = now(), calls: DreamCall[] = [], rejected: DreamRejection[] = [], shown = new Set<string>()
  const offered = options?.explainRejections ? new Map<DreamChange, { proposal: Parsed; rowIndex: number }>() : undefined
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
  const deferred = new Set(options ? waiting(active?.deferred ?? [], ground, options) : ground.unread), bothEnds = options?.recipe.bothEnds === true
  let oldestNext = (bothEnds || !options) && active?.oldestNext === true
  if (options) {
    const wording = wordings[options.instructions], words = askedOf(options), room = options.room.beside(words), { maxCalls, deleteOriginals } = options
    const { keepHeadline } = ground, reading: Ground = options.jobs.shorten === undefined || !keepHeadline ? ground : { ...ground, shorten: (some) => shorten(some, keepHeadline, models.shorten, options, calls, cancel) }
    for await (const { sources: window, data, rebuild, newest } of windowsOf(reading, previous, options, room, cancel)) {
      cancel?.signal?.throwIfAborted()
      if (calls.length >= maxCalls) break
      for (const { key } of window) shown.add(key)
      const start = calls.length, judging: Judging = { window, previous, sources, models, options, calls, cancel, offered }
      let malformed: Parsed[] = []
      function problem(rows: Parsed[]): string | undefined {
        if (rows.length && rows.every(row => {
          const change = readAs(row, candidate)
          return !change?.kind || !change.text || !change.evidence
        })) {
          if (calls.length === start + 1) malformed = rows
          return 'No row has the required kind, text and evidence in the expected form. Use integer source numbers.'
        }
        return undefined
      }
      const { call, rows, index: at } = await asked(models.connect, rebuild === undefined ? words : { ...words, instructions: words.instructions + rebuilding }, 'changes', data, options, calls, cancel, problem)
      if (at !== start && malformed.length) {
        calls[start]!.rejected = malformed.length
        if (options.explainRejections) for (const [rowIndex, row] of malformed.entries()) {
          rejected.push({ callIndex: start, rowIndex, proposal: plainOf(row), why: 'form', detail: calls[start]!.issue! })
        }
      }
      const pending: { change: DreamChange; rowIndex: number }[] = []
      let count = 0
      const reject = (rowIndex: number, why: DreamRejection['why'], detail: string, change?: DreamChange, judgment?: DreamRejection['judgment']) => {
        count++
        if (options.explainRejections) rejected.push({ callIndex: at, rowIndex, proposal: plainOf(rows[rowIndex]!), ...(change && { change }), why, detail, ...(judgment && { judgment }) })
      }
      const isMerged = ({ kind, evidence }: DreamChange) => kind === 'merge' && evidence.some(({ key }) => merged.has(key))
      for (const [rowIndex, proposal] of rows.entries()) {
        const change = changeOf(readAs(proposal, candidate), window, previous, options, wording.asksReason === true)
        if ('why' in change) reject(rowIndex, change.why, change.detail)
        else if (texts.has(change.text)) reject(rowIndex, 'there', 'Text already recorded.')
        else if (rebuild !== undefined && ((change.kind !== 'topic' && change.kind !== 'rule') || keyOf(change) === rebuild)) reject(rowIndex, 'evidence', 'Rebuilding requires a different topic or rule.')
        else if (deleteOriginals && change.evidence.some(({ key }) => isKept.has(key))) reject(rowIndex, 'evidence', 'Cannot fold authoritative evidence.')
        else if (isMerged(change)) reject(rowIndex, 'evidence', 'Source already merged.')
        else pending.push({ change, rowIndex })
      }

      const needsCheck = ({ kind }: DreamChange) => options.check !== false && kind !== 'link', all = pending.map(({ change }) => change)
      const { verified, refused, reasons, isComplete } = await check(all.filter(needsCheck), all.filter(({ kind }) => kind === 'link'), judging)
      // a window is read once its call answered and all that it proposed was checked
      let isRead = call.status === 'readable' && isComplete
      for (const { change, rowIndex } of pending) {
        const verdict = verified.get(change), isGuess = verdict?.support?.some((ids) => ids?.length === 0) === true
        const dream: DreamChange = { ...change, callIndex: at, ...(rebuild !== undefined && { rebuilds: rebuild }), ...(isGuess && { intuitionAt: proposedAt }) }
        if ((needsCheck(change) && !verdict) || refused.has(change)) reject(rowIndex, 'check', reasons.get(change) ?? 'No calls left for checking.', dream, refused.has(change) ? 'refused' : 'unavailable')
        else if (texts.has(change.text) || texts.has(displayText(dream))) reject(rowIndex, 'there', 'Text already recorded or proposed.', dream)
        else if (isMerged(change)) reject(rowIndex, 'evidence', 'Source already merged.', dream)
        else if (change.revises !== undefined && revised.has(change.revises)) reject(rowIndex, 'evidence', 'Dream already revised.', dream)
        else {
          if (change.revises !== undefined) revised.add(change.revises)
          texts.add(change.text).add(displayText(dream))
          if (change.kind === 'merge') for (const { key } of change.evidence) merged.add(key)
          const accepted = { ...dream, promote: dream.promote && displayText(dream).length <= longestPromoted }
          offered?.set(accepted, { rowIndex, proposal: rows[rowIndex]! })
          changes.push(accepted)
        }
      }
      if (!deleteOriginals && options.jobs.review !== false && active && calls.length < maxCalls) {
        const firstReview = calls.length
        await reviewIntuitions(changes, at, revised, active, judging)
        if (options.retryInvalid && calls.length > firstReview && calls.at(-1)!.status !== 'readable') isRead = false
      }
      if (isRead) for (const { key } of window) deferred.delete(key)
      // an end that was cut short keeps its turn, unless it had all the calls of this dream
      if (bothEnds && rebuild === undefined) oldestNext = isRead || start === 0 ? newest : !newest
      if (count > 0) calls[at] = { ...call, rejected: count, issue: call.issue ?? `Rejected ${count} invalid, unverified or conflicting proposals.` }
      if (calls.length >= maxCalls) break
    }
  }
  cancel?.signal?.throwIfAborted()

  // another proposal of this dream may have retired what one was built on
  for (const [key, { parents }] of previous) if (parents.some((parent) => revised.has(parent))) revised.add(key)
  const isBuiltOnRetired = ({ parents, revises }: DreamChange) => parents.some((parent) => parent !== revises && revised.has(parent))
  if (offered) for (const change of changes.filter(isBuiltOnRetired)) {
    const original = offered.get(change)!
    rejected.push({ callIndex: change.callIndex!, rowIndex: original.rowIndex, proposal: plainOf(original.proposal), change, why: 'evidence', detail: 'An earlier dream it cites was retired.' })
  }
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

function askedOf({ recipe, instructions, deleteOriginals }: PlanOptions): Asked {
  const { propose } = wordings[instructions]
  return {
    instructions: [propose.instructions, deleteOriginals && folding, recipe.compactRows && compactRows, recipe.linkedRows && linkedRows, recipe.linkUse && !deleteOriginals && linkUse].filter(Boolean).join(''),
    schema: recipe.linkUse ? withUse(propose.schema) : propose.schema,
  }
}

/** The change a proposal comes to, or why it comes to none. */
function changeOf(said: Candidate | undefined, window: readonly DreamSource[], previous: ReadonlyMap<string, DreamChange>, { recipe, deleteOriginals }: PlanOptions, asksReason: boolean): DreamChange | Pick<DreamRejection, 'why' | 'detail'> {
  const { kind, text, reason, evidence: cites, use = null, revises = null, promote = false } = said ?? {}
  if (!said) return { why: 'form', detail: 'Malformed proposal or invalid field type.' }
  if (kind !== 'rule' && kind !== 'topic' && kind !== 'merge' && kind !== 'link') return { why: 'form', detail: 'Unknown or missing kind.' }
  if (!cites || isBlank(text) || (asksReason && isBlank(reason))) return { why: 'form', detail: `Missing ${!cites ? 'evidence' : isBlank(text) ? 'text' : 'reason'}.` }
  if ((use !== null && !recipe.linkUse) || (kind === 'link' && recipe.linkUse && isBlank(use))) return { why: 'form', detail: recipe.linkUse ? 'Link needs a use.' : 'Recipe excludes use.' }
  const cited = cites.map((cite) => ({ number: cite?.source ?? 0, source: window[(cite?.source ?? 0) - 1], quote: cite?.quote }))
  if (cited.some(({ source }) => !source)) return { why: 'form', detail: 'Source number outside this window.' }
  if (cited.length < 2) return { why: 'evidence', detail: 'Fewer than two sources.' }
  if (new Set(cited.map(({ number }) => number)).size < cited.length) return { why: 'evidence', detail: 'Repeated source number.' }
  if (kind === 'link' && (cited.length !== 2 || deleteOriginals)) return { why: 'evidence', detail: deleteOriginals ? 'Cannot fold a link.' : 'Link needs exactly two sources.' }

  const evidence: DreamChange['evidence'][number][] = [], parents: string[] = []
  for (const { source: one, quote } of cited) {
    const source = one!, passage = quote ?? source.text, dream = previous.get(source.key)
    // a model that doesn't keep to the schema can give a passage, which then has to be there
    if (isBlank(passage) || !source.text.includes(passage)) return { why: 'evidence', detail: 'Quote missing from source.' }
    if ((kind === 'merge' || deleteOriginals) && source.grade === 'authoritative') return { why: 'evidence', detail: 'Cannot merge or fold authoritative evidence.' }
    if (!dream) evidence.push(evidenceOf(source, passage))
    else if (kind === 'link' || kind === 'merge') return { why: 'evidence', detail: 'Links and merges require originals.' }
    else evidence.push(...dream.evidence), parents.push(source.key)
  }
  if (new Set(cited.map(({ source }) => source!.text)).size < 2) return { why: 'evidence', detail: 'All cited texts are identical.' }
  const target = revises === null ? undefined : cited.find(({ number }) => number === revises)?.source?.key
  if (revises !== null && (target === undefined || !parents.includes(target))) return { why: 'evidence', detail: 'Revision must name a cited dream.' }
  return {
    // the use goes with the text under the name of who gives this advice, for the sources can tell of somebody's suggestion themselves
    kind, text: kind === 'link' && use !== null ? `${trim(text!)} ${suggestion} ${trim(use)}` : text!, reason: trim(reason ?? ''), evidence: distinctBy(evidence, (e) => e.key), parents,
    parentDates: Object.fromEntries(window.filter(({ key }) => parents.includes(key)).map(({ key, createdAt }) => [key, createdAt])), ...(target !== undefined && { revises: target }), promote: promote && kind === 'rule', accepted: false,
  }
}
