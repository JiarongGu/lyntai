// What an engine is, and what it can do beyond remembering and recalling. A method that isn't there is something the engine can't
// do. One that is there can still refuse, where the store below keeps too little for it: the `holds…` flags say so beforehand.

import type { Cancel } from './models.ts'
import type {
  ConfirmResult, Confirmation, EndResult, Ending, Expansion, ExportResult, Grade, GraphCounts, ImportResult, MemoryItem, MemoryQuery, MemoryRecall, MemoryRef, MemoryWrite, MemoryWriteResult, Reading,
  Receipt, ReindexResult, Relation, Supersession, SupersessionResult, UpdateCandidate, ViewRecall, Detail,
} from './records.ts'

export interface MemoryEngine {
  /** Unique among the engines of an application. */
  readonly name: string
  /** The grades it can store. None for one that is only read. */
  readonly supported: readonly Grade[]
  remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult>
  recall(query: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall>

  /** Open an entry in full with what is linked to it. */
  expand?(expansion: Expansion, cancel?: Cancel): Promise<MemoryRecall>
  /** Connect two entries of a task. Repeating a link adds weight (default 1). */
  link?(from: MemoryRef, to: MemoryRef, how?: { kind?: string; weight?: number; symmetric?: boolean }, cancel?: Cancel): Promise<void>
  /** Write the automatic links of a task anew. Returns how many were written. */
  relink?(taskKey: string, which?: { scope?: string; kinds?: readonly string[] }, cancel?: Cancel): Promise<number>
  /** Delete a scope or a whole task. */
  forget?(taskKey: string, scope?: string, cancel?: Cancel): Promise<void>
  /** Delete faded associative entries, and those created more than `olderThan` milliseconds ago. */
  prune?(taskKey: string, which?: Pruning, cancel?: Cancel): Promise<number>
  /** Embed the entries of a task with the current model. */
  reindex?(taskKey: string, scope?: string, cancel?: Cancel): Promise<ReindexResult>
  /** Write a task as text, one JSON record per line. */
  export?(taskKey: string, scope: string | undefined, write: (line: string) => void | Promise<void>, cancel?: Cancel): Promise<ExportResult>
  import?(taskKey: string, scope: string | undefined, lines: Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<ImportResult>
  count?(taskKey: string, which?: { scope?: string; minRetrievability?: number }, cancel?: Cancel): Promise<GraphCounts | undefined>

  /** Whether it can hold when an entry was valid. */
  readonly holdsValidity?: boolean
  end?(taskKey: string, entry: MemoryRef, ending: Ending, cancel?: Cancel): Promise<EndResult>
  /** Suggest current entries that a write may replace. Changes nothing. */
  findUpdates?(write: MemoryWrite, limit?: number, cancel?: Cancel): Promise<UpdateCandidate[]>
  /** State that one current entry disputes or amends another. Returns a receipt if `operationKey` is given. */
  relate?(taskKey: string, from: MemoryRef, to: MemoryRef, relation: Relation, operationKey?: string, cancel?: Cancel): Promise<Receipt | undefined>
  /** Record that an entry was checked, or end it if the check failed. */
  confirm?(taskKey: string, entry: MemoryRef, confirmation: Confirmation, cancel?: Cancel): Promise<ConfirmResult>
  /** Current entries with a `recheck` that weren't confirmed since that date. At most 50 by default. */
  due?(taskKey: string, notConfirmedSince: Date, which?: { scope?: string; limit?: number }, cancel?: Cancel): Promise<MemoryItem[]>
  readonly holdsReceipts?: boolean
  receipt?(taskKey: string, key: string, cancel?: Cancel): Promise<Receipt | undefined>
  readonly holdsSupersession?: boolean
  supersede?(supersession: Supersession, cancel?: Cancel): Promise<SupersessionResult>
  readonly holdsOccurrences?: boolean
  find?(taskKey: string, scope: string, content: string, occurrence?: string, cancel?: Cancel): Promise<MemoryItem | undefined>
  readonly holdsView?: boolean
  /** Read a task without leaving a trace in it. */
  viewOf?(taskKey: string, permits?: Permits): MemoryView
}

export interface Pruning {
  scope?: string
  /** Between 0, which prunes nothing by retention, and 1. */
  minRetrievability?: number
  /** Milliseconds. */
  olderThan?: number
}

/** Whether an entry may be opened through a view. */
export type Permits = (reference: MemoryRef) => boolean | Promise<boolean>

export interface ViewQuery extends Omit<MemoryQuery, 'taskKey' | 'explain' | 'spanChars'> {}

/** A task as somebody else may read it: nothing is learned from it, and nothing can be written. */
export interface MemoryView {
  readonly taskKey: string
  /** The engines it reads. */
  readonly engines: readonly string[]
  recall(query: ViewQuery, cancel?: Cancel): Promise<ViewRecall>
  expand(reference: MemoryRef, how?: { hops?: number; charBudget?: number; detail?: Detail; validity?: Reading; lens?: string }, cancel?: Cancel): Promise<ViewRecall>
  revisionOf(reference: MemoryRef, cancel?: Cancel): Promise<string | undefined>
}
