import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import type { Tick } from './decay.ts'
import type { Claim } from './claims.ts'
import { dreamKinds, listIn, sha256 } from './notes.ts'
import { placesReserved } from './ranking.ts'
import { indexOf, indexPairs, openDatabase, type Standing } from './schema.ts'
import { narrow, pairsAsked, wordsIn } from './search-terms.ts'
import type { Grade, Validity } from './types.ts'

const ties = 'FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1'
const columns = `n.id, n.task_key, n.scope, n.headline, n.content, n.occurrence, n.grade, n.metadata, n.stability, n.salience,
  n.valid_from, n.valid_to, n.superseded_by, n.superseded_at, n.ended_reason, n.revision,
  n.entry_kind, n.standing, n.days, n.recheck, n.confirmed_at, n.created_at,
  p.position - n.last_recalled_position AS age,
  (SELECT COUNT(*) ${ties}) AS degree,
  (SELECT COALESCE(SUM(e.weight), 0) ${ties}) AS strength,
  (SELECT COALESCE(p.position - MAX(e.strengthened_position), 0) ${ties}) AS strength_age`
const inTask = 'n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)'
/** What one reading is about: the entries among the items, or those of one kind; or the other words these are found by. */
const inQuestion = 'n.standing IS @standing AND (@kind IS NULL OR n.entry_kind = @kind)'
/** Kept for the memory itself: words an entry is found by, and what a dream read. */
const inside = `COALESCE(n.standing, 'beside') <> 'beside'`
/** Neither made nor noted by a dream; what one put in the place of the originals counts as one of them. */
const undreamt = `COALESCE(n.entry_kind, '') NOT IN ('${dreamKinds.join(`', '`)}')`
/** Written by a dream, wherever it stands. */
const dreamt = `EXISTS (SELECT 1 FROM lyntai_memory_node_meta m WHERE m.node_id = n.id AND m.key = 'dream.id')`
const latest = 'n.salience DESC, n.last_recalled_position DESC, n.id DESC'
const position = '(SELECT position FROM lyntai_memory_position WHERE engine = @engine)'

/** The kinds of tie the memory itself writes: the order of writing, what a dream connected, and what it can tell of two entries by itself. */
export const orderKinds = ['precedes', 'follows', 'precedes-in-thread', 'follows-in-thread']
export const ownKinds = [...orderKinds, 'dreamt', 'recalled-with', 'resembles', 'shares-subject', 'comes-from', 'led-to', 'builds-on']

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

export interface Neighbour extends Node {
  from: number
  /** What ties it. */
  tie: string
  weight: number
  tieAge: number
}

/** What a reading is about: the entries among the items, or those of a kind; or the other words these are found by. */
export interface About {
  kind?: string
  cues?: boolean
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
  kind?: string
  metadata: Record<string, string>
  written: string
  validFrom?: string
  supersededBy?: number
  supersededAt?: string
  endedReason?: string
  validTo?: string
}

/** Something an entry came from, and how that ended. */
export interface Source {
  id: number
  from?: Date
  end?: Date
  by?: number
  reason?: string
}

/** As much of an entry as is needed to choose among many. */
export interface Outline {
  id: number
  text: string
  metadata?: Record<string, string>
  written: Date
}

type Row = Record<string, any>

export class Store {
  readonly #db: DatabaseSync
  readonly #engine: string
  readonly #statements = new Map<string, StatementSync>()
  readonly #beside: Map<string, boolean>

  /** `beside` says of some kinds whether they stand beside the items. */
  constructor(path: string, engine: string, beside: Map<string, boolean>) {
    this.#db = openDatabase(path)
    this.#engine = engine
    this.#beside = beside
    for (const kind of beside.keys()) this.#arrange(kind)
  }

  close(): void {
    this.#db.close()
  }

  /** Runs `work` over one state of the file, whatever another process does meanwhile. Waits for nobody. */
  reading<T>(work: () => T): T {
    return this.transaction(work, 'BEGIN')
  }

  /** Runs what can be done without, whole or not at all: not when the file is closed, or stays locked for longer than `wait`. */
  attempt<T>(work: () => T, wait = 5000): T | undefined {
    if (!this.#db.isOpen) return undefined
    this.#db.exec(`PRAGMA busy_timeout = ${wait}`)
    try {
      return this.transaction(work)
    } catch (error) {
      if ((error as { code?: string }).code !== 'ERR_SQLITE_ERROR') throw error
      return undefined
    } finally {
      this.#db.exec('PRAGMA busy_timeout = 5000')
    }
  }

  /** Runs `work` whole or not at all. */
  transaction<T>(work: () => T, begin = 'BEGIN IMMEDIATE'): T {
    this.#db.exec(begin)
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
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
    const held = this.#get(`SELECT n.standing FROM lyntai_memory_node n WHERE n.engine = @engine AND n.entry_kind = @kind AND NOT ${inside} LIMIT 1`, { kind })
    return held ? held.standing ?? undefined : kind === 'dream-note' ? 'beside' : undefined
  }

  /** Moves the entries of a kind to where the application now says they stand. */
  #arrange(kind: string): void {
    const standing = this.standingOf(kind), values = { kind, standing, cue: cueOf(standing) }
    const strays = `n.engine = @engine AND n.entry_kind = @kind AND CASE WHEN ${inside} THEN n.standing <> @cue ELSE n.standing IS NOT @standing END`
    if (!this.#get(`SELECT 1 FROM lyntai_memory_node n WHERE ${strays} LIMIT 1`, values)) return
    this.transaction(() => {
      const moved = this.#all(`UPDATE lyntai_memory_node AS n SET standing = CASE WHEN ${inside} THEN @cue ELSE @standing END WHERE ${strays} RETURNING id`, values)
      for (const { id } of moved) indexPairs(this.#db, id)
    })
  }

  /** The kinds of a task that stand beside the items. */
  besideKinds(taskKey: string): string[] {
    const next = (after: string) => `SELECT MIN(entry_kind) FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND standing = 'beside'${after}`
    return this.#all(`WITH RECURSIVE k(kind) AS (${next('')} UNION ALL SELECT (${next(' AND entry_kind > k.kind')}) FROM k WHERE k.kind IS NOT NULL)
      SELECT kind FROM k WHERE kind IS NOT NULL`, { taskKey }).map((row) => row.kind)
  }

  /** Whether a task has other words to find these entries by. */
  hasCues(taskKey: string, kind: string | undefined): boolean {
    return this.#get(`SELECT 1 FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey AND standing = @cue LIMIT 1`,
      { taskKey, cue: cueOf(this.standingOf(kind)) }) !== undefined
  }

  /** The values that `inQuestion` goes by. */
  #about({ kind, cues }: About): { kind?: string; standing?: Standing } {
    const standing = this.standingOf(kind)
    return { kind, standing: cues ? cueOf(standing) : standing }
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
      // the entry last begun has the key of the words, and one before it makes way
      this.#run(`UPDATE lyntai_memory_node SET content_hash = content_hash || '#' || id
        WHERE engine = @engine AND task_key = @taskKey AND scope = @scope AND content_hash = @hash`, values)
      return this.#get(`INSERT INTO lyntai_memory_node (engine, task_key, scope, headline, content, content_hash, occurrence, grade,
          metadata, created_at, written_at, last_recalled_position, stability, valid_from, valid_to, entry_kind, standing, days, recheck)
        VALUES (@engine, @taskKey, @scope, COALESCE(@headline, @derivedHeadline), @content, @hash, @occurrence, COALESCE(@grade, 1),
          @metadata, @now, @now, ${position} - @age, @stability, COALESCE(@validFrom, @validFromIfUnset), @validTo, @kind, @standing, @days, @recheck)
        RETURNING id`, values)!.id
    }
    // an entry that was ended keeps the time it held
    const validFrom = 'CASE WHEN ended_reason IS NULL THEN COALESCE(@validFrom, valid_from, @validFromIfUnset) ELSE valid_from END'
    const validTo = 'CASE WHEN ended_reason IS NULL THEN COALESCE(@validTo, valid_to) ELSE valid_to END'
    this.#run(`UPDATE lyntai_memory_node SET
        last_recalled_position = ${position},
        headline = COALESCE(@headline, headline),
        grade = COALESCE(@grade, grade),
        metadata = COALESCE(@metadata, metadata),
        written_at = @now,
        days = COALESCE(@days, days),
        valid_from = ${validFrom},
        valid_to = ${validTo},
        recheck = COALESCE(@recheck, recheck),
        revision = revision + (COALESCE(@headline, headline) IS NOT headline OR COALESCE(@grade, grade) IS NOT grade
          OR COALESCE(@recheck, recheck) IS NOT recheck OR COALESCE(@metadata, metadata) IS NOT metadata OR ${validFrom} IS NOT valid_from OR ${validTo} IS NOT valid_to)
      WHERE id = @id`, values)
    return held
  }

  node(id: number): Node | undefined {
    const row = this.#get(`${select()} WHERE n.id = @id AND n.engine = @engine`, { id })
    return row && nodeOf(row)
  }

  /** These entries, in the order they were written. */
  some(ids: Iterable<number>): Node[] {
    return this.#all(`${select()} WHERE n.engine = @engine AND n.id IN (SELECT value FROM json_each(@ids)) ORDER BY n.id`, { ids: JSON.stringify([...ids]) }).map(nodeOf)
  }

  /** The entries in these words, the one last begun first. */
  inWords(identity: Identity): Node[] {
    const { taskKey, scope } = identity
    // '$' comes right after the '#' that marks one that made way, so this is a range of the index
    return this.#all(`${select()} WHERE n.engine = @engine AND n.task_key = @taskKey AND n.scope = @scope
      AND n.content_hash >= @hash AND n.content_hash < @hash || '$' ORDER BY n.id DESC`, { taskKey, scope, hash: hashOf(identity) }).map(nodeOf)
  }

  nodes(taskKey: string, scope: string | undefined): Node[] {
    return this.#all(`${select()} WHERE ${inTask} AND NOT ${inside}`, { taskKey, scope }).map(nodeOf)
  }

  /** What the query matches, best first, with authoritative entries ahead; what was used last when there is no query. */
  seed(taskKey: string, scope: string | undefined, query: string | undefined, limit: number, about: About = {}): Seed[] {
    const where = { taskKey, scope, limit, ...this.#about(about) }
    const said = query?.trim()
    const hits = said ? this.#matching(said, where) : this.#best(undefined, latest, where)
    const found = new Set(hits.map((h) => h.id))
    const authoritative = [
      ...hits.filter((h) => h.grade === 2),
      ...this.#all(`${select()} WHERE ${inTask} AND ${inQuestion} AND n.grade = 2 ORDER BY ${latest} LIMIT @limit`, where)
        .filter((row) => !found.has(row.id))
        .map((row) => ({ ...row, matched: 0 })),
    ]
    const others = hits.filter((h) => h.grade !== 2)
    const reserved = placesReserved(authoritative.length, others.length, limit)
    return seedsOf([...authoritative.slice(0, reserved), ...others.slice(0, limit - reserved)])
  }

  #matching(said: string, where: Row): Row[] {
    const words = wordsIn(said), pairs = pairsAsked(said).slice(0, 256)
    const index = indexOf(where.standing)
    const any = (terms: string[]) => terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ')
    const matches = [...(words.length > 0 ? ['fts'] : []), ...(pairs.length > 0 ? ['pairs'] : [])]
      .map((part) => `SELECT rowid AS id, rank AS score FROM ${index}_${part} WHERE ${index}_${part} MATCH @${part}`)
    const hits = matches.length === 0 ? [] : this.#best(
      `SELECT id, SUM(score) AS score FROM (${matches.join(' UNION ALL ')}) GROUP BY id`, 'n.salience DESC, n.id DESC',
      { ...where, fts: any(words), pairs: any(pairs) },
    )
    // the index has nothing shorter than three letters, and folds case in fewer scripts
    const terms = matches.length === 0 ? [said] : words
    if (hits.length > 0 || terms.length === 0) return hits
    return this.#best(`SELECT * FROM (SELECT id, -lyntai_held(headline || char(10) || content, @terms) AS score
      FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey) WHERE score < 0`, latest,
    { ...where, terms: terms.map((t) => narrow(t).toUpperCase()).join('\n') })
  }

  /** The best of each grade among the entries a statement finds, each with a score, the lowest first; or among them all. */
  #best(found: string | undefined, order: string, values: Row): Row[] {
    const from = found ? 'f.score FROM found f CROSS JOIN lyntai_memory_node n ON n.id = f.id' : '0 AS score FROM lyntai_memory_node n'
    // first which, and only then what is told of them, since that takes a look at every tie
    const of = (grade: string) => `SELECT * FROM (SELECT n.id, ${from} WHERE ${inTask} AND ${inQuestion} AND n.grade ${grade} 2 ORDER BY score, ${order} LIMIT @limit)`
    return this.#all(`WITH ${found ? `found AS MATERIALIZED (${found}), ` : ''}page AS (${of('=')} UNION ALL ${of('<>')})
      ${select('page JOIN lyntai_memory_node n ON n.id = page.id', ', page.score')} ORDER BY page.score, ${order}`, values)
  }

  /** The entries among the items, or `of` one kind, that these are tied to in their task, one tie of each kind to each, the strongest first. */
  neighbours(ids: number[], taskKey: string, limits: { kinds?: string[]; without?: string[]; perKind: number; total: number; of?: string }): Neighbour[] {
    return this.#all(`SELECT ${columns}, x.from_id, x.kind, x.weight, p.position - x.strengthened_position AS tie_age
      FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY weight DESC, to_id DESC) AS kind_place
            FROM (SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.to_id, e.kind ORDER BY e.weight DESC, e.from_id DESC) AS pair_place
                  FROM lyntai_memory_edge e CROSS JOIN lyntai_memory_node t ON t.id = e.to_id
                  WHERE e.from_id IN (SELECT value FROM json_each(@ids)) AND e.to_id NOT IN (SELECT value FROM json_each(@ids))
                    AND t.engine = @engine AND t.task_key = @taskKey AND CASE WHEN @of IS NULL THEN t.standing IS NULL ELSE t.entry_kind = @of END
                    AND (@kinds IS NULL OR e.kind IN (SELECT value FROM json_each(@kinds)))
                    AND e.kind NOT IN (SELECT value FROM json_each(@without)))
            WHERE pair_place = 1) x
      JOIN lyntai_memory_node n ON n.id = x.to_id JOIN lyntai_memory_position p ON p.engine = n.engine
      WHERE x.kind_place <= @perKind ORDER BY x.weight DESC, n.id DESC, x.kind LIMIT @total`, {
      ids: JSON.stringify(ids),
      taskKey,
      kinds: limits.kinds && JSON.stringify(limits.kinds),
      without: JSON.stringify(limits.without ?? []),
      perKind: limits.perKind,
      total: limits.total,
      of: limits.of,
    }).map((row) => ({ ...nodeOf(row), from: row.from_id, tie: row.kind, weight: row.weight, tieAge: row.tie_age }))
  }

  /** The ties among these entries, but for the kinds left out. */
  among(ids: number[], without: string[]): { from: number; to: number; kind: string }[] {
    return this.#all(`SELECT from_id AS "from", to_id AS "to", kind FROM lyntai_memory_edge
      WHERE from_id IN (SELECT value FROM json_each(@ids)) AND to_id IN (SELECT value FROM json_each(@ids))
        AND kind NOT IN (SELECT value FROM json_each(@without)) ORDER BY from_id, to_id, kind`,
    { ids: JSON.stringify(ids), without: JSON.stringify(without) }) as { from: number; to: number; kind: string }[]
  }

  /**
   * What each of these entries came from, when that began to hold and when it ended, and by what or why, if it did. That a dream put another in its
   * place, which says the same, is no end of it before that one ends.
   */
  sources(ids: number[]): Map<number, Source[]> {
    const merged = `EXISTS (SELECT 1 FROM lyntai_memory_claim c WHERE c.about = n.id AND c.successor = n.superseded_by AND c.at = n.superseded_at AND c.what = 'placed') AS merged`
    const parts = `n.valid_from, n.valid_to, n.superseded_by, n.superseded_at, n.ended_reason, ${merged}`
    const rows = this.#all(`SELECT e.from_id, e.to_id, ${parts} FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.to_id
      WHERE e.kind = 'comes-from' AND e.from_id IN (SELECT value FROM json_each(@ids)) ORDER BY e.to_id`, { ids: JSON.stringify(ids) })
    const endOf = (row: Row, seenFrom: number): Pick<Source, 'end' | 'by' | 'reason'> => {
      if (row.merged && row.ended_reason === null && row.valid_to === null) {
        const other = row.superseded_by === seenFrom ? undefined : this.#get(`SELECT ${parts} FROM lyntai_memory_node n WHERE n.id = @id`, { id: row.superseded_by })
        if (other || row.superseded_by === seenFrom) return other ? endOf(other, seenFrom) : {}
      }
      return { end: validityOf(row)?.end, by: row.superseded_by ?? undefined, reason: row.ended_reason ?? undefined }
    }
    return Map.groupBy(rows.map((row) => ({ of: row.from_id as number, id: row.to_id as number, from: timeOf(row.valid_from), ...endOf(row, row.from_id) })), (one) => one.of)
  }

  /** The other end of every tie of these kinds, with its kind read from the entry. A tie stated from one end alone counts from both. */
  ties(ids: Iterable<number>, kinds: string[]): { id: number; other: number; kind: string }[] {
    return this.#all(`SELECT from_id AS id, to_id AS other, kind FROM lyntai_memory_edge
      WHERE from_id IN (SELECT value FROM json_each(@ids)) AND kind IN (SELECT value FROM json_each(@kinds))
      UNION SELECT to_id, from_id, kind FROM lyntai_memory_edge
      WHERE to_id IN (SELECT value FROM json_each(@ids)) AND kind IN (SELECT value FROM json_each(@kinds)) AND kind NOT IN ('comes-from', 'led-to')`,
    { ids: JSON.stringify([...ids]), kinds: JSON.stringify(kinds) }) as { id: number; other: number; kind: string }[]
  }

  /** What replaced these entries, and what they replaced. */
  versions(ids: Iterable<number>): { id: number; other: number }[] {
    return this.#all(`SELECT id, superseded_by AS other FROM lyntai_memory_node WHERE superseded_by IS NOT NULL AND id IN (SELECT value FROM json_each(@ids))
      UNION SELECT superseded_by, id FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids))`,
    { ids: JSON.stringify([...ids]) }) as { id: number; other: number }[]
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

  /** The entries that belong to something: those that name a story, and those tied by these kinds. */
  belonging(taskKey: string, kinds: string[]): Outline[] {
    return this.#outlines(`NOT ${inside} AND ${undreamt} AND n.id IN (
      SELECT node_id FROM lyntai_memory_node_meta WHERE key IN ('said.story', 'story', 'moment.at')
      UNION SELECT from_id FROM lyntai_memory_edge WHERE kind IN (SELECT value FROM json_each(@kinds)))`, { taskKey, kinds: JSON.stringify(kinds) })
  }

  /** The entries that hold at a time, but those dreams wrote: those among the items, or `all`. */
  holding(taskKey: string, scope: string | undefined, at: Date, all: boolean): Outline[] {
    return this.#outlines(`${all ? `NOT ${inside}` : 'n.standing IS NULL'} AND ${undreamt} AND (n.valid_from IS NULL OR n.valid_from <= @at) AND (n.valid_to IS NULL OR n.valid_to > @at)
      AND (n.superseded_at IS NULL OR n.superseded_at > @at)`, { taskKey, scope, at: timeText(at) })
  }

  #outlines(which: string, values: Row): Outline[] {
    return this.#all(`SELECT n.id, n.headline || char(10) || n.content AS text, n.metadata, n.created_at FROM lyntai_memory_node n
      WHERE ${inTask} AND ${which} ORDER BY n.id`, values)
      .map((row) => ({ id: row.id, text: row.text, metadata: row.metadata ? JSON.parse(row.metadata) : undefined, written: timeOf(row.created_at)! }))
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
    const held = this.#all(`SELECT n.id, n.content FROM lyntai_memory_node n WHERE ${inTask} AND n.standing = @standing AND n.occurrence GLOB @of ORDER BY n.id`,
      { taskKey, scope, standing, of: `cue/${id}/*` })
    if (held.map((h) => h.content).join('\0') === wordings.join('\0')) return []
    this.remove(held.map((h) => h.id))
    return wordings.map((content, i) => ({
      content,
      id: this.keep({ taskKey, scope, content, kind, standing, validFrom: now, validTo: now, occurrence: `cue/${id}/${i}`, derivedHeadline: '', now, tick: { advance: 0, stability: 1 } }, undefined),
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
    return this.#all(`SELECT id, json_extract(metadata, '$."dream.read"') AS read FROM lyntai_memory_node WHERE engine = @engine AND task_key = @taskKey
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

  /** Has a claim be of another entry, or of another dream; and what it hides be hidden by whatever it names now. */
  moveClaim({ id, about, by: was, at }: Claim, { dream, entry, by, what }: Partial<Pick<Claim, 'dream' | 'entry' | 'by' | 'what'>>): void {
    this.#run(`UPDATE lyntai_memory_claim SET dream = COALESCE(@dream, dream), entry = COALESCE(@entry, entry), successor = COALESCE(@by, successor), what = COALESCE(@what, what)
      WHERE id = @id`, { id, dream, entry, by, what })
    if (by !== undefined) this.#run(`UPDATE lyntai_memory_node SET superseded_by = @by, revision = revision + 1
      WHERE id = @about AND engine = @engine AND superseded_by = @was AND superseded_at = @at`, { about, by, was, at })
  }

  /** What an entry replaced, whoever said so. */
  replacedBy(id: number): number[] {
    return this.#all('SELECT id FROM lyntai_memory_node WHERE superseded_by = @id AND engine = @engine', { id }).map((row) => row.id)
  }

  /** Has what an entry replaced be replaced by another. */
  handHistory(id: number, on: number): void {
    this.#run('UPDATE lyntai_memory_node SET superseded_by = @on, revision = revision + 1 WHERE superseded_by = @id AND engine = @engine', { id, on })
  }

  /** What was made of an entry. */
  madeOf = (id: number): number[] =>
    this.#all(`SELECT DISTINCT from_id AS id FROM lyntai_memory_edge WHERE to_id = @id AND kind IN ('comes-from', 'builds-on')`, { id }).map((row) => row.id)

  /** Has one that was made of an entry come from `sources` instead, and be built on `bases` if it was on that. */
  moveTies(id: number, made: number, sources: number[], bases: number[]): void {
    for (const [one, other, kind, on] of [['from_id', 'to_id', 'comes-from', sources], ['to_id', 'from_id', 'led-to', sources], ['from_id', 'to_id', 'builds-on', bases]] as const) {
      const values = { id, made, on: JSON.stringify(on) }
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT e.${one}, s.value, e.kind, e.weight, e.strengthened_position, e.connects FROM lyntai_memory_edge e, json_each(@on) s
        WHERE e.${other} = @id AND e.kind = '${kind}' AND e.${one} = @made AND s.value <> @made`, values)
      this.#run(`DELETE FROM lyntai_memory_edge WHERE ${other} = @id AND kind = '${kind}' AND ${one} = @made`, values)
    }
  }

  strike(claims: Iterable<number>): void {
    this.#run('DELETE FROM lyntai_memory_claim WHERE id IN (SELECT value FROM json_each(@claims))', { claims: JSON.stringify([...claims]) })
  }

  keepSaid(claim: number, said: Claim['said']): void {
    this.#run('UPDATE lyntai_memory_claim SET said = @said WHERE id = @claim', { claim, said: JSON.stringify(said) })
  }

  held(id: number): Held | undefined {
    const row = this.#get(`SELECT id, entry_kind, metadata, created_at, valid_from, superseded_by, superseded_at, ended_reason, valid_to FROM lyntai_memory_node WHERE id = @id AND engine = @engine`, { id })
    return row && {
      id, kind: row.entry_kind ?? undefined, metadata: row.metadata ? JSON.parse(row.metadata) : {}, written: row.created_at, validFrom: row.valid_from ?? undefined, supersededBy: row.superseded_by ?? undefined,
      supersededAt: row.superseded_at ?? undefined, endedReason: row.ended_reason ?? undefined, validTo: row.valid_to ?? undefined,
    }
  }

  /** Writes whether an entry holds, and what stands in its place. */
  keepHeld({ id, supersededBy, supersededAt, endedReason, validTo }: Pick<Held, 'id' | 'supersededBy' | 'supersededAt' | 'endedReason' | 'validTo'>): void {
    this.#run(`UPDATE lyntai_memory_node SET superseded_by = @supersededBy, superseded_at = @supersededAt, ended_reason = @endedReason, valid_to = @validTo,
      revision = revision + 1 WHERE id = @id AND engine = @engine`, { id, supersededBy, supersededAt, endedReason, validTo })
  }

  keepMetadata(id: number, metadata: Record<string, string>): void {
    this.#run('UPDATE lyntai_memory_node SET metadata = @metadata WHERE id = @id AND engine = @engine', { id, metadata: metadataText(metadata) })
  }

  /** The number of the entry written last. */
  last(): number {
    return this.#get('SELECT MAX(id) AS id FROM lyntai_memory_node', {})!.id
  }

  /** What a direction has to read again, since what it had made of it was built on something that was taken back; and after which entry that was. */
  readAgain(taskKey: string, direction: string): { read: number[]; after: number }[] {
    return this.#all(`SELECT m.value FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id
      JOIN lyntai_memory_node_meta d ON d.node_id = n.id AND d.key = 'dream.direction' AND d.value = @direction
      WHERE m.key = 'dream.again' AND n.engine = @engine AND n.task_key = @taskKey ORDER BY n.id`, { taskKey, direction }).map((row) => JSON.parse(row.value))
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

  /** The entries of a scope, or those with these ids, and the words these are found by. Never the record of a dream. */
  named(taskKey: string, what: string | number[]): number[] {
    const ids = Array.isArray(what)
    return this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} AND n.standing IS NOT 'dreaming'${ids ? ` AND NOT ${inside} AND n.id IN (SELECT value FROM json_each(@ids))` : ''}`,
      { taskKey, scope: ids ? undefined : what, ids: ids ? JSON.stringify(what) : undefined }).map((row) => row.id)
  }

  /** What stands in the place of these entries because a dream put it there. */
  inPlaceOf(ids: number[]): number[] {
    return this.#all(`SELECT DISTINCT s.id FROM lyntai_memory_claim c CROSS JOIN lyntai_memory_node n ON n.id = c.about AND n.superseded_by = c.successor
      CROSS JOIN lyntai_memory_node s ON s.id = c.successor
      WHERE c.about IN (SELECT value FROM json_each(@ids)) AND c.what = 'placed'`, { ids: JSON.stringify(ids) }).map((row) => row.id)
  }

  /**
   * What dreams wrote of these entries, and so holds words of theirs. Not what was handed on to one of them, having been made of an entry that is
   * behind it now: that is older, or of the same dream.
   */
  dreamtOf(ids: number[]): number[] {
    return this.#all(`SELECT DISTINCT n.id FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id
      WHERE e.kind IN ('comes-from', 'builds-on') AND e.to_id IN (SELECT value FROM json_each(@ids)) AND e.from_id > e.to_id AND ${dreamt}
        AND NOT EXISTS (SELECT 1 FROM lyntai_memory_node_meta a JOIN lyntai_memory_node_meta b ON b.key = a.key AND b.value = a.value
          WHERE a.key = 'dream.id' AND a.node_id = e.from_id AND b.node_id = e.to_id)`, { ids: JSON.stringify(ids) }).map((row) => row.id)
  }

  /** The other words these entries are found by. */
  cuesOf(ids: number[]): string[] {
    return this.#all(`SELECT DISTINCT content FROM lyntai_memory_node WHERE engine = @engine AND standing IN ('cue', 'beside-cue')
      AND CAST(substr(occurrence, 5) AS INTEGER) IN (SELECT value FROM json_each(@ids)) ORDER BY id`, { ids: JSON.stringify(ids) }).map((row) => row.content)
  }

  /** What dreams wrote in any of these words, and nothing has replaced. */
  dreamtAs(taskKey: string, texts: string[]): Node[] {
    return this.#all(`${select()} JOIN lyntai_memory_node_meta m ON m.node_id = n.id AND m.key = 'dream.id'
      WHERE n.engine = @engine AND n.task_key = @taskKey AND n.content IN (SELECT value FROM json_each(@texts)) AND n.superseded_by IS NULL`,
    { taskKey, texts: JSON.stringify(texts) }).map(nodeOf)
  }

  /** What the dreams of a direction wrote, which is nothing new to the next of them. */
  writtenFor(taskKey: string, direction: string): number[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_node_meta m JOIN lyntai_memory_node n ON n.id = m.node_id
      WHERE m.key = 'dream.direction' AND m.value = @direction AND n.engine = @engine AND n.task_key = @taskKey`, { taskKey, direction }).map((row) => row.id)
  }

  /** What one dream wrote. */
  writtenBy(dream: number): Node[] {
    return this.#all(`${select()} JOIN lyntai_memory_node_meta m ON m.node_id = n.id AND m.key = 'dream.id' AND m.value = @dream
      WHERE n.engine = @engine`, { dream: String(dream) }).map(nodeOf)
  }

  /** Deletes entries, and with the other words these are found by. */
  remove(ids: number[], taskKey?: string): void {
    this.#run('DELETE FROM lyntai_memory_node WHERE engine = @engine AND id IN (SELECT value FROM json_each(@ids))', { ids: JSON.stringify(ids) })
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

  /** Has what people wrote from an entry, or what dreams wrote of it and holds its words, come from these as well. */
  passFrom(id: number, sources: number[], dreams: boolean): void {
    const holding = dreams ? JSON.stringify(this.dreamtOf([id])) : undefined
    if (sources.length > 0) for (const [one, other, kind] of [['from_id', 'to_id', 'comes-from'], ['to_id', 'from_id', 'led-to']]) {
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT n.id, s.value, '${kind}', e.weight, e.strengthened_position, e.connects FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id, json_each(@sources) s
        WHERE e.to_id = @id AND e.kind IN ('comes-from', 'builds-on') AND n.id <> s.value
          AND ${dreams ? 'n.id IN (SELECT value FROM json_each(@holding))' : `NOT ${dreamt}`} ORDER BY e.kind DESC`, { id, sources: JSON.stringify(sources), ...(dreams ? { holding } : {}) })
    }
  }

  /** Ties these as well to what people tied an entry to. */
  passTies(id: number, those: number[]): void {
    const values = { id, those: JSON.stringify(those), own: JSON.stringify(ownKinds) }
    if (those.length > 0) for (const [one, other] of [['from_id', 'to_id'], ['to_id', 'from_id']]) {
      this.#run(`INSERT OR IGNORE INTO lyntai_memory_edge (${one}, ${other}, kind, weight, strengthened_position, connects)
        SELECT s.value, e.${other}, e.kind, e.weight, e.strengthened_position, e.connects FROM lyntai_memory_edge e, json_each(@those) s
        WHERE e.${one} = @id AND e.${other} <> s.value AND e.connects = 1 AND e.kind NOT IN (SELECT value FROM json_each(@own))`, values)
    }
  }

  untie(a: number, b: number, kind: string): void {
    this.#run('DELETE FROM lyntai_memory_edge WHERE kind = @kind AND ((from_id = @a AND to_id = @b) OR (from_id = @b AND to_id = @a))', { a, b, kind })
  }

  /** The entry among the items that somebody wrote before this one: in the same scope, or anywhere in the task with the same value under a metadata key. */
  before(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number | undefined {
    // every write asks this, so each form ends in the index it goes by
    const latest = 'scope' in by
      ? 'FROM lyntai_memory_node n WHERE n.scope = @scope AND n.id < @id'
      : 'FROM lyntai_memory_node_meta m CROSS JOIN lyntai_memory_node n ON n.id = m.node_id WHERE m.key = @key AND m.value = @value AND m.node_id < @id'
    return this.#get(`SELECT n.id ${latest} AND n.engine = @engine AND n.task_key = @taskKey AND n.standing IS NULL AND NOT ${dreamt}
      ORDER BY ${'scope' in by ? 'n.id' : 'm.node_id'} DESC LIMIT 1`, { id, taskKey, ...by })?.id
  }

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

  /** Deletes some entries, or a whole task, and takes the words out of the index as well. */
  forget(taskKey: string, ids?: number[]): number {
    const which = `n.engine = @engine AND n.task_key = @taskKey${ids ? ' AND n.id IN (SELECT value FROM json_each(@ids))' : ''}`
    const values = { taskKey, ids: ids && JSON.stringify(ids) }
    const { entries } = this.#get(`SELECT COUNT(*) AS entries FROM lyntai_memory_node n WHERE ${which} AND NOT ${inside}`, values)!
    const removed = this.#run(`DELETE FROM lyntai_memory_node AS n WHERE ${which}`, values)
    if (ids) {
      this.#dropCues(taskKey)
      this.#run('UPDATE lyntai_memory_claim SET said = NULL WHERE about IN (SELECT value FROM json_each(@ids))', values)
    }
    for (const index of removed > 0 ? ['node_fts', 'node_pairs', 'beside_fts', 'beside_pairs'].map((name) => `lyntai_memory_${name}`) : []) {
      this.#run(`INSERT INTO ${index}(${index}) VALUES ('optimize')`, {})
    }
    return entries
  }

  /** Deletes what has faded, or was last written before a date. */
  prune(taskKey: string, scope: string | undefined, hasFaded: (node: Node) => boolean, before: Date | undefined): number {
    const pruned = this.#all(`${select(undefined, ', COALESCE(n.written_at, n.created_at) < @before AS old')}
        WHERE ${inTask} AND n.grade <> 2 AND n.standing IS NULL AND (n.recheck IS NULL OR n.recheck NOT LIKE 'open-matter%')
        AND NOT EXISTS (SELECT 1 FROM lyntai_memory_edge s JOIN lyntai_memory_node o ON o.id = s.from_id
          WHERE s.to_id = n.id AND s.kind = 'comes-from' AND NOT (o.entry_kind IN ('${dreamKinds.join(`', '`)}') AND o.ended_reason IS NOT NULL))
        AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL`, { taskKey, scope, before: timeText(before) })
      .filter((row) => row.old === 1 || hasFaded(nodeOf(row))).map((row) => row.id)
    if (pruned.length > 0) {
      this.remove(pruned, taskKey)
    }
    return pruned.length
  }

  /** Deletes the other words of entries that are gone. */
  #dropCues(taskKey: string): void {
    this.#run(`DELETE FROM lyntai_memory_node AS n WHERE n.engine = @engine AND n.task_key = @taskKey AND n.standing IN ('cue', 'beside-cue')
      AND NOT EXISTS (SELECT 1 FROM lyntai_memory_node o WHERE o.id = CAST(substr(n.occurrence, 5) AS INTEGER))`, { taskKey })
  }

  counts(taskKey: string, scope: string | undefined): { links: number; subjects: number } {
    return this.#get(`SELECT (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE ${inTask}) AS links,
      (SELECT COUNT(DISTINCT n.subject) FROM lyntai_memory_subject n WHERE ${inTask}) AS subjects`, { taskKey, scope }) as { links: number; subjects: number }
  }

  keepVector(id: number, model: string, vector: Float32Array, salience?: number): void {
    // from the entry, which may have been forgotten while the model was at work
    this.#run(`INSERT OR REPLACE INTO lyntai_memory_vector (node_id, model, vector)
      SELECT id, @model, @vector FROM lyntai_memory_node WHERE id = @id AND engine = @engine`,
    { id, model, vector: new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength) })
    if (salience !== undefined) this.#run('UPDATE lyntai_memory_node SET salience = @salience WHERE id = @id', { id, salience })
  }

  /** The entries nearest in meaning, the nearest first, each with its cosine. */
  nearest(vector: Float32Array, model: string, taskKey: string, scope: string | undefined, limit: number, about: About = {}): { id: number; score: number }[] {
    const cosine = cosineTo(vector)
    const rows = this.#prepare(`SELECT v.node_id AS id, v.vector FROM lyntai_memory_vector v JOIN lyntai_memory_node n ON n.id = v.node_id
      WHERE ${inTask} AND ${inQuestion} AND v.model = @model`).iterate(this.#bound({ taskKey, scope, model, ...this.#about(about) }))
    return Array.from(rows, (row) => ({ id: row.id as number, score: cosine(row.vector as Uint8Array) }))
      .sort((a, b) => b.score - a.score || b.id - a.id)
      .slice(0, limit)
  }

  /** The next entries without a vector of this model. */
  unembedded(model: string, taskKey: string | undefined, after: number, limit: number): { id: number; content: string }[] {
    return this.#all(`SELECT n.id, n.content FROM lyntai_memory_node n LEFT JOIN lyntai_memory_vector v ON v.node_id = n.id AND v.model = @model
      WHERE n.engine = @engine AND (@taskKey IS NULL OR n.task_key = @taskKey) AND v.node_id IS NULL AND n.id > @after
        AND n.standing IS NOT 'dreaming'
      ORDER BY n.id LIMIT @limit`, { model, taskKey, after, limit }) as { id: number; content: string }[]
  }

  keepSubjects(id: number, subjects: string[]): void {
    this.#run('DELETE FROM lyntai_memory_subject WHERE engine = @engine AND node_id = @id', { id })
    this.#run(`INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject)
      SELECT n.engine, n.id, n.task_key, n.scope, s.value FROM lyntai_memory_node n, json_each(@subjects) s WHERE n.id = @id`,
    { id, subjects: JSON.stringify(subjects) })
  }

  /** The subjects in use, the most used first. */
  subjects(taskKey: string, scope: string | undefined, limit: number): string[] {
    return this.#all(`SELECT n.subject FROM lyntai_memory_subject n WHERE ${inTask}
      GROUP BY n.subject ORDER BY COUNT(*) DESC, n.subject LIMIT @limit`, { taskKey, scope, limit }).map((row) => row.subject)
  }

  /** The entries about a subject, the newest first. */
  about(subject: string, taskKey: string, scope: string | undefined, limit: number): number[] {
    return this.#all(`SELECT n.node_id FROM lyntai_memory_subject n WHERE ${inTask} AND n.subject = @subject
      ORDER BY n.node_id DESC LIMIT @limit`, { subject, taskKey, scope, limit }).map((row) => row.node_id)
  }

  #all(sql: string, values: Row): Row[] {
    return this.#prepare(sql).all(this.#bound(values))
  }

  #get(sql: string, values: Row): Row | undefined {
    return this.#prepare(sql).get(this.#bound(values))
  }

  #run(sql: string, values: Row): number {
    return Number(this.#prepare(sql).run(this.#bound(values)).changes)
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
    return Object.fromEntries(Object.entries({ ...values, engine: this.#engine }).map(([name, value]) => [name, value ?? null]))
  }
}

const select = (from = 'lyntai_memory_node n', more = ''): string =>
  `SELECT ${columns}${more} FROM ${from} JOIN lyntai_memory_position p ON p.engine = n.engine`

/** The .NET library's key of an entry, and one more part for the kind it does not know. */
const hashOf = ({ content, occurrence, kind }: Identity): string =>
  [sha256(content), ...(occurrence === undefined && kind === undefined ? [] : [occurrence === undefined ? '' : sha256(occurrence)]),
    ...(kind === undefined ? [] : [sha256(kind)])].join(':')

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
    metadata: row.metadata ? JSON.parse(row.metadata) : undefined,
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
