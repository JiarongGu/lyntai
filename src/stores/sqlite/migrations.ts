// The steps that made the tables what they are, one for one those of the .NET library, which keeps them in a table of the file.
// A file either of them made can be opened by the other, so a step that is out must never be changed: add another.

import type { DatabaseSync } from 'node:sqlite'
import { blobOf, vectorIn } from './blob.ts'

export type Feature = 'KeyValue' | 'Conversation' | 'Memory' | 'Score' | 'Trace' | 'PromptVersion' | 'Jobs' | 'Governance' | 'CuratedMemory'

export interface Migration {
  version: number
  /** Kept beside the version. */
  name: string
  /** The .NET library can leave out features, and with each all of its steps. */
  feature: Feature
  up(database: DatabaseSync): void
}

// ——— parts that files without a record of steps need too ———

/** How far the memory had moved on when each entry was written, worked out from the order they were written in. */
export const countEntries = `UPDATE lyntai_memory_node
SET encoding_ordinal = ranked.ordinal, encoding_chars = ranked.cumulative_chars, encoding_at = lyntai_memory_node.created_at
FROM (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY engine ORDER BY created_at, id) AS ordinal,
         SUM(LENGTH(content)) OVER (PARTITION BY engine ORDER BY created_at, id) AS cumulative_chars
  FROM lyntai_memory_node
) AS ranked
WHERE ranked.id = lyntai_memory_node.id`
/** Where each engine stands by the same measures. */
export const countPositions = `UPDATE lyntai_memory_position
SET ordinal = totals.max_ordinal, chars = totals.max_chars, encoded_at = totals.max_at
FROM (
  SELECT engine, MAX(encoding_ordinal) AS max_ordinal, MAX(encoding_chars) AS max_chars, MAX(encoding_at) AS max_at
  FROM lyntai_memory_node GROUP BY engine
) AS totals
WHERE totals.engine = lyntai_memory_position.engine`
/** When a link was last used isn't known, so it counts as used now. */
export const countLinks = `UPDATE lyntai_memory_edge
SET strengthened_ordinal = totals.ordinal, strengthened_chars = totals.chars, strengthened_at = totals.encoded_at
FROM (
  SELECT n.id AS node_id, p.ordinal, p.chars, p.encoded_at
  FROM lyntai_memory_node n JOIN lyntai_memory_position p ON p.engine = n.engine
) AS totals
WHERE totals.node_id = lyntai_memory_edge.from_id`
/** The metadata of every entry as rows. Afterwards the triggers keep them. */
export const listMetadata = `INSERT INTO lyntai_memory_node_meta (node_id, key, value)
SELECT n.id, j.key, CAST(j.value AS TEXT)
FROM lyntai_memory_node n, json_each(CASE WHEN json_valid(n.metadata) THEN n.metadata ELSE '{}' END) j
WHERE n.metadata IS NOT NULL AND j.value IS NOT NULL`

// ——— the steps ———

// what is added to a table later stands in its definition after the last column, with the comma before it
const steps: [version: number, name: string, feature: Feature, up: string | ((database: DatabaseSync) => void)][] = [
  [202607280003, 'Memory', 'Memory', `
CREATE TABLE lyntai_memory_entry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_key TEXT NOT NULL,
    scope TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
, expires_at TEXT NULL, last_accessed_at TEXT NULL);
CREATE UNIQUE INDEX ux_lyntai_memory_dedup ON lyntai_memory_entry(task_key, scope, content);
CREATE INDEX ix_lyntai_memory_expiry ON lyntai_memory_entry(task_key, scope, expires_at);
CREATE VIRTUAL TABLE lyntai_memory_fts USING fts5(content, content='lyntai_memory_entry', content_rowid='id', tokenize='trigram');
CREATE TRIGGER lyntai_memory_entry_ai AFTER INSERT ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER lyntai_memory_entry_ad AFTER DELETE ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER lyntai_memory_entry_au AFTER UPDATE OF content ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content);
END`],

  // the vectors are among these. The library takes a feature whole, so the tables nothing here uses have to be there as well
  [202607280008, 'Governance', 'Governance', `
CREATE TABLE lyntai_response_cache (
    cache_key  TEXT PRIMARY KEY,
    reply_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX ix_lyntai_response_cache_expiry ON lyntai_response_cache(expires_at);
CREATE INDEX ix_lyntai_response_cache_created ON lyntai_response_cache(created_at);
CREATE TABLE lyntai_usage (
    consumer      TEXT PRIMARY KEY,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    calls         INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE lyntai_vector (
    collection TEXT NOT NULL,
    vec_id     TEXT NOT NULL,
    vector     TEXT NOT NULL,
    payload    TEXT NOT NULL,
    PRIMARY KEY (collection, vec_id)
)`],

  [202607280009, 'CuratedMemory', 'CuratedMemory', `
CREATE TABLE lyntai_curated_memory (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    content    TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
, task TEXT NULL, scope TEXT NULL, metadata TEXT NULL);
CREATE INDEX ix_lyntai_curated_memory_kind ON lyntai_curated_memory(kind, enabled);
CREATE INDEX ix_lyntai_curated_memory_task ON lyntai_curated_memory(task, enabled);
CREATE TABLE lyntai_curated_meta (
    memory_id INTEGER NOT NULL REFERENCES lyntai_curated_memory(id) ON DELETE CASCADE,
    key       TEXT NOT NULL,
    value     TEXT NOT NULL,
    PRIMARY KEY (memory_id, key)
);
CREATE INDEX ix_lyntai_curated_meta_kv ON lyntai_curated_meta(key, value);
CREATE VIRTUAL TABLE lyntai_curated_fts USING fts5(content, content='lyntai_curated_memory', content_rowid='id', tokenize='trigram');
CREATE TRIGGER lyntai_curated_memory_ai AFTER INSERT ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER lyntai_curated_memory_ad AFTER DELETE ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER lyntai_curated_memory_au AFTER UPDATE ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content);
END`],

  [202608081215, 'MemoryGraph', 'Memory', `
CREATE TABLE lyntai_memory_node (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    engine TEXT NOT NULL,
    task_key TEXT NOT NULL,
    scope TEXT NOT NULL,
    headline TEXT NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    grade INTEGER NOT NULL,
    metadata TEXT NULL,
    created_at TEXT NOT NULL,
    last_recalled_position REAL NOT NULL,
    recall_count INTEGER NOT NULL DEFAULT 0,
    stability REAL NOT NULL
);
CREATE TABLE lyntai_memory_position (
    engine TEXT PRIMARY KEY,
    position REAL NOT NULL
);
CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX ix_lyntai_memory_node_scope ON lyntai_memory_node(engine, task_key, scope);
CREATE TABLE lyntai_memory_edge (
    from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL,
    strengthened_position REAL NOT NULL,
    PRIMARY KEY (from_id, to_id, kind)
);
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5(
    headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE TRIGGER lyntai_memory_node_ai AFTER INSERT ON lyntai_memory_node BEGIN
    INSERT INTO lyntai_memory_node_fts(rowid, headline, content)
    VALUES (new.id, new.headline, new.content);
END;
CREATE TRIGGER lyntai_memory_node_ad AFTER DELETE ON lyntai_memory_node BEGIN
    INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content)
    VALUES ('delete', old.id, old.headline, old.content);
END;
CREATE TRIGGER lyntai_memory_node_au AFTER UPDATE OF headline, content ON lyntai_memory_node BEGIN
    INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content)
    VALUES ('delete', old.id, old.headline, old.content);
    INSERT INTO lyntai_memory_node_fts(rowid, headline, content)
    VALUES (new.id, new.headline, new.content);
END`],

  [202608121100, 'MemoryRetentionModel', 'Memory', `
ALTER TABLE lyntai_memory_node ADD COLUMN signals TEXT NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN salience REAL NOT NULL DEFAULT 1;
CREATE INDEX ix_lyntai_memory_node_salience ON lyntai_memory_node(engine, task_key, scope, salience DESC);
ALTER TABLE lyntai_memory_node ADD COLUMN encoding_ordinal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_node ADD COLUMN encoding_chars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_node ADD COLUMN encoding_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00';
${countEntries};
ALTER TABLE lyntai_memory_position ADD COLUMN ordinal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_position ADD COLUMN chars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_position ADD COLUMN encoded_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00';
${countPositions};
ALTER TABLE lyntai_memory_node ADD COLUMN provenance_retrievability INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_node ADD COLUMN provenance_salience INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_node ADD COLUMN difficulty REAL NOT NULL DEFAULT 5;
CREATE TABLE lyntai_memory_review (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    engine TEXT NOT NULL,
    node_id INTEGER NOT NULL,
    batch_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    pre_age REAL NOT NULL,
    pre_stability REAL NOT NULL,
    pre_difficulty REAL NOT NULL,
    pre_strength REAL NOT NULL,
    pre_strength_age REAL NOT NULL,
    grade REAL NULL,
    post_stability REAL NOT NULL,
    post_difficulty REAL NOT NULL,
    provenance_retrievability INTEGER NOT NULL DEFAULT 0,
    -- 1 if a judge said it answers the query, 0 if it doesn't, NULL if none answered
    verified INTEGER NULL
);
CREATE INDEX ix_lyntai_memory_review_engine_id ON lyntai_memory_review(engine, id);
CREATE TABLE lyntai_memory_subject (
    engine TEXT NOT NULL,
    node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    task_key TEXT NOT NULL,
    scope TEXT NOT NULL,
    subject TEXT NOT NULL,
    PRIMARY KEY (engine, node_id, subject)
);
CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_ordinal INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_chars INTEGER NOT NULL DEFAULT 0;
ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00';
${countLinks}`],

  [202610241721, 'CuratedRevision', 'CuratedMemory', 'ALTER TABLE lyntai_curated_memory ADD COLUMN revision INTEGER NOT NULL DEFAULT 1'],

  [202610241822, 'UsageReservation', 'Governance', `
CREATE TABLE lyntai_usage_reservation (
    id            TEXT PRIMARY KEY,
    consumer      TEXT NOT NULL,
    input_tokens  INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd      REAL    NOT NULL DEFAULT 0,
    expires_at    TEXT NOT NULL
)`],

  [202610251239, 'MemoryValidTime', 'Memory', `
ALTER TABLE lyntai_memory_node ADD COLUMN valid_from TEXT NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN valid_to TEXT NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN superseded_by INTEGER NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN superseded_at TEXT NULL`],

  [202610281422, 'VectorBlob', 'Governance', (database) => {
    database.exec('ALTER TABLE lyntai_vector ADD COLUMN vector_blob BLOB NULL')
    fillBlobs(database)
  }],

  [202610301000, 'MemoryEndReason', 'Memory', `
ALTER TABLE lyntai_memory_node ADD COLUMN ended_reason TEXT NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN revision INTEGER NOT NULL DEFAULT 0`],

  [202610301100, 'MemoryRecheck', 'Memory', `
ALTER TABLE lyntai_memory_node ADD COLUMN recheck TEXT NULL;
ALTER TABLE lyntai_memory_node ADD COLUMN confirmed_at TEXT NULL`],

  [202610311319, 'MemoryReceipt', 'Memory', `
CREATE TABLE lyntai_memory_receipt (
    engine TEXT NOT NULL,
    task_key TEXT NOT NULL,
    op_key TEXT NOT NULL,
    kind INTEGER NOT NULL,
    fingerprint TEXT NOT NULL,
    node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    outcome INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (engine, task_key, op_key)
);
CREATE INDEX ix_lyntai_memory_receipt_expiry ON lyntai_memory_receipt(engine, expires_at);
CREATE INDEX ix_lyntai_memory_receipt_node ON lyntai_memory_receipt(node_id)`],

  // the primary key begins with the engine, so without this every deleted entry would read all subjects
  [202611091017, 'MemorySubjectNodeIndex', 'Memory', 'CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id)'],

  [202611151020, 'UsageRecordKey', 'Governance', `
CREATE TABLE lyntai_usage_record_key (
    record_key  TEXT PRIMARY KEY,
    recorded_at TEXT NOT NULL
)`],

  [202611281825, 'MemoryEdgeConnects', 'Memory', 'ALTER TABLE lyntai_memory_edge ADD COLUMN connects INTEGER NOT NULL DEFAULT 1'],

  // a text that isn't JSON stays readable as an entry, and only what it holds can't be asked for
  [202611281851, 'MemoryNodeMeta', 'Memory', `
CREATE TABLE lyntai_memory_node_meta (
    node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (node_id, key)
);
CREATE INDEX ix_lyntai_memory_node_meta_kv ON lyntai_memory_node_meta(key, value, node_id);
CREATE TRIGGER lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node
WHEN NEW.metadata IS NOT NULL
BEGIN
    INSERT INTO lyntai_memory_node_meta (node_id, key, value)
    SELECT NEW.id, j.key, CAST(j.value AS TEXT)
    FROM json_each(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END) j
    WHERE j.value IS NOT NULL;
END;
CREATE TRIGGER lyntai_memory_node_meta_au AFTER UPDATE OF metadata ON lyntai_memory_node
BEGIN
    DELETE FROM lyntai_memory_node_meta WHERE node_id = OLD.id;
    INSERT INTO lyntai_memory_node_meta (node_id, key, value)
    SELECT NEW.id, j.key, CAST(j.value AS TEXT)
    FROM json_each(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END) j
    WHERE j.value IS NOT NULL;
END;
${listMetadata}`],

  // 9e999 is infinity. An infinite number once stored would make every sum it takes part in infinite
  [202612200637, 'MemoryNonFiniteHeal', 'Memory', `
UPDATE lyntai_memory_edge SET weight = 1 WHERE weight IN (9e999, -9e999);
UPDATE lyntai_memory_node SET
    difficulty = CASE WHEN difficulty IN (9e999, -9e999) THEN 5 ELSE difficulty END,
    stability = CASE WHEN stability IN (9e999, -9e999) THEN 0 ELSE stability END
WHERE difficulty IN (9e999, -9e999) OR stability IN (9e999, -9e999);
UPDATE lyntai_memory_review SET
    pre_difficulty = CASE WHEN pre_difficulty IN (9e999, -9e999) THEN 5 ELSE pre_difficulty END,
    post_difficulty = CASE WHEN post_difficulty IN (9e999, -9e999) THEN 5 ELSE post_difficulty END,
    pre_stability = CASE WHEN pre_stability IN (9e999, -9e999) THEN 0 ELSE pre_stability END,
    post_stability = CASE WHEN post_stability IN (9e999, -9e999) THEN 0 ELSE post_stability END
WHERE pre_difficulty IN (9e999, -9e999) OR post_difficulty IN (9e999, -9e999)
    OR pre_stability IN (9e999, -9e999) OR post_stability IN (9e999, -9e999)`],

  [202612240257, 'MemoryOccurrence', 'Memory', 'ALTER TABLE lyntai_memory_node ADD COLUMN occurrence TEXT NULL'],

  // where a link has both names already, the one with today's stays and the other goes
  [202612250725, 'MemoryEdgeKindNames', 'Memory', `
UPDATE OR IGNORE lyntai_memory_edge SET kind = 'resembles' WHERE kind = 'similar';
UPDATE OR IGNORE lyntai_memory_edge SET kind = 'shares-subject' WHERE kind = 'subject';
DELETE FROM lyntai_memory_edge WHERE kind IN ('similar', 'subject')`],
]

const migrationOf = ([version, name, feature, up]: (typeof steps)[number]): Migration => ({ version, name: `M${version}_${name}`, feature, up: typeof up === 'string' ? (database) => database.exec(up) : up })

/** What makes the memory in a new file. */
export const migrations: readonly Migration[] = steps.map(migrationOf)

/** The first steps of what the .NET library keeps beside the memory. None is taken here. */
const elsewhere: [version: number, feature: Feature][] = [[202607280001, 'KeyValue'], [202607280002, 'Conversation'], [202607280004, 'Score'], [202607280005, 'Trace'], [202607280006, 'PromptVersion'], [202607280007, 'Jobs']]
/**
 * What came later for these. A file that has the first step needs them too: with the memory up to date and these lacking, the .NET
 * library would take it for an older file with data, and refuse it.
 */
const later: readonly Migration[] = ([
  [202608161159, 'JobSlots', 'Jobs', 'CREATE TABLE lyntai_job_slot (slot_index INTEGER PRIMARY KEY, worker_id TEXT NULL, acquired_at TEXT NULL)'],
  [202609262244, 'JobStageDetail', 'Jobs', 'ALTER TABLE lyntai_job ADD COLUMN stage_detail TEXT NULL'],
  [202611151000, 'JobQueuedAt', 'Jobs', 'ALTER TABLE lyntai_job ADD COLUMN queued_at TEXT NULL; UPDATE lyntai_job SET queued_at = available_at'],
] satisfies typeof steps).map(migrationOf)

/** Every step the .NET library has, with what it is for. */
export const featureOf: ReadonlyMap<number, Feature> = new Map([...elsewhere, ...[...migrations, ...later].map((step): [number, Feature] => [step.version, step.feature])])

/** The steps for a file that has had these: all for the memory, and for the rest those of the features it has. */
export function stepsFor(applied: ReadonlySet<number> = new Set()): Migration[] {
  const had = new Set([...applied].map((version) => featureOf.get(version)))
  return [...migrations, ...later.filter((step) => had.has(step.feature))].sort((a, b) => a.version - b.version)
}

const page = 500

/** Vectors as bytes beside their text. A text that is no vector keeps none. By pages, since all of them may not fit into memory. */
function fillBlobs(database: DatabaseSync): void {
  const read = database.prepare(`SELECT collection, vec_id AS id, vector FROM lyntai_vector
    WHERE @collection IS NULL OR (collection, vec_id) > (@collection, @id) ORDER BY collection, vec_id LIMIT ${page}`)
  const write = database.prepare('UPDATE lyntai_vector SET vector_blob = ? WHERE collection = ? AND vec_id = ?')
  let last: { collection: string | null; id: string | null } = { collection: null, id: null }
  for (;;) {
    const rows = read.all({ collection: last.collection, id: last.id }) as { collection: string; id: string; vector: string }[]
    for (const { collection, id, vector } of rows) {
      const numbers = vectorIn(vector)
      if (numbers) write.run(blobOf(numbers), collection, id)
    }
    if (rows.length < page) return
    last = rows.at(-1)!
  }
}
