import { DatabaseSync } from 'node:sqlite'
import { narrow, pairsIn, wholeWord } from './search-terms.ts'

/**
 * Where an entry stands: among the items when there is none; `beside` them; as a `cue`, other words that one of either is found by; as the
 * record of a `dreaming`; or nowhere, being `gone`: its words are deleted, and only its place is kept, with its times and its ties, for what a dream
 * put there tells them. The last two are in no index.
 */
export type Standing = 'beside' | 'cue' | 'beside-cue' | 'dreaming' | 'gone'

/**
 * Under which engine the file has what a memory keeps for itself: the other words, the records and the places. An engine sees nothing of another's, so no
 * program that does not know of these can take one for an entry.
 */
export const ownOf = (engine: string): string => `${engine}/own`

/** The words of some of the entries, and the triggers that keep them. A file of the .NET library has these triggers for every entry. */
const index = (name: string, holds: (row: string) => string): string => `
CREATE VIRTUAL TABLE IF NOT EXISTS ${name}_fts USING fts5(
  headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
DROP TRIGGER IF EXISTS ${name}_ai;
CREATE TRIGGER ${name}_ai AFTER INSERT ON lyntai_memory_node WHEN ${holds('new')} BEGIN
  INSERT INTO ${name}_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content);
END;
DROP TRIGGER IF EXISTS ${name}_ad;
CREATE TRIGGER ${name}_ad AFTER DELETE ON lyntai_memory_node WHEN ${holds('old')} BEGIN
  INSERT INTO ${name}_fts(${name}_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content);
END;
DROP TRIGGER IF EXISTS ${name}_au;
CREATE TRIGGER ${name}_au AFTER UPDATE OF headline, content, standing ON lyntai_memory_node BEGIN
  INSERT INTO ${name}_fts(${name}_fts, rowid, headline, content) SELECT 'delete', old.id, old.headline, old.content WHERE ${holds('old')};
  INSERT INTO ${name}_fts(rowid, headline, content) SELECT new.id, new.headline, new.content WHERE ${holds('new')};
END;
CREATE VIRTUAL TABLE IF NOT EXISTS ${name}_pairs USING fts5(
  pairs, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 categories 'L* M* N*'");
CREATE TRIGGER IF NOT EXISTS ${name}_pairs_ad AFTER DELETE ON lyntai_memory_node BEGIN
  DELETE FROM ${name}_pairs WHERE rowid = old.id;
END;`

/** Which of the two indexes holds an entry. What stands beside the items has one of its own, so that it changes nothing about how rare a word is among them. */
export const indexOf = (standing: Standing | null | undefined): string =>
  (standing?.startsWith('beside') ? 'lyntai_memory_beside' : 'lyntai_memory_node')

// The tables, columns and indexes are those of Lyntai for .NET, less what is not used here, so a file it wrote opens as it is.
// Our own are the vectors, kept with their entry so that nothing of an entry outlives it, the index of pairs, the index of what stands beside
// the items, the claims: what the entries of a dream say of others, in which `about` and `successor` may name what is deleted by now, and which entries a
// dream wrote: that is the memory's own word, for an application can give its metadata any names it likes. So are five columns: entry_kind, the word its writer has for it; standing, where a recall tells it; days, those on which it came up;
// asked, how many writes of it were put to a model, and answered, which of these it was that the model has answered. One more table is made when it is first needed, by `scrubs`.
const schema = `
CREATE TABLE IF NOT EXISTS lyntai_memory_position (engine TEXT PRIMARY KEY, position REAL NOT NULL);
CREATE TABLE IF NOT EXISTS lyntai_memory_node (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  engine TEXT NOT NULL,
  task_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  headline TEXT NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  occurrence TEXT NULL,
  grade INTEGER NOT NULL,
  metadata TEXT NULL,
  created_at TEXT NOT NULL,
  written_at TEXT NULL,
  last_recalled_position REAL NOT NULL,
  stability REAL NOT NULL,
  salience REAL NOT NULL DEFAULT 1,
  valid_from TEXT NULL,
  valid_to TEXT NULL,
  superseded_by INTEGER NULL,
  superseded_at TEXT NULL,
  ended_reason TEXT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  recheck TEXT NULL,
  confirmed_at TEXT NULL,
  entry_kind TEXT NULL,
  standing TEXT NULL,
  days TEXT NULL,
  asked INTEGER NULL,
  answered INTEGER NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_order ON lyntai_memory_node(engine, task_key, scope) WHERE standing IS NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_recheck ON lyntai_memory_node(engine, task_key) WHERE recheck IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_kind ON lyntai_memory_node(engine, entry_kind) WHERE entry_kind IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_standing ON lyntai_memory_node(engine, task_key, standing, entry_kind) WHERE standing IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_successor ON lyntai_memory_node(superseded_by) WHERE superseded_by IS NOT NULL;

CREATE TABLE IF NOT EXISTS lyntai_memory_edge (
  from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL,
  strengthened_position REAL NOT NULL,
  connects INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_id, to_id, kind)
);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);

CREATE TABLE IF NOT EXISTS lyntai_memory_subject (
  engine TEXT NOT NULL,
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (engine, node_id, subject)
);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id);

CREATE TABLE IF NOT EXISTS lyntai_memory_vector (
  node_id INTEGER PRIMARY KEY REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  vector BLOB NOT NULL
);

CREATE TABLE IF NOT EXISTS lyntai_memory_claim (
  id INTEGER PRIMARY KEY,
  dream INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  entry INTEGER NOT NULL,
  what TEXT NOT NULL,
  about INTEGER NOT NULL,
  successor INTEGER NOT NULL,
  at TEXT NULL,
  said TEXT NULL
);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_claim_dream ON lyntai_memory_claim(dream);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_claim_entry ON lyntai_memory_claim(entry);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_claim_about ON lyntai_memory_claim(about);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_claim_successor ON lyntai_memory_claim(successor);

CREATE TABLE IF NOT EXISTS lyntai_memory_dreamt (
  id INTEGER PRIMARY KEY REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  dream INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_dreamt_dream ON lyntai_memory_dreamt(dream);

${index('lyntai_memory_node', (row) => `COALESCE(${row}.standing, 'cue') = 'cue'`)}
${index('lyntai_memory_beside', (row) => `${row}.standing IN ('beside', 'beside-cue')`)}
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_authoritative ON lyntai_memory_node(engine, task_key) WHERE grade = 2;

CREATE TABLE IF NOT EXISTS lyntai_memory_node_meta (
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (node_id, key)
);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_meta_kv ON lyntai_memory_node_meta(key, value, node_id);
CREATE TRIGGER IF NOT EXISTS lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node WHEN new.metadata IS NOT NULL BEGIN
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;
CREATE TRIGGER IF NOT EXISTS lyntai_memory_node_meta_au AFTER UPDATE OF metadata ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_node_meta WHERE node_id = old.id;
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;`

/**
 * How often something was forgotten in the file, and up to which of these times its pages have been scrubbed of it. Both only grow, so that whoever has
 * scrubbed them does not cross out what another process had forgotten meanwhile. The tables are made when something is first forgotten: a file in which
 * nothing ever was is not touched for them.
 *
 * The second tells whether an application has written the file anew by itself. VACUUM numbers the rows of a table without a key from 1, so that the one row
 * in it, which is the second as it is written, is the first after that. Should a version of SQLite leave it the second, nothing is known, and no harm done.
 */
export const scrubs = `CREATE TABLE IF NOT EXISTS lyntai_memory_scrub (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  forgotten INTEGER NOT NULL,
  scrubbed INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS lyntai_memory_scrub_mark (forgotten INTEGER NOT NULL);`

/** The columns that are not in every file that opens. */
const added = ['written_at', 'recheck', 'confirmed_at', 'entry_kind', 'standing', 'days', 'asked', 'answered']

/** What an earlier version has written by a dream, by the record of that dream, and has not noted apart. By the numbers it wrote: a `+` keeps SQLite from going through the task for each dream. */
const unnoted = `SELECT n.id, r.id AS dream FROM main.lyntai_memory_node r JOIN json_each(r.metadata ->> '$."dream.wrote"') w JOIN main.lyntai_memory_node n ON n.id = w.value
  WHERE r.standing = 'dreaming' AND +n.task_key = r.task_key AND +n.engine IN (r.engine, replace(r.engine, '/own', ''))
    AND json_extract(n.metadata, '$."dream.id"') = CAST(r.id AS TEXT)`

export interface OpenFile {
  database: DatabaseSync
  /**
   * Does what others left undone that have written to the file since, being of another version or another library: within the transaction there is, or else in one of its own.
   * `anew` where what it had done last came to nothing.
   */
  catchUp: (anew?: boolean) => void
}

export function openDatabase(path: string): OpenFile {
  if (/^file:[^?]*#/.test(path)) throw new Error(`'${path}' would open another file, for '#' ends the path of a URI: make it by \`pathToFileURL(path).href\`, or write %23`)
  const database = new DatabaseSync(path, { timeout: 5000 })
  try {
    const columns = () => database.prepare(`SELECT name FROM pragma_table_info('lyntai_memory_node')`).all().map((c) => c.name as string)
    const held = columns()
    if (held.length > 0 && !held.includes('occurrence')) {
      throw new Error(`${path} was written by Lyntai for .NET 3.5.3 or earlier, which does not open as it is; nothing was changed. A later version of that library brings it up to date when it opens it`)
    }
    // secure_delete, so that what is forgotten is overwritten and not only let go
    database.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
    let readOnly = false
    const there = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name as string)
    if ([...schema.matchAll(tables)].some(([, name]) => !there.includes(name!)) || added.some((column) => !held.includes(column))) {
      // whole and by one process, while others that open the file as well wait
      writing(database, () => {
        const now = columns()
        for (const column of added) {
          if (now.length > 0 && !now.includes(column)) database.exec(`ALTER TABLE lyntai_memory_node ADD COLUMN ${column} ${column === 'asked' || column === 'answered' ? 'INTEGER' : 'TEXT'} NULL`)
        }
        database.exec(schema)
      }, () => {
        if (held.length === 0) throw new Error(`there is no memory in ${path} yet, and it is opened for reading alone; open it once for writing, which makes one`)
        readOnly = true
        makeUp(database)
      })
    }
    writeAhead(database)
    // how many of the terms, one to a line and in capitals, stand in a text
    database.function('lyntai_held', { deterministic: true }, (text, terms) => {
      const capitals = narrow(String(text)).toUpperCase()
      return String(terms).split('\n').filter((term) => capitals.includes(term)).length
    })
    // which of some short words, one to a line, stand in a text as words: a bit for each
    const patterns = new Map<string, RegExp[]>()
    database.function('lyntai_words', { deterministic: true }, (text, words) => {
      if (!patterns.has(String(words))) patterns.clear(), patterns.set(String(words), String(words).split('\n').map((word) => wholeWord(word)))
      const plain = narrow(String(text))
      return patterns.get(String(words))!.reduce((held, pattern, i) => held + (plain.search(pattern) >= 0 ? 2 ** i : 0), 0)
    })
    const all = (sql: string, ...values: number[]) => database.prepare(sql).all(...values)
    /** Up to which entry all are known to be indexed, for those that write do it for their own. */
    let indexed = 0
    const complete = (anew = false) => {
      if (anew) indexed = 0
      if (readOnly) makeUp(database)
      // of the two indexes one goes with the other
      if (pairs.some((name) => isStoodInFor(database, name))) for (const name of pairs) standIn(database, name)
      const dreamt = () => all(`${unnoted} AND n.id NOT IN (SELECT id FROM lyntai_memory_dreamt)`)
      if (all(`SELECT 1 FROM lyntai_memory_node WHERE standing = 'dreaming' LIMIT 1`).length > 0 && dreamt().length > 0) {
        const note = (into: string) => database.exec(`INSERT OR IGNORE INTO ${into}.lyntai_memory_dreamt (id, dream) ${unnoted}`)
        writing(database, () => note('main'), () => { readOnly = true; standIn(database, 'lyntai_memory_dreamt'); note('temp') })
      }
      const lacking = (of: string, after: number, limit = -1) => all(`SELECT id FROM lyntai_memory_node WHERE id > ? AND id NOT IN (SELECT id FROM ${of}lyntai_memory_node_pairs_docsize)
        AND id NOT IN (SELECT id FROM ${of}lyntai_memory_beside_pairs_docsize) AND COALESCE(standing, '') NOT IN ('dreaming', 'gone') LIMIT ?`, after, limit)
      // once the index in the file has them all it is the one to be read
      if (isStoodInFor(database, pairs[0]!) && all(`SELECT 1 FROM main.sqlite_master WHERE name IN ('${pairs.join(`', '`)}')`).length === pairs.length && lacking('main.', 0, 1).length === 0) {
        for (const name of [...pairs, 'lyntai_memory_indexed']) database.exec(`DROP TABLE IF EXISTS temp.${name}`)
      }
      const unindexed = isStoodInFor(database, pairs[0]!) ? [] : lacking('', indexed)
      const index = (rows: Record<string, unknown>[]) => { for (const { id } of rows) indexPairs(database, id as number) }
      if (unindexed.length > 0) {
        writing(database, () => index(unindexed), () => {
          // the index in the file cannot be added to, so there is one of all entries beside it
          readOnly = true
          for (const name of pairs) standIn(database, name)
        })
      }
      if (isStoodInFor(database, pairs[0]!)) keepUp(database, index)
      else indexed = (all('SELECT COALESCE(MAX(id), 0) AS id FROM lyntai_memory_node')[0]!.id as number)
    }
    complete()
    return { database, catchUp: complete }
  } catch (error) {
    database.close()
    if (codeOf(error) === 14) throw new Error(`${path} cannot be read here: SQLite has to make a file beside it for that, and may not. Copy it to where it may, or, if nobody writes to it meanwhile, open it as 'file:<path>?immutable=1'`, { cause: error })
    throw error
  }
}

/** Runs `work` whole or not at all, with the transaction there is if there is one; and `instead`, where the file is opened for reading alone. */
function writing(database: DatabaseSync, work: () => void, instead: () => void): void {
  if (database.isTransaction) return work()
  database.exec('BEGIN IMMEDIATE')
  try {
    // for who only reads it is refused at the first change, whatever there is to be changed
    if (database.prepare("SELECT 1 FROM main.sqlite_master WHERE name = 'lyntai_memory_position'").get()) database.exec('DELETE FROM main.lyntai_memory_position WHERE 0')
    work()
    database.exec('COMMIT')
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    if (!isReadOnly(error)) throw error
    instead()
  }
}

const pairs = ['lyntai_memory_node_pairs', 'lyntai_memory_beside_pairs']
const tables = /CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS (\w+)[^;]+;/g

/**
 * Makes up in memory, for this connection alone, for what a file lacks that an earlier version or the .NET library wrote and that is opened for reading alone:
 * the columns, by a view of the entries that has nothing in them, and the tables, which are empty. SQLite looks there first for a name. Once somebody has
 * brought the file up to date meanwhile, what is there is read.
 */
function makeUp(database: DatabaseSync): void {
  const names = (of: string) => database.prepare(`SELECT name FROM ${of} WHERE type = 'table'`).all().map((t) => t.name as string)
  const there = names('main.sqlite_master'), stood = names('temp.sqlite_master')
  const held = database.prepare("SELECT name FROM pragma_table_info('lyntai_memory_node', 'main')").all().map((c) => c.name as string)
  const lacking = added.filter((column) => !held.includes(column)), view = `CREATE VIEW lyntai_memory_node AS SELECT *, ${lacking.map((column) => `NULL AS ${column}`).join(', ')} FROM main.lyntai_memory_node`
  const made = database.prepare("SELECT sql FROM temp.sqlite_master WHERE name = 'lyntai_memory_node'").get()?.sql
  // nothing is written that a key would have to be held to
  if (stood.length === 0 && made === undefined) database.exec('PRAGMA temp_store = MEMORY; PRAGMA foreign_keys = OFF')
  for (const [, name] of schema.matchAll(tables)) {
    if (!there.includes(name!)) standIn(database, name!)
    else if (stood.includes(name!) && !pairs.includes(name!)) database.exec(`DROP TABLE temp.${name}`)
  }
  if (made !== undefined && made !== view) database.exec('DROP VIEW temp.lyntai_memory_node')
  if (lacking.length > 0 && made !== view) database.exec(view.replace('CREATE VIEW ', 'CREATE TEMP VIEW '))
}

/** Makes an empty table in memory that is read in place of the one in the file. */
function standIn(database: DatabaseSync, table: string): void {
  for (const [made, name] of schema.matchAll(tables)) if (name === table) database.exec(made.replace('EXISTS ', 'EXISTS temp.'))
}

const isStoodInFor = (database: DatabaseSync, table: string): boolean => database.prepare('SELECT 1 FROM temp.sqlite_master WHERE name = ?').get(table) !== undefined

/** Brings an index in memory in step with the file: what is new, what goes by another headline or stands elsewhere, and what is no longer there. */
function keepUp(database: DatabaseSync, index: (rows: Record<string, unknown>[]) => void): void {
  database.exec('CREATE TEMP TABLE IF NOT EXISTS lyntai_memory_indexed (id INTEGER PRIMARY KEY, headline TEXT, standing TEXT)')
  const changed = database.prepare(`SELECT n.id FROM lyntai_memory_node n LEFT JOIN temp.lyntai_memory_indexed i ON i.id = n.id
    WHERE i.id IS NULL OR i.headline IS NOT n.headline OR i.standing IS NOT n.standing`).all()
  const gone = database.prepare('SELECT id FROM temp.lyntai_memory_indexed WHERE id NOT IN (SELECT id FROM lyntai_memory_node)').all()
  for (const { id } of gone) for (const [table, key] of [...pairs.map((name) => [name, 'rowid']), ['lyntai_memory_indexed', 'id']]) run(database, `DELETE FROM temp.${table} WHERE ${key} = ?`, id as number)
  index(changed)
  const note = database.prepare('INSERT OR REPLACE INTO temp.lyntai_memory_indexed SELECT id, headline, standing FROM lyntai_memory_node WHERE id = ?')
  for (const { id } of changed) note.run(id as number)
}

/**
 * Turns to a log that others can read beside, which the file keeps from then on. Where several open a new file at once each may find it locked by another
 * at this, and SQLite, which waits otherwise, does not here.
 */
function writeAhead(database: DatabaseSync): void {
  let refused: unknown
  const turned = insist(() => {
    try {
      database.exec('PRAGMA journal_mode = WAL')
    } catch (error) {
      // read alone, it is read as it is
      if (isReadOnly(error)) return true
      if (codeOf(error) !== 5) throw error
      refused = error
      return false
    }
    return true
  })
  if (!turned) throw refused
}

/** Tries again and again what SQLite itself does not wait for, for five seconds. */
export function insist(done: () => boolean): boolean {
  for (const until = Date.now() + 5000; ;) {
    if (done()) return true
    if (Date.now() > until) return false
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
  }
}

const codeOf = (error: unknown): number => ((error as { errcode?: number }).errcode ?? 0) % 256

/** Whether it was refused for the file being opened for reading alone. */
export const isReadOnly = (error: unknown): boolean => codeOf(error) === 8

/** The index numbers rows of its own beyond what a number holds, and the last of them is reported. */
function run(database: DatabaseSync, sql: string, ...values: (number | string)[]): void {
  const statement = database.prepare(sql)
  statement.setReadBigInts(true)
  statement.run(...values)
}

/** Notes which pairs of spaceless characters an entry holds. SQL has no good way to say it, so no trigger can. */
export function indexPairs(database: DatabaseSync, id: number): void {
  const { headline, content, standing } = database.prepare('SELECT headline, content, standing FROM lyntai_memory_node WHERE id = ?').get(id)!
  if (standing === 'dreaming') return
  const index = standing === 'gone' ? undefined : indexOf(standing as Standing | null)
  for (const other of [indexOf(null), indexOf('beside')].filter((name) => name !== index)) run(database, `DELETE FROM ${other}_pairs WHERE rowid = ?`, id)
  if (index) run(database, `INSERT OR REPLACE INTO ${index}_pairs (rowid, pairs) VALUES (?, ?)`, id, pairsIn(`${headline}\n${content}`).join(' '))
}
