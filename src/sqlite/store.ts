import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'
import { bare, narrow, pairsAsked, shortIn, waysToWrite, wordsIn } from '../search-terms.ts'
import type { Among, Hit, Identity, MemoryStore, NewNode, NewTie, Neighbour, Node, Source, Stated, Tie, Which } from '../store.ts'
import type { MemorySource, MemoryText } from '../types.ts'
import { grades, hashOf, keptAs, metadataFor, namesOf, nodeOf, timeOf, timeText, type Row } from './rows.ts'
import { indexOf, indexPairs, openDatabase, ownOf, type Standing } from './schema.ts'

const ties = 'FROM lyntai_memory_edge e WHERE e.from_id = n.id AND e.connects = 1'
/**
 * That the reason an entry has came with what took its place, and not with an end of its own. An earlier version did not note it, nor does the .NET library where it writes to the same file: there an end of its own is
 * where it stopped holding before it was replaced.
 */
const came = (row = '') => `(${row}ended_reason IS NOT NULL AND ${row}superseded_at IS NOT NULL AND COALESCE(${row}reason_came, ${row}valid_to IS NULL OR ${row}valid_to > ${row}superseded_at))`
const columns = `n.id, n.task_key, n.scope, n.headline, n.content, n.occurrence, n.grade, n.metadata, n.stability, n.difficulty, n.salience, n.valid_from, n.valid_to,
  n.superseded_by, n.superseded_at, n.ended_reason, ${came('n.')} AS reason_came, n.written_at, n.revision, n.entry_kind, n.standing, n.days, n.derived, n.recheck, n.confirmed_at, n.created_at, n.last_recalled_position,
  (SELECT COUNT(*) ${ties}) AS degree,
  (SELECT COALESCE(SUM(e.weight), 0) ${ties}) AS strength,
  (SELECT COALESCE(MAX(e.strengthened_position), 0) ${ties}) AS tied_at`
const inTask = 'n.engine = @engine AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope)'
/** The entries one reading is about. */
const inQuestion = 'AND n.standing IS @standing AND (@kind IS NULL OR n.entry_kind = @kind)'
/** The entries of these numbers. What else is asked of them has a `+` before the engine: SQLite would go by its index otherwise, through all there are, to come by a few. */
const byIds = 'n.id IN (SELECT value FROM json_each(@ids))'
const isOver = '(n.superseded_at IS NOT NULL OR n.valid_to IS NOT NULL)'
/** The entry that another wording finds. */
const ownerOf = 'CAST(substr(n.occurrence, 5) AS INTEGER)'
/** The rows by which an entry can be found: its own, and those of its other wordings; and the entry each of them means. */
const inReach = `n.engine IN (@engine, @own) AND n.task_key = @taskKey AND (@scope IS NULL OR n.scope = @scope) AND n.standing IS CASE n.engine WHEN @own THEN @cue ELSE @standing END AND (@kind IS NULL OR n.entry_kind = @kind)`
const meant = `CASE n.engine WHEN @own THEN ${ownerOf} ELSE n.id END`

/** Entries that name a story. A .NET sample stored the name as `thread`, which an application may use for its conversation key, so `thread` counts only next to that sample's `moment.at`. */
const inStory = `(SELECT node_id FROM lyntai_memory_node_meta WHERE key IN (${namesOf.story.filter((key) => key !== 'thread').map((key) => `'${key}'`).join(', ')})
  UNION ALL SELECT m.node_id FROM lyntai_memory_node_meta m CROSS JOIN lyntai_memory_node_meta s ON s.node_id = m.node_id AND s.key = 'thread' WHERE m.key = 'moment.at')`

/** With more words and pairs than these to go by, a question is not looked through for short words. */
const enoughTerms = 64

/** Up to this many bytes a file is written anew by a copy in memory. Of a larger one SQLite puts the copy into the system's temporary folder. */
const copiedInMemory = 100 * 2 ** 20
/** Whether it is SQLite that would not, since another process has the file, or there is no room. Then nothing was done, and the file is sound. */
const isRefusal = (error: unknown): boolean => (error as { code?: string }).code === 'ERR_SQLITE_ERROR'
const isReadOnly = (error: unknown): boolean => isRefusal(error) && ((error as { errcode?: number }).errcode ?? 0) % 256 === 8

/** Synchronous SQLite storage for one engine in a file. Engines default to `'memory'` and can share a database. */
export class SqliteStore implements MemoryStore {
  readonly #db: DatabaseSync
  /** Sees to what others have written to a file that lacks something and is opened for reading alone. */
  readonly #follow?: () => void
  readonly #engine: string
  readonly #statements = new Map<string, StatementSync>()
  readonly #apart = new Map<string, boolean>()
  /** What was compared last, while one state of the file is read: it is asked again where more of it is wanted. */
  #compared?: { vector: Float32Array; key: string; hits: Hit[] }

  constructor(path: string, engine = 'memory') {
    const { database, follow } = openDatabase(path)
    this.#db = database
    this.#follow = follow
    this.#engine = engine
  }

  close(): void {
    this.#db.close()
  }

  /**
   * Rebuild the database and truncate its write-ahead log. Refuses to renumber application tables without stable
   * integer primary keys. Returns false if cleanup cannot finish.
   */
  scrub(): boolean {
    const others = "name NOT GLOB 'lyntai_memory_*' AND name NOT GLOB 'sqlite_*'"
    const loose = this.#get(`SELECT name FROM pragma_table_list t WHERE schema = 'main' AND type = 'table' AND wr = 0 AND ${others}
      AND (NOT EXISTS (SELECT 1 FROM pragma_table_info(t.name) WHERE pk > 0) OR EXISTS (SELECT 1 FROM pragma_index_list(t.name) WHERE origin = 'pk')) LIMIT 1`, {})
    if (loose) throw new Error(`the rows of table '${loose.name}' have no INTEGER PRIMARY KEY and may get other numbers when the file is written anew; if nothing goes by these, run VACUUM yourself`)
    try {
      const { bytes } = this.#get('SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size', {})!
      this.#db.exec(`PRAGMA temp_store = ${bytes > copiedInMemory ? 'FILE' : 'MEMORY'}; VACUUM`)
      return !this.#get('PRAGMA wal_checkpoint(TRUNCATE)', {})!.busy
    } catch (error) {
      if (!isRefusal(error) || isReadOnly(error)) throw error
      return false
    }
  }

  reading<T>(work: () => T): T {
    return this.#within('BEGIN', work)
  }

  transaction<T>(work: () => T): T {
    // SQLite lets a write begin in a file that is opened for reading alone, and refuses the first change: so it does with this one, which is none
    return this.#within('BEGIN IMMEDIATE', () => { this.#db.exec('DELETE FROM main.lyntai_memory_position WHERE 0'); return work() })
  }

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

  #within<T>(begin: string, work: () => T): T {
    this.#follow?.()
    this.#db.exec(begin)
    this.#compared = undefined
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#db.isTransaction) this.#db.exec('ROLLBACK')
      throw error
    }
  }

  position(): { at: number; moved?: Date } {
    const row = this.#get('SELECT position, moved_at FROM lyntai_memory_position WHERE engine = @engine', {})
    return { at: row?.position ?? 0, moved: timeOf(row?.moved_at ?? null) }
  }

  moveTo(at: number, now: Date): void {
    this.#run(`INSERT INTO lyntai_memory_position (engine, position, moved_at) VALUES (@engine, @at, @now)
      ON CONFLICT (engine) DO UPDATE SET position = @at, moved_at = @now`, { at, now: timeText(now) })
  }

  numbered(least = 0): number {
    const held = this.#get("SELECT seq FROM main.sqlite_sequence WHERE name = 'lyntai_memory_node'", {})?.seq as number | undefined
    if (least > (held ?? 0)) this.#run(held === undefined ? "INSERT INTO main.sqlite_sequence (name, seq) VALUES ('lyntai_memory_node', @least)" : "UPDATE main.sqlite_sequence SET seq = @least WHERE name = 'lyntai_memory_node'", { least })
    return Math.max(least, held ?? 0)
  }

  insert(node: NewNode): number {
    return this.#insert('@engine', node.apart ? 'beside' : undefined, node)
  }

  #insert(engine: string, standing: Standing | undefined, node: Omit<NewNode, 'apart'>): number {
    const values = {
      taskKey: node.taskKey, scope: node.scope, headline: node.headline, content: node.content, hash: hashOf(node), occurrence: node.occurrence, grade: grades[node.grade ?? 'associative'],
      metadata: metadataFor(node), now: timeText(node.now), restated: timeText(node.restated), position: node.position, stability: node.stability, validFrom: timeText(node.validFrom), validTo: timeText(node.validTo),
      kind: node.kind, standing, days: node.days?.join(' '), recheck: node.recheck, derived: node.derived && 1, id: node.id, difficulty: node.difficulty, salience: node.salience,
    }
    // the entry last begun has the key of the words, and one before it makes way
    this.#run(`UPDATE lyntai_memory_node SET content_hash = content_hash || '#' || id WHERE engine = ${engine} AND task_key = @taskKey AND scope = @scope AND content_hash = @hash`, values)
    const { id } = this.#get(`INSERT INTO lyntai_memory_node (id, difficulty, salience, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at,
        last_recalled_position, stability, valid_from, valid_to, entry_kind, standing, days, recheck, derived)
      VALUES ((SELECT @id WHERE @id > COALESCE((SELECT seq FROM main.sqlite_sequence WHERE name = 'lyntai_memory_node'), 0)), COALESCE(@difficulty, 5), COALESCE(@salience, 1), ${engine}, @taskKey, @scope, @headline, @content, @hash, @occurrence, @grade, @metadata, @now, COALESCE(@restated, @now), @position, @stability, @validFrom, @validTo, @kind, @standing, @days, @recheck, @derived)
      RETURNING id`, values)!
    indexPairs(this.#db, id)
    return id
  }

  state(id: number, stated: Stated, { now, used, identity }: { now: Date; used?: number; identity?: Identity }): void {
    const held = this.#get('SELECT metadata FROM lyntai_memory_node WHERE id = @id AND engine = @engine', { id })
    if (!held) return
    const metadata = metadataFor(stated, held.metadata)
    // an entry that was ended keeps the time it held
    const changes = {
      headline: 'COALESCE(@headline, headline)', grade: 'COALESCE(@grade, grade)', metadata: metadata === undefined ? 'metadata' : '@metadata', recheck: 'COALESCE(@recheck, recheck)',
      valid_from: `CASE WHEN ended_reason IS NULL OR ${came()} THEN COALESCE(@validFrom, valid_from) ELSE valid_from END`,
      valid_to: `CASE WHEN ended_reason IS NULL OR ${came()} THEN COALESCE(@validTo, valid_to) ELSE valid_to END`,
    }
    this.#run(`UPDATE lyntai_memory_node SET ${Object.entries(changes).map(([column, value]) => `${column} = ${value}`).join(', ')}, days = COALESCE(@days, days), written_at = @now,
        last_recalled_position = COALESCE(@used, last_recalled_position), content_hash = COALESCE(@hash, content_hash), occurrence = CASE WHEN @hash IS NULL THEN occurrence ELSE @occurrence END,
        revision = revision + (${Object.entries(changes).map(([column, value]) => `${value} IS NOT ${column}`).join(' OR ')})
      WHERE id = @id`, {
      id, headline: stated.headline, grade: stated.grade && grades[stated.grade], metadata, recheck: stated.recheck, validFrom: timeText(stated.validFrom), validTo: timeText(stated.validTo),
      days: stated.days?.join(' '), now: timeText(now), used, hash: identity && hashOf(identity), occurrence: identity?.occurrence,
    })
    if (stated.headline !== undefined) indexPairs(this.#db, id)
  }

  get(ids: Iterable<number>): Node[] {
    return this.#nodes(`${byIds} AND +n.engine = @engine ORDER BY n.id`, { ids: listed(ids) })
  }

  inWords(identity: Identity): Node[] {
    // '$' comes right after the '#' that marks one that made way, so this is a range of the index
    // every write asks this, so all of it is told apart by the index: with a scope that may be any, it would go through the whole task
    return this.#nodes(`n.engine = @engine AND n.task_key = @taskKey AND n.scope = @scope AND n.content_hash >= @hash AND n.content_hash < @hash || '$' AND n.derived IS @derived ORDER BY n.id DESC`,
      { taskKey: identity.taskKey, scope: identity.scope, hash: hashOf(identity), derived: identity.derived && 1 })
  }

  list({ taskKey, ids, scope, content, kind, occurrence, story, source, metadata = {}, rechecked }: Which): Node[] {
    const has = [...(typeof story === 'string' ? [[namesOf.story, story] as const] : []), ...(source === undefined ? [] : [[namesOf.source, source] as const]), ...Object.entries(metadata).map(([key, value]) => [[keptAs(key)], value] as const)]
    const values = Object.fromEntries(has.flatMap(([keys, value], i) => [[`keys${i}`, JSON.stringify(keys)], [`value${i}`, value]]))
    return this.#nodes(`${ids ? `${byIds} AND +` : ''}n.engine = @engine AND n.task_key = @taskKey${scope === undefined ? '' : ' AND n.scope = @scope'} AND (@kind IS NULL OR n.entry_kind = @kind)${content === undefined ? '' : " AND n.content_hash >= @hash AND n.content_hash < @hash || '~'"}${occurrence === undefined ? '' : ' AND n.occurrence = @occurrence'}${rechecked ? ' AND n.recheck IS NOT NULL' : ''}${story === true ? ` AND n.id IN ${inStory}` : ''}${has.map((_, i) => ` AND n.id IN (SELECT node_id FROM lyntai_memory_node_meta WHERE value = @value${i} AND key IN (SELECT value FROM json_each(@keys${i})))`).join('')}
      ORDER BY n.id`, { taskKey, ids: ids && listed(ids), scope, hash: content === undefined ? undefined : hashOf({ content }), kind, occurrence, ...values }).filter((n) => (story === undefined || (story === true ? n.story !== undefined : n.story === story)) && (source === undefined || n.source === source))
  }

  #nodes(where: string, values: Row): Node[] {
    return this.#all(`SELECT ${columns} FROM lyntai_memory_node n WHERE ${where}`, values).map(nodeOf)
  }

  search(text: string, among: Among, limit: number): Hit[] {
    const said = text.trim(), values = this.#values(among), words = wordsIn(said), pairs = pairsAsked(said).slice(0, 256), terms = words.length + pairs.length, index = indexOf(values.standing)
    // a long text says enough without its short words, and to look for these takes a look at every entry
    const short = terms > enoughTerms ? [] : this.#holding(shortIn(said), values, terms > 0)
    const any = (terms: string[]) => terms.map((t) => `"${t.replaceAll('"', '""')}"`).join(' OR ')
    const matches = [...(words.length > 0 ? ['fts'] : []), ...(pairs.length > 0 ? ['pairs'] : [])].map((part) => `SELECT rowid AS id, -rank AS score FROM ${index}_${part} WHERE ${index}_${part} MATCH @${part}`)
    if (short.length > 0) matches.push('SELECT value ->> 0 AS id, value ->> 1 AS score FROM json_each(@short)')
    const hits = matches.length === 0 ? [] : this.#best(`SELECT id, SUM(score) AS score FROM (${matches.join(' UNION ALL ')}) GROUP BY id`, { ...values, fts: any(words), pairs: any(pairs), short: JSON.stringify(short) }, limit)
    // the index has nothing shorter than three letters, and folds case in fewer scripts
    const pieces = matches.length === 0 ? [bare(said)].filter(Boolean) : words
    if (hits.length > 0 || pieces.length === 0) return hits
    return this.#best(`SELECT * FROM (SELECT n.id, lyntai_held(n.headline || char(10) || n.content, @terms) AS score FROM lyntai_memory_node n WHERE ${inReach}) WHERE score > 0`,
      { ...values, terms: pieces.map((t) => narrow(t).toUpperCase()).join('\n') }, limit)
  }

  #values({ taskKey, scope, kind }: Among): Row {
    const isApart = this.isApart(kind)
    return { taskKey, scope, kind, standing: isApart ? 'beside' : undefined, cue: isApart ? 'beside-cue' : 'cue' }
  }

  /** The best of what is authoritative and of all else among those whose rows a statement finds, each with the highest score that any of its rows has. */
  #best(found: string, values: Row, limit: number): Hit[] {
    const of = (grade: string) => `SELECT * FROM (SELECT id, score FROM best WHERE grade ${grade} 2 ORDER BY score DESC, salience DESC, id DESC LIMIT @limit)`
    return (this.#all(`WITH found AS MATERIALIZED (${found}), best AS MATERIALIZED (
        SELECT ${meant} AS id, MAX(f.score) AS score, MAX(n.grade) AS grade, MAX(n.salience) AS salience FROM found f CROSS JOIN lyntai_memory_node n ON n.id = f.id WHERE ${inReach} GROUP BY 1)
      ${of('=')} UNION ALL ${of('<>')}`, { ...values, limit: atMost(limit) }) as Hit[]).sort((a, b) => b.score - a.score)
  }

  /**
   * The rows that hold any of these short words, each with a score such as the indexes give, a rare word counting for more. That takes a look at every text. What more than ten
   * and a tenth of those hold that are not over is a little word of the language, and says nothing where there is `more` to go by. How rare one is among the entries is asked of these
   * alone, and among their other wordings of those: these are short, and hold few such words.
   */
  #holding(words: string[], values: Row, more: boolean): [id: number, score: number][] {
    if (words.length === 0) return []
    const which = `FROM lyntai_memory_node n WHERE ${inReach}`, ways = words.flatMap(waysToWrite)
    const rows = this.#all(`SELECT * FROM (SELECT n.id, n.engine = @own AS wording, ${isOver} AS over,
      CASE WHEN ${ways.map((_, i) => `n.content LIKE @way${i} OR n.headline LIKE @way${i}`).join(' OR ')} THEN lyntai_words(n.headline || char(10) || n.content, @words) ELSE 0 END AS held ${which}) WHERE held > 0`,
    { ...values, words: words.join('\n'), ...Object.fromEntries(ways.map((way, i) => [`way${i}`, `%${way}%`])) }) as { id: number; wording: number; held: number; over: number }[]
    if (rows.length === 0) return []
    const counts = new Map(this.#all(`SELECT n.engine = @own AS wording, COUNT(*) AS "all", SUM(${isOver}) AS over ${which} GROUP BY 1`, values).map(({ wording, all, over }) => [wording as number, words.map((_, i) => {
      const those = rows.filter((row) => row.wording === wording && row.held & 2 ** i), now = those.filter((row) => !row.over), [n, of] = now.length > 0 ? [now.length, all - over] : [those.length, all]
      return { n, of, isLittle: more && n > Math.max(of / 10, 10) }
    })]))
    // a word too common in the entries to count doesn't count in their wordings either. Few wordings hold it, so one with that word alone would outrank an entry that holds the whole query
    const weights = new Map([...counts].map(([wording, all]) => [wording, all.map(({ n, of, isLittle }, i) => (isLittle || counts.get(0)?.[i]!.isLittle ? 0 : Math.max(Math.log((of - n + 0.5) / (n + 0.5)), 1e-6)))]))
    return rows.map((row): [number, number] => [row.id, weights.get(row.wording)!.reduce((sum, weight, i) => sum + (row.held & 2 ** i ? weight : 0), 0)]).filter(([, score]) => score > 0)
  }

  latest(among: Among, limit: number): Hit[] {
    const of = (grade: string) => `SELECT * FROM (SELECT n.id, n.last_recalled_position AS score FROM lyntai_memory_node n WHERE ${inTask} ${inQuestion} AND n.grade ${grade} 2
      ORDER BY n.last_recalled_position DESC, n.id DESC LIMIT @limit)`
    return (this.#all(`${of('=')} UNION ALL ${of('<>')}`, { ...this.#values(among), limit: atMost(limit) }) as Hit[]).sort((a, b) => b.score - a.score || b.id - a.id)
  }

  authoritative(among: Among, limit: number): number[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} ${inQuestion} AND n.grade = 2 ORDER BY n.last_recalled_position DESC, n.id DESC LIMIT @limit`,
      { ...this.#values(among), limit: atMost(limit) }).map((row) => row.id)
  }

  nearest(vector: Float32Array, model: string, among: Among, limit: number): Hit[] {
    const key = JSON.stringify([among, model])
    if (this.#compared?.vector !== vector || this.#compared.key !== key) {
      const cosine = cosineTo(vector)
      const rows = this.#prepare(`SELECT ${meant} AS id, v.vector FROM lyntai_memory_vector v JOIN lyntai_memory_node n ON n.id = v.node_id WHERE ${inReach} AND v.model = @model`).iterate(this.#bound({ ...this.#values(among), model })) as Iterable<Row>
      const best = new Map<number, number>()
      for (const { id, vector: stored } of rows) best.set(id, Math.max(best.get(id) ?? -1, cosine(stored)))
      const hits = Array.from(best, ([id, score]) => ({ id, score }))
      this.#compared = { vector, key, hits: hits.sort((a, b) => b.score - a.score || b.id - a.id) }
    }
    return this.#compared.hits.slice(0, limit)
  }

  tie({ from, to, kind, position, weight = 1, connects, adds = false, derived, note, seen }: NewTie): void {
    // what a program says of a tie gives way to what somebody says of it, and never the other way round
    this.#run(`INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, note, seen, derived) VALUES (@from, @to, @kind, @weight, @position, COALESCE(@connects, 1), @note, @seen, NULLIF(@derived, 0))
      ON CONFLICT (from_id, to_id, kind) DO UPDATE SET weight = weight + @weight * @adds, strengthened_position = excluded.strengthened_position, connects = COALESCE(@connects, connects),
        note = CASE WHEN @derived = 0 AND derived = 1 THEN @note WHEN @derived = 1 AND derived IS NULL THEN note ELSE COALESCE(@note, note) END, seen = COALESCE(excluded.seen, seen), derived = CASE WHEN @derived = 0 THEN NULL ELSE derived END`,
    { from, to, kind, weight, position, connects: connects === undefined ? undefined : Number(connects), adds: Number(adds), derived: derived === undefined ? undefined : Number(derived), note, seen })
  }

  untie(from: number, to: number, kinds: string[]): void {
    this.#run('DELETE FROM lyntai_memory_edge WHERE from_id = @from AND to_id = @to AND kind IN (SELECT value FROM json_each(@kinds))', { from, to, kinds: JSON.stringify(kinds) })
  }

  neighbours(ids: number[], taskKey: string, reads: { kinds?: string[]; without?: string[]; perKind: number; total: number; saidOnly?: boolean }): Neighbour[] {
    return this.#all(`SELECT to_id AS id, from_id AS "from", kind, weight, strengthened_position AS position, note
      FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY kind ORDER BY weight DESC, to_id DESC) AS kind_place
            FROM (SELECT e.*, ROW_NUMBER() OVER (PARTITION BY e.to_id, e.kind ORDER BY e.weight DESC, e.from_id DESC) AS pair_place
                  FROM lyntai_memory_edge e CROSS JOIN lyntai_memory_node t ON t.id = e.to_id
                  WHERE e.from_id IN (SELECT value FROM json_each(@ids)) AND e.to_id NOT IN (SELECT value FROM json_each(@ids)) AND t.engine = @engine AND t.task_key = @taskKey
                    AND (@kinds IS NULL OR e.kind IN (SELECT value FROM json_each(@kinds))) AND e.kind NOT IN (SELECT value FROM json_each(@without))${reads.saidOnly ? ' AND e.derived IS NULL AND t.derived IS NULL' : ''})
            WHERE pair_place = 1)
      WHERE kind_place <= @perKind ORDER BY weight DESC, to_id DESC, kind LIMIT @total`, {
      ids: listed(ids), taskKey, kinds: reads.kinds && JSON.stringify(reads.kinds), without: JSON.stringify(reads.without ?? []), perKind: atMost(reads.perKind), total: atMost(reads.total),
    }).map((row) => noted(row) as Neighbour)
  }

  ties(ids: Iterable<number>, kinds?: string[]): Tie[] {
    const by = (end: string) => `SELECT from_id AS "from", to_id AS "to", kind, weight, note, strengthened_position AS position, connects, seen, derived FROM lyntai_memory_edge
      WHERE ${end} IN (SELECT value FROM json_each(@ids)) AND (@kinds IS NULL OR kind IN (SELECT value FROM json_each(@kinds)))`
    return this.#all(`${by('from_id')} UNION ${by('to_id')} ORDER BY 1, 2, 3`, { ids: listed(ids), kinds: kinds && JSON.stringify(kinds) }).map((row) => ({ ...noted(row), connects: row.connects === 1, seen: row.seen ?? undefined, derived: row.derived === 1 ? true : undefined }) as Tie)
  }

  before(id: number, taskKey: string, by: { scope: string } | { key: string; value: string }): number | undefined {
    // every write asks this, so each form ends in the index it goes by
    const from = 'scope' in by ? 'FROM lyntai_memory_node n WHERE n.scope = @scope AND n.id < @id'
      : 'FROM lyntai_memory_node_meta m CROSS JOIN lyntai_memory_node n ON n.id = m.node_id WHERE m.key = @key AND m.value = @value AND m.node_id < @id'
    return this.#get(`SELECT n.id ${from} AND n.engine = @engine AND n.task_key = @taskKey AND n.standing IS NULL AND n.derived IS NULL ORDER BY ${'scope' in by ? 'n.id' : 'm.node_id'} DESC LIMIT 1`,
      { id, taskKey, ...by, ...('key' in by ? { key: keptAs(by.key) } : {}) })?.id
  }

  sources(ids: number[]): Map<number, Source[]> {
    const rows = this.#all(`SELECT from_id AS id, to_id AS source, seen FROM lyntai_memory_edge WHERE kind = 'comes-from' AND from_id IN (SELECT value FROM json_each(@ids)) ORDER BY to_id`, { ids: listed(ids) })
    const nodes = new Map(rows.length === 0 ? [] : this.get(rows.map((row) => row.source)).map((n) => [n.id, n]))
    return new Map([...Map.groupBy(rows, (row) => row.id as number)].map(([id, all]) => [id, all.flatMap((row) => (nodes.has(row.source) ? [{ node: nodes.get(row.source)!, seen: row.seen ?? undefined }] : []))]))
  }

  derivedFrom(ids: number[]): number[] {
    return this.#all(`SELECT DISTINCT n.id FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id
      WHERE e.to_id IN (SELECT value FROM json_each(@ids)) AND e.kind = 'comes-from' AND (n.derived = 1 OR e.derived = 1) AND +n.engine = @engine ORDER BY n.id`, { ids: listed(ids) }).map((row) => row.id)
  }

  earlier(ids: number[]): Map<number, Node[]> {
    const rows = this.#all(`WITH RECURSIVE chain(now, id, step) AS (
        SELECT superseded_by, id, 1 FROM lyntai_memory_node WHERE superseded_by IN (SELECT value FROM json_each(@ids))
        UNION ALL SELECT c.now, n.id, c.step + 1 FROM chain c JOIN lyntai_memory_node n ON n.superseded_by = c.id WHERE c.step < 100)
      SELECT now, id FROM chain ORDER BY step, id DESC`, { ids: listed(ids) })
    const nodes = new Map(rows.length === 0 ? [] : this.get(rows.map((row) => row.id)).map((n) => [n.id, n]))
    return new Map([...Map.groupBy(rows, (row) => row.now as number)].map(([now, all]) => [now, all.flatMap((row) => nodes.get(row.id) ?? [])]))
  }

  touch(id: number, position: number, held?: { stability: number; difficulty: number }): void {
    this.#run(`UPDATE lyntai_memory_node SET last_recalled_position = @position, stability = COALESCE(@stability, stability), difficulty = COALESCE(@difficulty, difficulty)
      WHERE id = @id AND engine = @engine`, { id, position, ...held })
  }

  supersede(id: number, by: number | undefined, at: Date, reason?: string): void {
    this.#run(`UPDATE lyntai_memory_node SET superseded_by = @by, superseded_at = @at, ended_reason = COALESCE(@reason, ended_reason),
        reason_came = CASE WHEN @reason IS NOT NULL THEN 1 WHEN ended_reason IS NOT NULL AND superseded_at IS NULL THEN 0 ELSE reason_came END, revision = revision + 1
      WHERE id = @id AND engine = @engine`, { id, by, at: timeText(at), reason })
  }

  end(id: number, reason: string, at: Date): boolean {
    return this.#run(`UPDATE lyntai_memory_node SET ended_reason = @reason, reason_came = 0, revision = revision + 1, valid_to = CASE WHEN valid_to IS NULL OR valid_to > @at THEN @at ELSE valid_to END
      WHERE id = @id AND engine = @engine AND ended_reason IS NULL`, { id, reason, at: timeText(at) }) > 0
  }

  reopen(id: number): void {
    // when somebody ended it, that was its end from then on, whatever its writer had said before
    this.#run(`UPDATE lyntai_memory_node SET superseded_by = NULL, superseded_at = NULL, valid_to = CASE WHEN ended_reason IS NULL OR ${came()} THEN valid_to END, ended_reason = NULL, reason_came = NULL, revision = revision + 1
      WHERE id = @id AND engine = @engine AND (superseded_at IS NOT NULL OR ended_reason IS NOT NULL)`, { id })
  }

  confirm(id: number, at: Date): void {
    this.#run('UPDATE lyntai_memory_node SET confirmed_at = @at WHERE id = @id AND engine = @engine AND (confirmed_at IS NULL OR confirmed_at < @at)', { id, at: timeText(at) })
  }

  remove(taskKey: string, ids?: number[]): number {
    const values = { taskKey, ids: ids && listed(ids) }
    if (ids) {
      // why one took the place of another was said with it
      this.#run(`UPDATE lyntai_memory_node SET ended_reason = NULL, reason_came = NULL, revision = revision + 1 WHERE ${came()}
        AND superseded_by IN (SELECT n.id FROM lyntai_memory_node n WHERE ${byIds} AND +n.engine = @engine AND n.task_key = @taskKey)`, values)
      this.#run(`UPDATE lyntai_memory_node SET superseded_by = NULL, superseded_at = NULL, revision = revision + 1
        WHERE superseded_by IN (SELECT n.id FROM lyntai_memory_node n WHERE ${byIds} AND n.derived = 1 AND +n.engine = @engine AND n.task_key = @taskKey)`, values)
    }
    const removed = this.#run(`DELETE FROM lyntai_memory_node AS n WHERE ${ids ? `${byIds} AND +` : ''}n.engine = @engine AND n.task_key = @taskKey`, values)
    if (!ids) this.#run('DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey', values)
    if (removed === 0) return 0
    this.#run(`DELETE FROM lyntai_memory_node AS n WHERE n.engine = @own AND n.task_key = @taskKey AND NOT EXISTS (SELECT 1 FROM lyntai_memory_node o WHERE o.id = ${ownerOf} AND o.engine = @engine)`, values)
    // an index marks what is deleted and holds its words until it is merged
    for (const index of ['node_fts', 'node_pairs', 'beside_fts', 'beside_pairs'].map((name) => `lyntai_memory_${name}`)) this.#run(`INSERT INTO ${index}(${index}) VALUES ('optimize')`, {})
    return removed
  }

  fading(taskKey: string, scope: string | undefined, { position, past, before }: { position: number; past: number; before?: Date }): number[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_node n WHERE ${inTask} AND n.grade <> 2 AND n.standing IS NULL AND n.recheck IS NULL AND n.superseded_at IS NULL AND n.valid_to IS NULL AND n.ended_reason IS NULL
        AND NOT EXISTS (SELECT 1 FROM lyntai_memory_edge e WHERE e.to_id = n.id AND e.kind = 'comes-from')
        AND ((@position - n.last_recalled_position) / n.stability > @past OR COALESCE(n.written_at, n.created_at) < @before)`, { taskKey, scope, position, past, before: timeText(before) }).map((row) => row.id)
  }

  counts(taskKey: string, scope: string | undefined): { links: number; subjects: number } {
    return this.#get(`SELECT (SELECT COUNT(*) FROM lyntai_memory_edge e JOIN lyntai_memory_node n ON n.id = e.from_id WHERE ${inTask}) AS links,
      (SELECT COUNT(DISTINCT n.subject) FROM lyntai_memory_subject n WHERE ${inTask}) AS subjects`, { taskKey, scope }) as { links: number; subjects: number }
  }

  origins(taskKey: string, scope: string | undefined, now: Date): MemorySource[] {
    const said = (name: string) => `COALESCE(json_extract(n.metadata, '$."said.${name}"'), json_extract(n.metadata, '$."moment.${name}"'), json_extract(n.metadata, '$.${name}'))`
    return this.#all(`SELECT n.scope, ${said('source')} AS source, COUNT(*) AS entries, MAX(COALESCE(julianday(${said('at')}), julianday(n.created_at))) AS latest
      FROM lyntai_memory_node n WHERE ${inTask} AND n.standing IS NULL AND n.derived IS NULL AND (n.valid_from IS NULL OR n.valid_from <= @now) AND (n.valid_to IS NULL OR n.valid_to > @now) AND (n.superseded_at IS NULL OR n.superseded_at > @now)
      GROUP BY 1, 2 ORDER BY 4 DESC`, { taskKey, scope, now: timeText(now) })
      .map((row) => ({ scope: row.scope, source: row.source ?? undefined, entries: row.entries, latest: new Date(Math.round((row.latest - 2440587.5) * 86_400_000)) }))
  }

  keepVector(id: number, model: string, vector: Float32Array, salience?: number): void {
    // from the entry, which may have been forgotten while the model was at work
    this.#run(`INSERT OR REPLACE INTO lyntai_memory_vector (node_id, model, vector) SELECT id, @model, @vector FROM lyntai_memory_node WHERE id = @id AND engine IN (@engine, @own)`,
      { id, model, vector: new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength) })
    if (salience !== undefined) this.#run('UPDATE lyntai_memory_node SET salience = @salience WHERE id = @id', { id, salience })
  }

  vectorOf(id: number, model: string): Float32Array | undefined {
    const row = this.#get('SELECT vector FROM lyntai_memory_vector WHERE node_id = @id AND model = @model', { id, model })
    return row && floatsOf(row.vector)
  }

  unembedded(model: string, { taskKey, scope }: { taskKey?: string; scope?: string }, after: number, limit: number): { id: number; content: string }[] {
    return this.#all(`SELECT n.id, n.content FROM lyntai_memory_node n LEFT JOIN lyntai_memory_vector v ON v.node_id = n.id AND v.model = @model
      WHERE n.engine IN (@engine, @own) AND (@taskKey IS NULL OR n.task_key = @taskKey) AND (@scope IS NULL OR n.scope = @scope) AND v.node_id IS NULL AND n.id > @after ORDER BY n.id LIMIT @limit`, { model, taskKey, scope, after, limit }) as { id: number; content: string }[]
  }

  keepSubjects(id: number, subjects: string[]): void {
    this.#run('DELETE FROM lyntai_memory_subject WHERE engine = @engine AND node_id = @id', { id })
    this.#run(`INSERT INTO lyntai_memory_subject (engine, node_id, task_key, scope, subject) SELECT n.engine, n.id, n.task_key, n.scope, s.value FROM lyntai_memory_node n, json_each(@subjects) s WHERE n.id = @id`,
      { id, subjects: JSON.stringify(subjects) })
  }

  subjectsOf(id: number): string[] {
    return this.#all('SELECT subject FROM lyntai_memory_subject WHERE engine = @engine AND node_id = @id', { id }).map((row) => row.subject)
  }

  subjects(among: Among, limit: number): string[] {
    return this.#all(`SELECT s.subject FROM lyntai_memory_subject s JOIN lyntai_memory_node n ON n.id = s.node_id WHERE ${inTask} ${inQuestion}
      GROUP BY s.subject ORDER BY COUNT(*) DESC, s.subject LIMIT @limit`, { ...this.#values(among), limit: atMost(limit) }).map((row) => row.subject)
  }

  about(subject: string, among: Among, limit: number): number[] {
    return this.#all(`SELECT n.id FROM lyntai_memory_subject s JOIN lyntai_memory_node n ON n.id = s.node_id WHERE s.engine = @engine AND s.subject = @subject AND ${inTask} ${inQuestion}
      ORDER BY n.id DESC LIMIT @limit`, { ...this.#values(among), subject, limit: atMost(limit) }).map((row) => row.id)
  }

  keepWordings(id: number, wordings: string[], now: Date): { id: number; content: string }[] {
    const held = this.#wordingRows([id])
    if (held.map((h) => h.content).join('\0') === wordings.join('\0')) return []
    this.#run(`DELETE FROM lyntai_memory_node AS n WHERE ${byIds} AND +n.engine = @own`, { ids: listed(held.map((h) => h.id)) })
    const [entry] = this.#all('SELECT task_key, scope, entry_kind, standing FROM lyntai_memory_node WHERE id = @id AND engine = @engine', { id })
    return !entry ? [] : wordings.map((content, i) => ({
      content,
      id: this.#insert('@own', entry.standing === 'beside' ? 'beside-cue' : 'cue', {
        taskKey: entry.task_key, scope: entry.scope, kind: entry.entry_kind ?? undefined, content, occurrence: `cue/${id}/${i}`, headline: '', now, position: 0, stability: 1,
      }),
    }))
  }

  wordings(ids: number[]): Map<number, string[]> {
    return new Map([...Map.groupBy(this.#wordingRows(ids), (row) => row.owner as number)].map(([id, rows]) => [id, rows.map((row) => row.content as string)]))
  }

  texts(asked: number[]): MemoryText[] {
    const ids = [...new Set(asked)], own = this.#all(`SELECT n.id, n.content, n.id AS owner FROM lyntai_memory_node n WHERE ${byIds} AND +n.engine = @engine`, { ids: listed(ids) }), rows = [...own, ...own.length > 0 ? this.#wordingRows(ids) : []]
    const vectors = new Map(this.#all('SELECT node_id AS id, model, vector FROM lyntai_memory_vector WHERE node_id IN (SELECT value FROM json_each(@ids))', { ids: listed(rows.map((row) => row.id)) })
      .map(({ id, model, vector }) => [id as number, { vector: floatsOf(vector), model: model as string }])), texts = Map.groupBy(rows, (row) => row.owner as number)
    return ids.flatMap((id) => (texts.get(id) ?? []).map((row): MemoryText => ({ id, text: row.content, ...vectors.get(row.id) })))
  }

  #wordingRows(ids: number[]): Row[] {
    // CROSS has SQLite begin with the entries that are asked about, and look for each in the index
    return this.#all(`SELECT w.id, w.content, i.value AS owner FROM json_each(@ids) i CROSS JOIN lyntai_memory_node w
      ON w.engine = @own AND w.standing IN ('cue', 'beside-cue') AND w.occurrence >= 'cue/' || i.value || '/' AND w.occurrence < 'cue/' || i.value || '0' ORDER BY w.id`, { ids: listed(ids) })
  }

  isApart(kind: string | undefined): boolean {
    if (kind === undefined) return false
    return this.#apart.get(kind) ?? this.#get('SELECT standing FROM lyntai_memory_node WHERE engine = @engine AND entry_kind = @kind LIMIT 1', { kind })?.standing === 'beside'
  }

  arrange(kind: string, apart: boolean): void {
    this.#apart.set(kind, apart)
    const strays = `entry_kind = @kind AND engine IN (@engine, @own) AND standing IS NOT CASE engine WHEN @own THEN @cue ELSE @standing END`
    const values = { kind, standing: apart ? 'beside' : undefined, cue: apart ? 'beside-cue' : 'cue' }
    if (!this.#get(`SELECT 1 FROM lyntai_memory_node WHERE ${strays} LIMIT 1`, values)) return
    try {
      this.transaction(() => {
        for (const { id } of this.#all(`UPDATE lyntai_memory_node SET standing = CASE engine WHEN @own THEN @cue ELSE @standing END WHERE ${strays} RETURNING id`, values)) indexPairs(this.#db, id)
      })
    } catch (error) {
      if (!isReadOnly(error)) throw error
      throw new Error(`in this file what is of kind '${kind}' is ${apart ? 'not ' : ''}kept apart, and it is opened for reading alone; leave the kind out of 'apart', or open the file once for writing with it`)
    }
  }

  note(taskKey: string, name: string, value: string | undefined): void {
    if (value === undefined) this.#run('DELETE FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND name = @name', { taskKey, name })
    else this.#run('INSERT OR REPLACE INTO lyntai_memory_note (engine, task_key, name, value) VALUES (@engine, @taskKey, @name, @value)', { taskKey, name, value })
  }

  notes(taskKey: string, prefix: string): { name: string; value: string }[] {
    return this.#all('SELECT name, value FROM lyntai_memory_note WHERE engine = @engine AND task_key = @taskKey AND substr(name, 1, length(@prefix)) = @prefix ORDER BY name', { taskKey, prefix }) as { name: string; value: string }[]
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

/** A tie without a note has none, and not an empty one. */
const noted = ({ note, ...tie }: Row): Row => (note === null ? tie : { ...tie, note })
const listed = (ids: Iterable<number>): string => JSON.stringify([...ids])
const floatsOf = (stored: unknown): Float32Array => new Float32Array(Uint8Array.from(stored as Uint8Array).buffer)
/** As many as SQLite can count, where all are wanted. */
const atMost = (limit: number): number => Math.min(limit, 1e9)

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
