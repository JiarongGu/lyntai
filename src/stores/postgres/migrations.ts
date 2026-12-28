// The tables, made step by step as the .NET library makes them and noted in its version table, so that a database can go on in either
// of the two. What a step did is history: never change one, add another.

import { inTransaction } from './client.ts'
import type { PostgresClient, Sql } from './client.ts'

interface Migration {
  version: number
  /** As the .NET library notes it. */
  name: string
  statements: string[]
}

/** Metadata that jsonb can't read, such as an escaped NUL, is left out of the index rather than refusing the write. */
const metaSync = (columns: string, values: string): string => `CREATE OR REPLACE FUNCTION lyntai_memory_node_meta_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' THEN
        DELETE FROM lyntai_memory_node_meta WHERE node_id = OLD.id;
    END IF;
    IF NEW.metadata IS NOT NULL THEN
        BEGIN
            INSERT INTO lyntai_memory_node_meta (${columns})
            SELECT ${values} FROM jsonb_each_text(NEW.metadata::jsonb) j WHERE j.value IS NOT NULL;
        EXCEPTION WHEN invalid_text_representation OR invalid_parameter_value OR untranslatable_character THEN NULL;
        END;
    END IF;
    RETURN NULL;
END
$$`

const nonFinite = "IN ('NaN'::float8, 'Infinity'::float8, '-Infinity'::float8)"

const memory: Migration[] = [
  {
    version: 202607280003,
    name: 'M202607280003_Memory',
    statements: [
      'CREATE EXTENSION IF NOT EXISTS pg_trgm',
      `CREATE TABLE lyntai_memory_entry (
        id BIGSERIAL PRIMARY KEY,
        task_key TEXT NOT NULL,
        scope TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NULL,
        last_accessed_at TIMESTAMPTZ NULL
      )`,
      'CREATE INDEX ix_lyntai_memory_task_scope ON lyntai_memory_entry(task_key, scope)',
      'CREATE INDEX ix_lyntai_memory_content_trgm ON lyntai_memory_entry USING gin (content gin_trgm_ops)',
      // a hash, since an index entry can't be longer than about 2.7 KB
      'CREATE UNIQUE INDEX ux_lyntai_memory_dedup ON lyntai_memory_entry (task_key, scope, md5(content))',
    ],
  },
  {
    version: 202608081215,
    name: 'M202608081215_MemoryGraph',
    statements: [
      'CREATE EXTENSION IF NOT EXISTS pg_trgm',
      `CREATE TABLE lyntai_memory_node (
        id               BIGSERIAL PRIMARY KEY,
        engine           TEXT NOT NULL,
        task_key         TEXT NOT NULL,
        scope            TEXT NOT NULL,
        headline         TEXT NOT NULL,
        content          TEXT NOT NULL,
        content_hash     TEXT NOT NULL,
        grade            INTEGER NOT NULL,
        metadata         TEXT NULL,
        created_at       TIMESTAMPTZ NOT NULL,
        last_recalled_position DOUBLE PRECISION NOT NULL,
        recall_count     INTEGER NOT NULL DEFAULT 0,
        stability        DOUBLE PRECISION NOT NULL
      )`,
      // in a table of its own: the highest position of an entry would move back when that entry is deleted
      `CREATE TABLE lyntai_memory_position (
        engine   TEXT PRIMARY KEY,
        position DOUBLE PRECISION NOT NULL
      )`,
      'CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash)',
      'CREATE INDEX ix_lyntai_memory_node_scope ON lyntai_memory_node(engine, task_key, scope)',
      'CREATE INDEX ix_lyntai_memory_node_trgm ON lyntai_memory_node USING gin (content gin_trgm_ops)',
      `CREATE TABLE lyntai_memory_edge (
        from_id         BIGINT NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
        to_id           BIGINT NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
        kind            TEXT NOT NULL DEFAULT '',
        weight          DOUBLE PRECISION NOT NULL,
        strengthened_position DOUBLE PRECISION NOT NULL,
        PRIMARY KEY (from_id, to_id, kind)
      )`,
      'CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id)',
    ],
  },
  {
    version: 202608121100,
    name: 'M202608121100_MemoryRetentionModel',
    statements: [
      'ALTER TABLE lyntai_memory_node ADD COLUMN signals JSONB NULL',
      // not nullable: NULL would come before every number in a descending order
      'ALTER TABLE lyntai_memory_node ADD COLUMN salience DOUBLE PRECISION NOT NULL DEFAULT 1',
      'ALTER TABLE lyntai_memory_node ADD COLUMN encoding_ordinal BIGINT NOT NULL DEFAULT 0',
      'ALTER TABLE lyntai_memory_node ADD COLUMN encoding_chars BIGINT NOT NULL DEFAULT 0',
      "ALTER TABLE lyntai_memory_node ADD COLUMN encoding_at TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z'",
      `UPDATE lyntai_memory_node
        SET encoding_ordinal = ranked.ordinal,
            encoding_chars = ranked.cumulative_chars,
            encoding_at = lyntai_memory_node.created_at
        FROM (
            SELECT id,
                   ROW_NUMBER() OVER (PARTITION BY engine ORDER BY created_at, id) AS ordinal,
                   SUM(LENGTH(content)) OVER (PARTITION BY engine ORDER BY created_at, id) AS cumulative_chars
            FROM lyntai_memory_node
        ) AS ranked
        WHERE ranked.id = lyntai_memory_node.id`,
      'ALTER TABLE lyntai_memory_position ADD COLUMN ordinal BIGINT NOT NULL DEFAULT 0',
      'ALTER TABLE lyntai_memory_position ADD COLUMN chars BIGINT NOT NULL DEFAULT 0',
      "ALTER TABLE lyntai_memory_position ADD COLUMN encoded_at TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z'",
      `UPDATE lyntai_memory_position
        SET ordinal = totals.max_ordinal,
            chars = totals.max_chars,
            encoded_at = totals.max_at
        FROM (
            SELECT engine,
                   MAX(encoding_ordinal) AS max_ordinal,
                   MAX(encoding_chars) AS max_chars,
                   MAX(encoding_at) AS max_at
            FROM lyntai_memory_node
            GROUP BY engine
        ) AS totals
        WHERE totals.engine = lyntai_memory_position.engine`,
      'ALTER TABLE lyntai_memory_node ADD COLUMN provenance_retrievability BIGINT NOT NULL DEFAULT 0',
      'ALTER TABLE lyntai_memory_node ADD COLUMN provenance_salience BIGINT NOT NULL DEFAULT 0',
      // the middle of 1 to 10: one that starts at the least difficulty would stay there
      'ALTER TABLE lyntai_memory_node ADD COLUMN difficulty DOUBLE PRECISION NOT NULL DEFAULT 5',
      `CREATE TABLE lyntai_memory_review (
        id               BIGSERIAL PRIMARY KEY,
        engine           TEXT NOT NULL,
        node_id          BIGINT NOT NULL,
        batch_id         TEXT NOT NULL,
        created_at       TIMESTAMPTZ NOT NULL,
        pre_age          DOUBLE PRECISION NOT NULL,
        pre_stability    DOUBLE PRECISION NOT NULL,
        pre_difficulty   DOUBLE PRECISION NOT NULL,
        pre_strength     DOUBLE PRECISION NOT NULL,
        pre_strength_age DOUBLE PRECISION NOT NULL,
        grade            DOUBLE PRECISION NULL,
        post_stability   DOUBLE PRECISION NOT NULL,
        post_difficulty  DOUBLE PRECISION NOT NULL,
        provenance_retrievability BIGINT NOT NULL DEFAULT 0,
        verified BOOLEAN NULL
      )`,
      'CREATE INDEX ix_lyntai_memory_review_engine_id ON lyntai_memory_review(engine, id)',
      `CREATE TABLE lyntai_memory_subject (
        engine   TEXT NOT NULL,
        node_id  BIGINT NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
        task_key TEXT NOT NULL,
        scope    TEXT NOT NULL,
        subject  TEXT NOT NULL,
        PRIMARY KEY (engine, node_id, subject)
      )`,
      'CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC)',
      'ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_ordinal BIGINT NOT NULL DEFAULT 0',
      'ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_chars BIGINT NOT NULL DEFAULT 0',
      "ALTER TABLE lyntai_memory_edge ADD COLUMN strengthened_at TIMESTAMPTZ NOT NULL DEFAULT '1970-01-01T00:00:00Z'",
      // links count as strengthened just now, which can only keep an entry for longer
      `UPDATE lyntai_memory_edge
        SET strengthened_ordinal = totals.ordinal,
            strengthened_chars = totals.chars,
            strengthened_at = totals.encoded_at
        FROM (
            SELECT n.id AS node_id, p.ordinal, p.chars, p.encoded_at
            FROM lyntai_memory_node n
            JOIN lyntai_memory_position p ON p.engine = n.engine
        ) AS totals
        WHERE totals.node_id = lyntai_memory_edge.from_id`,
    ],
  },
  {
    version: 202608152310,
    name: 'M202608152310_MemoryHeadlineSearch',
    statements: ['CREATE INDEX ix_lyntai_memory_node_headline_trgm ON lyntai_memory_node USING gin (headline gin_trgm_ops)'],
  },
  {
    version: 202610251239,
    name: 'M202610251239_MemoryValidTime',
    statements: [
      'ALTER TABLE lyntai_memory_node ADD COLUMN valid_from TIMESTAMPTZ NULL',
      'ALTER TABLE lyntai_memory_node ADD COLUMN valid_to TIMESTAMPTZ NULL',
      // no foreign key: an entry stays ended when what took its place is deleted
      'ALTER TABLE lyntai_memory_node ADD COLUMN superseded_by BIGINT NULL',
      'ALTER TABLE lyntai_memory_node ADD COLUMN superseded_at TIMESTAMPTZ NULL',
    ],
  },
  {
    version: 202610301000,
    name: 'M202610301000_MemoryEndReason',
    statements: [
      'ALTER TABLE lyntai_memory_node ADD COLUMN ended_reason TEXT NULL',
      'ALTER TABLE lyntai_memory_node ADD COLUMN revision BIGINT NOT NULL DEFAULT 0',
    ],
  },
  {
    version: 202610301100,
    name: 'M202610301100_MemoryRecheck',
    statements: [
      'ALTER TABLE lyntai_memory_node ADD COLUMN recheck TEXT NULL',
      'ALTER TABLE lyntai_memory_node ADD COLUMN confirmed_at TIMESTAMPTZ NULL',
    ],
  },
  {
    version: 202610311319,
    name: 'M202610311319_MemoryReceipt',
    statements: [
      `CREATE TABLE lyntai_memory_receipt (
        engine TEXT NOT NULL,
        task_key TEXT NOT NULL,
        op_key TEXT NOT NULL,
        kind INTEGER NOT NULL,
        fingerprint TEXT NOT NULL,
        node_id BIGINT NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
        revision BIGINT NOT NULL,
        outcome INTEGER NOT NULL,
        created_at TIMESTAMPTZ NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        PRIMARY KEY (engine, task_key, op_key)
      )`,
      'CREATE INDEX ix_lyntai_memory_receipt_expiry ON lyntai_memory_receipt(engine, expires_at)',
      'CREATE INDEX ix_lyntai_memory_receipt_node ON lyntai_memory_receipt(node_id)',
    ],
  },
  {
    version: 202611281825,
    name: 'M202611281825_MemoryEdgeConnects',
    statements: ['ALTER TABLE lyntai_memory_edge ADD COLUMN connects INTEGER NOT NULL DEFAULT 1'],
  },
  {
    version: 202611281851,
    name: 'M202611281851_MemoryNodeMeta',
    statements: [
      `CREATE TABLE lyntai_memory_node_meta (
        node_id BIGINT NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        PRIMARY KEY (node_id, key)
      )`,
      // the start of the value, for the same limit as above. A search compares the whole value too
      'CREATE INDEX ix_lyntai_memory_node_meta_kp ON lyntai_memory_node_meta(key, left(value, 256), node_id)',
      metaSync('node_id, key, value', 'NEW.id, j.key, j.value'),
      `CREATE TRIGGER lyntai_memory_node_meta_sync AFTER INSERT OR UPDATE OF metadata ON lyntai_memory_node
        FOR EACH ROW EXECUTE FUNCTION lyntai_memory_node_meta_sync()`,
      // by way of the trigger, so that what jsonb can't read is left out here too
      'UPDATE lyntai_memory_node SET metadata = metadata WHERE metadata IS NOT NULL',
    ],
  },
  {
    version: 202612200637,
    name: 'M202612200637_MemoryNonFiniteHeal',
    statements: [
      `UPDATE lyntai_memory_edge SET weight = 1 WHERE weight ${nonFinite}`,
      `UPDATE lyntai_memory_node SET
          difficulty = CASE WHEN difficulty ${nonFinite} THEN 5 ELSE difficulty END,
          stability = CASE WHEN stability ${nonFinite} THEN 0 ELSE stability END
        WHERE difficulty ${nonFinite} OR stability ${nonFinite}`,
      `UPDATE lyntai_memory_review SET
          pre_difficulty = CASE WHEN pre_difficulty ${nonFinite} THEN 5 ELSE pre_difficulty END,
          post_difficulty = CASE WHEN post_difficulty ${nonFinite} THEN 5 ELSE post_difficulty END,
          pre_stability = CASE WHEN pre_stability ${nonFinite} THEN 0 ELSE pre_stability END,
          post_stability = CASE WHEN post_stability ${nonFinite} THEN 0 ELSE post_stability END
        WHERE pre_difficulty ${nonFinite} OR post_difficulty ${nonFinite} OR pre_stability ${nonFinite} OR post_stability ${nonFinite}`,
    ],
  },
  {
    version: 202612240226,
    name: 'M202612240226_MemoryReadIndexes',
    statements: [
      'CREATE INDEX ix_lyntai_memory_node_scope_id ON lyntai_memory_node(engine, task_key, scope, id)',
      'DROP INDEX IF EXISTS ix_lyntai_memory_node_scope',
      // led by an expression, so that only the statement written for it uses it. The server would read a whole task by it for one scope
      "CREATE INDEX ix_lyntai_memory_node_task_id ON lyntai_memory_node((engine || ''), task_key, id)",
      'CREATE INDEX ix_lyntai_memory_subject_task ON lyntai_memory_subject(engine, task_key, subject, scope, node_id DESC)',
      'DROP INDEX IF EXISTS ix_lyntai_memory_subject_lookup',
      'CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id)',
      'DROP INDEX IF EXISTS ix_lyntai_memory_node_meta_kp',
      'ALTER TABLE lyntai_memory_node_meta ADD COLUMN engine TEXT NULL, ADD COLUMN task_key TEXT NULL',
      `UPDATE lyntai_memory_node_meta m SET engine = n.engine, task_key = n.task_key
        FROM lyntai_memory_node n WHERE n.id = m.node_id`,
      'ALTER TABLE lyntai_memory_node_meta ALTER COLUMN engine SET NOT NULL, ALTER COLUMN task_key SET NOT NULL',
      metaSync('node_id, key, value, engine, task_key', 'NEW.id, j.key, j.value, NEW.engine, NEW.task_key'),
      'CREATE INDEX ix_lyntai_memory_node_meta_task ON lyntai_memory_node_meta(engine, task_key, key, left(value, 256), node_id)',
    ],
  },
  {
    version: 202612240257,
    name: 'M202612240257_MemoryOccurrence',
    statements: ['ALTER TABLE lyntai_memory_node ADD COLUMN occurrence TEXT NULL'],
  },
  {
    version: 202612250725,
    name: 'M202612250725_MemoryEdgeKindNames',
    statements: [
      `DELETE FROM lyntai_memory_edge old USING lyntai_memory_edge named
        WHERE old.from_id = named.from_id AND old.to_id = named.to_id
          AND ((old.kind = 'similar' AND named.kind = 'resembles') OR (old.kind = 'subject' AND named.kind = 'shares-subject'))`,
      `UPDATE lyntai_memory_edge SET kind = CASE kind WHEN 'similar' THEN 'resembles' ELSE 'shares-subject' END
        WHERE kind IN ('similar', 'subject')`,
    ],
  },
]

const curated: Migration[] = [
  {
    version: 202607280009,
    name: 'M202607280009_CuratedMemory',
    statements: [
      'CREATE EXTENSION IF NOT EXISTS pg_trgm',
      `CREATE TABLE lyntai_curated_memory (
        id         BIGSERIAL PRIMARY KEY,
        kind       TEXT NOT NULL,
        content    TEXT NOT NULL,
        enabled    BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL,
        task       TEXT NULL,
        scope      TEXT NULL,
        metadata   TEXT NULL
      )`,
      'CREATE INDEX ix_lyntai_curated_memory_kind ON lyntai_curated_memory(kind, enabled)',
      'CREATE INDEX ix_lyntai_curated_memory_task ON lyntai_curated_memory(task, enabled)',
      'CREATE INDEX ix_lyntai_curated_content_trgm ON lyntai_curated_memory USING gin (content gin_trgm_ops)',
      `CREATE TABLE lyntai_curated_meta (
        memory_id BIGINT NOT NULL REFERENCES lyntai_curated_memory(id) ON DELETE CASCADE,
        key       TEXT NOT NULL,
        value     TEXT NOT NULL,
        PRIMARY KEY (memory_id, key)
      )`,
      'CREATE INDEX ix_lyntai_curated_meta_kv ON lyntai_curated_meta(key, value)',
    ],
  },
  {
    version: 202610241721,
    name: 'M202610241721_CuratedRevision',
    statements: ['ALTER TABLE lyntai_curated_memory ADD COLUMN revision BIGINT NOT NULL DEFAULT 1'],
  },
  {
    version: 202611151010,
    name: 'M202611151010_CuratedMetaPrefixIndex',
    statements: [
      'CREATE INDEX ix_lyntai_curated_meta_kp ON lyntai_curated_meta(key, left(value, 256))',
      'DROP INDEX IF EXISTS ix_lyntai_curated_meta_kv',
    ],
  },
]

/** What `openMemory` keeps beyond the .NET library, which leaves these alone: it names the columns it writes. */
const entries: Migration = {
  version: 202612280817,
  name: 'EntryStore',
  statements: [
    'ALTER TABLE lyntai_memory_edge ADD COLUMN IF NOT EXISTS note TEXT NULL, ADD COLUMN IF NOT EXISTS seen TEXT NULL, ADD COLUMN IF NOT EXISTS derived BOOLEAN NULL',
    `CREATE TABLE IF NOT EXISTS lyntai_memory_note (
      engine   TEXT NOT NULL,
      task_key TEXT NOT NULL,
      name     TEXT NOT NULL,
      value    TEXT NOT NULL,
      PRIMARY KEY (engine, task_key, name)
    )`,
    'CREATE INDEX IF NOT EXISTS ix_lyntai_memory_node_successor ON lyntai_memory_node(superseded_by) WHERE superseded_by IS NOT NULL',
  ],
}

const migrations = [...memory, ...curated, entries].sort((a, b) => a.version - b.version)

/**
 * Wait for whoever makes tables of ours in this database, until the transaction ends. The .NET library takes the same lock for a
 * session. Held by a transaction it can't be left behind by a pool that hands every statement to another connection.
 */
export const lockSchema = async (within: Sql): Promise<void> => {
  await within.all("SELECT pg_advisory_xact_lock(x'4C796E7461694D31'::bigint)")
}

/** Make the tables, or bring them up to date. What another version of either library has added stays as it is. `upTo` is for tests of a single step. */
export async function migrate(client: PostgresClient, upTo = Infinity): Promise<void> {
  await inTransaction(client, async (within) => {
    await lockSchema(within)
    // always in `public`, where the .NET library looks for it whatever the search path is. Asked first, since IF NOT EXISTS needs the
    // right to create tables even where there is nothing to create
    const [found] = await within.all("SELECT (to_regclass('public.lyntai_version_info') IS NOT NULL)::integer AS is_there")
    if (Number(found!.is_there) === 0) {
      await within.run('CREATE TABLE public.lyntai_version_info (version BIGINT NOT NULL, applied_on TIMESTAMP NULL, description VARCHAR(1024) NULL)')
      await within.run('CREATE UNIQUE INDEX ux_lyntai_version_info ON public.lyntai_version_info (version)')
    }
    const applied = new Set((await within.all('SELECT version FROM public.lyntai_version_info')).map((row) => Number(row.version)))
    for (const { version, name, statements } of migrations) {
      if (applied.has(version) || version > upTo) continue
      for (const statement of statements) await within.run(statement)
      await within.run(`INSERT INTO public.lyntai_version_info (version, applied_on, description) VALUES (${version}, now() AT TIME ZONE 'UTC', '${name}')`)
    }
  })
}
