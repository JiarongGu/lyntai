CREATE TABLE lyntai_memory_position (engine TEXT PRIMARY KEY, position REAL NOT NULL);
CREATE TABLE lyntai_memory_node (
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
  revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE lyntai_memory_edge (
  from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT '',
  weight REAL NOT NULL,
  strengthened_position REAL NOT NULL,
  connects INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (from_id, to_id, kind)
);
CREATE TABLE lyntai_memory_subject (
  engine TEXT NOT NULL,
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  task_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  PRIMARY KEY (engine, node_id, subject)
);
CREATE TABLE lyntai_memory_vector (
  node_id INTEGER PRIMARY KEY REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  model TEXT NOT NULL,
  vector BLOB NOT NULL
);
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5(
  headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE VIRTUAL TABLE lyntai_memory_node_pairs USING fts5(
  pairs, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 categories 'L* M* N*'");
CREATE TABLE lyntai_memory_node_meta (
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (node_id, key)
);
CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id);
CREATE INDEX ix_lyntai_memory_node_authoritative ON lyntai_memory_node(engine, task_key) WHERE grade = 2;
CREATE INDEX ix_lyntai_memory_node_meta_kv ON lyntai_memory_node_meta(key, value, node_id);
CREATE TRIGGER lyntai_memory_node_ai AFTER INSERT ON lyntai_memory_node BEGIN
  INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content);
END;
CREATE TRIGGER lyntai_memory_node_ad AFTER DELETE ON lyntai_memory_node BEGIN
  INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content)
  VALUES ('delete', old.id, old.headline, old.content);
END;
CREATE TRIGGER lyntai_memory_node_au AFTER UPDATE OF headline, content ON lyntai_memory_node BEGIN
  INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content)
  VALUES ('delete', old.id, old.headline, old.content);
  INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content);
END;
CREATE TRIGGER lyntai_memory_node_pairs_ad AFTER DELETE ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_node_pairs WHERE rowid = old.id;
END;
CREATE TRIGGER lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node WHEN new.metadata IS NOT NULL BEGIN
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;
CREATE TRIGGER lyntai_memory_node_meta_au AFTER UPDATE OF metadata ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_node_meta WHERE node_id = old.id;
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;
INSERT INTO lyntai_memory_position (engine, position) VALUES ('memory', 3);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision) VALUES (1, 'memory', 'me', 'home', 'Mei lives in Paris.', 'Mei lives in Paris.', 'ecebfe3f3e560351b9b872461217386bde52af5d5ad91e83c1303870568d1cbf', NULL, 1, '{"source":"letter, 5 January"}', '2026-01-01 12:01:00+00:00', '2026-01-01 12:01:00+00:00', 1, 20, 1, NULL, NULL, 3, '2026-01-01 12:03:00+00:00', NULL, 1);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision) VALUES (2, 'memory', 'me', 'home', '小梅住在巴黎。', '小梅住在巴黎。', '8460afa725e0a057ad25c7999695a294bf84dc2e48b4a35f6a9def69052b65cc', NULL, 2, NULL, '2026-01-01 12:02:00+00:00', '2026-01-01 12:02:00+00:00', 2, 20, 1, NULL, NULL, NULL, NULL, NULL, 0);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision) VALUES (3, 'memory', 'me', 'home', 'Mei lives in Berlin.', 'Mei lives in Berlin.', 'bd422f246aedb7ee641c8d17626fbb56c163c0542c1db13f258db76d45a9cc6a', NULL, 1, NULL, '2026-01-01 12:03:00+00:00', '2026-01-01 12:03:00+00:00', 3, 20, 1, '2026-01-01 12:03:00+00:00', NULL, NULL, NULL, NULL, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'follows', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'precedes', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 1, 'about', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'recalled-with', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'recalled-with', 1, 3, 1);
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (1, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (2, '小梅 梅住 住在 在巴 巴黎');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (3, '');
