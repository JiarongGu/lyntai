// A second look at what was proposed, and at what earlier dreams guessed.

import type { Cancel } from '../core/models.ts'
import { trim } from '../core/text/search-terms.ts'
import { jsonText, readAs, type JsonValue, type Parsed, type Reader } from './json.ts'
import { displayText, distinctBy, keyOf, type DreamCall, type DreamChange, type DreamFeedback, type DreamGeneration, type DreamSource, type PlanOptions } from './records.ts'
import { asked, review, verdict, type Model, type Verdict } from './replies.ts'
import { reviewAsked, softCheckAsked, wordings } from './words.ts'

/** What one window is judged with. */
export interface Judging {
  window: readonly DreamSource[]
  /** The dreams that can be cited, by their keys. */
  previous: ReadonlyMap<string, DreamChange>
  model: Model
  options: PlanOptions
  /** Every call is added here, and there are no more than `maxCalls`. */
  calls: DreamCall[]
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
const cited = ({ said, text }: DreamSource): JsonValue => (said ? { ...said, text } : text)
/** What a reader would count as the statements of a text. */
const statementsOf = (text: string): string[] => trim(text).split(/(?<=[.!?。！？])[\t-\r\x85\p{Z}]+|\r?\n+/u)

export interface Checked {
  verified: Map<DreamChange, Verdict>
  /** Links that contradict or misattribute their sources. A link that no check answered for isn't among them, and stays. */
  refused: Set<DreamChange>
  /** False if a claim went unchecked: past the limit of calls, too large for a prompt, or because a check didn't answer. */
  isComplete: boolean
}

/** Judge each claim by the originals it cites. */
export async function check(claims: readonly DreamChange[], links: readonly DreamChange[], { window, previous, model, options, calls, cancel }: Judging): Promise<Checked> {
  const { room, maxCalls, recipe, deleteOriginals } = options, isSoft = options.check === 'soft', words = isSoft ? softCheckAsked(deleteOriginals) : wordings[options.instructions].hardCheck, capacity = room.beside(words)
  const originals = new Map(window.map((source) => [source.key, source])), said: Checked = { verified: new Map(), refused: new Set(), isComplete: true }
  let batch: { change: DreamChange; row: string; statements: number; sources: number; isFold: boolean }[] = [], remaining = capacity

  async function flush(): Promise<void> {
    const { call, rows } = await asked(model, true, words, 'checks', `[${batch.map(({ row }) => row).join(',')}]`, options, cancel)
    calls.push(call)
    if (call.status !== 'readable') said.isComplete = false
    const verdicts = byNumber(rows, verdict, ({ id = 0 }) => id)
    for (const [i, { change, statements, sources, isFold }] of batch.entries()) {
      const found = verdicts.get(i + 1), isWrong = found !== undefined && (found.contradicts === true || found.wrongSpeaker === true || found.misattributed === true)
      if (change.kind === 'link') {
        if (isWrong) said.refused.add(change)
        continue
      }
      const { support, kept, contradicts } = found ?? {}
      if (isWrong || contradicts !== false || !support || !kept || support.length !== statements || !support.every((ids) => ids?.every((n) => n >= 1 && n <= sources))) continue
      if (isFold && (kept.length !== sources || !kept.toSorted((a, b) => a - b).every((n, at) => n === at + 1))) continue
      said.verified.set(change, found!)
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
    if (sources.length === 0) continue
    const hasReason = change.reason !== '', statements = [...statementsOf(change.text), ...(hasReason ? [change.reason] : [])]
    const rowOf = () => jsonText({ id: batch.length + 1, statements, hasReason, sources, fold }, recipe.compactRows)
    let row = rowOf()
    if (room.sizeOf(row) > capacity) { said.isComplete = false; continue }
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

/** A verdict on an intuition, which rests on what the intuition rested on. */
export const verdictOn = (claim: DreamChange, feedback: DreamFeedback, note: string): DreamChange => ({
  kind: feedback === 'confirmed' ? 'confirmation' : 'correction', text: note, reason: { confirmed: 'Confirmed', corrected: 'Corrected', 'wrong-answer': 'WrongAnswer' }[feedback], evidence: claim.evidence,
  parents: [keyOf(claim)], parentDates: { [keyOf(claim)]: claim.intuitionAt! }, ...(feedback !== 'confirmed' && { revises: keyOf(claim) }), feedback, promote: false, accepted: false,
})

/** Hold the intuitions in a window against what is new in it, and add what comes of it to `changes`. */
export async function reviewIntuitions(changes: DreamChange[], callIndex: number, revised: Set<string>, active: DreamGeneration, { window, previous, model, options, calls, cancel }: Judging): Promise<void> {
  const targets = window.flatMap((source) => previous.get(source.key) ?? []).filter((dream) => dream.intuitionAt && !revised.has(keyOf(dream)))
  if (targets.length === 0) return
  const originals = window.filter(({ key }) => !previous.has(key) && (!Object.hasOwn(active.inputs, key) || active.deferred.includes(key)))
  const later = changes.filter((change) => change.callIndex === callIndex && change.kind !== 'link' && !change.intuitionAt && change.revises === undefined && change.parents.length === 0)
  const sources = [...originals.map(({ said, text }): JsonValue => ({ kind: 'original', ...said, Text: text })), ...later.map(({ text }): JsonValue => ({ kind: 'dream', Text: text }))].slice(0, Math.max(0, options.windowSize - targets.length))
  if (sources.length === 0) return
  const data = jsonText({ targets: targets.map(({ text, reason, intuitionAt }) => ({ Text: text, Reason: reason, IntuitionAt: intuitionAt })), sources })
  // here .NET doesn't count the two bytes it leaves free in other prompts
  if (options.room.sizeOf(data) > options.room.beside(reviewAsked) + 2) return

  const index = calls.length, { call, rows } = await asked(model, true, reviewAsked, 'reviews', data, options, cancel)
  calls.push(call)
  for (const said of byNumber(rows, review, ({ target = 0 }) => target).values()) {
    const { target = 0, source = 0, outcome } = said ?? {}, claim = targets[target - 1]
    if (!claim || source < 1 || source > sources.length || (outcome !== 'confirmed' && outcome !== 'corrected')) continue
    const original = originals[source - 1]
    if (original) {
      const { key, text, createdAt, revision } = original
      changes.push({ ...verdictOn(claim, outcome, key), callIndex: index, evidence: [...claim.evidence, { key, quote: text, createdAt, ...(revision !== undefined && { revision }) }] })
    } else {
      // The correction is bound to the proposal, so that declining it leaves the intuition as it is. A dream can't confirm one
      const successor = later[source - originals.length - 1]!, at = changes.indexOf(successor)
      if (outcome !== 'corrected' || at < 0) continue
      changes[at] = {
        ...successor, revises: keyOf(claim), parents: [keyOf(claim)], parentDates: { ...successor.parentDates, [keyOf(claim)]: claim.intuitionAt! },
        evidence: distinctBy([...successor.evidence, ...claim.evidence], (e) => e.key),
      }
    }
    if (outcome === 'corrected') revised.add(keyOf(claim))
  }
}
