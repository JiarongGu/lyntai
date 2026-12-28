// Questions about records with their answers, made from how the records are built and not by a model, so two runs ask the same.

import { seededRandom } from './random.ts'
import { isAmendment, type ProjectRecord, type RecordSection } from './records.ts'

/** Sections of one record that follow each other. What questions are made of isn't in it, or a question would find itself: titles, symptoms and headlines of amendments. */
export interface RecordChunk {
  recordKey: string
  firstSection: number
  lastSection: number
  labels: readonly string[]
  text: string
}

const heldBack = 'symptom'

/** Oldest first, as a memory would have learned them. A longer section is cut at a space, and a shorter one joins the next. */
export function chunksOf(records: Iterable<ProjectRecord>, { maxChars = 1000, minChars = 250 } = {}): RecordChunk[] {
  const chunks: RecordChunk[] = [], startOf = ({ date = '0001-01-01' }: ProjectRecord): string => date
  for (const { key, sections } of [...records].sort((a, b) => (startOf(a) < startOf(b) ? -1 : startOf(a) > startOf(b) ? 1 : 0))) {
    let pending: { at: number; label: string; text: string }[] = []
    const size = (): number => pending.reduce((sum, { text }) => sum + text.length, 0)
    const emit = (): void => {
      if (pending.length > 0) chunks.push({ recordKey: key, firstSection: pending[0]!.at, lastSection: pending.at(-1)!.at, labels: [...new Set(pending.map(({ label }) => label))], text: pending.map(({ text }) => text).join('\n\n') })
      pending = []
    }
    for (const [at, section] of sections.entries()) {
      if (section.label === heldBack) continue
      for (const text of piecesOf(asText(section), maxChars)) {
        if (size() + text.length > maxChars) emit()
        pending.push({ at, label: section.label, text })
        if (size() >= minChars) emit()
      }
    }
    emit()
  }
  return chunks
}

const asText = ({ tag, body }: RecordSection): string => (tag ? `${tag}. ${body}`.trim() : body)

function piecesOf(text: string, most: number): string[] {
  const pieces: string[] = []
  let rest = text.trim()
  while (rest.length > most) {
    const space = Math.max(rest.lastIndexOf(' ', most), rest.lastIndexOf('\n', most)), cut = space < Math.trunc(most / 2) ? most : space
    pieces.push(rest.slice(0, cut).trim())
    rest = rest.slice(cut).trim()
  }
  return rest ? [...pieces, rest] : pieces
}

const kinds = ['fix-symptom', 'decision-rejected', 'amendment-change', 'amender-of-decision', 'archive-feature', 'archive-delivered'] as const
export type QuestionKind = (typeof kinds)[number]

/** What a chunk can be to a question. `role` says what it means to find it. */
export interface Gold {
  role: string
  recordKey: string
  section?: number
  label?: string
  /** Any other label instead. */
  isOther?: boolean
}

export const isGold = ({ recordKey, section, label, isOther = false }: Gold, chunk: RecordChunk): boolean =>
  chunk.recordKey === recordKey && (section === undefined || (chunk.firstSection <= section && section <= chunk.lastSection)) && (label === undefined || chunk.labels.includes(label) !== isOther)

export interface RecordQuestion {
  id: number
  kind: QuestionKind
  text: string
  /** The role of the first one is what the question is scored by. */
  gold: readonly Gold[]
}

const countWords = (text: string): number => text.split(/\s+/).filter(Boolean).length

/** At most `perKind` of each kind, drawn by the seed. */
export function questionsOf(records: readonly ProjectRecord[], perKind: number, seed: number): RecordQuestion[] {
  const titles = new Map(records.map(({ key, title }) => [key, title])), made = new Map<QuestionKind, Omit<RecordQuestion, 'id'>[]>(kinds.map((kind) => [kind, []]))
  const add = (kind: QuestionKind, text: string, ...gold: Gold[]): void => void made.get(kind)!.push({ kind, text, gold })
  for (const { kind, key, title, sections, amends } of records) {
    if (kind === 'fix') {
      const symptom = sections.find(({ label }) => label === 'symptom')?.body ?? ''
      if (symptom.length >= 40) add('fix-symptom', cutAt(symptom, 300), { role: 'answer', recordKey: key })
    } else if (kind === 'archive') {
      if (countWords(title) >= 5) add('archive-feature', title, { role: 'answer', recordKey: key })
    } else {
      if (sections.some(({ label }) => label === 'rejected')) add('decision-rejected', `Which alternatives were rejected for: ${title}`, { role: 'section', recordKey: key, label: 'rejected' }, { role: 'document', recordKey: key })
      for (const [section, one] of sections.entries()) {
        if (isAmendment(one) && countWords(one.headline) >= 5) add('amendment-change', one.headline, { role: 'amendment', recordKey: key, section }, { role: 'stale', recordKey: key, label: 'amended', isOther: true })
      }
      for (const amended of amends) if (titles.has(amended)) add('amender-of-decision', `What is the current rule on: ${titles.get(amended)}`, { role: 'amender', recordKey: key }, { role: 'original', recordKey: amended })
      const delivered = records.filter((record) => record.kind === 'archive' && record.cites.includes(key))
      if (delivered.length > 0 && delivered.length <= 20) add('archive-delivered', `Which tasks delivered: ${title}`, ...delivered.map((record) => ({ role: 'answer', recordKey: record.key })))
    }
  }
  const random = seededRandom(seed)
  return [...made.values()].flatMap((some) => some.map((question) => ({ question, by: random.next() })).sort((a, b) => a.by - b.by).slice(0, perKind).map(({ question }) => question)).map((question, id) => ({ id, ...question }))
}

function cutAt(text: string, most: number): string {
  const flat = text.replace(/\s+/g, ' ').trim(), space = flat.lastIndexOf(' ', most)
  return flat.length <= most ? flat : flat.slice(0, space > 0 ? space : most)
}

export interface QuestionOutcome {
  /** Rank of the first chunk for each role, from 1. 0 if there is none. */
  firstRank: Readonly<Record<string, number>>
  /** For each chunk whether it has the main role. */
  primaryAtRank: readonly boolean[]
  /** Whether the main role is among the first `k`. */
  hit(k: number): boolean
  /** 1 divided by the rank of the first one of the main role. */
  reciprocal: number
  /** Share of the first `k` that have the main role. */
  precision(k: number): number
  /** Share of the records asked for that are among the first `k`, if there are places for all of them. */
  recall(k: number, goldRecords: number): number
}

/** `ranked` starts with the best one. */
export function outcomeOf({ gold }: RecordQuestion, ranked: readonly RecordChunk[]): QuestionOutcome {
  const rankOf = (some: readonly Gold[]): number => ranked.findIndex((chunk) => some.some((one) => isGold(one, chunk))) + 1, main = gold.filter(({ role }) => role === gold[0]!.role)
  const primaryAtRank = ranked.map((chunk) => main.some((one) => isGold(one, chunk))), first = primaryAtRank.indexOf(true)
  const recordRanks = [...new Set(main.map(({ recordKey }) => recordKey))].map((key) => rankOf(main.filter(({ recordKey }) => recordKey === key)))
  return {
    firstRank: Object.fromEntries(gold.map(({ role }) => [role, rankOf(gold.filter((one) => one.role === role))])), primaryAtRank,
    hit: (k) => primaryAtRank.slice(0, k).includes(true),
    reciprocal: first < 0 ? 0 : 1 / (first + 1),
    precision: (k) => (k === 0 ? 0 : primaryAtRank.slice(0, k).filter(Boolean).length / k),
    recall: (k, goldRecords) => recordRanks.filter((rank) => rank > 0 && rank <= k).length / Math.min(k, Math.max(1, goldRecords)),
  }
}

const common = new Set('the and for with that this from its are was not but has have into when which what who how why any all can one per then than only'.split(' '))
const telling = (text: string): Set<string> => new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((word) => !common.has(word)))

/** Share of the telling words of a question that its answers have, which is all that a search by words can use. */
export function overlapOf(question: string, answers: readonly string[]): number {
  const asked = [...telling(question)], said = answers.map(telling)
  return asked.length === 0 ? 0 : asked.filter((word) => said.some((words) => words.has(word))).length / asked.length
}
