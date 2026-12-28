-- What the .NET library makes for the memory in a new file, one part to a line, and the steps it notes for that.
CREATE INDEX ix_lyntai_curated_memory_kind ON lyntai_curated_memory(kind, enabled);
CREATE INDEX ix_lyntai_curated_memory_task ON lyntai_curated_memory(task, enabled);
CREATE INDEX ix_lyntai_curated_meta_kv ON lyntai_curated_meta(key, value);
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
CREATE INDEX ix_lyntai_memory_expiry ON lyntai_memory_entry(task_key, scope, expires_at);
CREATE INDEX ix_lyntai_memory_node_meta_kv ON lyntai_memory_node_meta(key, value, node_id);
CREATE INDEX ix_lyntai_memory_node_salience ON lyntai_memory_node(engine, task_key, scope, salience DESC);
CREATE INDEX ix_lyntai_memory_node_scope ON lyntai_memory_node(engine, task_key, scope);
CREATE INDEX ix_lyntai_memory_receipt_expiry ON lyntai_memory_receipt(engine, expires_at);
CREATE INDEX ix_lyntai_memory_receipt_node ON lyntai_memory_receipt(node_id);
CREATE INDEX ix_lyntai_memory_review_engine_id ON lyntai_memory_review(engine, id);
CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id);
CREATE INDEX ix_lyntai_response_cache_created ON lyntai_response_cache(created_at);
CREATE INDEX ix_lyntai_response_cache_expiry ON lyntai_response_cache(expires_at);
CREATE VIRTUAL TABLE lyntai_curated_fts USING fts5(content, content='lyntai_curated_memory', content_rowid='id', tokenize='trigram');
CREATE TABLE lyntai_curated_memory ( id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, content TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL , task TEXT NULL, scope TEXT NULL, metadata TEXT NULL, revision INTEGER NOT NULL DEFAULT 1);
CREATE TRIGGER lyntai_curated_memory_ad AFTER DELETE ON lyntai_curated_memory BEGIN INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content); END;
CREATE TRIGGER lyntai_curated_memory_ai AFTER INSERT ON lyntai_curated_memory BEGIN INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content); END;
CREATE TRIGGER lyntai_curated_memory_au AFTER UPDATE ON lyntai_curated_memory BEGIN INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content); INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content); END;
CREATE TABLE lyntai_curated_meta ( memory_id INTEGER NOT NULL REFERENCES lyntai_curated_memory(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (memory_id, key) );
CREATE TABLE lyntai_memory_edge ( from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT '', weight REAL NOT NULL, strengthened_position REAL NOT NULL, strengthened_ordinal INTEGER NOT NULL DEFAULT 0, strengthened_chars INTEGER NOT NULL DEFAULT 0, strengthened_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00', connects INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (from_id, to_id, kind) );
CREATE TABLE lyntai_memory_entry ( id INTEGER PRIMARY KEY AUTOINCREMENT, task_key TEXT NOT NULL, scope TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL , expires_at TEXT NULL, last_accessed_at TEXT NULL);
CREATE TRIGGER lyntai_memory_entry_ad AFTER DELETE ON lyntai_memory_entry BEGIN INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content); END;
CREATE TRIGGER lyntai_memory_entry_ai AFTER INSERT ON lyntai_memory_entry BEGIN INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content); END;
CREATE TRIGGER lyntai_memory_entry_au AFTER UPDATE OF content ON lyntai_memory_entry BEGIN INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content); INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content); END;
CREATE VIRTUAL TABLE lyntai_memory_fts USING fts5(content, content='lyntai_memory_entry', content_rowid='id', tokenize='trigram');
CREATE TABLE lyntai_memory_node ( id INTEGER PRIMARY KEY AUTOINCREMENT, engine TEXT NOT NULL, task_key TEXT NOT NULL, scope TEXT NOT NULL, headline TEXT NOT NULL, content TEXT NOT NULL, content_hash TEXT NOT NULL, grade INTEGER NOT NULL, metadata TEXT NULL, created_at TEXT NOT NULL, last_recalled_position REAL NOT NULL, recall_count INTEGER NOT NULL DEFAULT 0, stability REAL NOT NULL , signals TEXT NULL, salience REAL NOT NULL DEFAULT 1, encoding_ordinal INTEGER NOT NULL DEFAULT 0, encoding_chars INTEGER NOT NULL DEFAULT 0, encoding_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00', provenance_retrievability INTEGER NOT NULL DEFAULT 0, provenance_salience INTEGER NOT NULL DEFAULT 0, difficulty REAL NOT NULL DEFAULT 5, valid_from TEXT NULL, valid_to TEXT NULL, superseded_by INTEGER NULL, superseded_at TEXT NULL, ended_reason TEXT NULL, revision INTEGER NOT NULL DEFAULT 0, recheck TEXT NULL, confirmed_at TEXT NULL, occurrence TEXT NULL);
CREATE TRIGGER lyntai_memory_node_ad AFTER DELETE ON lyntai_memory_node BEGIN INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content); END;
CREATE TRIGGER lyntai_memory_node_ai AFTER INSERT ON lyntai_memory_node BEGIN INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content); END;
CREATE TRIGGER lyntai_memory_node_au AFTER UPDATE OF headline, content ON lyntai_memory_node BEGIN INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content); INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content); END;
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5( headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE TABLE lyntai_memory_node_meta ( node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (node_id, key) );
CREATE TRIGGER lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node WHEN NEW.metadata IS NOT NULL BEGIN INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT NEW.id, j.key, CAST(j.value AS TEXT) FROM json_each(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END) j WHERE j.value IS NOT NULL; END;
CREATE TRIGGER lyntai_memory_node_meta_au AFTER UPDATE OF metadata ON lyntai_memory_node BEGIN DELETE FROM lyntai_memory_node_meta WHERE node_id = OLD.id; INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT NEW.id, j.key, CAST(j.value AS TEXT) FROM json_each(CASE WHEN json_valid(NEW.metadata) THEN NEW.metadata ELSE '{}' END) j WHERE j.value IS NOT NULL; END;
CREATE TABLE lyntai_memory_position ( engine TEXT PRIMARY KEY, position REAL NOT NULL , ordinal INTEGER NOT NULL DEFAULT 0, chars INTEGER NOT NULL DEFAULT 0, encoded_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00');
CREATE TABLE lyntai_memory_receipt ( engine TEXT NOT NULL, task_key TEXT NOT NULL, op_key TEXT NOT NULL, kind INTEGER NOT NULL, fingerprint TEXT NOT NULL, node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, revision INTEGER NOT NULL, outcome INTEGER NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, PRIMARY KEY (engine, task_key, op_key) );
CREATE TABLE lyntai_memory_review ( id INTEGER PRIMARY KEY AUTOINCREMENT, engine TEXT NOT NULL, node_id INTEGER NOT NULL, batch_id TEXT NOT NULL, created_at TEXT NOT NULL, pre_age REAL NOT NULL, pre_stability REAL NOT NULL, pre_difficulty REAL NOT NULL, pre_strength REAL NOT NULL, pre_strength_age REAL NOT NULL, grade REAL NULL, post_stability REAL NOT NULL, post_difficulty REAL NOT NULL, provenance_retrievability INTEGER NOT NULL DEFAULT 0, verified INTEGER NULL );
CREATE TABLE lyntai_memory_subject ( engine TEXT NOT NULL, node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE, task_key TEXT NOT NULL, scope TEXT NOT NULL, subject TEXT NOT NULL, PRIMARY KEY (engine, node_id, subject) );
CREATE TABLE lyntai_response_cache ( cache_key TEXT PRIMARY KEY, reply_json TEXT NOT NULL, expires_at TEXT NOT NULL, created_at TEXT NOT NULL );
CREATE TABLE lyntai_usage ( consumer TEXT PRIMARY KEY, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0 );
CREATE TABLE lyntai_usage_record_key ( record_key TEXT PRIMARY KEY, recorded_at TEXT NOT NULL );
CREATE TABLE lyntai_usage_reservation ( id TEXT PRIMARY KEY, consumer TEXT NOT NULL, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, expires_at TEXT NOT NULL );
CREATE TABLE lyntai_vector ( collection TEXT NOT NULL, vec_id TEXT NOT NULL, vector TEXT NOT NULL, payload TEXT NOT NULL, vector_blob BLOB NULL, PRIMARY KEY (collection, vec_id) );
CREATE TABLE "lyntai_version_info" ("Version" INTEGER NOT NULL, "AppliedOn" DATETIME, "Description" TEXT);
CREATE UNIQUE INDEX ux_lyntai_memory_dedup ON lyntai_memory_entry(task_key, scope, content);
CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE UNIQUE INDEX "ux_lyntai_version_info" ON "lyntai_version_info" ("Version" ASC);
-- 202607280003 M202607280003_Memory
-- 202607280008 M202607280008_Governance
-- 202607280009 M202607280009_CuratedMemory
-- 202608081215 M202608081215_MemoryGraph
-- 202608121100 M202608121100_MemoryRetentionModel
-- 202610241721 M202610241721_CuratedRevision
-- 202610241822 M202610241822_UsageReservation
-- 202610251239 M202610251239_MemoryValidTime
-- 202610281422 M202610281422_VectorBlob
-- 202610301000 M202610301000_MemoryEndReason
-- 202610301100 M202610301100_MemoryRecheck
-- 202610311319 M202610311319_MemoryReceipt
-- 202611091017 M202611091017_MemorySubjectNodeIndex
-- 202611151020 M202611151020_UsageRecordKey
-- 202611281825 M202611281825_MemoryEdgeConnects
-- 202611281851 M202611281851_MemoryNodeMeta
-- 202612200637 M202612200637_MemoryNonFiniteHeal
-- 202612240257 M202612240257_MemoryOccurrence
-- 202612250725 M202612250725_MemoryEdgeKindNames
