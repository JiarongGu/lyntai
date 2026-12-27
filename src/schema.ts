import { DatabaseSync } from 'node:sqlite'
import { narrow, pairsIn } from './search-terms.ts'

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
// the items, and the claims: what the entries of a dream say of others, in which `about` and `successor` may name what is deleted by now. So are
// three columns: entry_kind, the word its writer has for it; standing, where a recall tells it; and days, those on which it came up. One more table is
// made when it is first needed, by `scrubs`.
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
  days TEXT NULL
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
const added = ['written_at', 'recheck', 'confirmed_at', 'entry_kind', 'standing', 'days']

export function openDatabase(path: string): DatabaseSync {
  const database = new DatabaseSync(path, { timeout: 5000 })
  try {
    const columns = () => database.prepare(`SELECT name FROM pragma_table_info('lyntai_memory_node')`).all().map((c) => c.name as string)
    const held = columns()
    if (held.length > 0 && !held.includes('occurrence')) {
      throw new Error(`${path} was written by Lyntai for .NET 3.5.3 or earlier, which does not open as it is; nothing was changed. A later version of that library brings it up to date when it opens it`)
    }
    // secure_delete, so that what is forgotten is overwritten and not only let go
    database.exec('PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON')
    const claims = database.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'lyntai_memory_claim'`).get()
    if (!claims || added.some((column) => !held.includes(column))) {
      // whole and by one process, while others that open the file as well wait
      writing(database, () => {
        const now = columns()
        for (const column of added) {
          if (now.length > 0 && !now.includes(column)) database.exec(`ALTER TABLE lyntai_memory_node ADD COLUMN ${column} TEXT NULL`)
        }
        database.exec(schema)
      }, () => {
        if (held.length === 0) throw new Error(`there is no memory in ${path} yet, and it is opened for reading alone; open it once for writing, which makes one`)
        makeUp(database, held)
      })
    }
    writeAhead(database)
    // how many of the terms, one to a line and in capitals, stand in a text
    database.function('lyntai_held', { deterministic: true }, (text, terms) => {
      const capitals = narrow(String(text)).toUpperCase()
      return String(terms).split('\n').filter((term) => capitals.includes(term)).length
    })
    const unindexed = database.prepare(`SELECT id FROM lyntai_memory_node WHERE id NOT IN (SELECT id FROM lyntai_memory_node_pairs_docsize)
      AND id NOT IN (SELECT id FROM lyntai_memory_beside_pairs_docsize) AND COALESCE(standing, '') NOT IN ('dreaming', 'gone')`).all()
    if (unindexed.length > 0) {
      const index = (rows: Record<string, unknown>[]) => { for (const { id } of rows) indexPairs(database, id as number) }
      writing(database, () => index(unindexed), () => {
        // the index in the file cannot be added to, so there is one of all entries beside it
        for (const [made, name] of schema.matchAll(tables)) if (name!.endsWith('_pairs')) database.exec(made.replace('EXISTS ', 'EXISTS temp.'))
        index(database.prepare('SELECT id FROM lyntai_memory_node').all())
      })
    }
    return database
  } catch (error) {
    database.close()
    if (codeOf(error) === 14) throw new Error(`${path} cannot be read here: SQLite has to make a file beside it for that, and may not. Copy it to where it may, or, if nobody writes to it meanwhile, open it as 'file:<path>?immutable=1'`, { cause: error })
    throw error
  }
}

/** Runs `work` whole or not at all; and `instead`, where the file is opened for reading alone. */
function writing(database: DatabaseSync, work: () => void, instead: () => void): void {
  database.exec('BEGIN IMMEDIATE')
  try {
    work()
    database.exec('COMMIT')
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK')
    if (!isReadOnly(error)) throw error
    instead()
  }
}

const tables = /CREATE (?:VIRTUAL )?TABLE IF NOT EXISTS (\w+)[^;]+;/g

/**
 * Makes up in memory, for this connection alone, for what a file lacks that an earlier version or the .NET library wrote and that is opened for reading alone:
 * the columns, by a view of the entries that has nothing in them, and the tables, which are empty. SQLite looks there first for a name.
 */
function makeUp(database: DatabaseSync, held: string[]): void {
  const there = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name)
  const lacking = added.filter((column) => !held.includes(column))
  // nothing is written that a key would have to be held to
  database.exec('PRAGMA temp_store = MEMORY; PRAGMA foreign_keys = OFF')
  for (const [made, name] of schema.matchAll(tables)) if (!there.includes(name!)) database.exec(made.replace('EXISTS ', 'EXISTS temp.'))
  if (lacking.length > 0) database.exec(`CREATE TEMP VIEW lyntai_memory_node AS SELECT *, ${lacking.map((column) => `NULL AS ${column}`).join(', ')} FROM main.lyntai_memory_node`)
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

/** Notes which pairs of spaceless characters an entry holds. SQL has no good way to say it, so no trigger can. */
export function indexPairs(database: DatabaseSync, id: number): void {
  const { headline, content, standing } = database.prepare('SELECT headline, content, standing FROM lyntai_memory_node WHERE id = ?').get(id)!
  if (standing === 'dreaming') return
  const index = standing === 'gone' ? undefined : indexOf(standing as Standing | null)
  const run = (sql: string, ...values: (number | string)[]) => {
    const statement = database.prepare(sql)
    // the index numbers rows of its own beyond what a number holds, and the last of them is reported
    statement.setReadBigInts(true)
    statement.run(...values)
  }
  for (const other of [indexOf(null), indexOf('beside')].filter((name) => name !== index)) run(`DELETE FROM ${other}_pairs WHERE rowid = ?`, id)
  if (index) run(`INSERT OR REPLACE INTO ${index}_pairs (rowid, pairs) VALUES (?, ?)`, id, pairsIn(`${headline}\n${content}`).join(' '))
}
