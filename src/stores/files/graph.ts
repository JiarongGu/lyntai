// A graph in files: `graph/<engine>/<task>/<scope>/000001.md` for each entry, and beside them in `graph/<engine>/state` two journals,
// one with what retention goes by, links and subjects, and one of reviews. A recall appends to these and writes no entry anew.
//
// The line in the journal is what counts as done. Files that it can't rebuild, of new and restated entries, are written before it,
// and are taken back if it can't be written. Those that it can, of ended entries, are written after it, and again on the next start
// if that failed. Explicit graph batches also save the old wording of restatements until the journal has the new ordinal.
// Other writes can leave an entry restated after a crash. A new entry without a line is skipped with a warning.

import { readFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { compareOrdinal } from '../../core/keys.ts'
import type { GraphReceipt, Review, TypedLink } from '../../core/store.ts'
import { entryStore, GraphState, isSameRecord, newChange, ownMetadata, statesEnd } from '../graph-state.ts'
import type { Edge, EntryRecord, EntryState, EntryStoreAtOnce, GraphChange, Route, Row, TaskNote } from '../graph-state.ts'
import { Journal } from './journal.ts'
import { lineOf } from './lines.ts'
import type { Confirmed, Ended, GraphLine, Said } from './lines.ts'
import { nameOf, parseRecord, recordText, timeText, Unreadable } from './record.ts'
import type { RecordFields } from './record.ts'
import { deleteFile, deleteTemporary, foldersIn, idFile, isFile, isRefusal, numberedIds } from './root.ts'
import type { FileRoot } from './root.ts'

const stateFolder = 'state'
const pendingBatch = (folder: string) => join(folder, stateFolder, 'batch-undo.json')

interface EngineFiles {
  folder: string
  journal: Journal
  reviews: Journal
  engine?: string
  /** Lines about entries whose file is there and can't be read, so that they are whole again once it is repaired. */
  orphans: { text: string; ids: number[] }[]
}

/** A file that was written or deleted, with what it held if anything. */
interface Written { before?: Row | undefined; file: string }
type Lines = Map<EngineFiles, string[]>

/** What a transaction has yet to write. The graph has it already. */
interface Held {
  lines: Lines
  /** Entries as they were before it, or `undefined` for new ones. */
  before: Map<number, Row | undefined>
  reviews: { engine: string; reviews: Review[]; trims: boolean }[]
  reserved: number
  /** Whose lines were written. Absent until the writing begins. */
  landed?: Set<EngineFiles>
}

const keyOf = ({ from, to, kind }: TypedLink): string => `${from} ${to} ${kind}`
const hasSaid = ({ note, seen, derived }: Said): boolean => note !== undefined || seen !== undefined || derived !== undefined

/** The file of an entry. What it doesn't have is left out, except for metadata. */
const textOfEntry = (r: EntryRecord): string => recordText({
  id: r.id, engine: r.engine, task: r.taskKey, scope: r.scope, headline: r.headline, grade: r.grade, created: timeText(r.createdAt), metadata: r.metadata,
  ...(r.validFrom !== undefined && { validFrom: timeText(r.validFrom) }), ...(r.validTo !== undefined && { validTo: timeText(r.validTo) }),
  ...(r.supersededAt !== undefined && { supersededAt: timeText(r.supersededAt) }), ...(r.supersededBy !== undefined && { supersededBy: r.supersededBy }),
  ...(r.endedReason !== undefined && { endedReason: r.endedReason }), ...(r.revision > 0 && { revision: r.revision }), ...(r.recheck !== undefined && { recheck: r.recheck }),
  ...(r.confirmedAt !== undefined && { confirmedAt: timeText(r.confirmedAt) }), ...(r.occurrence !== undefined && { occurrence: r.occurrence }),
}, r.content)

function entryOfFile(fields: RecordFields, content: string): EntryRecord {
  const grade = fields.required('grade', 'string')
  if (grade !== 'associative' && grade !== 'authoritative') throw new Unreadable(`'${grade}' is not a grade`)
  return {
    id: fields.required('id', 'number'), engine: fields.required('engine', 'string'), taskKey: fields.required('task', 'string'), scope: fields.required('scope', 'string'), headline: fields.required('headline', 'string'), content, grade,
    createdAt: fields.required('created', 'time'), metadata: ownMetadata(fields.metadata('metadata')), validFrom: fields.time('validFrom'), validTo: fields.time('validTo'), supersededBy: fields.number('supersededBy'), supersededAt: fields.time('supersededAt'),
    endedReason: fields.string('endedReason'), revision: fields.number('revision') ?? 0, recheck: fields.string('recheck'), confirmedAt: fields.time('confirmedAt'), occurrence: fields.string('occurrence'),
  }
}

/** The lines from which the next start can bring the file of an entry up to date. */
const catchUpLines = ({ record }: Row): string[] => [
  ...(record.confirmedAt !== undefined ? [lineOf.confirmed({ ...record, confirmedAt: record.confirmedAt })] : []),
  ...(statesEnd(record) ? [lineOf.ended(record)] : []),
]

/** Whether an entry only ended or was confirmed, which these lines hold in full. An end that was taken back is in none of them. */
function isCaughtUpByLines(before: EntryRecord, after: EntryRecord): boolean {
  const { endedReason, supersededBy, supersededAt, validTo, confirmedAt, revision } = after
  if (!isSameRecord({ ...before, endedReason, supersededBy, supersededAt, validTo, confirmedAt, revision }, after)) return false
  return statesEnd(after) ? before.validTo === undefined || validTo !== undefined : !statesEnd(before) && confirmedAt !== before.confirmedAt
}

export class FileGraph {
  readonly #root: FileRoot
  readonly #folder: string
  readonly #floor: number
  readonly #now: (() => Date) | undefined
  readonly #byFolder = new Map<string, EngineFiles>()
  readonly #byEngine = new Map<string, EngineFiles>()
  /** Every file of an entry, in the order of their names. The last is written, and all are deleted with it. */
  readonly #files = new Map<number, string[]>()
  /** Entries whose file is there and couldn't be read. */
  readonly #unreadable = new Set<number>()
  /** Entries whose file is behind the journal. */
  readonly #stale = new Set<number>()
  #graph?: GraphState | undefined
  #held?: Held | undefined

  /** `floor` is how many lines a journal has at least before it is written anew. */
  constructor(root: FileRoot, { now, floor = 4096 }: { now?: (() => Date) | undefined; floor?: number } = {}) {
    this.#root = root
    this.#folder = root.join('graph')
    this.#now = now
    this.#floor = floor
  }

  store(): EntryStoreAtOnce {
    return entryStore({
      graph: () => this.#graph ??= this.#load(),
      commit: (change, engine, route) => this.#commit(change, engine, route),
      transaction: (work, batch) => this.#transaction(work, batch),
      close: () => this.#root.close(),
    })
  }

  // ——— reading ———

  /** Always the same for a folder, or what couldn't be read of its journal would be forgotten. */
  #filesIn(folder: string): EngineFiles {
    const journal = (name: string): Journal => new Journal(this.#root, join(folder, stateFolder, name), this.#floor)
    let files = this.#byFolder.get(folder)
    if (!files) this.#byFolder.set(folder, files = { folder, journal: journal('journal.jsonl'), reviews: journal('reviews.jsonl'), orphans: [] })
    return files
  }

  #load(): GraphState {
    for (const held of [this.#byFolder, this.#byEngine, this.#files, this.#unreadable, this.#stale]) held.clear()
    const change = newChange()
    // by the journal too: an entry has its state from the journal of its own engine, and never from a line elsewhere that names its ID
    const states = new Map<EngineFiles, Map<number, { state: EntryState; text: string }>>()
    const edges = new Map<string, { edge: Edge; text: string; files: EngineFiles }>()
    const said = new Map<string, { said: Said; text: string }>()
    const subjects = new Map<string, { engine: string; nodeId: number; subjects: string[]; text: string; files: EngineFiles }>()
    const reviews = new Map<number, Review>()
    const receipts = new Map<string, { engine: string; receipt: GraphReceipt }>()
    const notes = new Map<string, TaskNote>()
    const ends = new Map<number, Ended>()
    const confirmations = new Map<number, Confirmed>()
    const entries = new Map<number, { record: EntryRecord; file: string; files: EngineFiles }[]>()
    const onDisk = new Set<number>()
    let highest = this.#root.readHighWater(this.#folder)
    let highestReview = 0

    for (const folder of foldersIn(this.#folder)) {
      const files = this.#filesIn(folder)
      const own = new Map<number, { state: EntryState; text: string }>()
      states.set(files, own)
      const counted = new Set<string>()
      const take = (line: GraphLine, text: string): void => {
        switch (line.is) {
          case 'totals':
            change.totals.set(line.engine, line.totals)
            files.engine ??= line.engine
            counted.add(`totals ${line.engine}`)
            break
          case 'node':
            own.set(line.id, { state: line.state, text })
            counted.add(`node ${line.id}`)
            break
          case 'edge':
            edges.set(keyOf(line.edge), { edge: line.edge, text, files })
            counted.add(`edge ${keyOf(line.edge)}`)
            break
          case 'unedge':
            edges.delete(keyOf(line.link))
            said.delete(keyOf(line.link))
            counted.add(`edge ${keyOf(line.link)}`)
            break
          case 'said':
            said.set(keyOf(line.said), { said: line.said, text })
            counted.add(`said ${keyOf(line.said)}`)
            break
          case 'subjects':
            subjects.set(JSON.stringify([line.engine, line.nodeId]), { ...line, text, files })
            counted.add(`subjects ${line.nodeId} ${line.engine}`)
            break
          case 'receipt': {
            const key = JSON.stringify([line.engine, line.receipt.taskKey, line.receipt.key])
            receipts.set(key, line)
            counted.add(`receipt ${key}`)
            break
          }
          case 'note': {
            const key = JSON.stringify([line.note.engine, line.note.taskKey, line.note.name])
            notes.set(key, line.note)
            counted.add(`note ${key}`)
            break
          }
          case 'commit':
            for (const inner of line.lines) take(inner.line, inner.text)
            break
          case 'ended':
            if ((ends.get(line.ended.id)?.revision ?? -1) < line.ended.revision) ends.set(line.ended.id, line.ended)
            counted.add(`ended ${line.ended.id}`)
            break
          case 'confirmed':
            if ((confirmations.get(line.confirmed.id)?.revision ?? -1) < line.confirmed.revision) confirmations.set(line.confirmed.id, line.confirmed)
            counted.add(`confirmed ${line.confirmed.id}`)
        }
      }
      files.journal.load(take)
      files.journal.baseline = counted.size
      files.reviews.load((line) => { if (line.is === 'review') reviews.set(line.review.id, line.review) })
      files.engine ??= files.journal.engine ?? files.reviews.engine
      highest = Math.max(highest, files.journal.highest)
      highestReview = Math.max(highestReview, files.reviews.highest)

      const scopes = foldersIn(folder).filter((path) => basename(path) !== stateFolder).flatMap(foldersIn).sort(compareOrdinal)
      for (const scope of scopes) {
        for (const id of numberedIds(scope)) onDisk.add(id)
        for (const entry of this.#root.load(scope, (file, fields, body) => ({ record: entryOfFile(fields, body), file, files }))) {
          const held = entries.get(entry.record.id)
          if (held) held.push(entry)
          else entries.set(entry.record.id, [entry])
        }
      }
      // Each refresh advances the engine's ordinal. Its totals are in the very same commit as all the other changes.
      const pending = pendingBatch(folder)
      deleteTemporary(pending)
      if (isFile(pending)) {
        const undo = JSON.parse(readFileSync(pending, 'utf8')) as { engine: string; ordinal: number; records: string[] }
        if (undo.engine !== files.engine || !Number.isSafeInteger(undo.ordinal) || !Array.isArray(undo.records)) throw new Error('Invalid graph batch recovery data.')
        if ((change.totals.get(undo.engine)?.ordinal ?? 0) < undo.ordinal) {
          for (const text of undo.records) {
            const { fields, body } = parseRecord(text), original = entryOfFile(fields, body)
            // Only restore a file we actually read from this engine. Never take a path from the undo data.
            const entry = entries.get(original.id)?.filter(copy => copy.files === files).sort((a, b) => compareOrdinal(a.file, b.file)).at(-1)
            if (!entry || original.engine !== undo.engine || entry.record.engine !== undo.engine || original.taskKey !== entry.record.taskKey)
              throw new Error('Missing or mismatched graph entry during batch recovery.')
            this.#root.write(entry.file, text)
            entry.record = original
          }
        }
        deleteFile(pending)
      }
    }

    const live = new Set<number>()
    for (const [id, copies] of entries) {
      copies.sort((a, b) => compareOrdinal(a.file, b.file))
      const { record, file, files } = copies.at(-1)!
      const state = states.get(files)!.get(id)?.state
      if (!state) {
        this.#root.log({ level: 'warning', message: `skipping ${file}: its engine's journal holds no state for entry ${id}` })
        continue
      }
      // The line is newer than the file if it names a later revision. Both are judged by that of the file, since either can be alone.
      const [confirmed, ended] = [confirmations.get(id), ends.get(id)]
      let current = record
      if (confirmed && confirmed.revision > record.revision) current = { ...current, confirmedAt: confirmed.confirmedAt, revision: Math.max(current.revision, confirmed.revision) }
      if (ended && ended.revision > record.revision) {
        current = { ...current, endedReason: ended.endedReason, supersededBy: ended.supersededBy, supersededAt: ended.supersededAt, validTo: ended.validTo ?? current.validTo, revision: Math.max(current.revision, ended.revision) }
      }
      if (current !== record) this.#stale.add(id)
      change.rows.push({ after: { record: current, state } })
      this.#files.set(id, copies.map((copy) => copy.file))
      files.engine ??= record.engine
      live.add(id)
    }
    for (const id of onDisk) if (!entries.has(id)) this.#unreadable.add(id)

    for (const [files, own] of states) for (const [id, { text }] of own) if (!live.has(id)) files.orphans.push({ text, ids: [id] })
    for (const [key, { edge, text, files }] of edges) {
      const more = said.get(key)
      if (live.has(edge.from) && live.has(edge.to)) change.edges.push({ ...more?.said, ...edge })
      else files.orphans.push(...[text, ...(more ? [more.text] : [])].map((line) => ({ text: line, ids: [edge.from, edge.to] })))
    }
    for (const { engine, nodeId, subjects: list, text, files } of subjects.values()) {
      if (live.has(nodeId)) change.subjects.push({ engine, nodeId, subjects: list })
      else files.orphans.push({ text, ids: [nodeId] })
    }
    change.reviews = [...reviews.values()]
    change.notes = [...notes.values()].filter((note) => note.value !== undefined)

    const graph = new GraphState(this.#now)
    graph.apply(change)
    const unlanded = graph.restore(receipts.values())
    const named = [...states.values()].flatMap((own) => [...own.keys()]).concat([...onDisk], [...entries.keys()], [...edges.values()].flatMap(({ edge }) => [edge.from, edge.to]))
    graph.reserve(named.reduce((a, b) => Math.max(a, b), highest), highestReview)
    for (const files of this.#byFolder.values()) {
      files.orphans = files.orphans.filter((orphan) => this.#isWorthKeeping(orphan.ids, graph))
      if (files.engine !== undefined && !this.#byEngine.has(files.engine)) this.#byEngine.set(files.engine, files)
    }
    this.#catchUp(graph)
    // now, since a later write could bring the entry to the revision that such a receipt names
    for (const engine of new Set(unlanded.map((held) => held.engine))) this.#rewrite(this.#filesOf(engine), graph)
    return graph
  }

  /** A line without its entry matters only while the file of the entry is there and can't be read. */
  #isWorthKeeping(ids: readonly number[], graph: GraphState): boolean {
    return ids.some((id) => this.#unreadable.has(id)) && ids.every((id) => this.#unreadable.has(id) || graph.row(id) !== undefined)
  }

  // ——— writing ———

  /** The files of the engine that owns a record. */
  #filesOf(engine: string): EngineFiles {
    let files = this.#byEngine.get(engine)
    if (!files) {
      this.#byEngine.set(engine, files = this.#filesIn(join(this.#folder, nameOf(engine))))
      files.engine = engine
    }
    return files
  }

  #fileOf({ record }: Row): string {
    return this.#files.get(record.id)?.at(-1) ?? join(this.#filesOf(record.engine).folder, nameOf(record.taskKey), nameOf(record.scope), idFile(record.id))
  }

  #writeEntry(row: Row): void {
    this.#root.write(this.#fileOf(row), textOfEntry(row.record))
  }

  /**
   * The lines of a change, each for the journal of the engine that owns the record: rewriting one journal writes just what it held.
   * A receipt comes after what it is for, so a torn end never leaves it alone.
   */
  #linesOf(graph: GraphState, change: GraphChange, engine: string, ended: readonly Row[] = []): Lines {
    const lines: Lines = new Map()
    const add = (owner: string, line: string): void => addTo(lines, this.#filesOf(owner), [line])
    const ownerOf = ({ from }: TypedLink): string => graph.row(from)?.record.engine ?? engine
    for (const [owner, totals] of change.totals) add(owner, lineOf.totals(owner, totals))
    for (const { after } of change.rows) add(after.record.engine, lineOf.node(after.record.id, after.state))
    for (const edge of change.edges) {
      const { note, seen, derived } = graph.edge(edge) ?? {}
      add(ownerOf(edge), lineOf.edge(edge))
      if (edge.note !== note || edge.seen !== seen || edge.derived !== derived) add(ownerOf(edge), lineOf.said(edge))
    }
    for (const edge of change.removedEdges) add(ownerOf(edge), lineOf.unedge(edge))
    for (const { engine: owner, nodeId, subjects } of change.subjects) add(owner, lineOf.subjects(owner, nodeId, subjects))
    for (const { engine: owner, receipt } of change.receipts) add(owner, lineOf.receipt(owner, receipt))
    for (const note of change.notes) add(note.engine, lineOf.note(note))
    for (const { record } of ended) add(record.engine, lineOf.ended(record))
    return lines
  }

  /** `asOne` has each journal hold all of them or none after a crash. Lines of ends and confirmations need a journal of this version. */
  #append(graph: GraphState, lines: Lines, { asOne = false, hasEnds = false } = {}): EngineFiles[] {
    for (const [files, texts] of lines) {
      if (hasEnds) files.journal.raise(files.engine!, graph.highest)
      if (asOne) files.journal.appendAsOne(texts, files.engine!, graph.highest)
      else files.journal.append(texts, files.engine!, graph.highest)
    }
    return [...lines.keys()]
  }

  #rewriteGrown(graph: GraphState, files: Iterable<EngineFiles>): void {
    for (const one of files) if (one.journal.needsRewrite) this.#rewrite(one, graph)
  }

  /** Write a journal anew with what still counts. False if that wasn't possible and it holds all it held. */
  #rewrite(files: EngineFiles, graph: GraphState): boolean {
    const engine = files.engine!
    const rows = [...graph.rows()].filter((row) => row.record.engine === engine)
    const edges = rows.flatMap((row) => [...graph.edgesFrom(row.record.id)])
    files.orphans = files.orphans.filter((orphan) => this.#isWorthKeeping(orphan.ids, graph))
    return files.journal.rewrite([
      lineOf.totals(engine, graph.totals(engine)),
      ...rows.map((row) => lineOf.node(row.record.id, row.state)),
      ...edges.map(lineOf.edge), ...edges.filter(hasSaid).map(lineOf.said),
      ...Array.from(graph.subjectSets(engine), ({ nodeId, subjects }) => lineOf.subjects(engine, nodeId, subjects)),
      ...graph.receiptsOf(engine).map((receipt) => lineOf.receipt(engine, receipt)),
      ...graph.notesOf(engine).map(lineOf.note),
      ...rows.filter((row) => this.#stale.has(row.record.id)).flatMap(catchUpLines),
      ...files.orphans.map((orphan) => orphan.text),
    ], engine, graph.highest)
  }

  /** Write the files that are behind the journal. One that can't be written is tried again with the next, and on the next start. */
  #catchUp(graph: GraphState): void {
    for (const id of [...this.#stale]) {
      const row = graph.row(id)
      try {
        if (row) this.#writeEntry(row)
        this.#stale.delete(id)
      } catch (error) {
        if (!isRefusal(error)) throw error
        this.#root.log({ level: 'warning', message: `could not rewrite the file of entry ${id}; its end or confirmation stands in the journal and is retried`, error })
      }
    }
  }

  /** Put files back as they were before a write that failed. What went wrong with the write is what gets reported. */
  #takeBack(written: readonly Written[]): void {
    for (const { before, file } of written.toReversed()) {
      try {
        if (before) this.#root.write(file, textOfEntry(before.record))
        else deleteFile(file)
      } catch (error) {
        if (!isRefusal(error)) throw error
        this.#root.log({ level: 'warning', message: `could not take back ${file} after its write failed`, error })
      }
    }
  }

  #commit(change: GraphChange, engine: string, route: Route): void {
    const graph = this.#graph!
    if (this.#held) return this.#hold(graph, change, engine)
    switch (route) {
      case 'lines': {
        const files = this.#append(graph, this.#linesOf(graph, change, engine))
        graph.apply(change)
        this.#rewriteGrown(graph, files)
        break
      }
      case 'entries':
        if (change.rows.length > 0) this.#commitEntries(graph, change, engine, change.rows, [])
        break
      case 'succession':
        if (change.rows.length > 0) this.#commitEntries(graph, change, engine, change.rows.slice(0, 1), change.rows.slice(1).map(({ after }) => after))
        break
      case 'ends': {
        const ended = change.rows.map(({ after }) => after)
        if (ended.length > 0) this.#finish(graph, change, this.#append(graph, this.#linesOf(graph, newChange(), engine, ended), { asOne: true, hasEnds: true }), ended)
        break
      }
      case 'record':
        for (const { after } of change.rows) this.#writeEntry(after)
        graph.apply(change)
        break
      case 'end':
      case 'confirmation':
        if (change.receipts.length > 0) this.#commitWithReceipt(graph, change, engine, route === 'end')
        break
      case 'removal':
        this.#remove(graph, change, engine)
        break
      case 'reviews':
        if (change.reviews.length === 0) break
        this.#writeReviews(graph, engine, change.reviews)
        graph.apply(change)
        if (change.trimmedReviews.length > 0) this.#trimReviews(graph, engine)
        break
      case 'reserve':
        this.#root.writeHighWater(this.#folder, change.reserved!)
        graph.apply(change)
    }
  }

  /** Files of new and restated entries, then the line, then the files of those that it ends. */
  #commitEntries(graph: GraphState, change: GraphChange, engine: string, entries: GraphChange['rows'], ended: readonly Row[]): void {
    const written: Written[] = []
    let files: EngineFiles[]
    try {
      for (const { before, after } of entries) {
        if (before?.record === after.record) continue
        this.#writeEntry(after)
        written.push({ before, file: this.#fileOf(after) })
      }
      files = this.#append(graph, this.#linesOf(graph, change, engine, ended), { asOne: true, hasEnds: ended.length > 0 })
    } catch (error) {
      this.#takeBack(written)
      // one that couldn't be taken back still has the ID, and the next start sets it aside
      for (const { after } of entries) graph.reserve(after.record.id)
      throw error
    }
    for (const { before, after } of entries) if (!before) this.#files.set(after.record.id, [this.#fileOf(after)])
    this.#finish(graph, change, files, ended)
  }

  /** After the line that holds these ends. */
  #finish(graph: GraphState, change: GraphChange, files: EngineFiles[], ended: readonly Row[]): void {
    graph.apply(change)
    for (const { record } of ended) this.#stale.add(record.id)
    this.#catchUp(graph)
    this.#rewriteGrown(graph, files)
  }

  /**
   * An end or a confirmation with a key: the file, as without one, and then one line with the effect and the receipt. If the line
   * fails and may be in the journal all the same, it is removed by a rewrite. If that isn't possible either, the entry keeps the
   * effect without the receipt, so that no receipt ever answers for an effect the entry lacks. The call fails in either case.
   */
  #commitWithReceipt(graph: GraphState, change: GraphChange, engine: string, isEnd: boolean): void {
    const written: Written[] = []
    let files: EngineFiles[]
    try {
      for (const { before, after } of change.rows) {
        this.#writeEntry(after)
        written.push({ before, file: this.#fileOf(after) })
      }
      const effects = change.rows.map(({ after: { record } }) => (isEnd ? lineOf.ended(record) : lineOf.confirmed({ ...record, confirmedAt: record.confirmedAt! })))
      const lines = this.#linesOf(graph, { ...newChange(), receipts: change.receipts }, engine)
      addTo(lines, this.#filesOf(engine), effects)
      files = this.#append(graph, lines, { asOne: true, hasEnds: true })
    } catch (error) {
      const own = this.#filesOf(engine)
      if (written.length > 0 && own.journal.isStray && !this.#rewrite(own, graph)) graph.apply({ ...change, receipts: [] })
      else this.#takeBack(written)
      throw error
    }
    graph.apply(change)
    this.#rewriteGrown(graph, files)
  }

  /** The files first and one entry at a time, so that one whose file can't be deleted is still there and doesn't come back later. No line tells of it. */
  #remove(graph: GraphState, change: GraphChange, engine: string): void {
    for (const id of change.removed) {
      for (const file of this.#files.get(id) ?? []) deleteFile(file)
      this.#files.delete(id)
      graph.apply(graph.planRemove([id]))
    }
    if (change.notes.length > 0) this.#commit({ ...newChange(), notes: change.notes }, engine, 'lines')
  }

  #writeReviews(graph: GraphState, engine: string, reviews: readonly Review[]): void {
    this.#filesOf(engine).reviews.append(reviews.map(lineOf.review), engine, graph.highestReview)
  }

  #trimReviews(graph: GraphState, engine: string): void {
    this.#filesOf(engine).reviews.rewrite(graph.reviewsOf(engine).map(lineOf.review), engine, graph.highestReview)
  }

  // ——— several changes as one ———

  /** The graph takes each change at once, and the disk all of them at the end. */
  #transaction<T>(work: () => T, batch = false): T {
    const graph = this.#graph ??= this.#load()
    const outer = this.#held
    if (outer) {
      const held = this.#held = { ...outer, lines: new Map(Array.from(outer.lines, ([files, lines]) => [files, [...lines]])), before: new Map(outer.before), reviews: [...outer.reviews] }
      try {
        const result = graph.attempt(work)
        Object.assign(outer, held)
        return result
      } finally {
        this.#held = outer
      }
    }
    const held: Held = this.#held = { lines: new Map(), before: new Map(), reviews: [], reserved: 0 }
    let pending: string | undefined
    let result: T
    try {
      result = graph.attempt(() => {
        const made = work()
        if (batch) pending = this.#saveRestatements(graph, held)
        this.#writeHeld(graph, held)
        return made
      })
    } catch (error) {
      // Recheck the files against the journal before accepting more work, even if taking a file back failed.
      if (pending) this.#graph = undefined
      if (held.landed) {
        // An ID may be that of a file that couldn't be taken back. What landed in a journal is removed by writing it anew.
        for (const [id, before] of held.before) if (!before) graph.reserve(id)
        for (const files of held.lines.keys()) if (held.landed.has(files) || files.journal.isStray) this.#rewrite(files, graph)
      }
      throw error
    } finally {
      this.#held = undefined
    }
    // the lines are there, so nothing after them can undo it
    if (pending) {
      try { deleteFile(pending) } catch (error) {
        this.#graph = undefined
        this.#root.log({ level: 'warning', message: 'Could not remove graph batch recovery data. Retrying on load.', error })
      }
    }
    this.#catchUp(graph)
    this.#rewriteGrown(graph, held.lines.keys())
    this.#writeHeldReviews(graph, held)
    return result
  }

  #saveRestatements(graph: GraphState, held: Held): string | undefined {
    const records: string[] = []
    let engine: string | undefined
    for (const [id, before] of held.before) {
      if (!before) continue
      const after = graph.row(id)
      if (!after || isSameRecord(before.record, after.record) || isCaughtUpByLines(before.record, after.record)) continue
      engine = before.record.engine
      records.push(textOfEntry(before.record))
    }
    if (engine === undefined) return
    const path = pendingBatch(this.#filesOf(engine).folder)
    this.#root.write(path, JSON.stringify({ engine, ordinal: graph.totals(engine).ordinal, records }))
    return path
  }

  #hold(graph: GraphState, change: GraphChange, engine: string): void {
    const held = this.#held!
    for (const { before, after } of change.rows) if (!held.before.has(after.record.id)) held.before.set(after.record.id, before)
    for (const id of change.removed) if (!held.before.has(id)) held.before.set(id, graph.row(id))
    const lines = this.#linesOf(graph, { ...change, rows: change.rows.filter(({ before, after }) => before?.state !== after.state) }, engine)
    for (const [files, texts] of lines) addTo(held.lines, files, texts)
    if (change.reviews.length > 0) held.reviews.push({ engine, reviews: change.reviews, trims: change.trimmedReviews.length > 0 })
    held.reserved = Math.max(held.reserved, change.reserved ?? 0)
    graph.apply(change)
  }

  /** Files that the lines can't rebuild, then what is deleted, then one line for each journal. The other files follow. */
  #writeHeld(graph: GraphState, held: Held): void {
    const landed = held.landed = new Set<EngineFiles>()
    const written: Written[] = []
    const late: Row[] = []
    const deleted: Row[] = []
    try {
      for (const [id, before] of held.before) {
        const row = graph.row(id)
        if (!row) {
          if (before) deleted.push(before)
        } else if (before && isCaughtUpByLines(before.record, row.record)) late.push(row)
        else if (!before || !isSameRecord(before.record, row.record)) {
          this.#writeEntry(row)
          written.push({ before, file: this.#fileOf(row) })
        }
      }
      for (const row of deleted) {
        written.push({ before: row, file: this.#fileOf(row) })
        for (const file of this.#files.get(row.record.id) ?? []) deleteFile(file)
      }
      if (held.reserved > 0) this.#root.writeHighWater(this.#folder, held.reserved)
      const withEnds = new Set(late.map((row) => this.#filesOf(row.record.engine)))
      for (const row of late) addTo(held.lines, this.#filesOf(row.record.engine), catchUpLines(row))
      for (const [files, lines] of held.lines) {
        this.#append(graph, new Map([[files, lines]]), { asOne: true, hasEnds: withEnds.has(files) })
        landed.add(files)
      }
    } catch (error) {
      this.#takeBack(written)
      throw error
    }
    for (const [id, before] of held.before) {
      const row = graph.row(id)
      if (!row) this.#files.delete(id)
      else if (!before) this.#files.set(id, [this.#fileOf(row)])
    }
    for (const { record } of late) this.#stale.add(record.id)
  }

  /** A log that can't be written costs nothing else. */
  #writeHeldReviews(graph: GraphState, { reviews }: Held): void {
    for (const { engine, reviews: some, trims } of reviews) {
      try {
        this.#writeReviews(graph, engine, some)
        if (trims) this.#trimReviews(graph, engine)
      } catch (error) {
        if (!isRefusal(error)) throw error
        this.#root.log({ level: 'warning', message: `could not write the reviews of engine '${engine}'`, error })
      }
    }
  }
}

function addTo(lines: Lines, files: EngineFiles, texts: readonly string[]): void {
  const held = lines.get(files)
  if (held) for (const text of texts) held.push(text)
  else lines.set(files, [...texts])
}
