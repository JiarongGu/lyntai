// A second look at what was proposed, and at what earlier dreams guessed.

import type { Cancel } from '../core/models.ts'
import { trim } from '../core/text/search-terms.ts'
import { jsonText, readAs, type JsonValue, type Parsed, type Reader } from './json.ts'
import { displayText, distinctBy, keyOf, type DreamCall, type DreamChange, type DreamFeedback, type DreamGeneration, type DreamSource, type PlanOptions } from './records.ts'
import { asked, review, verdict, type Models, type Verdict } from './replies.ts'
import { reviewAsked, softCheckAsked, wordings } from './words.ts'

/** What one window is judged with. */
export interface Judging {
  window: readonly DreamSource[]
  /** The dreams that can be cited, by their keys. */
  previous: ReadonlyMap<string, DreamChange>
  /** All originals, for a claim can rest on some that aren't in the window. */
  sources: readonly DreamSource[]
  models: Models
  options: PlanOptions
  /** Every call is added here, and there are no more than `maxCalls`. */
  calls: DreamCall[]
  offered?: Map<DreamChange, { proposal: Parsed; rowIndex: number }>
  cancel?: Cancel
}

/** Each row by its number. A number that comes twice says nothing. */
function byNumber<T extends object>(rows: readonly Parsed[], reader: Reader<T>, numberOf: (row: T) => number): Map<number, T | undefined> {
  const all = new Map<number, T | undefined>()
  for (const row of rows) {
    const read = readAs(row, reader)
    if (read) all.set(numberOf(read), all.has(numberOf(read)) ? undefined : read)
  }
  return all
}

/** The text of an original, with whose it is where that is known. */
const cited = ({ text }: DreamSource): JsonValue => text
/** What a reader would count as the statements of a text. */
const statementsOf = (text: string): string[] => trim(text).split(/(?<=[.!?。！？])[\t-\r\x85\p{Z}]+|\r?\n+/u)

export interface Checked {
  verified: Map<DreamChange, Verdict>
  reasons: Map<DreamChange, string>
  /** Explicit refusals. A link without a verdict stays. */
  refused: Set<DreamChange>
  /** False if a claim went unchecked: past the limit of calls, too large for a prompt, or because a check didn't answer. */
  isComplete: boolean
}

/** Judge each claim by the originals it cites. */
export async function check(claims: readonly DreamChange[], links: readonly DreamChange[], { sources: all, previous, models, options, calls, cancel }: Judging): Promise<Checked> {
  const { room, maxCalls, recipe, deleteOriginals } = options, isSoft = options.check === 'soft', words = isSoft ? softCheckAsked(deleteOriginals) : wordings[options.instructions].hardCheck, capacity = room.beside(words)
  const originals = new Map(all.map((source) => [source.key, source])), said: Checked = { verified: new Map(), reasons: new Map(), refused: new Set(), isComplete: true }
  let batch: { change: DreamChange; row: string; statements: number; sources: number; isFold: boolean }[] = [], remaining = capacity

  async function flush(): Promise<void> {
    // A second attempt can fill a missing row. It cannot overrule a usable judgment, including a refusal.
    const held = new Map<number, Verdict>()
    function problem(rows: Parsed[]): string | undefined {
      const found = byNumber(rows, verdict, ({ id = 0 }) => id), missing: string[] = []
      for (const [i, { change, statements, sources }] of batch.entries()) {
        const id = i + 1, row = found.get(id)
        if (held.has(id)) continue
        if (row && (refusal(row) || usable(row, statements, sources))) held.set(id, row)
        // a link stays without a judgment, so nothing is won by asking for one again
        else if (change.kind !== 'link') missing.push(`id ${id} with ${statements} support arrays using sources 1 to ${sources}`)
      }
      // all of them, for a model that is told of one corrects that one
      return missing.length > 0 ? `Expected one check for each id, with contradicts and kept: ${missing.join(', ')}.` : undefined
    }
    const { call, rows } = await asked(models.check, words, 'checks', `[${batch.map(({ row }) => row).join(',')}]`, options, calls, cancel, problem)
    if (call.status !== 'readable') said.isComplete = false
    const verdicts = options.retryInvalid ? held : byNumber(rows, verdict, ({ id = 0 }) => id)
    for (const [i, { change, statements, sources, isFold }] of batch.entries()) {
      const found = verdicts.get(i + 1), isWrong = found && refusal(found)
      if (isWrong) {
        said.reasons.set(change, isWrong)
        said.refused.add(change)
        continue
      }
      if (change.kind === 'link') continue
      if (!found || !usable(found, statements, sources)) said.reasons.set(change, call.status === 'failed' ? 'Check call failed.' : `Missing or malformed check for id ${i + 1}.`)
      else if (isFold && (found.kept!.length !== sources || !found.kept!.toSorted((a, b) => a - b).every((n, at) => n === at + 1))) {
        said.reasons.set(change, 'The check did not find every source preserved.')
        said.refused.add(change)
      } else said.verified.set(change, found)
    }
    remaining = capacity
    batch = []
  }

  for (const change of claims) {
    if (calls.length >= maxCalls) { said.isComplete = false; break }
    // a soft check lets a merge summarize, since its originals stay unless they are deleted
    const fold = deleteOriginals || (!isSoft && change.kind === 'merge')
    // The whole original and not the cited passage, which could hide the deciding reason. Dreams come down to their originals, but for those whose originals are gone
    const sources = [...change.evidence.filter((e) => e.quote !== '').map((e) => cited(originals.get(e.key)!)), ...change.parents.map((key) => previous.get(key)!).filter((dream) => dream.evidence.some((e) => e.quote === '')).map(displayText)]
    if (sources.length === 0) { said.reasons.set(change, 'No sources available for checking.'); continue }
    const hasReason = change.reason !== '', statements = [...statementsOf(change.text), ...(hasReason ? [change.reason] : [])]
    const rowOf = () => jsonText({ id: batch.length + 1, statements, hasReason, sources, fold }, recipe.compactRows)
    let row = rowOf()
    if (room.sizeOf(row) > capacity) { said.reasons.set(change, 'Check exceeds maxPromptBytes.'); said.isComplete = false; continue }
    if (room.sizeOf(row) > remaining) {
      await flush()
      if (calls.length >= maxCalls) { said.isComplete = false; break }
      row = rowOf()
    }
    batch.push({ change, row, statements: statements.length, sources: sources.length, isFold: fold })
    remaining -= room.sizeOf(row) + 1
  }
  if (batch.length === 0) return said
  // the use of a link tells somebody what to do, so it is judged too, but only in the room left in a check that is made anyway
  if (recipe.linkUse) {
    for (const change of links) {
      const row = jsonText({ id: batch.length + 1, statements: [change.text], link: true, sources: change.evidence.map((e) => cited(originals.get(e.key)!)) }, recipe.compactRows), size = room.sizeOf(row)
      if (size > remaining) continue
      batch.push({ change, row, statements: 1, sources: change.evidence.length, isFold: false })
      remaining -= size + 1
    }
  }
  await flush()
  return said
}

function refusal(row: Verdict): string | undefined {
  if (row.contradicts) return 'The check found a contradiction.'
  if (row.wrongSpeaker) return 'The check found the wrong speaker.'
  if (row.misattributed) return 'The check found a misattribution.'
  return undefined
}

function usable({ support, kept, contradicts }: Verdict, statements: number, sources: number): boolean {
  return contradicts === false && !!kept && support?.length === statements && support.every(ids => ids?.every(n => n >= 1 && n <= sources))
}

/** A verdict on an intuition, which rests on what the intuition rested on. */
export const verdictOn = (claim: DreamChange, feedback: DreamFeedback, note: string): DreamChange => ({
  kind: feedback === 'confirmed' ? 'confirmation' : 'correction', text: note, reason: { confirmed: 'Confirmed', corrected: 'Corrected', 'wrong-answer': 'WrongAnswer' }[feedback], evidence: claim.evidence,
  parents: [keyOf(claim)], parentDates: { [keyOf(claim)]: claim.intuitionAt! }, ...(feedback !== 'confirmed' && { revises: keyOf(claim) }), feedback, promote: false, accepted: false,
})

/** Hold the intuitions in a window against what is new in it, and add what comes of it to `changes`. */
export async function reviewIntuitions(changes: DreamChange[], callIndex: number, revised: Set<string>, active: DreamGeneration, { window, previous, models, options, calls, cancel, offered }: Judging): Promise<void> {
  const targets = window.flatMap((source) => previous.get(source.key) ?? []).filter((dream) => dream.intuitionAt && !revised.has(keyOf(dream)))
  if (targets.length === 0) return
  const originals = window.filter(({ key }) => !previous.has(key) && (!Object.hasOwn(active.inputs, key) || active.deferred.includes(key)))
  const later = changes.filter((change) => change.callIndex === callIndex && change.kind !== 'link' && !change.intuitionAt && change.revises === undefined && change.parents.length === 0)
  const sources = [...originals.map(({ text }): JsonValue => ({ kind: 'original', Text: text })), ...later.map(({ text }): JsonValue => ({ kind: 'dream', Text: text }))].slice(0, Math.max(0, options.windowSize - targets.length))
  if (sources.length === 0) return
  const data = jsonText({ targets: targets.map(({ text, reason, intuitionAt }) => ({ Text: text, Reason: reason, IntuitionAt: intuitionAt })), sources })
  // here .NET doesn't count the two bytes it leaves free in other prompts
  if (options.room.sizeOf(data) > options.room.beside(reviewAsked) + 2) return

  const { index, rows } = await asked(models.review, reviewAsked, 'reviews', data, options, calls, cancel, rows => {
    if (rows.length && rows.every(row => {
      const item = readAs(row, review)
      return !item?.target || !targets[item.target - 1] || !item.source || !sources[item.source - 1] || (item.outcome !== 'corrected' && item.outcome !== 'confirmed')
    })) return `A review needs a target from 1 to ${targets.length}, a source from 1 to ${sources.length} and a corrected or confirmed outcome.`
    return undefined
  })
  for (const said of byNumber(rows, review, ({ target = 0 }) => target).values()) {
    const { target = 0, source = 0, outcome } = said ?? {}, claim = targets[target - 1]
    if (!claim || source < 1 || source > sources.length || (outcome !== 'confirmed' && outcome !== 'corrected')) continue
    const original = originals[source - 1]
    if (original) {
      const { key, text, createdAt, revision } = original
      const feedback = { ...verdictOn(claim, outcome, key), callIndex: index, evidence: [...claim.evidence, { key, quote: text, createdAt, ...(revision !== undefined && { revision }) }] }
      if (offered) {
        const rowIndex = rows.findIndex(row => readAs(row, review)?.target === target)
        offered.set(feedback, { rowIndex, proposal: rows[rowIndex]! })
      }
      changes.push(feedback)
    } else {
      // The correction is bound to the proposal, so that declining it leaves the intuition as it is. A dream can't confirm one
      const successor = later[source - originals.length - 1]!, at = changes.indexOf(successor)
      if (outcome !== 'corrected' || at < 0) continue
      changes[at] = {
        ...successor, revises: keyOf(claim), parents: [keyOf(claim)], parentDates: { ...successor.parentDates, [keyOf(claim)]: claim.intuitionAt! },
        evidence: distinctBy([...successor.evidence, ...claim.evidence], (e) => e.key),
      }
      if (offered) offered.set(changes[at]!, offered.get(successor)!)
    }
    if (outcome === 'corrected') revised.add(keyOf(claim))
  }
}
