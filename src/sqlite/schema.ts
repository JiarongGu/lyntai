import { DatabaseSync } from 'node:sqlite'
import { narrow, pairsIn, wholeWord } from '../search-terms.ts'
import { isBehind, outgrown, upgrade } from './upgrade.ts'

/**
 * Where a row stands: an entry that every recall may tell when there is nothing here, or one that is kept apart, `beside`. A `cue` is another wording that finds an entry
 * of either sort. What an earlier version called `dreaming` and `gone` is in no index and is told nowhere.
 */
export type Standing = 'beside' | 'cue' | 'beside-cue'

/**
 * Under which engine the file has what a memory keeps for itself, such as the other wordings. An engine sees nothing of another's, so no program that does not know of
 * these can take one for an entry.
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

/** Which of the two indexes holds a row. What is kept apart has one of its own, so that it changes nothing about how rare a word is among the others. */
export const indexOf = (standing: string | null | undefined): string => (standing?.startsWith('beside') ? 'lyntai_memory_beside' : 'lyntai_memory_node')

// The tables, columns and indexes are those of Lyntai for .NET, less what is not used here, so a file it wrote opens as it is. Our own are the vectors, kept with
// their entry so that nothing of an entry outlives it; the index of pairs, and the index of what is kept apart; the notes of what is built on the memory; and the
// columns in `added` that library has none of: an entry's kind, where it stands, the days it came up, whether it is derived, and whether the reason of its end came with what took its
// place; what was said of a tie, how a source stood when something was written from it, and whether it was no person who tied the two; and when the memory last moved on.
const schema = `
CREATE TABLE IF NOT EXISTS lyntai_memory_position (engine TEXT PRIMARY KEY, position REAL NOT NULL, moved_at TEXT NULL);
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
  difficulty REAL NOT NULL DEFAULT 5,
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
  derived INTEGER NULL,
  reason_came INTEGER NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_order ON lyntai_memory_node(engine, task_key, scope) WHERE standing IS NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_recheck ON lyntai_memory_node(engine, task_key) WHERE recheck IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_kind ON lyntai_memory_node(engine, entry_kind) WHERE entry_kind IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_standing ON lyntai_memory_node(engine, task_key, standing, entry_kind) WHERE standing IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_successor ON lyntai_memory_node(superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_authoritative ON lyntai_memory_node(engine, task_key) WHERE grade = 2;
CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_occurrence ON lyntai_memory_node(engine, occurrence) WHERE occurrence IS NOT NULL;

CREATE TABLE IF NOT EXISTS lyntai_memory_edge (
  from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL,
  strengthened_position REAL NOT NULL,
  connects INTEGER NOT NULL DEFAULT 1,
  note TEXT NULL,
  seen TEXT NULL,
  derived INTEGER NULL,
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

CREATE TABLE IF NOT EXISTS lyntai_memory_note (
  engine TEXT NOT NULL,
  task_key TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (engine, task_key, name)
);

${index('lyntai_memory_node', (row) => `COALESCE(${row}.standing, 'cue') = 'cue'`)}
${index('lyntai_memory_beside', (row) => `${row}.standing IN ('beside', 'beside-cue')`)}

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

/** The columns that are not in every file that opens, and what they hold there. */
const added: Record<string, Record<string, string>> = {
  lyntai_memory_position: { moved_at: 'TEXT NULL' },
  lyntai_memory_node: {
    written_at: 'TEXT NULL', difficulty: 'REAL NOT NULL DEFAULT 5', recheck: 'TEXT NULL', confirmed_at: 'TEXT NULL', entry_kind: 'TEXT NULL', standing: 'TEXT NULL', days: 'TEXT NULL',
    derived: 'INTEGER NULL', reason_came: 'INTEGER NULL',
  },
  lyntai_memory_edge: { note: 'TEXT NULL', seen: 'TEXT NULL', derived: 'INTEGER NULL' },
}
const tables = /CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS (\w+)[^;]+;/g, indexes = /CREATE (?:UNIQUE )?INDEX IF NOT EXISTS \w+ ON (\w+)\([^;]+;/g, metaTriggers = /CREATE TRIGGER IF NOT EXISTS (lyntai_memory_node_meta)_\w+ [^]+?END;/g
/** The tables that are written to when a file is brought up to date. */
const changing = ['lyntai_memory_position', 'lyntai_memory_node', 'lyntai_memory_edge', 'lyntai_memory_note', 'lyntai_memory_node_meta']

const namesIn = (database: DatabaseSync, sql: string): string[] => database.prepare(sql).all().map((row) => row.name as string)
const columnsOf = (database: DatabaseSync, table: string, where = 'main'): string[] => namesIn(database, `SELECT name FROM pragma_table_info('${table}', '${where}')`)

/** Which tables a file has, and what it lacks of today's form. */
function formOf(database: DatabaseSync) {
  const there = namesIn(database, "SELECT name FROM main.sqlite_master WHERE type = 'table'")
  const lacking = Object.entries(added).flatMap(([table, columns]) => {
    const held = columnsOf(database, table)
    return held.length === 0 ? [] : Object.entries(columns).filter(([column]) => !held.includes(column)).map(([column, type]) => ({ table, column, type }))
  })
  return { there, lacking, isNew: !there.includes('lyntai_memory_node'), isOlder: lacking.length > 0 || [...schema.matchAll(tables)].some(([, name]) => !there.includes(name!)) || isBehind(database) }
}
const ofEntries = (lacking: { table: string; column: string }[]): string[] => lacking.filter((c) => c.table === 'lyntai_memory_node').map((c) => c.column)

/** Opens a file, and makes what it lacks. `follow` is there where that may not be written: it is called before each reading, and sees to what others have written meanwhile. */
export function openDatabase(path: string): { database: DatabaseSync; follow?: () => void } {
  if (/^file:[^?]*#/.test(path)) throw new Error(`'${path}' would open another file, for '#' ends the path of a URI: make it by \`pathToFileURL(path).href\`, or write %23`)
  const database = new DatabaseSync(path, { timeout: 5000 })
  try {
    const { isNew, isOlder } = formOf(database)
    if (!isNew && !columnsOf(database, 'lyntai_memory_node').includes('occurrence')) {
      throw new Error(`${path} was written by Lyntai for .NET 3.5.3 or earlier, which does not open as it is; nothing was changed. A later version of that library brings it up to date when it opens it`)
    }
    // secure_delete, so that what is forgotten is overwritten and not only let go
    database.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
    let readOnly = /[?&](?:mode=ro|immutable=1)\b/.test(path), follow: (() => void) | undefined
    /** Writes what the file lacks, whole and by one process, while others that open it as well wait. */
    const complete = (work: () => void) => {
      if (!readOnly) try { return whole(database, 'BEGIN IMMEDIATE', work) } catch (error) { if (codeOf(error) !== refused) throw error }
      readOnly = true
    }
    if (isOlder) {
      complete(() => {
        // another may have done it while this one waited
        const { lacking, isNew } = formOf(database)
        for (const { table, column, type } of lacking) database.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`)
        database.exec(schema)
        if (!isNew) upgrade(database, ofEntries(lacking))
        for (const table of outgrown) database.exec(`DROP TABLE IF EXISTS ${table}`)
      })
      if (readOnly && isNew) throw new Error(`there is no memory in ${path} yet, and it is opened for reading alone; open it once for writing, which makes one`)
      if (readOnly) follow = standIn(database)
    }
    if (!readOnly) writeAhead(database)
    teach(database)
    const unindexed = unindexedIn(database)
    if (unindexed.length > 0) {
      complete(() => { for (const id of unindexed) indexPairs(database, id) })
      if (readOnly) throw new Error(`${path} holds entries that another program wrote, and they are not indexed yet; open it once for writing, which does that`)
    }
    return { database, follow }
  } catch (error) {
    database.close()
    if (codeOf(error) === 14) throw new Error(`${path} cannot be read here: SQLite has to make a file beside it for that, and may not. Copy it to where it may, or, if nobody writes to it meanwhile, open it as 'file:<path>?immutable=1'`, { cause: error })
    throw error
  }
}

function whole(database: DatabaseSync, begin: string, work: () => void): void {
  database.exec(begin)
  try {
    work()
    database.exec('COMMIT')
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    throw error
  }
}

const codeOf = (error: unknown): number => ((error as { errcode?: number }).errcode ?? 0) % 256
/** What SQLite says to whoever would write to a file that is opened for reading alone. */
const refused = 8

/**
 * Brings a copy in memory up to date of what is written to for that, where the file itself may not be written. SQLite looks there first for a name: so what is read is what would be read of the file once
 * it is brought up to date. Gives what does it anew when somebody has written to the file, and leaves it at the file itself once somebody has brought that up to date.
 */
function standIn(database: DatabaseSync): () => void {
  const written = () => database.prepare('PRAGMA main.data_version').get()!.data_version
  function copy(): void {
    const { there, lacking, isOlder } = formOf(database), isCopied = (table: string) => changing.includes(table) || !there.includes(table)
    for (const [, name] of [...schema.matchAll(tables)].reverse()) database.exec(`DROP TABLE IF EXISTS temp.${name}`)
    if (!isOlder) return
    for (const [made, table] of [tables, metaTriggers, indexes].flatMap((some) => [...schema.matchAll(some)])) if (isCopied(table!)) database.exec(made.replace('EXISTS ', 'EXISTS temp.'))
    // the triggers see to the metadata
    for (const table of changing.filter((name) => there.includes(name) && name !== 'lyntai_memory_node_meta')) {
      const held = columnsOf(database, table), both = columnsOf(database, table, 'temp').filter((name) => held.includes(name)).join(', ')
      database.exec(`INSERT INTO temp.${table} (${both}) SELECT ${both} FROM main.${table}`)
    }
    upgrade(database, ofEntries(lacking))
    // a file of the .NET library has no such index at all
    if (!there.includes('lyntai_memory_node_pairs')) for (const id of unindexedIn(database)) indexPairs(database, id)
  }
  database.exec('PRAGMA temp_store = MEMORY')
  let seen: unknown
  const follow = () => {
    const now = written()
    if (now !== seen) whole(database, 'BEGIN', copy)
    seen = now
  }
  follow()
  return follow
}

/** The entries of which nobody has noted yet which pairs they hold. */
const unindexedIn = (database: DatabaseSync): number[] => database.prepare(`SELECT id FROM lyntai_memory_node WHERE id NOT IN (SELECT id FROM lyntai_memory_node_pairs_docsize)
  AND id NOT IN (SELECT id FROM lyntai_memory_beside_pairs_docsize) AND COALESCE(standing, '') NOT IN ('dreaming', 'gone')`).all().map((row) => Number(row.id))

/** Gives SQLite what the reading needs of it and it does not have. */
function teach(database: DatabaseSync): void {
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
}

/**
 * Turns to a log that others can read beside, which the file keeps from then on. Where several open a new file at once each may find it locked by another at this, and SQLite,
 * which waits otherwise, does not here.
 */
function writeAhead(database: DatabaseSync): void {
  for (const until = Date.now() + 5000; ;) {
    try {
      return void database.exec('PRAGMA journal_mode = WAL')
    } catch (error) {
      if (codeOf(error) === refused) return
      if (codeOf(error) !== 5 || Date.now() > until) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5)
    }
  }
}

/** Notes which pairs of spaceless characters a row holds. SQL has no good way to say it, so no trigger can. */
export function indexPairs(database: DatabaseSync, id: number): void {
  const { headline, content, standing } = database.prepare('SELECT headline, content, standing FROM lyntai_memory_node WHERE id = ?').get(id)!
  const own = indexOf(standing as string | null), other = indexOf(own === indexOf(null) ? 'beside' : null)
  run(database, `DELETE FROM ${other}_pairs WHERE rowid = ?`, id)
  run(database, `INSERT OR REPLACE INTO ${own}_pairs (rowid, pairs) VALUES (?, ?)`, id, pairsIn(`${headline}\n${content}`).join(' '))
}

/** The index numbers rows of its own beyond what a number holds, and the last of them is reported. */
function run(database: DatabaseSync, sql: string, ...values: (number | string)[]): void {
  const statement = database.prepare(sql)
  statement.setReadBigInts(true)
  statement.run(...values)
}
