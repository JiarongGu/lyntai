// Several engines as one. Every reference names the member that owns the entry, so what is about an entry goes to that member, and
// what is about a task goes to all of them.

import type { MemoryEngine, MemoryView, Permits, Pruning } from './engine.ts'
import { ArgumentError, ArgumentRangeError, isCallerMistake, UnsupportedError } from './errors.ts'
import { statesValidity } from './lexical.ts'
import { isStopped, warn, type Cancel, type Log } from './models.ts'
import { onlyKnown, requireCount } from './options.ts'
import { readPortable, refuseLine, type PortableLine } from './portable.ts'
import {
  emptyRecall, ranOf, refKey, type ConfirmResult, type Confirmation, type Ending, type EndResult, type Expansion, type ExportResult, type Grade, type ImportResult, type MemoryItem, type MemoryQuery, type MemoryRecall,
  type MemoryRef, type MemoryWrite, type MemoryWriteResult, type RecallCandidate, type Receipt, type ReindexResult, type Relation, type Source, type Supersession, type SupersessionResult, type UpdateCandidate, type ViewRecall,
} from './records.ts'
import { cutToBudget } from './text/budget.ts'
import { isBlank } from './text/search-terms.ts'
import { cutToLimit, joinedView, refuseView, viewWith } from './view.ts'

/**
 * Where a write goes: to the first member that can hold it, or to each of them. The latter costs one write per member, and is for
 * members that find the same material in different ways. A write that states no grade is then stored by each with the grade it has.
 */
export type WriteRouting = 'first-capable' | 'every-capable'
export type RemovalKind = 'forget' | 'prune'
/** Whether deleting concerns a member. One that it leaves out is skipped, and keeps what it has. */
export type Removes = (member: MemoryEngine, kind: RemovalKind) => boolean

/** The default: whatever holds associative entries. A catalog of facts that somebody keeps by hand is left alone. */
export const removesAssociative: Removes = ({ supported }) => supported.includes('associative')

export interface CompositeOptions {
  /** Defaults to `'first-capable'`. */
  writeRouting?: WriteRouting
  /** Tasks of others to recall from beside the members, without scope. They can be read and opened, and nothing is written to them. */
  views?: readonly MemoryView[]
  /** Defaults to `removesAssociative`. */
  removes?: Removes
  /** Told of a member that failed or was skipped. Defaults to a process warning. */
  log?: Log
}

/** What a graph engine says of a store that keeps too little: it has the method, and it would refuse. */
type Telling = MemoryEngine & { readonly holdsConfirmation?: boolean; readonly carries?: boolean }

const isTimed = ({ holdsValidity }: MemoryEngine): boolean => holdsValidity === true
const isDistinguishing = ({ holdsOccurrences }: MemoryEngine): boolean => holdsOccurrences === true
const isKeeping = ({ holdsReceipts }: MemoryEngine): boolean => holdsReceipts === true
const isSuperseding = ({ holdsSupersession }: MemoryEngine): boolean => holdsSupersession === true
const isViewed = ({ holdsView }: MemoryEngine): boolean => holdsView === true
const isCarried = (member: Telling): boolean => member.export !== undefined && member.import !== undefined && member.carries !== false

const namesOf = (engines: readonly MemoryEngine[]): string => engines.map(({ name }) => name).join(', ')
const quoted = (names: readonly string[]): string => names.map((name) => `'${name}'`).join(', ')
const duplicateIn = (names: readonly string[]): string | undefined => names.find((name, i) => names.indexOf(name) !== i)

export class CompositeMemory implements MemoryEngine {
  readonly name: string
  /** In the order they are read and written. */
  readonly members: readonly MemoryEngine[]
  readonly writeRouting: WriteRouting
  readonly views: readonly MemoryView[]
  readonly #removes: Removes
  readonly #log: Log

  constructor(name: string, members: readonly MemoryEngine[], options: CompositeOptions = {}) {
    onlyKnown('compositeMemory', options, ['writeRouting', 'views', 'removes', 'log'] satisfies (keyof CompositeOptions)[])
    const { writeRouting = 'first-capable', views = [], removes = removesAssociative, log = warn } = options
    if (isBlank(name)) throw new ArgumentError('A composite has a name that isn\'t blank.')
    if (writeRouting !== 'first-capable' && writeRouting !== 'every-capable') throw new ArgumentError(`compositeMemory.writeRouting is 'first-capable' or 'every-capable', and not '${String(writeRouting)}'.`)
    this.name = name
    this.members = members
    this.writeRouting = writeRouting
    this.views = views
    this.#removes = removes
    this.#log = log
    const own = members.map((member) => member.name), twice = duplicateIn(own)
    if (twice !== undefined) throw new Error(`Memory engine '${name}' has two members named '${twice}'. Give each its own name, so that every entry's reference names exactly one owner.`)
    const seen = duplicateIn([...own, ...views.flatMap((view) => view.engines)])
    if (seen !== undefined) throw new Error(`Memory engine '${name}' has a view of entries owned by '${seen}', which is already a member or another view's engine, so a reference to it would not name one owner.`)
  }

  // ——— what it can do ———

  get supported(): readonly Grade[] { return (['associative', 'authoritative'] as const).filter((grade) => this.members.some(({ supported }) => supported.includes(grade))) }
  /** Whether any member does. A write that needs it goes to such a member, here and below. */
  get holdsValidity(): boolean { return this.members.some(isTimed) }
  get holdsOccurrences(): boolean { return this.members.some(isDistinguishing) }
  get holdsReceipts(): boolean { return this.members.some(isKeeping) }
  get holdsSupersession(): boolean { return this.members.some(isSuperseding) }
  get holdsView(): boolean { return this.members.some(isViewed) }

  // ——— writing ———

  /** A write that states no grade can go to every member but those that are only read. One that does is never stored as another. */
  #capable({ grade }: MemoryWrite): MemoryEngine[] {
    return this.members.filter(({ supported }) => (grade === undefined ? supported.length > 0 : supported.includes(grade)))
  }

  /** Those that keep what the write states. If it would go to one that doesn't, it is refused before anything is written. */
  #keepingAll(capable: readonly MemoryEngine[], isAble: (member: MemoryEngine) => boolean, what: string, { nobody, others, instead }: { nobody: string; others: string; instead: string }): MemoryEngine[] {
    const unable = capable.filter((member) => !isAble(member))
    if (unable.length === capable.length || (this.writeRouting === 'every-capable' && unable.length > 0)) {
      throw new UnsupportedError(`Memory engine '${this.name}' cannot keep this write's ${what}: ${unable.length === capable.length ? `no member that can store it ${nobody}` : `member(s) ${namesOf(unable)} ${others}`}. Nothing was written. ${instead}`)
    }
    return capable.filter(isAble)
  }

  /**
   * Members are written in order, and the reference is of the first. If one fails, the call does, and those before it stay written.
   * A write that names other entries goes to the member that has them.
   */
  async remember(write: MemoryWrite, cancel?: Cancel): Promise<MemoryWriteResult> {
    const { occurrence, operationKey, supersedes = [], disputes = [], amends = [], links = [] } = write
    let capable = this.#capable(write)
    if (occurrence !== undefined) {
      capable = this.#keepingAll(capable, isDistinguishing, 'occurrence', { nobody: 'holds occurrences', others: 'keep one entry per text', instead: 'Route it to a graph engine, or leave the occurrence unstated.' })
    }
    const named = [...supersedes, ...disputes, ...amends, ...links.map(({ to }) => to)]
    if (named.length > 0) {
      // stored anywhere else, the successor would be there and nothing would have ended
      const owners = [...new Set(named.map(({ engine }) => engine))], owner = owners.length === 1 ? capable.find(({ name }) => name === owners[0]) : undefined
      if (!owner || !isTimed(owner)) {
        throw new ArgumentError(`Memory engine '${this.name}' sends a write that supersedes to the one member that holds the entries it supersedes, which must hold valid time and store this grade; its references name ${quoted(owners)}. Members: ${namesOf(this.members)}. Nothing was written.`)
      }
      capable = [owner]
    } else if (operationKey !== undefined) {
      capable = this.#keepingAll(capable, isKeeping, 'operation key', { nobody: 'holds receipts', others: 'would drop it', instead: 'Route it to a graph engine over a store that keeps receipts, or send it without a key.' })
    }
    if (named.length === 0 && statesValidity(write)) {
      // without its end, an entry that ended would be told as one that holds
      capable = this.#keepingAll(capable, isTimed, 'valid time', { nobody: 'holds valid time', others: 'would store it without', instead: 'Route it to a graph engine, or leave valid time unstated.' })
    }
    const [first, ...others] = this.writeRouting === 'every-capable' ? capable : capable.slice(0, 1)
    if (!first) throw new UnsupportedError(`Memory engine '${this.name}' has no member that can store ${write.grade ?? 'any'} material. Members considered: ${namesOf(this.members)}.`)
    const { reference, receipt, ran: own } = await first.remember(write, cancel), ran: Source[] = [...own]
    for (const member of others) {
      cancel?.signal?.throwIfAborted()
      ran.push(...(await member.remember(write, cancel)).ran)
    }
    return { reference, ran: ranOf(...ran), ...(receipt && { receipt }) }
  }

  async supersede(supersession: Supersession, cancel?: Cancel): Promise<SupersessionResult> {
    const owners = [...new Set(supersession.predecessors.map(({ entry }) => entry.engine))]
    if (owners.length !== 1) {
      throw new ArgumentError(`Memory engine '${this.name}' sends a supersession to the one member that holds the entries it ends; its predecessors name ${owners.length === 0 ? 'none' : quoted(owners)}. Nothing was written.`)
    }
    const owner = this.members.find(({ name }) => name === owners[0])
    if (!owner || !isSuperseding(owner)) throw new UnsupportedError(`Memory engine '${owners[0]}' cannot apply a supersession as one change, so nothing was written.`)
    return owner.supersede!(supersession, cancel)
  }

  /** Candidates of every member that could end them, one of each in turn. */
  async findUpdates(write: MemoryWrite, limit = 10, cancel?: Cancel): Promise<UpdateCandidate[]> {
    if (limit < 0) throw new ArgumentRangeError('limit cannot be negative.')
    const lists: UpdateCandidate[][] = [], found: UpdateCandidate[] = []
    for (const member of this.#capable(write)) if (isTimed(member) && member.findUpdates) lists.push(await member.findUpdates(write, limit, cancel))
    for (let rank = 0; found.length < limit && lists.some((list) => rank < list.length); rank++) found.push(...lists.flatMap((list) => list.slice(rank, rank + 1)))
    return found.slice(0, Math.max(limit, 0))
  }

  // ——— reading ———

  /** A member that fails is told of and left out. `limit` holds for all of them together, and drops even authoritative items past it. */
  async recall(query: MemoryQuery, cancel?: Cancel): Promise<MemoryRecall> {
    requireCount(query.spanChars ?? 400, 1, 'MemoryQuery', 'spanChars', 'a passage of no characters shows nothing.')
    const offered: MemoryItem[] = [], ran: Source[] = [], judged: Pick<MemoryRecall, 'answered'> = {}, explained: Pick<MemoryRecall, 'candidates'> = {}
    const reading = async (what: string, read: () => Promise<MemoryRecall>) => {
      cancel?.signal?.throwIfAborted()
      try {
        const recall = await read()
        offered.push(...recall.items)
        ran.push(...recall.ran)
        // that a judge found nothing isn't the same as that there was none
        if (recall.answered !== undefined) judged.answered = judged.answered || recall.answered
        if (query.explain && recall.candidates) explained.candidates = [...explained.candidates ?? [], ...recall.candidates]
      } catch (error) {
        if (isStopped(cancel) || isCallerMistake(error)) throw error
        this.#log({ level: 'warning', message: `${what} failed during recall; continuing`, error })
      }
    }
    for (const member of this.members) await reading(`member ${member.name} of ${this.name}`, () => member.recall(query, cancel))
    const { query: words, limit, charBudget, detail, validity, lens } = query
    for (const view of this.views) {
      await reading(`view of task ${view.taskKey} in ${this.name}`, async () => told(await view.recall({ query: words, limit, charBudget, detail, validity, lens }, cancel)))
    }
    if (offered.length === 0) return { items: [], ran: judged.answered === undefined ? [] : ranOf(...ran), ...judged, ...explained }
    // no limit means that each member applied its own
    const limited = limit === undefined ? offered : cutToLimit(offered, limit, (item) => item)
    const items = charBudget === undefined ? limited : cutToBudget(limited, charBudget)
    return { items, ran: ranOf(...ran), ...judged, ...(explained.candidates && { candidates: recut(explained.candidates, offered, limited, items) }) }
  }

  /** Empty where the member that has the entry can't open one, or a view is of another task than the one stated. */
  async expand(expansion: Expansion, cancel?: Cancel): Promise<MemoryRecall> {
    const { reference, taskKey, hops, charBudget, detail, validity, lens } = expansion, view = viewWith(this.views, reference)
    if (view) return taskKey === undefined || view.taskKey === taskKey ? told(await view.expand(reference, { hops, charBudget, detail, validity, lens }, cancel)) : emptyRecall()
    return await this.#owner(reference).expand?.(expansion, cancel) ?? emptyRecall()
  }

  async find(taskKey: string, scope: string, content: string, occurrence?: string, cancel?: Cancel): Promise<MemoryItem | undefined> {
    if (!this.holdsOccurrences) throw new UnsupportedError(`Memory engine '${this.name}' has no member that holds occurrences.`)
    for (const member of this.members.filter(isDistinguishing)) {
      const found = await member.find!(taskKey, scope, content, occurrence, cancel)
      if (found) return found
    }
    return undefined
  }

  async receipt(taskKey: string, key: string, cancel?: Cancel): Promise<Receipt | undefined> {
    if (!this.holdsReceipts) throw new UnsupportedError(`Memory engine '${this.name}' has no member that keeps receipts.`)
    for (const member of this.members.filter(isKeeping)) {
      const held = await member.receipt!(taskKey, key, cancel)
      if (held) return held
    }
    return undefined
  }

  /** Across all members, those that were never confirmed first. */
  async due(taskKey: string, notConfirmedSince: Date, { scope, limit = 50 }: { scope?: string; limit?: number } = {}, cancel?: Cancel): Promise<MemoryItem[]> {
    const due: MemoryItem[] = []
    for (const member of this.members as readonly Telling[]) if (member.due && member.holdsConfirmation !== false) due.push(...await member.due(taskKey, notConfirmedSince, { scope, limit }, cancel))
    const timeOf = ({ confirmedAt }: MemoryItem) => confirmedAt?.getTime() ?? -Infinity
    return due.sort((a, b) => (timeOf(a) === timeOf(b) ? 0 : timeOf(a) - timeOf(b))).slice(0, Math.max(limit, 0))
  }

  /** A view through every member that has one. */
  viewOf(taskKey: string, permits?: Permits): MemoryView {
    if (isBlank(taskKey)) throw new ArgumentError('A view is of a task that isn\'t blank.')
    const views = this.members.filter(isViewed).map((member) => member.viewOf!(taskKey, permits))
    if (views.length === 0) throw refuseView(this.name)
    return joinedView(taskKey, views)
  }

  // ——— changing one entry ———

  async confirm(taskKey: string, entry: MemoryRef, confirmation: Confirmation, cancel?: Cancel): Promise<ConfirmResult> {
    const owner = this.#owner(entry)
    if (confirmation.operationKey !== undefined && !isKeeping(owner)) throw new UnsupportedError(`Memory engine '${entry.engine}' cannot keep a receipt, so the confirmation of '${entry.id}' was not recorded.`)
    if (!owner.confirm) throw new UnsupportedError(`Memory engine '${entry.engine}' cannot record a confirmation, so it was not recorded for '${entry.id}'.`)
    return owner.confirm(taskKey, entry, confirmation, cancel)
  }

  async relate(taskKey: string, from: MemoryRef, to: MemoryRef, relation: Relation, operationKey?: string, cancel?: Cancel): Promise<Receipt | undefined> {
    if (from.engine !== to.engine) throw new ArgumentError(`A relation holds between two entries of one engine; got '${from.engine}' and '${to.engine}'.`)
    const owner = this.#owner(from)
    if (operationKey !== undefined && !isKeeping(owner)) throw new UnsupportedError(`Memory engine '${from.engine}' cannot keep a receipt, so the relation was not recorded.`)
    if (!owner.relate) throw new UnsupportedError(`Memory engine '${from.engine}' cannot hold a relation, so it was not recorded.`)
    return owner.relate(taskKey, from, to, relation, operationKey, cancel)
  }

  async end(taskKey: string, entry: MemoryRef, ending: Ending, cancel?: Cancel): Promise<EndResult> {
    const owner = this.#owner(entry)
    if (!owner.end) throw new UnsupportedError(`Memory engine '${entry.engine}' cannot end an entry, so the end of '${entry.id}' was not recorded.`)
    return owner.end(taskKey, entry, ending, cancel)
  }

  async link(from: MemoryRef, to: MemoryRef, how?: { kind?: string; weight?: number; symmetric?: boolean }, cancel?: Cancel): Promise<void> {
    const owner = this.#owner(from)
    if (!owner.link) throw new UnsupportedError(`Memory engine '${from.engine}' does not support linking, so the link from '${from.id}' was not recorded.`)
    await owner.link(from, to, how, cancel)
  }

  // ——— a whole task ———

  /** Refuses if a member that it concerns can't, before anything is deleted. */
  async forget(taskKey: string, scope?: string, cancel?: Cancel): Promise<void> {
    for (const member of this.#removable('forget')) {
      cancel?.signal?.throwIfAborted()
      await member.forget!(taskKey, scope, cancel)
    }
  }

  /** Refuses if a member that it concerns can't, before anything is deleted: 0 means that there was nothing to delete. */
  async prune(taskKey: string, which?: Pruning, cancel?: Cancel): Promise<number> {
    let removed = 0
    for (const member of this.#removable('prune')) {
      cancel?.signal?.throwIfAborted()
      removed += await member.prune!(taskKey, which, cancel)
    }
    return removed
  }

  #removable(kind: RemovalKind): MemoryEngine[] {
    const exempt = this.members.filter((member) => !this.#removes(member, kind)), concerned = this.members.filter((member) => !exempt.includes(member))
    if (exempt.length > 0) this.#log({ level: 'info', message: `memory ${this.name}: ${kind} skipped ${exempt.length} member(s) that \`removes\` leaves out — ${namesOf(exempt)}` })
    const unable = concerned.filter((member) => !member[kind])
    if (unable.length === 0) return concerned
    throw new UnsupportedError(`Memory engine '${this.name}' cannot ${kind}: ${unable.length} of its ${this.members.length} member(s) hold user content and have no \`${kind}\` — ${namesOf(unable)}. `
      + 'Nothing was removed, deliberately: removing only the capable members would leave the rest of the blend holding the data you asked to remove, and report success. Remove those members through their own stores, or compose an engine whose members can all serve this verb. '
      + '(A member that `removes` leaves out is skipped instead of blocking the verb.)')
  }

  async relink(taskKey: string, which?: { scope?: string; kinds?: readonly string[] }, cancel?: Cancel): Promise<number> {
    const members = this.members.filter((member) => member.relink)
    if (members.length === 0) throw new UnsupportedError(`No member of memory engine '${this.name}' can re-link.`)
    let written = 0
    for (const member of members) {
      cancel?.signal?.throwIfAborted()
      written += await member.relink!(taskKey, which, cancel)
    }
    return written
  }

  /** A member that can't is named in `skipped`. One that goes by meaning keeps the vectors of the old model: remember its texts again. */
  async reindex(taskKey: string, scope?: string, cancel?: Cancel): Promise<ReindexResult> {
    const members = this.members.filter((member) => member.reindex)
    if (members.length === 0) throw new UnsupportedError(`No member of memory engine '${this.name}' can re-embed.`)
    const skipped = this.#skipping((member) => member.reindex !== undefined, 're-embed', 'any vectors it holds are still on the old model')
    let indexed = 0, failed = 0, resumed = 0
    for (const member of members) {
      cancel?.signal?.throwIfAborted()
      const result = await member.reindex!(taskKey, scope, cancel)
      indexed += result.indexed
      failed += result.failed
      resumed += result.resumed
    }
    return { indexed, failed, skipped, resumed }
  }

  /** Each line names its member. A member that can't be carried is named in `skipped`, and what it holds isn't written. */
  async export(taskKey: string, scope: string | undefined, write: (line: string) => void | Promise<void>, cancel?: Cancel): Promise<ExportResult> {
    if (isBlank(taskKey)) throw new ArgumentError('An export names a task that isn\'t blank.')
    const members = this.members.filter(isCarried)
    if (members.length === 0) throw new UnsupportedError(`No member of memory engine '${this.name}' can export.`)
    const skipped = this.#skipping(isCarried, 'export', 'nothing it holds is in the file')
    let exported = 0, links = 0
    for (const member of members) {
      cancel?.signal?.throwIfAborted()
      const result = await member.export!(taskKey, scope, write, cancel)
      exported += result.exported
      links += result.links
    }
    return { exported, links, skipped }
  }

  /**
   * Gives each line to the member it names. Nothing is imported if a line names none. Each member checks its own lines, so what an
   * earlier one imported stays if a later one refuses; import the corrected file again, which adds nothing twice.
   */
  async import(taskKey: string, scope: string | undefined, lines: Iterable<string> | AsyncIterable<string>, cancel?: Cancel): Promise<ImportResult> {
    if (isBlank(taskKey)) throw new ArgumentError('An import names a task that isn\'t blank.')
    const routed = new Map<MemoryEngine, PortableLine[]>()
    for (const line of await readPortable(lines, cancel)) {
      const member = this.members.find((one) => one.name === line.engine && isCarried(one))
      if (!member) throw refuseLine(line.number, `names engine '${line.engine}', which is not a member of '${this.name}' that can import (members: ${namesOf(this.members)})`)
      routed.set(member, [...routed.get(member) ?? [], line])
    }
    const result: ImportResult = { imported: 0, alreadyPresent: 0, links: 0, linksDropped: 0 }
    for (const [member, own] of routed) {
      cancel?.signal?.throwIfAborted()
      const { imported, alreadyPresent, links, linksDropped } = await member.import!(taskKey, scope, atTheirNumbers(own), cancel)
      result.imported += imported
      result.alreadyPresent += alreadyPresent
      result.links += links
      result.linksDropped += linksDropped
    }
    return result
  }

  #skipping(isAble: (member: MemoryEngine) => boolean, verb: string, so: string): string[] {
    const skipped = this.members.filter((member) => !isAble(member)).map(({ name }) => name)
    for (const name of skipped) this.#log({ level: 'warning', message: `memory engine ${this.name}: member ${name} cannot ${verb} and was skipped; ${so}` })
    return skipped
  }

  #owner(reference: MemoryRef): MemoryEngine {
    const owner = this.members.find(({ name }) => name === reference.engine)
    if (owner) return owner
    if (viewWith(this.views, reference)) {
      throw new UnsupportedError(`'${reference.engine}' is a read-only view of memory engine '${this.name}': it can be recalled and expanded, never written, linked, related, ended or confirmed through here.`)
    }
    throw new ArgumentRangeError(`No member of memory engine '${this.name}' is named '${reference.engine}'. Members: ${namesOf(this.members)}.`)
  }
}

const told = ({ items, ran }: ViewRecall): MemoryRecall => (items.length === 0 ? emptyRecall() : { items: items.map(({ item }) => item), ran })

/** Says of what a member returned and this composite cut that it was cut, and puts what is left first. */
function recut(candidates: readonly RecallCandidate[], offered: readonly MemoryItem[], limited: readonly MemoryItem[], items: readonly MemoryItem[]): RecallCandidate[] {
  const keysOf = (some: readonly MemoryItem[]) => new Set(some.map(({ reference }) => refKey(reference)))
  const wasOffered = keysOf(offered), isLimited = keysOf(limited), order = new Map([...keysOf(items)].map((key, i) => [key, i]))
  const placeOf = ({ reference }: RecallCandidate) => order.get(refKey(reference)) ?? Number.MAX_SAFE_INTEGER
  return candidates.map((candidate) => {
    const key = refKey(candidate.reference)
    if (candidate.outcome !== 'returned' || !wasOffered.has(key) || order.has(key)) return candidate
    return { ...candidate, outcome: isLimited.has(key) ? 'cut-by-budget' as const : 'cut-by-limit' as const }
  }).sort((a, b) => placeOf(a) - placeOf(b))
}

/** With blank lines between them, so that an error names the line of the whole file. */
function* atTheirNumbers(lines: readonly PortableLine[]): Generator<string> {
  let at = 0
  for (const { number, text } of lines) {
    for (; at < number - 1; at++) yield ''
    yield text
    at = number
  }
}

/** Several engines as one, which has every ability that any of them has. It refuses what none of them can do. */
export const compositeMemory = (name: string, members: readonly MemoryEngine[], options?: CompositeOptions): CompositeMemory => new CompositeMemory(name, members, options)
