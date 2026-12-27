import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { Tick } from './decay.ts'
import type { Claim } from './claims.ts'
import { dreamKinds, heardIn, keptAs, listIn, metadataIn, overIn, partsIn, sha256, theirsIn, unsaidIn, wordsBeside } from './notes.ts'
import { placesReserved } from './ranking.ts'
import { indexOf, indexPairs, insist, isReadOnly, openDatabase, ownOf, scrubs, type Standing } from './schema.ts'
import { bare, narrow, pairsAsked, shortIn, waysToWrite, wordsIn } from './search-terms.ts'
import type { Grade, Validity } from './types.ts'

const ties = 'FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1'
/** Which dream wrote an entry. */
function dreamOf(id: string): string { return `(SELECT w.dream FROM lyntai_memory_dreamt w WHERE w.id = ${id})` }
/** What a dream has noted of an entry it wrote, by the row that has it. */
const noteOf = (row: string, key: string): string => `CASE WHEN ${dreamOf(`${row}.id`)} IS NOT NULL THEN json_extract(${row}.metadata, '$."${key}"') END`
/** What an entry itself says. */
const itself = `n.id, n.task_key, n.scope, n.headline, n.content, n.occurrence, n.grade, n.metadata, n.stability, n.salience,
  n.valid_from, n.valid_to, n.superseded_by, n.superseded_at, n.ended_reason, n.revision,
  n.entry_kind, n.standing, n.days, n.recheck, n.confirmed_at, n.created_at, ${dreamOf('n.id')} AS dream`
const columns = `${itself},
  p.position - n.last_recalled_position AS age,
  (SELECT COUNT(*) ${ties}) AS degree,
  (SELECT COALESCE(SUM(e.weight), 0) ${ties}) AS strength,
  (SELECT COALESCE(p.position - MAX(e.strengthened_position), 0) ${ties}) AS strength_age`
const inTask = 'n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)'
/** What one reading is about: the entries among the items, or those of one kind; or the other words these are found by. */
const inQuestion = 'n.standing IS @standing AND (@kind IS NULL OR n.entry_kind = @kind)'
/** The same among what is kept for the memory itself: words an entry is found by, what a dream read, and the place of what is gone. */
const inOwn = inTask.replace('@engine', '@own')
/** Either. */
const known = 'n.engine IN (@engine, @own)'
/** The entries of these numbers. What else is asked of them has a `+` before the engine: SQLite would go by its index otherwise, through all there are, to come by a few. */
const byIds = 'n.id IN (SELECT value FROM json_each(@ids))'
/** As good as over, for telling how common a word is. */
const isOver = '(n.superseded_at IS NOT NULL OR n.valid_to IS NOT NULL)'
/** Neither made nor noted by a dream; what one put in the place of the originals counts as one of them. */
const undreamt = `COALESCE(n.entry_kind, '') NOT IN ('${dreamKinds.join(`', '`)}')`
/** Written by a dream, wherever it stands. */
const dreamt = 'EXISTS (SELECT 1 FROM lyntai_memory_dreamt w WHERE w.id = n.id)'
const latest = 'n.salience DESC, n.last_recalled_position DESC, n.id DESC'
const position = '(SELECT position FROM lyntai_memory_position WHERE engine = @engine)'

/** The kinds of tie the memory itself writes: the order of writing, what a dream connected, and what it can tell of two entries by itself. */
export const orderKinds = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread']
/** Those it tells by the words of the two, which say nothing any more once these are gone. */
const alikeKinds = ['recalled-with', 'resembles', 'shares-subject']
export const ownKinds = [...orderKinds, ...alikeKinds, 'dreamt', 'comes-from', 'led-to', 'builds-on']

const grades: Record<Grade, number> = { associative: 1, authoritative: 2 }

export interface Node {
  id: number
  taskKey: string
  scope: string
  headline: string
  content: string
  occurrence?: string
  grade: Grade
  metadata?: Record<string, string>
  stability: number
  salience: number
  age: number
  degree: number
  strength: number
  strengthAge: number
  validity?: Validity
  revision: number
  /** The word its writer has for it. */
  kind?: string
  /** Nothing for one that stands among the items. */
  standing?: Standing
  days?: string[]
  recheck?: string
  raised?: Date
  written: Date
}

export interface Seed extends Node {
  relevance: number
  /** False for an entry that came without matching: an authoritative one, or one only a subject brought. */
  matched: boolean
  /** How much of the query's words it holds, a rare one counting for more. Only for comparing what one query found. */
  wordWeight?: number
}

/** That an entry matches, by its number: `exact` where it is authoritative. */
export interface Hit extends Pick<Seed, 'id' | 'matched'> {
  exact: boolean
  wordWeight: number
}

export interface Neighbour extends Node {
  from: number
  /** What ties it. */
  tie: string
  weight: number
  tieAge: number
}

/** What a reading is about: the entries among the items, or those of a kind; or the other words these are found by. `little` where a word counts though many hold it. */
export interface About {
  kind?: string
  cues?: boolean
  little?: boolean
}

/** What makes two writes one entry, as long as they speak of the same time. */
export interface Identity {
  taskKey: string
  scope: string
  content: string
  occurrence?: string
  kind?: string
}

export interface NodeWrite extends Identity {
  standing?: Standing
  days?: string[]
  recheck?: string
  headline?: string
  derivedHeadline: string
  grade?: Grade
  metadata?: Record<string, string>
  validFrom?: Date
  /** Where it starts if neither the write nor the stored entry says. */
  validFromIfUnset?: Date
  validTo?: Date
  now: Date
  tick: Tick
  /** How long ago it was last used, as if it had been there already. 0 when left out. */
  age?: number
}

export interface Tie {
  from: number
  to: number
  kind: string
  weight?: number
  /** Whether it counts among the ties that keep an entry remembered. True when left out. */
  connects?: boolean
  /** Whether writing it again adds to its weight. False when left out. */
  adds?: boolean
}

/** What tells whether an entry holds, as it stands in the file, and what its dream noted of it. */
export interface Held {
  id: number
  /** Its words are deleted, and only its place is there. */
  gone: boolean
  kind?: string
  metadata: Record<string, string>
  validFrom?: string
  supersededBy?: number
  supersededAt?: string
  endedReason?: string
  validTo?: string
}

/** Something an entry came from, or what tells it now where its words are gone; since when that held, and how it ended. */
export interface Source {
  id: number
  from?: Date
  end?: Date
  by?: number
  /** What had taken its place when the entry was written from it: nothing where it had ended otherwise, missing where it had not. */
  known?: number | null
  /** Whether a dream wrote what came from it, and so of what held then. */
  dreamt: boolean
  /** Whether what a dream was told of it is said otherwise since. */
  anew?: boolean
}

/** As much of an entry as is needed to choose among many. */
export interface Outline {
  id: number
  text: string
  metadata?: Record<string, string>
  written: Date
}

type Row = Record<string, any>

/** Up to this many bytes a file is written anew by a copy in memory. Of a larger one SQLite puts the copy into the system's temporary folder. */
const copiedInMemory = 100 * 2 ** 20
/** Which tables are not the memory's own. */
const ofOthers = "name NOT GLOB 'lyntai_memory_*' AND name NOT GLOB 'sqlite_*'"
/** Whether it is SQLite that would not: since another process has the file, or there is no room. Then nothing was done, and the file is sound. */
const isRefusal = (error: unknown): boolean => (error as { code?: string }).code === 'ERR_SQLITE_ERROR'

export class Store {
  readonly #db: DatabaseSync
  readonly #completeFile: (anew?: boolean) => void
  /** Up to which writing of others the file has been looked at for what these leave undone. Nothing where that came to nothing. */
  #seen: number | undefined
  readonly #engine: string
  readonly #statements = new Map<string, StatementSync>()
  /** What was found last by looking at every text. */
  #lately?: { key: string; found: [id: number, score: number][] }
  readonly #beside: Map<string, boolean>
  #isUntidy = false

  /** `beside` says of some kinds whether they stand beside the items. */
  constructor(path: string, engine: string, beside: Map<string, boolean>) {
    const { database, catchUp } = openDatabase(path)
    this.#db = database
    this.#completeFile = catchUp
    this.#engine = engine
    this.#beside = beside
    try {
      this.#seen = this.#version()
      for (const kind of beside.keys()) this.#arrange(kind)
    } catch (error) {
      this.#db.close()
      throw error
    }
  }

  /**
   * Closes the file, and scrubs it before that if something was forgotten in it, by whichever process, and `may` says so by its size. Not where others
   * have tables in it: nobody knows how much there is of them.
   */
  close(may: (bytes: number) => boolean): void {
    try {
      const owed = this.#db.isOpen ? this.#forgettings() : undefined
      if (owed && owed.forgotten > owed.scrubbed && !this.#get(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND ${ofOthers} LIMIT 1`, {}) && may(this.#bytes())) {
        // who closes is about to go, and waits for others no longer than a second: what is not done now is done another time
        this.#db.exec('PRAGMA busy_timeout = 1000')
        this.#writeAnew()
        this.#crossOut(owed.forgotten)
      }
    } catch (error) {
      if (!isRefusal(error)) throw error
    } finally {
      this.#db.close()
    }
  }

  /** Scrubs the file of what was forgotten in it, whoever else has tables there, and the log beside it. False when that could not be done now. */
  scrub(): boolean {
    const owed = this.#forgettings()
    if (!owed) return true
    try {
      if (owed.forgotten > owed.scrubbed) {
        // a primary key that has an index is not the number of the row
        const loose = this.#get(`SELECT name FROM pragma_table_list t WHERE schema = 'main' AND type = 'table' AND wr = 0 AND ${ofOthers}
          AND (NOT EXISTS (SELECT 1 FROM pragma_table_info(t.name) WHERE pk > 0) OR EXISTS (SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk')) LIMIT 1`, {})
        if (loose) throw new Error(`the rows of table '${loose.name}' have no INTEGER PRIMARY KEY and may get other numbers when the file is written anew; if nothing goes by these, run VACUUM yourself`)
        this.#writeAnew()
        this.#crossOut(owed.forgotten)
      }
      // Whoever closes the file last deletes the log, but until then it holds what was written before. SQLite waits here for those who read, but not for one
      // who tidies the log as well, as every thread that writes does now and then.
      this.#db.exec('PRAGMA busy_timeout = 100')
      return insist(() => !this.#get('PRAGMA wal_checkpoint(TRUNCATE)', {})!.busy)
    } catch (error) {
      if (!isRefusal(error) || isReadOnly(error)) throw error
      return false
    } finally {
      this.#db.exec('PRAGMA busy_timeout = 5000')
    }
  }

  /** How often something was forgotten in the file, and up to which of these times it has been scrubbed. Nothing where that never was, or in no file. */
  #forgettings(): { forgotten: number; scrubbed: number } | undefined {
    const has = (table: string) => this.#get('SELECT 1 FROM sqlite_master WHERE name = @table', { table }) !== undefined
    if (this.#db.location() === null || !has('lyntai_memory_scrub')) return undefined
    const byOthers = has('lyntai_memory_scrub_mark') ? '(SELECT forgotten FROM lyntai_memory_scrub_mark WHERE rowid = 1)' : 'NULL'
    return this.#get(`SELECT forgotten, MAX(scrubbed, COALESCE(${byOthers}, 0)) AS scrubbed FROM lyntai_memory_scrub`, {}) as { forgotten: number; scrubbed: number } | undefined
  }

  #crossOut(forgotten: number): void {
    this.#run('UPDATE lyntai_memory_scrub SET scrubbed = MAX(scrubbed, @forgotten)', { forgotten })
  }

  #bytes(): number {
    return this.#get('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size', {})!.bytes
  }

  /**
   * SQLite overwrites what is deleted, but not the copy that a row leaves on its page when it is moved to another. A file written anew has none. To wipe
   * those pages alone would be faster, but SQLite gives no way to them, and what is written past its log can cost a page of the memory when the power fails.
   */
  #writeAnew(): void {
    this.#db.exec(`PRAGMA temp_store = ${this.#bytes() > copiedInMemory ? 'FILE' : 'MEMORY'}; VACUUM`)
  }

  /** Is another once another connection has written to the file. */
  #version(): number {
    return this.#get('SELECT data_version AS version FROM pragma_data_version', {})!.version
  }

  /**
   * Begins to read or to write. What was worked out when the file was opened is so again, once somebody else has written to it: for who writes when the file is theirs, or
   * an entry could have come of which nobody noted yet that a dream wrote it; and for who reads for the very state that is read.
   */
  #begin(isRead: boolean): void {
    for (let tries = 1; isRead; tries++) {
      this.#catchUp()
      this.#db.exec('BEGIN')
      this.#get('SELECT 1 FROM main.lyntai_memory_position LIMIT 1', {})
      // where others write without a pause, or keep the file, it is read as it is
      if (this.#version() === this.#seen || tries === 5) return
      this.#db.exec('ROLLBACK')
    }
    this.#db.exec('BEGIN IMMEDIATE')
    // SQLite lets a write begin in a file that is opened for reading alone, and refuses the first change: so it does with this one, which is none
    this.#db.exec('DELETE FROM main.lyntai_memory_position WHERE 0')
    const version = this.#version()
    if (version !== this.#seen) this.#completeFile(this.#seen === undefined), this.#seen = version
  }

  /** What others left undone is done now, if that can be without waiting. */
  #catchUp(): void {
    const version = this.#version()
    if (version === this.#seen) return
    const { timeout } = this.#get('SELECT timeout FROM pragma_busy_timeout', {})!
    this.#db.exec('PRAGMA busy_timeout = 0')
    try {
      this.#completeFile(this.#seen === undefined)
      this.#seen = version
    } catch (error) {
      if (!isRefusal(error)) throw error
    } finally {
      this.#db.exec(`PRAGMA busy_timeout = ${timeout}`)
    }
  }

  /** Is another once anything was written, here or by another process. */
  stamp(): string {
    const { version, changes } = this.#get('SELECT data_version AS version, total_changes() AS changes FROM pragma_data_version', {})!
    return `${version}/${changes}`
  }

  /** Runs `work` over one state of the file, whatever another process does meanwhile. Waits for nobody. */
  reading<T>(work: () => T): T {
    return this.transaction(work, true)
  }

  /** Runs what can be done without, whole or not at all: not when the file is closed, or stays locked for longer than `wait`. */
  attempt<T>(work: () => T, wait = 5000): T | undefined {
    if (!this.#db.isOpen) return undefined
    this.#db.exec(`PRAGMA busy_timeout = ${wait}`)
    try {
      return this.transaction(work)
    } catch (error) {
      if (!isRefusal(error)) throw error
      return undefined
    } finally {
      this.#db.exec('PRAGMA busy_timeout = 5000')
    }
  }

  /** Runs `work` whole or not at all. */
  transaction<T>(work: () => T, isRead = false): T {
    const seen = this.#seen
    try {
      this.#begin(isRead)
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      if (!isRead && this.#seen !== seen) this.#seen = undefined
      throw error
    }
  }

  /**
   * Where the entries of a kind stand: where the application says, else where those in the file do, so that a tool that opens the file
   * without saying anything does not mix them up. Else among the items, but for what a dream noted of two entries.
   */
  standingOf(kind: string | undefined): 'beside' | undefined {
    if (kind === undefined) return undefined
    const said = this.#beside.get(kind)
    if (said !== undefined) return said ? 'beside' : undefined
    const held = this.#get(`SELECT n.standing FROM lyntai_memory_node n WHERE n.engine = @engine AND n.entry_kind = @kind LIMIT 1`, { kind })
    return held ? held.standing ?? undefined : kind === 'dream-note' ? 'beside' : undefined
  }

  /** Moves the entries of a kind to where the application now says they stand. */
  #arrange(kind: string): void {
    const standing = this.standingOf(kind), values = { kind, standing, cue: cueOf(standing) }
    const strays = `${known} AND n.entry_kind = @kind AND n.standing IS NOT CASE n.engine WHEN @own THEN @cue ELSE @standing END`
    if (!this.#get(`SELECT 1 FROM lyntai_memory_node n WHERE ${strays} LIMIT 1`, values)) return
    try {
      this.transaction(() => {
        const moved = this.#all(`UPDATE lyntai_memory_node AS n SET standing = CASE engine WHEN @own THEN @cue ELSE @standing END WHERE ${strays} RETURNING id`, values)
        for (const { id } of moved) indexPairs(this.#db, id)
      })
    } catch (error) {
      if (!isReadOnly(error)) throw error
      throw new Error(`in this file what is of kind '${kind}' stands ${standing ? 'among' : 'beside'} the items, and it is opened for reading alone; leave the kind out of 'beside', or open the file once for writing with it`)
    }
  }

  /** The kinds of a task that stand beside the items. */
  besideKinds(taskKey: string): string[] {
    const next = (after: string) => `SELECT MIN(entry_kind) FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND standing = 'beside'${after}`
    return this.#all(`WITH RECURSIVE k(kind) AS (${next('')} UNION ALL SELECT (${next(' AND entry_kind > k.kind')}) FROM k WHERE k.kind IS NOT NULL)
      SELECT kind FROM k WHERE kind IS NOT NULL`, { taskKey }).map((row) => row.kind)
  }

  /** Whether a task has other words to find these entries by. */
  hasCues(taskKey: string, kind: string | undefined): boolean {
    return this.#get(`SELECT 1 FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey AND standing = @cue LIMIT 1`,
      { taskKey, cue: cueOf(this.standingOf(kind)) }) !== undefined
  }

  /** The values that `inQuestion` goes by, and among which rows. */
  #about({ kind, cues = false, little }: About): About & { standing?: Standing } {
    const standing = this.standingOf(kind)
    return { kind, cues, little, standing: cues ? cueOf(standing) : standing }
  }

  /** Stores an entry, or refreshes the one held: what the write states replaces, what it leaves out stays. */
  keep(write: NodeWrite, held: number | undefined): number {
    const id = this.#keep(write, held)
    if (held === undefined || write.headline !== undefined) indexPairs(this.#db, id)
    return id
  }

  #keep(write: NodeWrite, held: number | undefined): number {
    this.#run(`INSERT INTO lyntai_memory_position (engine, position) VALUES (@engine, @advance)
      ON CONFLICT (engine) DO UPDATE SET position = position + @advance`, { advance: write.tick.advance })
    const values = {
      id: held,
      taskKey: write.taskKey,
      scope: write.scope,
      headline: write.headline,
      derivedHeadline: write.derivedHeadline,
      content: write.content,
      hash: hashOf(write),
      occurrence: write.occurrence,
      grade: write.grade && grades[write.grade],
      metadata: metadataText(write.metadata),
      states: Number(write.metadata !== undefined),
      now: timeText(write.now),
      stability: write.tick.stability,
      kind: write.kind,
      standing: write.standing,
      days: write.days?.join(' '),
      recheck: write.recheck,
      validFrom: timeText(write.validFrom),
      validFromIfUnset: timeText(write.validFromIfUnset),
      validTo: timeText(write.validTo),
      age: write.age ?? 0,
    }
    if (held === undefined) {
      const engine = engineOf(write.standing)
      // the entry last begun has the key of the words, and one before it makes way
      this.#run(`UPDATE lyntai_memory_node SET content_hash = content_hash || '#' || id
        WHERE engine = ${engine} AND task_key = @taskKey AND scope = @scope AND content_hash = @hash`, values)
      const { id } = this.#get(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, occurrence, grade,
          metadata, created_at, written_at, last_recalled_position, stability, valid_from, valid_to, entry_kind, standing, days, recheck)
        VALUES (${engine}, @taskKey, @scope, COALESCE(@headline, @derivedHeadline), @content, @hash, @occurrence, COALESCE(@grade, 1),
          @metadata, @now, @now, ${position} - @age, @stability, COALESCE(@validFrom, @validFromIfUnset), @validTo, @kind, @standing, @days, @recheck)
        RETURNING id`, values)!
      // no application can write this, for a key of its own is kept under another name
      if (write.metadata?.['dream.id'] !== undefined) this.#run('INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (@id, @dream)', { id, dream: Number(write.metadata['dream.id']) })
      return id
    }
    // an entry that was ended keeps the time it held
    const validFrom = 'CASE WHEN ended_reason IS NULL THEN COALESCE(@validFrom, valid_from, @validFromIfUnset) ELSE valid_from END'
    const validTo = 'CASE WHEN ended_reason IS NULL THEN COALESCE(@validTo, valid_to) ELSE valid_to END'
    this.#run(`UPDATE lyntai_memory_node SET
        last_recalled_position = ${position},
        headline = COALESCE(@headline, headline),
        grade = COALESCE(@grade, grade),
        metadata = ${stated},
        written_at = @now,
        days = COALESCE(@days, days),
        valid_from = ${validFrom},
        valid_to = ${validTo},
        recheck = COALESCE(@recheck, recheck),
        revision = revision + (COALESCE(@headline, headline) IS NOT headline OR COALESCE(@grade, grade) IS NOT grade
          OR COALESCE(@recheck, recheck) IS NOT recheck OR ${stated} IS NOT metadata OR ${validFrom} IS NOT valid_from OR ${validTo} IS NOT valid_to)
      WHERE id = @id`, values)
    return held
  }

  /** Writes what is said beside the words of an entry, and nothing of how fresh it is; and which happening of these words it is, if that is another now. */
  amend(id: number, { headline, grade, metadata, days, now }: Pick<NodeWrite, 'headline' | 'grade' | 'metadata' | 'days' | 'now'>, identity?: Identity): void {
    this.#run(`UPDATE lyntai_memory_node SET headline = COALESCE(@headline, headline), grade = COALESCE(@grade, grade), metadata = ${stated},
        days = COALESCE(@days, days), written_at = @now, content_hash = COALESCE(@hash, content_hash), occurrence = CASE WHEN @hash IS NULL THEN occurrence ELSE @occurrence END,
        revision = revision + (COALESCE(@headline, headline) IS NOT headline OR COALESCE(@grade, grade) IS NOT grade OR ${stated} IS NOT metadata)
      WHERE id = @id AND engine = @engine`, {
      id, headline, grade: grade && grades[grade], metadata: metadataText(metadata), states: Number(metadata !== undefined), days: days?.join(' '), now: timeText(now), hash: identity && hashOf(identity), occurrence: identity?.occurrence,
    })
    if (headline !== undefined) indexPairs(this.#db, id)
  }

  /** An entry. What is `gone` is none, whoever asks, but for `held` and what works out how entries stand. */
  node(id: number): Node | undefined {
    const row = this.#get(`${select()} WHERE n.id = @id AND n.engine = @engine`, { id })
    return row && nodeOf(row)
  }

  /** An entry, or where it is gone what stands in its place: whoever still has its number means what it said. */
  nodeFor(id: number): Node | undefined {
    return this.node(id) ?? this.some([this.tellers([id]).get(id) ?? id])[0]
  }

  /** These entries, in the order they were written. */
  some(ids: Iterable<number>): Node[] {
    return this.#all(`${select()} WHERE ${byIds} AND +n.engine = @engine ORDER BY n.id`, { ids: JSON.stringify([...ids]) }).map(nodeOf)
  }

  /** The same, without what they are tied to and how fresh they are, which takes most of the time: for whoever looks at many to choose a few. */
  glance(ids: Iterable<number>): Node[] {
    return this.#all(`SELECT ${itself}, 0 AS age, 0 AS degree, 0 AS strength, 0 AS strength_age FROM lyntai_memory_node n
      WHERE ${byIds} AND +n.engine = @engine`, { ids: JSON.stringify([...ids]) }).map(nodeOf)
  }

  /** The places of those of them whose words are gone, by what is still known of these. */
  places(ids: Iterable<number>): Node[] {
    return this.#all(`SELECT ${itself}, 0 AS age, 0 AS degree, 0 AS strength, 0 AS strength_age FROM lyntai_memory_node n
      WHERE ${byIds} AND +n.engine = @own AND n.standing = 'gone'`, { ids: JSON.stringify([...ids]) }).map(nodeOf)
  }

  /** The entries in these words, the one last begun first. */
  inWords(identity: Identity & { standing?: Standing }): Node[] {
    const { taskKey, scope, standing } = identity
    // '$' comes right after the '#' that marks one that made way, so this is a range of the index
    return this.#all(`${select()} WHERE n.engine = ${engineOf(standing)} AND n.task_key = @taskKey AND n.scope = @scope
      AND n.content_hash >= @hash AND n.content_hash < @hash || '$' ORDER BY n.id DESC`, { taskKey, scope, hash: hashOf(identity) }).map(nodeOf)
  }

  nodes(taskKey: string, scope: string | undefined): Node[] {
    return this.#all(`${select()} WHERE ${inTask}`, { taskKey, scope }).map(nodeOf)
  }

  /** What the query matches, best first, with authoritative entries ahead; what was used last when there is no query. */
  seed(taskKey: string, scope: string | undefined, query: string | undefined, limit: number, about: About = {}): Seed[] {
    const where: Row = { taskKey, scope, limit, ...this.#about(about) }
    const said = query?.trim()
    const hits = said ? this.#matching(said, where) : this.#best(undefined, latest, where)
    const found = new Set(hits.map((h) => h.id))
    const authoritative = [
      ...hits.filter((h) => h.grade === 2),
      ...this.#all(`${select()} WHERE ${where.cues ? inOwn : inTask} AND ${inQuestion} AND n.grade = 2 ORDER BY ${latest} LIMIT @limit`, where)
        .filter((row) => !found.has(row.id))
        .map((row) => ({ ...row, matched: 0 })),
    ]
    const others = hits.filter((h) => h.grade !== 2)
    const reserved = placesReserved(authoritative.length, others.length, limit)
    return seedsOf([...authoritative.slice(0, reserved), ...others.slice(0, limit - reserved)])
  }

  /**
   * All that the query matches, best first, by number alone, and after it the authoritative entries that it does not match; with `cues` the entries that these find. For whoever
   * goes through them to the first that may be told.
   */
  hits(taskKey: string, scope: string | undefined, query: string | undefined, about: About = {}): Hit[] {
    const where: Row = { taskKey, scope, ...this.#about(about) }, said = query?.trim()
    const rows = said ? this.#matching(said, where, true) : this.#best(undefined, latest, where, true), found = new Set(rows.map((row) => row.id))
    const others = !said || where.cues ? [] : this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} AND ${inQuestion} AND n.grade = 2 ORDER BY ${latest}`, where).filter((row) => !found.has(row.id))
    return [...rows.map((row): Hit => ({ id: row.id, exact: row.grade === 2, matched: true, wordWeight: -row.score })), ...others.map((row): Hit => ({ id: row.id, exact: true, matched: false, wordWeight: 0 }))]
  }

  #matching(said: string, where: Row, byNumber = false): Row[] {
    const words = wordsIn(said), pairs = pairsAsked(said).slice(0, 256), short = this.#holding(shortIn(said), where, !where.little && words.length + pairs.length > 0)
    const index = indexOf(where.standing)
    const any = (terms: string[]) => terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ')
    const matches = [...(words.length > 0 ? ['fts'] : []), ...(pairs.length > 0 ? ['pairs'] : [])]
      .map((part) => `SELECT rowid AS id, rank AS score FROM ${index}_${part} WHERE ${index}_${part} MATCH @${part}`)
    if (short.length > 0) matches.push('SELECT value ->> 0 AS id, value ->> 1 AS score FROM json_each(@short)')
    const hits = matches.length === 0 ? [] : this.#best(
      `SELECT id, SUM(score) AS score FROM (${matches.join(' UNION ALL ')}) GROUP BY id`, 'n.salience DESC, n.id DESC',
      { ...where, fts: any(words), pairs: any(pairs), short: JSON.stringify(short) }, byNumber,
    )
    // the index has nothing shorter than three letters, and folds case in fewer scripts
    const terms = matches.length === 0 ? [bare(said)].filter(Boolean) : words
    if (hits.length > 0 || terms.length === 0) return hits
    return this.#best(`SELECT * FROM (SELECT id, -lyntai_held(headline || char(10) || content, @terms) AS score
      FROM lyntai_memory_node WHERE engine IN (@engine, @own) AND task_key = @taskKey) WHERE score < 0`, latest,
    { ...where, terms: terms.map((t) => narrow(t).toUpperCase()).join('\n') }, byNumber)
  }

  /**
   * The entries that hold any of these short words, each with a score such as the indexes give, a rare word counting for more. That takes a look at every text.
   * What more than ten and a tenth of those hold that are not over is a little word of the language, and says nothing where there is `more` to go by.
   */
  #holding(words: string[], where: Row, more: boolean): [id: number, score: number][] {
    if (words.length === 0) return []
    // the same is asked again where more is to be read
    const { limit: _, ...asked } = where, key = JSON.stringify([words, asked, more, this.stamp()])
    if (this.#lately?.key !== key) this.#lately = { key, found: this.#lookedThrough(words, where, more) }
    return this.#lately.found
  }

  #lookedThrough(words: string[], where: Row, more: boolean): [id: number, score: number][] {
    const which = `FROM lyntai_memory_node n WHERE ${where.cues ? inOwn : inTask} AND ${inQuestion}`, ways = words.flatMap(waysToWrite)
    const values = { ...where, words: words.join('\n'), ...Object.fromEntries(ways.map((way, i) => [`way${i}`, `%${way}%`])) }
    const rows = this.#all(`SELECT * FROM (SELECT n.id, ${isOver} AS over, lyntai_words(n.headline || char(10) || n.content, @words) AS held ${which}
      AND (${ways.map((_, i) => `n.content LIKE @way${i} OR n.headline LIKE @way${i}`).join(' OR ')})) WHERE held > 0`, values) as { id: number; held: number; over: number }[]
    if (rows.length === 0) return []
    const { all, over } = this.#get(`SELECT COUNT(*) AS "all", SUM(${isOver}) AS over ${which}`, values) as { all: number; over: number }
    const weights = words.map((_, i) => {
      const those = rows.filter((row) => row.held & 2 ** i), now = those.filter((row) => !row.over), [n, of] = now.length > 0 ? [now.length, all - over] : [those.length, all]
      return more && n > Math.max(of / 10, 10) ? 0 : Math.max(Math.log((of - n + 0.5) / (n + 0.5)), 1e-6)
    })
    return rows.map((row): [number, number] => [row.id, -weights.reduce((sum, weight, i) => sum + (row.held & 2 ** i ? weight : 0), 0)]).filter(([, score]) => score < 0)
  }

  /** The best of each grade among the entries a statement finds, each with a score, the lowest first; or among them all. Or `byNumber` every one, with its grade alone. */
  #best(found: string | undefined, order: string, values: Row, byNumber = false): Row[] {
    const from = found ? 'f.score FROM found f CROSS JOIN lyntai_memory_node n ON n.id = f.id' : '0 AS score FROM lyntai_memory_node n'
    if (byNumber) return this.#all(`${found ? `WITH found AS MATERIALIZED (${found}) ` : ''}SELECT ${values.cues ? 'o.id, o.grade' : 'n.id, n.grade'}, ${from}
      ${values.cues ? 'JOIN lyntai_memory_node o ON o.id = CAST(substr(n.occurrence, 5) AS INTEGER) AND o.engine = @engine' : ''} WHERE ${values.cues ? inOwn : inTask} AND ${inQuestion} ORDER BY score, ${order}`, values)
    // first which, and only then what is told of them, since that takes a look at every tie
    const of = (grade: string) => `SELECT * FROM (SELECT n.id, ${from} WHERE ${values.cues ? inOwn : inTask} AND ${inQuestion} AND n.grade ${grade} 2 ORDER BY score, ${order} LIMIT @limit)`
    return this.#all(`WITH ${found ? `found AS MATERIALIZED (${found}), ` : ''}page AS (${of('=')} UNION ALL ${of('<>')})
      ${select('page JOIN lyntai_memory_node n ON n.id = page.id', ', page.score')} ORDER BY page.score, ${order}`, values)
  }

  /** The entries among the items, or `of` one kind, that these are tied to in their task, one tie of each kind to each, the strongest first. */
  neighbours(ids: number[], taskKey: string, limits: { kinds?: string[]; without?: string[]; perKind: number; total: number; of?: string }): Neighbour[] {
    // a tie of what is gone is one of what stands there, at either end
    const places = this.#hasPlaces(taskKey) ? this.#placesAround(ids) : new Map<number, number>()
    const edges = places.size === 0 ? 'lyntai_memory_edge' : `(SELECT ${tellerOf('g.from_id')} AS from_id, ${tellerOf('g.to_id')} AS to_id, g.kind, g.weight, g.strengthened_position
      FROM lyntai_memory_edge g WHERE g.from_id IN (SELECT value FROM json_each(@near)))`
    return this.#all(`SELECT ${columns}, x.from_id, x.kind, x.weight, p.position - x.strengthened_position AS tie_age
      FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY weight DESC, to_id DESC) AS kind_place
            FROM (SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.to_id, e.kind ORDER BY e.weight DESC, e.from_id DESC) AS pair_place
                  FROM ${edges} e CROSS JOIN lyntai_memory_node t ON t.id = e.to_id
                  WHERE e.from_id IN (SELECT value FROM json_each(@ids)) AND e.to_id NOT IN (SELECT value FROM json_each(@ids))
                    AND t.engine = @engine AND t.task_key = @taskKey AND CASE WHEN @of IS NULL THEN t.standing IS NULL ELSE t.entry_kind = @of END
                    AND (@kinds IS NULL OR e.kind IN (SELECT value FROM json_each(@kinds)))
                    AND e.kind NOT IN (SELECT value FROM json_each(@without)))
            WHERE pair_place = 1) x
      JOIN lyntai_memory_node n ON n.id = x.to_id JOIN lyntai_memory_position p ON p.engine = @engine
      WHERE x.kind_place <= @perKind ORDER BY x.weight DESC, n.id DESC, x.kind LIMIT @total`, {
      ids: JSON.stringify(ids),
      taskKey,
      kinds: limits.kinds && JSON.stringify(limits.kinds),
      without: JSON.stringify(limits.without ?? []),
      perKind: limits.perKind,
      total: limits.total,
      of: limits.of,
      ...(places.size === 0 ? {} : { near: JSON.stringify([...ids, ...places.keys()]), places: JSON.stringify([...places]) }),
    }).map((row) => ({ ...nodeOf(row), from: row.from_id, tie: row.kind, weight: row.weight, tieAge: row.tie_age }))
  }

  /** The ties among these entries, but for the kinds left out. */
  among(ids: number[], without: string[]): { from: number; to: number; kind: string }[] {
    const behind = this.#behind(ids), of = (id: number) => behind.get(id) ?? id
    const rows = this.#all(`SELECT from_id, to_id, kind FROM lyntai_memory_edge
      WHERE from_id IN (SELECT value FROM json_each(@ids)) AND to_id IN (SELECT value FROM json_each(@ids))
        AND kind NOT IN (SELECT value FROM json_each(@without)) ORDER BY from_id, to_id, kind`,
    { ids: JSON.stringify([...ids, ...behind.keys()]), without: JSON.stringify(without) }).map((row) => ({ from: of(row.from_id), to: of(row.to_id), kind: row.kind as string }))
    return behind.size === 0 ? rows : distinct(rows.filter((row) => row.from !== row.to))
  }

  /**
   * What each of these entries came from, when that began to hold and when it ended, and by what, if it did. That a dream put another in its place,
   * which says the same, is no end of it before that one ends. Where its words are gone it is told as what stands there now; and as what it came from
   * itself, where that is the entry in question; that one of these has ended is news only where what is gone would have ended with it, or to an entry that
   * is told though it is not sound. Where nothing stands there, that something somebody said is over is all there is to say of it.
   */
  sources(ids: number[]): Map<number, Source[]> {
    const from = (those: number[]) => this.#all(`SELECT e.from_id, ${ofSource}, json_extract(h.metadata, '$."from.over"') AS over, ${dreamOf('h.id')} IS NOT NULL AS dreamt, ${noteOf('h', 'dream.anew')} AS anew, ${noteOf('h', 'dream.out')} IS NOT NULL AS unsound
      FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.to_id JOIN lyntai_memory_node h ON h.id = e.from_id
      WHERE e.kind = 'comes-from' AND e.from_id IN (SELECT value FROM json_each(@ids)) ORDER BY e.to_id`, { ids: JSON.stringify(those) })
    const overOf = (row: Row) => overIn({ 'from.over': row.over ?? '{}' })
    const told = (row: Row, of: number, own: Record<number, number | null>, unsound: boolean, seen: Set<number>): Source[] => {
      const teller = row.standing === 'gone' ? this.tellers([row.id]).get(row.id) : row.id as number
      const anew = listIn(row.anew).includes(row.id) ? { anew: true } : {}
      if (teller === undefined && row.dream === null) return validityOf(row)?.end ? [{ id: row.id, end: validityOf(row)!.end, known: own[row.id], dreamt: row.dreamt === 1 }] : []
      if (teller !== undefined && teller !== of) return [{ id: teller, from: timeOf(row.valid_from), ...anew, ...this.#endOf(row, of), known: own[row.id] !== undefined ? own[row.id] : overOf(row)[row.id], dreamt: row.dreamt === 1 }]
      return seen.has(row.id) ? [] : from([row.id]).flatMap((next) => told(next, of, own, unsound, new Set([...seen, row.id])).map((source) => (row.out === null && !unsound ? { ...source, known: null } : source)))
    }
    return new Map([...Map.groupBy(from(ids), (row) => row.from_id as number)].map(([of, rows]) => [of, rows.flatMap((row) => told(row, of, overOf(rows[0]!), rows[0]!.unsound === 1, new Set()))]))
  }

  /** How something ended that another came from. That a dream put the other, or an entry like it, in its place is no end of it before that one ends. */
  #endOf(row: Row, seenFrom?: number): Pick<Source, 'end' | 'by'> {
    if (row.merged && row.ended_reason === null && row.valid_to === null) {
      const other = row.superseded_by === seenFrom ? undefined : this.#get(`SELECT ${ofSource} FROM lyntai_memory_node n WHERE n.id = @id`, { id: row.superseded_by })
      if (other || row.superseded_by === seenFrom) return other ? this.#endOf(other, seenFrom) : {}
    }
    return { end: validityOf(row)?.end, by: row.superseded_by ?? undefined }
  }

  /** Which of these are over, and what came instead of each, so that this is no news to what is written from them now. */
  overOf(ids: number[], now: Date): Record<number, number | null> {
    const rows = this.#all(`SELECT ${ofSource} FROM lyntai_memory_node n WHERE n.id IN (SELECT value FROM json_each(@ids))`, { ids: JSON.stringify(ids) })
    const isOver = (end: Date | undefined) => end !== undefined && end <= now
    return Object.fromEntries(rows.filter((row) => isOver(validityOf(row)?.end)).map((row) => {
      const { end, by } = this.#endOf(row)
      return [row.id, (isOver(end) ? by : row.superseded_by) ?? null]
    }))
  }

  /** The other end of every tie of these kinds, with its kind read from the entry, be it there or only its place. A tie stated from one end alone counts from both. */
  ties(ids: Iterable<number>, kinds: string[]): { id: number; other: number; kind: string }[] {
    return this.#all(`SELECT from_id AS id, to_id AS other, kind FROM lyntai_memory_edge
      WHERE from_id IN (SELECT value FROM json_each(@ids)) AND kind IN (SELECT value FROM json_each(@kinds))
      UNION SELECT to_id, from_id, kind FROM lyntai_memory_edge
      WHERE to_id IN (SELECT value FROM json_each(@ids)) AND kind IN (SELECT value FROM json_each(@kinds)) AND kind NOT IN ('comes-from', 'led-to')`,
    { ids: JSON.stringify([...ids]), kinds: JSON.stringify(kinds) }) as { id: number; other: number; kind: string }[]
  }

  /**
   * What replaced these entries, and what they replaced, be it there or only its place. Whoever replaces what stands in the place of others says it of
   * these as well. An entry whose place was taken by one that is at rest by now has that noted of itself, and here it is told of what is gone.
   */
  versions(ids: Iterable<number>): { id: number; other: number }[] {
    const atRest = (id: string) => `(SELECT ${noteOf('r', 'dream.out')} FROM lyntai_memory_node r WHERE r.id = ${id}) IS NOT NULL`
    return this.#all(`WITH RECURSIVE up(id, at) AS (
        SELECT id, superseded_by FROM lyntai_memory_node WHERE id IN (SELECT value FROM json_each(@ids)) AND standing = 'gone' AND ended_reason IS NOT NULL AND ${atRest('superseded_by')}
        UNION SELECT u.id, n.superseded_by FROM up u JOIN lyntai_memory_node n ON n.id = u.at WHERE n.standing = 'gone'),
      down(by, id) AS (
        SELECT superseded_by, id FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids)) AND standing IS NOT 'gone'
        UNION SELECT d.by, n.id FROM down d JOIN lyntai_memory_node n ON n.superseded_by = d.id WHERE n.standing = 'gone' AND n.ended_reason IS NOT NULL AND ${atRest('d.id')})
      SELECT id, superseded_by AS other FROM lyntai_memory_node WHERE superseded_by IS NOT NULL AND id IN (SELECT value FROM json_each(@ids))
      UNION SELECT superseded_by, id FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids))
      UNION SELECT u.id, n.superseded_by FROM up u JOIN lyntai_memory_node n ON n.id = u.at WHERE n.standing IS NOT 'gone' AND n.superseded_by IS NOT NULL
      UNION SELECT by, id FROM down`,
    { ids: JSON.stringify([...ids]) }) as { id: number; other: number }[]
  }

  /** Whether a task has places whose words are gone. Few have, and the others are read as if there were no such thing. */
  #hasPlaces(taskKey: string): boolean {
    return this.#get(`SELECT 1 FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey AND standing = 'gone' LIMIT 1`, { taskKey }) !== undefined
  }

  /** The places these entries stand in, each with the one of them that does, however many there were before it. */
  #behind(ids: number[]): Map<number, number> {
    return new Map(this.#all(`WITH RECURSIVE behind(id, teller) AS (
        SELECT id, superseded_by FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids)) AND standing = 'gone'
        UNION SELECT n.id, b.teller FROM behind b JOIN lyntai_memory_node n ON n.superseded_by = b.id WHERE n.standing = 'gone')
      SELECT id, teller FROM behind`, { ids: JSON.stringify(ids) }).map((row) => [row.id, row.teller]))
  }

  /** Of these, those whose words are gone, each with the entry that tells them now, if any does. */
  tellers(ids: Iterable<number>): Map<number, number | undefined> {
    const rows = this.#all(`WITH RECURSIVE way(id, at) AS (
        SELECT id, superseded_by FROM lyntai_memory_node WHERE id IN (SELECT value FROM json_each(@ids)) AND standing = 'gone'
        UNION SELECT w.id, n.superseded_by FROM way w JOIN lyntai_memory_node n ON n.id = w.at WHERE n.standing = 'gone')
      SELECT w.id, n.id AS teller FROM way w LEFT JOIN lyntai_memory_node n ON n.id = w.at AND n.standing IS NOT 'gone' ORDER BY n.id`, { ids: JSON.stringify([...ids]) })
    return new Map(rows.map((row) => [row.id, row.teller ?? undefined]))
  }

  /** The places these entries stand in, and those at the other end of a tie, each with what tells it. */
  #placesAround(ids: number[]): Map<number, number> {
    const behind = this.#behind(ids)
    const others = this.#all(`SELECT DISTINCT e.to_id AS id FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.to_id
      WHERE e.from_id IN (SELECT value FROM json_each(@near)) AND n.standing = 'gone'`, { near: JSON.stringify([...ids, ...behind.keys()]) }).map((row) => row.id as number)
    return new Map([...behind, ...[...this.tellers(others.filter((id) => !behind.has(id)))].flatMap(([id, teller]) => (teller === undefined ? [] : [[id, teller] as const]))])
  }

  /** What tells on a day what held then and is gone since, with the start of the first of that where each had one. */
  tellingOn(taskKey: string, at: Date): Map<number, Date | undefined> {
    const rows = this.#all(`SELECT id, valid_from FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey AND standing = 'gone'
      AND (valid_from IS NULL OR valid_from <= @at) AND (valid_to IS NULL OR valid_to > @at) AND (superseded_at IS NULL OR superseded_at > @at)`, { taskKey, at: timeText(at) })
    const tellers = this.tellers(rows.map((row) => row.id)), told = new Map<number, Date | undefined>()
    for (const { id, valid_from } of rows) {
      const teller = tellers.get(id), from = timeOf(valid_from), known = teller === undefined ? undefined : told.get(teller)
      if (teller !== undefined) told.set(teller, !from || (told.has(teller) && !known) ? undefined : known && known < from ? known : from)
    }
    return told
  }

  /** What each of these entries took the place of, and what that had taken the place of, the latest first. */
  earlier(ids: number[]): Map<number, Node[]> {
    const rows = this.#all(`WITH RECURSIVE chain(now, id, step) AS (
        SELECT superseded_by, id, 1 FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids))
        UNION ALL SELECT c.now, n.id, c.step + 1 FROM chain c JOIN lyntai_memory_node n ON n.superseded_by = c.id WHERE c.step < 100)
      SELECT now, id FROM chain ORDER BY step, id DESC`, { ids: JSON.stringify(ids) })
    const nodes = new Map(rows.length > 0 ? this.some(rows.map((row) => row.id)).map((n) => [n.id, n]) : [])
    return new Map([...Map.groupBy(rows, (row) => row.now as number)].map(([now, own]) => [now, own.flatMap((row) => nodes.get(row.id) ?? []).filter((n) => n.validity?.end)]))
  }

  /** What was said in one scope, or where one of these keys has a value. */
  saidWhere(taskKey: string, by: { scope: string } | { keys: string[]; value: string }): Outline[] {
    return this.#outlines(`n.standing IS NULL AND ${undreamt}${'scope' in by ? '' : ` AND n.id IN (
      SELECT node_id FROM lyntai_memory_node_meta WHERE key IN (SELECT value FROM json_each(@keys)) AND value = @value)`}`,
    'scope' in by ? { taskKey, scope: by.scope } : { taskKey, keys: JSON.stringify(by.keys), value: by.value })
  }

  /** The entries that may name this story. */
  naming(taskKey: string, story: string): number[] {
    return this.#all(`SELECT DISTINCT m.node_id AS id FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id
      WHERE m.key IN ('said.story', 'story', 'thread') AND m.value = @story AND n.engine = @engine AND n.task_key = @taskKey`, { taskKey, story }).map((row) => row.id)
  }

  /** The entries that belong to something: those that name a story, and those tied by these kinds; and with `versions` those that replaced another or gave way to one. */
  belonging(taskKey: string, kinds: string[], versions = false): Outline[] {
    return this.#outlines(`${undreamt} AND n.id IN (
      SELECT node_id FROM lyntai_memory_node_meta WHERE key IN ('said.story', 'story', 'moment.at')
      UNION SELECT from_id FROM lyntai_memory_edge WHERE kind IN (SELECT value FROM json_each(@kinds))${versions ? `
      UNION SELECT id FROM lyntai_memory_node WHERE superseded_by IS NOT NULL AND standing IS NOT 'gone'
      UNION SELECT superseded_by FROM lyntai_memory_node WHERE superseded_by IS NOT NULL AND standing IS NOT 'gone'` : ''})`, { taskKey, kinds: JSON.stringify(kinds) })
  }

  /** The entries that hold at a time, but those dreams wrote: those among the items, or `all`. */
  holding(taskKey: string, scope: string | undefined, at: Date, all: boolean): Outline[] {
    return this.#outlines(`${all ? '' : 'n.standing IS NULL AND '}${undreamt} AND (n.valid_from IS NULL OR n.valid_from <= @at) AND (n.valid_to IS NULL OR n.valid_to > @at)
      AND (n.superseded_at IS NULL OR n.superseded_at > @at)`, { taskKey, scope, at: timeText(at) })
  }

  #outlines(which: string, values: Row): Outline[] {
    return this.#all(`SELECT n.id, n.headline || char(10) || n.content AS text, n.metadata, n.created_at, ${dreamOf('n.id')} AS dream FROM lyntai_memory_node n
      WHERE ${inTask} AND ${which} ORDER BY n.id`, values)
      .map((row) => ({ id: row.id, text: row.text, metadata: metadataIn(row.metadata, row.dream !== null), written: timeOf(row.created_at)! }))
  }

  /** The follow-ups, open or over. */
  matters(taskKey: string, scope: string | undefined): Node[] {
    return this.#all(`${select()} WHERE ${inTask} AND n.recheck IS NOT NULL AND n.recheck LIKE 'open-matter%' ORDER BY n.id`, { taskKey, scope }).map(nodeOf)
  }

  raise(id: number, at: Date): void {
    this.#run('UPDATE lyntai_memory_node SET confirmed_at = @at WHERE id = @id AND engine = @engine', { id, at: timeText(at) })
  }

  /** Replaces the other wordings an entry is found by. Gives the new ones, or nothing when they are the same as before. */
  keepCues(entry: Identity & { id: number; standing?: Standing }, wordings: string[], now: Date): { id: number; content: string }[] {
    const { id, taskKey, scope, kind } = entry, standing = cueOf(entry.standing)
    const held = this.#all(`SELECT n.id, n.content FROM lyntai_memory_node n WHERE ${inOwn} AND n.standing = @standing AND n.occurrence GLOB @of ORDER BY n.id`,
      { taskKey, scope, standing, of: `cue/${id}/*` })
    if (held.map((h) => h.content).join('\0') === wordings.join('\0')) return []
    this.remove(held.map((h) => h.id))
    return wordings.map((content, i) => ({
      content,
      id: this.keep({ taskKey, scope, content, kind, standing, occurrence: `cue/${id}/${i}`, derivedHeadline: '', now, tick: { advance: 0, stability: 1 } }, undefined),
    }))
  }

  /** Where the entries that hold come from, and the latest of each. */
  origins(taskKey: string, scope: string | undefined, now: Date): { scope: string; source?: string; entries: number; latest: Date }[] {
    const said = (name: string, plain: string) =>
      `COALESCE(json_extract(n.metadata, '$."said.${name}"'), json_extract(n.metadata, '$."moment.${name}"'), json_extract(n.metadata, '$.${plain}'))`
    return this.#all(`SELECT n.scope, ${said('source', 'source')} AS source, COUNT(*) AS entries,
        MAX(COALESCE(julianday(${said('at', 'at')}), julianday(n.created_at))) AS latest
      FROM lyntai_memory_node n WHERE ${inTask} AND n.standing IS NULL AND ${undreamt} AND (n.valid_to IS NULL OR n.valid_to > @now)
        AND (n.superseded_at IS NULL OR n.superseded_at > @now) GROUP BY 1, 2 ORDER BY 4 DESC`, { taskKey, scope, now: timeText(now) })
      .map((row) => ({ scope: row.scope, source: row.source ?? undefined, entries: row.entries, latest: new Date(Math.round((row.latest - 2440587.5) * 86_400_000)) }))
  }

  /** What the dreams of a direction have read, one after the other. */
  readBy(taskKey: string, direction: string): { id: number; read: number[] }[] {
    return this.#all(`SELECT id, json_extract(metadata, '$."dream.read"') AS read FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey
      AND standing = 'dreaming' AND content = @direction ORDER BY id`, { taskKey, direction }).map((row) => ({ id: row.id, read: listIn(row.read) }))
  }

  /** Has a dream not have read these. */
  unread(id: number, entries: number[]): void {
    const { metadata = {} } = this.held(id) ?? {}
    this.keepMetadata(id, { ...metadata, 'dream.read': JSON.stringify(listIn(metadata['dream.read']).filter((entry) => !entries.includes(entry))) })
  }

  /** What dreams say about an entry, by an entry of theirs, of one in whose place another stands, or in one dream; the first said first. */
  claims(which: 'about' | 'entry' | 'successor' | 'dream', id: number): Claim[] {
    return this.#all(`SELECT * FROM lyntai_memory_claim WHERE ${which} = @id ORDER BY id`, { id }).map((row) => ({
      id: row.id, dream: row.dream, entry: row.entry, what: row.what, about: row.about, by: row.successor, at: row.at ?? undefined, said: row.said ? JSON.parse(row.said) : undefined,
    }))
  }

  claim({ dream, entry, what, about, by, at }: Omit<Claim, 'id' | 'said' | 'at'> & { at?: Date }): void {
    this.#run(`INSERT INTO lyntai_memory_claim (dream, entry, what, about, successor, at) VALUES (@dream, @entry, @what, @about, @by, @at)`,
      { dream, entry, what, about, by, at: timeText(at) })
  }

  strike(claims: Iterable<number>): void {
    this.#run('DELETE FROM lyntai_memory_claim WHERE id IN (SELECT value FROM json_each(@claims))', { claims: JSON.stringify([...claims]) })
  }

  keepSaid(claim: number, said: Claim['said']): void {
    this.#run('UPDATE lyntai_memory_claim SET said = @said WHERE id = @claim', { claim, said: JSON.stringify(said) })
  }

  held(id: number): Held | undefined {
    const row = this.#get(`SELECT n.standing, n.entry_kind, n.metadata, n.valid_from, n.superseded_by, n.superseded_at, n.ended_reason, n.valid_to, ${dreamOf('n.id')} AS dream
      FROM lyntai_memory_node n WHERE n.id = @id AND ${known}`, { id })
    return row && {
      id, gone: row.standing === 'gone', kind: row.entry_kind ?? undefined, metadata: metadataIn(row.metadata, row.dream !== null || row.standing === 'dreaming') ?? {}, validFrom: row.valid_from ?? undefined, supersededBy: row.superseded_by ?? undefined,
      supersededAt: row.superseded_at ?? undefined, endedReason: row.ended_reason ?? undefined, validTo: row.valid_to ?? undefined,
    }
  }

  /** Writes whether an entry holds, and what stands in its place. */
  keepHeld({ id, supersededBy, supersededAt, endedReason, validTo }: Pick<Held, 'id' | 'supersededBy' | 'supersededAt' | 'endedReason' | 'validTo'>): void {
    this.#run(`UPDATE lyntai_memory_node AS n SET superseded_by = @supersededBy, superseded_at = @supersededAt, ended_reason = @endedReason, valid_to = @validTo,
      revision = revision + 1 WHERE n.id = @id AND ${known}`, { id, supersededBy, supersededAt, endedReason, validTo })
  }

  keepMetadata(id: number, metadata: Record<string, string>, days?: string[]): void {
    this.#run(`UPDATE lyntai_memory_node AS n SET metadata = @metadata, days = COALESCE(@days, days), revision = revision + (metadata IS NOT @metadata) WHERE n.id = @id AND ${known}`,
      { id, metadata: metadataText(metadata), days: days?.join(' ') })
  }

  /** The number of the entry written last. */
  last(): number {
    return this.#get('SELECT MAX(id) AS id FROM lyntai_memory_node', {})!.id
  }

  /** What a direction has to read again, since what it had made of it was built on something that was taken back; and after which entry that was. */
  readAgain(taskKey: string, direction: string): { read: number[]; after: number }[] {
    const groups = this.#all(`SELECT m.value FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id
      JOIN lyntai_memory_node_meta d ON d.node_id = n.id AND d.key = 'dream.direction' AND d.value = @direction
      WHERE m.key = 'dream.again' AND ${known} AND n.task_key = @taskKey AND ${dreamt}
        AND NOT EXISTS (SELECT 1 FROM lyntai_memory_node_meta k WHERE k.node_id = n.id AND k.key = 'dream.kept') ORDER BY n.id`, { taskKey, direction })
      .map((row) => JSON.parse(row.value) as { read: number[]; after: number })
    const tellers = this.tellers(groups.flatMap((group) => group.read))
    return groups.map(({ read, after }) => ({ read: [...new Set(read.flatMap((id) => (tellers.has(id) ? tellers.get(id) ?? [] : [id])))], after }))
  }

  /** What an entry came from. */
  sourcesOf = (id: number): number[] =>
    this.#all(`SELECT to_id AS id FROM lyntai_memory_edge WHERE from_id = @id AND kind = 'comes-from' ORDER BY to_id`, { id }).map((row) => row.id)

  /** The entries of dreams that this one was built on. */
  basesOf(id: number): number[] {
    return this.#all(`SELECT to_id AS id FROM lyntai_memory_edge WHERE from_id = @id AND kind = 'builds-on' ORDER BY to_id`, { id }).map((row) => row.id)
  }

  /** What dreams built on an entry, and what they made of it and others to stand in the place of those. */
  restingOn(id: number): number[] {
    return this.#all(`SELECT from_id AS id FROM lyntai_memory_edge WHERE to_id = @id AND kind = 'builds-on'
      UNION SELECT n.id FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE e.to_id = @id AND e.kind = 'comes-from' AND ${undreamt} AND ${dreamt}`, { id })
      .map((row) => row.id)
  }

  /** The entries with these ids; or all of a scope, with the words these are found by, and the places of what is gone. Never the record of a dream. */
  named(taskKey: string, what: string | number[]): number[] {
    const which = Array.isArray(what) ? `${byIds} AND +n.engine = @engine` : `${known} AND n.scope = @scope AND n.standing IS NOT 'dreaming'`
    return this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE n.task_key = @taskKey AND ${which}`, { taskKey, ...(Array.isArray(what) ? { ids: JSON.stringify(what) } : { scope: what }) }).map((row) => row.id)
  }

  /** What stands in the place of these entries because a dream put it there. */
  inPlaceOf(ids: number[]): number[] {
    return this.#all(`SELECT DISTINCT s.id FROM lyntai_memory_claim c CROSS JOIN lyntai_memory_node n ON n.id = c.about AND n.superseded_by = c.successor
      CROSS JOIN lyntai_memory_node s ON s.id = c.successor
      WHERE c.about IN (SELECT value FROM json_each(@ids)) AND c.what = 'placed'`, { ids: JSON.stringify(ids) }).map((row) => row.id)
  }

  /** What dreams wrote that holds words of these entries. Each noted that when it was written, and nothing since has a say in it. */
  tellingOf(ids: number[]): number[] {
    return this.#all(`SELECT DISTINCT n.id FROM lyntai_memory_dreamt w CROSS JOIN lyntai_memory_node n ON n.id = w.id JOIN lyntai_memory_node_meta m ON m.node_id = n.id JOIN json_each(m.value) h
      WHERE m.key IN ('dream.holds', 'dream.through') AND ${known} AND h.value IN (SELECT value FROM json_each(@ids)) ORDER BY n.id`, { ids: JSON.stringify(ids) }).map((row) => row.id)
  }

  /** What dreams wrote that tells what an entry had said beside its words, as a part of what it says itself; the first written first. */
  tellingPart(id: number): number[] {
    return this.#all(`SELECT DISTINCT w.id FROM lyntai_memory_dreamt w CROSS JOIN lyntai_memory_node_meta m ON m.node_id = w.id AND m.key = 'dream.parts' JOIN json_each(m.value) p
      WHERE p.value ->> '$.id' = @id ORDER BY w.id`, { id }).map((row) => row.id)
  }

  /** What dreams of a task wrote with a name they had read in an entry they do not cite, and these names, which was noted when it was written as well; and whether it is `unsure` that anybody says them still. */
  hearers(taskKey: string): { id: number; names: string[]; unsure: boolean }[] {
    return this.#all(`SELECT n.id, m.value, EXISTS (SELECT 1 FROM lyntai_memory_node_meta u WHERE u.node_id = n.id AND u.key = 'dream.unsure') AS unsure FROM lyntai_memory_node_meta m CROSS JOIN lyntai_memory_node n ON n.id = m.node_id
      WHERE m.key = 'dream.heard' AND +n.engine = @engine AND n.task_key = @taskKey AND ${dreamt} ORDER BY n.id`, { taskKey }).map((row) => ({ id: row.id, names: heardIn({ 'dream.heard': row.value }), unsure: row.unsure === 1 }))
  }

  /** What dreams had replaced, each with the entry they put there; of those dreams alone that had replaced several, all of which are among these. */
  replacedWithin(taskKey: string, ids: number[]): [about: number, by: number][] {
    return this.#all(`SELECT m.value FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id WHERE m.key = 'dream.replaced' AND n.engine = @own AND n.task_key = @taskKey
      AND json_array_length(m.value) > 1 AND NOT EXISTS (SELECT 1 FROM json_each(m.value) r WHERE r.value ->> 0 NOT IN (SELECT value FROM json_each(@ids))) ORDER BY n.id`, { taskKey, ids: JSON.stringify(ids) }).flatMap((row) => JSON.parse(row.value) as [number, number][])
  }

  /** The other words these entries are found by. */
  cuesOf(ids: number[]): string[] {
    return this.#all(`SELECT DISTINCT content FROM lyntai_memory_node WHERE engine = @own AND standing IN ('cue', 'beside-cue')
      AND CAST(substr(occurrence, 5) AS INTEGER) IN (SELECT value FROM json_each(@ids)) ORDER BY id`, { ids: JSON.stringify(ids) }).map((row) => row.content)
  }

  /** What dreams wrote in any of these words, and nothing has replaced. */
  dreamtAs(taskKey: string, texts: string[]): Node[] {
    return this.#all(`${select('lyntai_memory_dreamt m CROSS JOIN lyntai_memory_node n ON n.id = m.id')}
      WHERE +n.engine = @engine AND n.task_key = @taskKey AND n.content IN (SELECT value FROM json_each(@texts)) AND n.superseded_by IS NULL`,
    { taskKey, texts: JSON.stringify(texts) }).map(nodeOf)
  }

  /** What the dreams of a direction wrote, which is nothing new to the next of them. */
  writtenFor(taskKey: string, direction: string): number[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id
      WHERE m.key = 'dream.direction' AND m.value = @direction AND n.engine = @engine AND n.task_key = @taskKey AND ${dreamt}`, { taskKey, direction }).map((row) => row.id)
  }

  /** The record of a dream. */
  dream(id: number, taskKey: string): Held | undefined {
    return this.#get(`SELECT 1 FROM lyntai_memory_node WHERE id = @id AND engine = @own AND task_key = @taskKey AND standing = 'dreaming'`, { id, taskKey }) && this.held(id)
  }

  /** What one dream wrote in its task, also where only the place of it is left. */
  writtenBy(dream: number): Held[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_dreamt w JOIN lyntai_memory_node n ON n.id = w.id JOIN lyntai_memory_node r ON r.id = w.dream AND r.task_key = n.task_key
      WHERE w.dream = @dream ORDER BY n.id`, { dream }).flatMap((row) => this.held(row.id) ?? [])
  }

  /** Deletes entries, those of a task alone where one is given, and with these the other words they are found by. */
  remove(ids: number[], taskKey?: string): void {
    this.#run(`DELETE FROM lyntai_memory_node AS n WHERE ${byIds} AND +${known} AND (@taskKey IS NULL OR n.task_key = @taskKey)`, { ids: JSON.stringify(ids), taskKey })
    if (taskKey !== undefined) this.#dropCues(taskKey)
  }

  /** Ties two entries as a dream saw them, where none has tied them so already. */
  tieLinked(a: number, b: number): void {
    this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects)
      VALUES (@a, @b, 'dreamt', 1, ${position}, 0), (@b, @a, 'dreamt', 1, ${position}, 0)`, { a, b })
  }

  /**
   * Ties an entry as those are tied in whose place it stands: by what people said, and in the order of writing. It is not remembered better for
   * that, which tells these ties from what people say of the entry itself.
   */
  tieLike(id: number, those: number[]): void {
    const without = ownKinds.filter((kind) => !orderKinds.includes(kind))
    for (const [one, other] of [['from_id', 'to_id'], ['to_id', 'from_id']]) {
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT @id, ${other}, kind, MAX(weight), MAX(strengthened_position), 0 FROM lyntai_memory_edge
        WHERE ${one} IN (SELECT value FROM json_each(@those)) AND ${other} NOT IN (SELECT value FROM json_each(@those)) AND ${other} <> @id
          AND kind NOT IN (SELECT value FROM json_each(@without)) GROUP BY ${other}, kind`, { id, those: JSON.stringify(those), without: JSON.stringify(without) })
    }
  }

  /** Has what people wrote from an entry, or what dreams made of it, come from these as well. */
  passFrom(id: number, sources: number[], who: 'people' | 'dreams'): void {
    if (sources.length > 0) for (const [one, other, kind] of [['from_id', 'to_id', 'comes-from'], ['to_id', 'from_id', 'led-to']]) {
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT e.${one}, s.value, e.kind, e.weight, e.strengthened_position, e.connects FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.${one}, json_each(@sources) s
        WHERE e.${other} = @id AND e.kind = '${kind}' AND n.id <> s.value AND ${who === 'dreams' ? '' : 'NOT '}${dreamt}`, { id, sources: JSON.stringify(sources) })
    }
  }

  /** Ties these as well to what people tied an entry to. */
  passTies(id: number, those: number[]): void {
    const values = { id, those: JSON.stringify(those), without: JSON.stringify(ownKinds) }
    if (those.length > 0) for (const [one, other] of [['from_id', 'to_id'], ['to_id', 'from_id']]) {
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT s.value, e.${other}, e.kind, e.weight, e.strengthened_position, e.connects FROM lyntai_memory_edge e, json_each(@those) s
        WHERE e.${one} = @id AND e.${other} <> s.value AND e.connects = 1 AND e.kind NOT IN (SELECT value FROM json_each(@without))`, values)
    }
  }

  untie(a: number, b: number, kind: string): void {
    this.#run('DELETE FROM lyntai_memory_edge WHERE kind = @kind AND ((from_id = @a AND to_id = @b) OR (from_id = @b AND to_id = @a))', { a, b, kind })
  }

  /**
   * The entry among the items that somebody wrote before this one: in the same scope, or anywhere in the task with the same value under a metadata key.
   * And the place of one after that, where something is told: the entry follows on what stands there, and on the other should nothing do so any more.
   */
  before(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number[] {
    const written = this.#writtenBefore(id, taskKey, by), place = this.#hasPlaces(taskKey) ? this.#placeBefore(id, taskKey, by, written) : undefined
    return [place, written].filter((one) => one !== undefined)
  }

  #writtenBefore(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number | undefined {
    // every write asks this, so each form ends in the index it goes by; an earlier version kept a key as it was given that looks like one of ours
    const latest = 'scope' in by
      ? 'FROM lyntai_memory_node n WHERE n.scope = @scope AND n.id < @id'
      : `FROM lyntai_memory_node_meta m CROSS JOIN lyntai_memory_node n ON n.id = m.node_id WHERE m.key ${keptAs(by.key) === by.key ? '= @key' : 'IN (@key, @raw)'} AND m.value = @value AND m.node_id < @id`
    return this.#get(`SELECT n.id ${latest} AND n.engine = @engine AND n.task_key = @taskKey AND n.standing IS NULL AND NOT ${dreamt}
      ORDER BY ${'scope' in by ? 'n.id' : 'm.node_id'} DESC LIMIT 1`, { id, taskKey, ...by, ...('key' in by ? { key: keptAs(by.key), raw: by.key } : {}) })?.id
  }

  /** The last place of what somebody had said that lies between two entries, by what is told there now. */
  #placeBefore(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }, after = 0): number | undefined {
    // a conversation that has just begun is in none of them, and there may be many
    if ('key' in by && after === 0 && !this.#isKept(by)) return undefined
    const places = this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE n.engine = @own AND n.task_key = @taskKey AND n.standing = 'gone' AND n.id > @after AND n.id < @id
      ${'scope' in by ? 'AND n.scope = @scope ' : ''}AND NOT ${dreamt} ORDER BY n.id DESC`, { id, taskKey, after, ...by })
    // what each had under a key is not left in its place, but with what tells it now
    const had = (key: string, id: number, { metadata }: Held) => { const part = partsIn(metadata).find((p) => p.id === id); return (part ? part.metadata : theirsIn(metadata))?.[key] }
    return places.find((place) => {
      const teller = this.tellers([place.id]).get(place.id)
      return teller !== undefined && this.standingAt(teller) === undefined && ('scope' in by || had(by.key, place.id, this.held(teller)!) === by.value)
    })?.id
  }

  /** Whether anything a dream wrote has a value under a key, of its own or as what one of those had in whose place it stands. */
  #isKept({ key, value }: { key: string; value: string }): boolean {
    return this.#get(`SELECT 1 FROM lyntai_memory_node_meta WHERE key = @key AND value = @value
      UNION ALL SELECT 1 FROM lyntai_memory_node_meta WHERE key = 'dream.parts' AND instr(value, @pair) LIMIT 1`, { key: keptAs(key), value, pair: JSON.stringify({ [key]: value }).slice(1, -1) }) !== undefined
  }

  /** Where an entry stands: nothing for one among the items. */
  standingAt = (id: number): Standing | undefined => this.#get('SELECT standing FROM lyntai_memory_node WHERE id = @id', { id })?.standing ?? undefined

  tie({ from, to, kind, weight = 1, connects = true, adds = false }: Tie): void {
    this.#run(`INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects)
      VALUES (@from, @to, @kind, @weight, ${position}, @connects)
      ON CONFLICT (from_id, to_id, kind) DO UPDATE SET weight = weight + @weight * @adds,
        strengthened_position = excluded.strengthened_position, connects = excluded.connects`,
    { from, to, kind, weight, connects: Number(connects), adds: Number(adds) })
  }

  /** Makes an entry fresh again. */
  touch(id: number): void {
    this.#run(`UPDATE lyntai_memory_node SET last_recalled_position = ${position} WHERE id = @id AND engine = @engine`, { id })
  }

  supersede(id: number, by: number, at: Date): void {
    this.#run(`UPDATE lyntai_memory_node SET superseded_by = @by, superseded_at = @at, revision = revision + 1
      WHERE id = @id AND engine = @engine`, { id, by, at: timeText(at) })
  }

  /** False when it had been ended before, which then stands. */
  end(id: number, reason: string, at: Date): boolean {
    return this.#run(`UPDATE lyntai_memory_node SET ended_reason = @reason, revision = revision + 1,
        valid_to = CASE WHEN valid_to IS NULL OR valid_to > @at THEN @at ELSE valid_to END
      WHERE id = @id AND engine = @engine AND ended_reason IS NULL`, { id, reason, at: timeText(at) }) > 0
  }

  /**
   * Deletes some entries, or a whole task, and takes the words out of the index as well. Of those to be `emptied` it deletes the words, and all that was
   * said beside them or could tell of them, and keeps the place.
   */
  forget(taskKey: string, ids?: number[], emptied: number[] = []): number {
    const which = `${ids ? `${byIds} AND +` : ''}${known} AND n.task_key = @taskKey`
    const values = { taskKey, ids: ids && JSON.stringify(ids) }
    const { entries } = this.#get(`SELECT COUNT(*) AS entries FROM lyntai_memory_node n WHERE ${which} AND +n.engine = @engine`, values)!
    const removed = this.#run(`DELETE FROM lyntai_memory_node AS n WHERE ${which}`, values)
    if (emptied.length > 0) this.#empty(emptied)
    if (removed + emptied.length > 0) this.#isUntidy = true
    if (removed + emptied.length > 0 && this.#db.location() !== null) {
      // noted in the file and with the deletion itself, for whoever closes it next, should this process not come to it
      this.#db.exec(scrubs)
      this.#run('INSERT INTO lyntai_memory_scrub (id, forgotten, scrubbed) VALUES (1, 1, 0) ON CONFLICT (id) DO UPDATE SET forgotten = forgotten + 1', {})
      this.#run('DELETE FROM lyntai_memory_scrub_mark', {})
      this.#run('INSERT INTO lyntai_memory_scrub_mark (rowid, forgotten) SELECT 2, forgotten FROM lyntai_memory_scrub', {})
    }
    if (ids) {
      this.#dropCues(taskKey)
      this.#run('UPDATE lyntai_memory_claim SET said = NULL WHERE about IN (SELECT value FROM json_each(@ids))', values)
    }
    return entries + emptied.length
  }

  /** Has the indexes let go of the words that were forgotten, if any were. That takes as long as they are large, and so is done once, after all of it. */
  tidy(): void {
    if (!this.#isUntidy) return
    this.#isUntidy = false
    for (const index of ['node_fts', 'node_pairs', 'beside_fts', 'beside_pairs'].map((name) => `lyntai_memory_${name}`)) this.#run(`INSERT INTO ${index}(${index}) VALUES ('optimize')`, {})
  }

  /** Leaves of these entries their place: when they held, what they are tied to, and of one a dream wrote whose words it had. Not a digest of a word stays. */
  #empty(ids: number[]): void {
    for (const id of ids) {
      const metadata = metadataText(Object.fromEntries(Object.entries(this.held(id)!.metadata).filter(([key]) => ofPlace.includes(key))))
      this.#run(`UPDATE lyntai_memory_node SET engine = @own, standing = 'gone', headline = '', content = '', content_hash = 'gone/' || id, occurrence = NULL, metadata = @metadata, entry_kind = NULL,
        grade = 1, days = NULL, recheck = NULL, confirmed_at = NULL, revision = revision + 1 WHERE id = @id AND engine = @engine`, { id, metadata })
      indexPairs(this.#db, id)
    }
    const values = { ids: JSON.stringify(ids), alike: JSON.stringify(alikeKinds) }, those = '(SELECT value FROM json_each(@ids))'
    this.#run(`DELETE FROM lyntai_memory_vector WHERE node_id IN ${those}`, values)
    this.#run(`DELETE FROM lyntai_memory_subject WHERE node_id IN ${those}`, values)
    this.#run(`DELETE FROM lyntai_memory_edge WHERE kind IN (SELECT value FROM json_each(@alike)) AND (from_id IN ${those} OR to_id IN ${those})`, values)
  }

  /** What has faded, or was last written before a date, and nothing else came from. */
  faded(taskKey: string, scope: string | undefined, hasFaded: (node: Node) => boolean, before: Date | undefined): number[] {
    const faded = this.#all(`${select(undefined, ', COALESCE(n.written_at, n.created_at) < @before AS old')}
        WHERE ${inTask} AND n.grade <> 2 AND n.standing IS NULL AND (n.recheck IS NULL OR n.recheck NOT LIKE 'open-matter%')
        AND NOT EXISTS (SELECT 1 FROM lyntai_memory_edge s JOIN lyntai_memory_node o ON o.id = s.from_id
          WHERE s.to_id = n.id AND s.kind = 'comes-from' AND NOT (o.entry_kind IN ('${dreamKinds.join(`', '`)}') AND o.ended_reason IS NOT NULL))
        AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL`, { taskKey, scope, before: timeText(before) })
      .filter((row) => row.old === 1 || hasFaded(nodeOf(row))).map((row) => row.id as number)
    return this.#hasPlaces(taskKey) ? faded.filter((id) => !this.#isSource([...this.#behind([id]).keys()], id)) : faded
  }

  /** Whether anything but `teller` came from one of the places it stands in. */
  #isSource(places: number[], teller: number): boolean {
    return places.length > 0 && this.#get(`SELECT 1 FROM lyntai_memory_edge s JOIN lyntai_memory_node o ON o.id = s.from_id
      WHERE s.to_id IN (SELECT value FROM json_each(@places)) AND s.kind = 'comes-from' AND o.id <> @teller AND o.engine = @engine
        AND NOT (o.entry_kind IN ('${dreamKinds.join(`', '`)}') AND o.ended_reason IS NOT NULL) LIMIT 1`, { places: JSON.stringify(places), teller }) !== undefined
  }

  /** Deletes the other words of entries that are gone. */
  #dropCues(taskKey: string): void {
    this.#run(`DELETE FROM lyntai_memory_node AS n WHERE n.engine = @own AND n.task_key = @taskKey AND n.standing IN ('cue', 'beside-cue')
      AND NOT EXISTS (SELECT 1 FROM lyntai_memory_node o WHERE o.id = CAST(substr(n.occurrence, 5) AS INTEGER) AND o.engine = @engine)`, { taskKey })
  }

  counts(taskKey: string, scope: string | undefined): { links: number; subjects: number } {
    return this.#get(`SELECT (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE ${inTask}) AS links,
      (SELECT COUNT(DISTINCT n.subject) FROM lyntai_memory_subject n WHERE ${inTask}) AS subjects`, { taskKey, scope }) as { links: number; subjects: number }
  }

  keepVector(id: number, model: string, vector: Float32Array, salience?: number): void {
    // from the entry, which may have been forgotten while the model was at work, or be a place alone
    this.#run(`INSERT OR REPLACE INTO lyntai_memory_vector (node_id, model, vector)
      SELECT n.id, @model, @vector FROM lyntai_memory_node n WHERE n.id = @id AND ${known} AND n.standing IS NOT 'gone'`,
    { id, model, vector: new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength) })
    if (salience !== undefined) this.#run('UPDATE lyntai_memory_node SET salience = @salience WHERE id = @id', { id, salience })
  }

  /** The entries nearest in meaning, the nearest first, each with its cosine; or by other words the entries that these find. */
  nearest(vector: Float32Array, model: string, taskKey: string, scope: string | undefined, limit: number, about: About = {}): { id: number; score: number }[] {
    const cosine = cosineTo(vector)
    const rows = this.#prepare(`SELECT ${about.cues ? 'CAST(substr(n.occurrence, 5) AS INTEGER)' : 'v.node_id'} AS id, v.vector FROM lyntai_memory_vector v JOIN lyntai_memory_node n ON n.id = v.node_id
      WHERE ${about.cues ? inOwn : inTask} AND ${inQuestion} AND v.model = @model`).iterate(this.#bound({ taskKey, scope, model, ...this.#about(about), cues: undefined }))
    return Array.from(rows, (row) => ({ id: row.id as number, score: cosine(row.vector as Uint8Array) }))
      .sort((a, b) => b.score - a.score || b.id - a.id)
      .slice(0, limit)
  }

  /** The next entries without a vector of this model. */
  unembedded(model: string, taskKey: string | undefined, after: number, limit: number): { id: number; content: string }[] {
    return this.#all(`SELECT n.id, n.content FROM lyntai_memory_node n LEFT JOIN lyntai_memory_vector v ON v.node_id = n.id AND v.model = @model
      WHERE ${known} AND (@taskKey IS NULL OR n.task_key = @taskKey) AND v.node_id IS NULL AND n.id > @after
        AND COALESCE(n.standing, '') NOT IN ('dreaming', 'gone')
      ORDER BY n.id LIMIT @limit`, { model, taskKey, after, limit }) as { id: number; content: string }[]
  }

  keepSubjects(id: number, subjects: string[]): void {
    this.#run('DELETE FROM lyntai_memory_subject WHERE engine = @engine AND node_id = @id', { id })
    this.#run(`INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
      SELECT n.engine, n.id, n.task_key, n.scope, s.value FROM lyntai_memory_node n, json_each(@subjects) s WHERE n.id = @id`,
    { id, subjects: JSON.stringify(subjects) })
  }

  /** The subjects of what stands among the items, the most used first. */
  subjects(taskKey: string, scope: string | undefined, limit: number): string[] {
    return this.#all(`SELECT n.subject FROM lyntai_memory_subject n WHERE ${inTask} AND ${amongItems}
      GROUP BY n.subject ORDER BY COUNT(*) DESC, n.subject LIMIT @limit`, { taskKey, scope, limit }).map((row) => row.subject)
  }

  /** All subjects of a task, whatever they are of, or those of `these` that there are. */
  subjectsOf(taskKey: string, these?: string[]): string[] {
    return this.#all(`SELECT DISTINCT n.subject FROM lyntai_memory_subject n WHERE n.engine = @engine AND n.task_key = @taskKey${these ? ' AND n.subject IN (SELECT value FROM json_each(@these))' : ''}`,
      { taskKey, these: JSON.stringify(these ?? []) }).map((row) => row.subject)
  }

  /** Notes that a write of an entry is put to a model, and says which of them this is, by whomever they were written. */
  ask(id: number): number {
    return this.#get('UPDATE lyntai_memory_node SET asked = COALESCE(asked, 0) + 1 WHERE id = @id RETURNING asked', { id })!.asked
  }

  /** Notes that the model has answered one of these, be it that it is about nothing. False where it has answered a later one already. */
  answer(id: number, which: number): boolean {
    return this.#run('UPDATE lyntai_memory_node SET answered = @which WHERE id = @id AND COALESCE(answered, 0) < @which', { id, which }) > 0
  }

  /** Takes these subjects from all entries of a task. */
  dropSubjects(taskKey: string, subjects: string[]): void {
    this.#run('DELETE FROM lyntai_memory_subject WHERE engine = @engine AND task_key = @taskKey AND subject IN (SELECT value FROM json_each(@subjects))', { taskKey, subjects: JSON.stringify(subjects) })
  }

  /** All that somebody said in these entries, beside their words as well, and the other words they are found by. */
  wordsOf(ids: number[]): string[] {
    return this.#all(`SELECT ${withWords} FROM lyntai_memory_node n WHERE ${byIds} AND +${known}`, { ids: JSON.stringify(ids) }).map(wordsOfRow).concat(this.cuesOf(ids))
  }

  /** The words of a task that somebody said, or that tell what was, one entry after the other; and which names in it nobody had said of whom that was made. */
  *saidIn(taskKey: string): Generator<{ words: string; unsaid: string[] }> {
    for (const row of this.#prepare(`SELECT ${withWords} FROM lyntai_memory_node n WHERE ${known} AND n.task_key = @taskKey AND COALESCE(n.standing, '') NOT IN ('dreaming', 'gone')
      AND (NOT ${dreamt} OR ${tellsGone} OR ${noteOf('n', 'dream.kept')} IS NOT NULL)`).iterate(this.#bound({ taskKey })) as Iterable<Row>) yield { words: wordsOfRow(row), unsaid: row.dream === null ? [] : unsaidIn(metadataIn(row.metadata, true)) }
  }

  /** Whether a dream was accepted in a task. */
  hasDreams(taskKey: string): boolean {
    return this.#get(`SELECT 1 FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey AND standing = 'dreaming' LIMIT 1`, { taskKey }) !== undefined
  }

  /** Has all dreams of a task not have read an entry. */
  unreadBy(taskKey: string, id: number): void {
    for (const row of this.#all(`SELECT id FROM lyntai_memory_node WHERE engine = @own AND task_key = @taskKey AND standing = 'dreaming'`, { taskKey })) if (listIn(this.held(row.id)!.metadata['dream.read']).includes(id)) this.unread(row.id, [id])
  }

  /** The entries among the items that are about a subject, the newest first. */
  about(subject: string, taskKey: string, scope: string | undefined, limit: number): number[] {
    return this.#all(`SELECT n.node_id FROM lyntai_memory_subject n WHERE ${inTask} AND n.subject = @subject AND ${amongItems}
      ORDER BY n.node_id DESC LIMIT @limit`, { subject, taskKey, scope, limit }).map((row) => row.node_id)
  }

  #all(sql: string, values: Row): Row[] {
    return this.#prepare(sql).all(this.#bound(values))
  }

  #get(sql: string, values: Row): Row | undefined {
    return this.#prepare(sql).get(this.#bound(values))
  }

  #run(sql: string, values: Row): number {
    const statement = this.#prepare(sql)
    // with the changes comes the last row that was written, and the indexes number theirs beyond what a number holds
    statement.setReadBigInts(true)
    return Number(statement.run(this.#bound(values)).changes)
  }

  #prepare(sql: string): StatementSync {
    let statement = this.#statements.get(sql)
    if (!statement) {
      statement = this.#db.prepare(sql)
      statement.setAllowUnknownNamedParameters(true)
      this.#statements.set(sql, statement)
    }
    return statement
  }

  #bound(values: Row): Record<string, SQLInputValue> {
    return Object.fromEntries(Object.entries({ ...values, engine: this.#engine, own: ownOf(this.#engine) }).map(([name, value]) => [name, value ?? null]))
  }
}

/** Of a subject, that its entry stands among the items. */
const amongItems = '(SELECT o.standing FROM lyntai_memory_node o WHERE o.id = n.node_id) IS NULL'
/** All that an entry says, with what was said beside it. */
const withWords = `n.headline, n.content, n.metadata, ${dreamOf('n.id')} AS dream`
const wordsOfRow = (row: Row): string => `${row.headline}\n${row.content}\n${wordsBeside(metadataIn(row.metadata, row.dream !== null))}`
/** Whether something was deleted for an entry that a dream wrote, which tells it now. */
const tellsGone = `EXISTS (SELECT 1 FROM lyntai_memory_claim c JOIN lyntai_memory_node g ON g.id = c.about WHERE c.entry = n.id AND c.what = 'placed' AND g.standing = 'gone')`

/** The metadata a write leaves: what it states, be that nothing, else what is there. */
const stated = 'CASE WHEN @states = 1 THEN @metadata ELSE metadata END'

/** What tells how a source stands: whether it is there, and sound if a dream wrote it, and whether what took its place is a dream's that says the same. */
const ofSource = `n.id, n.standing, ${noteOf('n', 'dream.out')} AS out, ${dreamOf('n.id')} AS dream, n.valid_from, n.valid_to, n.superseded_by, n.superseded_at, n.ended_reason,
  EXISTS (SELECT 1 FROM lyntai_memory_claim c WHERE c.about = n.id AND c.successor = n.superseded_by AND c.at = n.superseded_at AND c.what = 'placed') AS merged`

/** What is kept of what a dream noted of an entry, once its words are gone: numbers and times. */
const ofPlace = ['dream.id', 'dream.what', 'dream.holds', 'dream.through', 'dream.out', 'dream.again', 'dream.anew', 'from.over']

/** What tells an entry, by the pairs given as `@places`: another where its words are gone. */
const tellerOf = (id: string): string => `COALESCE((SELECT a.value ->> 1 FROM json_each(@places) a WHERE a.value ->> 0 = ${id}), ${id})`

const distinct = <T extends object>(rows: T[]): T[] => [...new Map(rows.map((row) => [JSON.stringify(row), row])).values()]

const select = (from = 'lyntai_memory_node n', more = ''): string =>
  `SELECT ${columns}${more} FROM ${from} JOIN lyntai_memory_position p ON p.engine = @engine`


/** The .NET library's key of an entry, and one more part for the kind it does not know. */
const hashOf = ({ content, occurrence, kind }: Identity): string =>
  [sha256(content), ...(occurrence === undefined && kind === undefined ? [] : [occurrence === undefined ? '' : sha256(occurrence)]),
    ...(kind === undefined ? [] : [sha256(kind)])].join(':')

/** Whose rows those are that stand so: entries, or what the memory keeps for itself. */
const engineOf = (standing: Standing | undefined): string => ((standing ?? 'beside') === 'beside' ? '@engine' : '@own')

const cueOf = (standing: Standing | undefined): Standing => (standing === 'beside' ? 'beside-cue' : 'cue')

function cosineTo(query: Float32Array): (stored: Uint8Array) => number {
  const length = Math.sqrt(query.reduce((sum, x) => sum + x * x, 0))
  return (stored) => {
    if (stored.byteLength !== query.byteLength) return 0
    const vector = new Float32Array(stored.buffer, stored.byteOffset, query.length)
    let dot = 0
    let squared = 0
    // one plain loop: this runs over every vector of a task, on the caller's thread
    for (let i = 0; i < query.length; i++) {
      const x = vector[i]!
      dot += query[i]! * x
      squared += x * x
    }
    return dot / (length * Math.sqrt(squared)) || 0
  }
}

function seedsOf(rows: Row[]): Seed[] {
  const matches = rows.filter((row) => row.matched !== 0).length
  let place = 0
  return rows.map((row) => {
    const matched = row.matched !== 0
    return { ...nodeOf(row), matched, relevance: matched ? 1 - place++ / matches : 0, wordWeight: matched ? -row.score : 0 }
  })
}

function nodeOf(row: Row): Node {
  return {
    id: row.id,
    taskKey: row.task_key,
    scope: row.scope,
    headline: row.headline,
    content: row.content,
    occurrence: row.occurrence ?? undefined,
    grade: row.grade === 2 ? 'authoritative' : 'associative',
    metadata: metadataIn(row.metadata, row.dream !== null),
    stability: row.stability,
    salience: row.salience,
    age: row.age,
    degree: row.degree,
    strength: row.strength,
    strengthAge: row.strength_age,
    validity: validityOf(row),
    revision: row.revision,
    kind: row.entry_kind ?? undefined,
    standing: row.standing ?? undefined,
    days: row.days?.split(' '),
    recheck: row.recheck ?? undefined,
    raised: timeOf(row.confirmed_at),
    written: timeOf(row.created_at)!,
  }
}

function validityOf(row: Row): Validity | undefined {
  const [from, to, supersededAt] = [timeOf(row.valid_from), timeOf(row.valid_to), timeOf(row.superseded_at)]
  if (!from && !to && !supersededAt) return undefined
  return {
    from,
    end: to && supersededAt ? (to < supersededAt ? to : supersededAt) : (to ?? supersededAt),
    supersededBy: row.superseded_by ?? undefined,
    endedReason: row.ended_reason ?? undefined,
  }
}

// written as the .NET library writes them, so the two kinds sort together: '2026-01-31 09:30:00.25+00:00'
export const timeText = (time: Date | undefined): string | undefined =>
  time?.toISOString().replace('T', ' ').replace(/\.?0*Z$/, '+00:00')

export const timeOf = (text: string | null): Date | undefined =>
  text === null ? undefined : new Date(text.replace(' ', 'T').replace(/(\+00:00)?$/, 'Z'))

const metadataText = (metadata: Record<string, string> | undefined): string | undefined =>
  metadata && Object.keys(metadata).length > 0
    ? JSON.stringify(Object.fromEntries(Object.entries(metadata).sort(([a], [b]) => (a < b ? -1 : 1))))
    : undefined
