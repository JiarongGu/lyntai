CREATE TABLE lyntai_memory_position (engine TEXT PRIMARY KEY, position REAL NOT NULL, moved_at TEXT NULL);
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
CREATE TABLE lyntai_memory_edge (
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
CREATE TABLE lyntai_memory_note (
  engine TEXT NOT NULL,
  task_key TEXT NOT NULL,
  name TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (engine, task_key, name)
);
CREATE TABLE lyntai_memory_node_meta (
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (node_id, key)
);
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5(
  headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE VIRTUAL TABLE lyntai_memory_node_pairs USING fts5(
  pairs, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 categories 'L* M* N*'");
CREATE VIRTUAL TABLE lyntai_memory_beside_fts USING fts5(
  headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
CREATE VIRTUAL TABLE lyntai_memory_beside_pairs USING fts5(
  pairs, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 categories 'L* M* N*'");
CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX ix_lyntai_memory_node_order ON lyntai_memory_node(engine, task_key, scope) WHERE standing IS NULL;
CREATE INDEX ix_lyntai_memory_node_recheck ON lyntai_memory_node(engine, task_key) WHERE recheck IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_kind ON lyntai_memory_node(engine, entry_kind) WHERE entry_kind IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_standing ON lyntai_memory_node(engine, task_key, standing, entry_kind) WHERE standing IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_successor ON lyntai_memory_node(superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX ix_lyntai_memory_node_authoritative ON lyntai_memory_node(engine, task_key) WHERE grade = 2;
CREATE INDEX ix_lyntai_memory_node_occurrence ON lyntai_memory_node(engine, occurrence) WHERE occurrence IS NOT NULL;
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id);
CREATE INDEX ix_lyntai_memory_node_meta_kv ON lyntai_memory_node_meta(key, value, node_id);
CREATE TRIGGER lyntai_memory_node_ai AFTER INSERT ON lyntai_memory_node WHEN COALESCE(new.standing, 'cue') = 'cue' BEGIN
  INSERT INTO lyntai_memory_node_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content);
END;
CREATE TRIGGER lyntai_memory_node_ad AFTER DELETE ON lyntai_memory_node WHEN COALESCE(old.standing, 'cue') = 'cue' BEGIN
  INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content);
END;
CREATE TRIGGER lyntai_memory_node_au AFTER UPDATE OF headline, content, standing ON lyntai_memory_node BEGIN
  INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts, rowid, headline, content) SELECT 'delete', old.id, old.headline, old.content WHERE COALESCE(old.standing, 'cue') = 'cue';
  INSERT INTO lyntai_memory_node_fts(rowid, headline, content) SELECT new.id, new.headline, new.content WHERE COALESCE(new.standing, 'cue') = 'cue';
END;
CREATE TRIGGER lyntai_memory_node_pairs_ad AFTER DELETE ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_node_pairs WHERE rowid = old.id;
END;
CREATE TRIGGER lyntai_memory_beside_ai AFTER INSERT ON lyntai_memory_node WHEN new.standing IN ('beside', 'beside-cue') BEGIN
  INSERT INTO lyntai_memory_beside_fts(rowid, headline, content) VALUES (new.id, new.headline, new.content);
END;
CREATE TRIGGER lyntai_memory_beside_ad AFTER DELETE ON lyntai_memory_node WHEN old.standing IN ('beside', 'beside-cue') BEGIN
  INSERT INTO lyntai_memory_beside_fts(lyntai_memory_beside_fts, rowid, headline, content) VALUES ('delete', old.id, old.headline, old.content);
END;
CREATE TRIGGER lyntai_memory_beside_au AFTER UPDATE OF headline, content, standing ON lyntai_memory_node BEGIN
  INSERT INTO lyntai_memory_beside_fts(lyntai_memory_beside_fts, rowid, headline, content) SELECT 'delete', old.id, old.headline, old.content WHERE old.standing IN ('beside', 'beside-cue');
  INSERT INTO lyntai_memory_beside_fts(rowid, headline, content) SELECT new.id, new.headline, new.content WHERE new.standing IN ('beside', 'beside-cue');
END;
CREATE TRIGGER lyntai_memory_beside_pairs_ad AFTER DELETE ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_beside_pairs WHERE rowid = old.id;
END;
CREATE TRIGGER lyntai_memory_node_meta_ai AFTER INSERT ON lyntai_memory_node WHEN new.metadata IS NOT NULL BEGIN
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;
CREATE TRIGGER lyntai_memory_node_meta_au AFTER UPDATE OF metadata ON lyntai_memory_node BEGIN
  DELETE FROM lyntai_memory_node_meta WHERE node_id = old.id;
  INSERT INTO lyntai_memory_node_meta (node_id, key, value) SELECT new.id, j.key, j.value FROM json_each(new.metadata) j;
END;
INSERT INTO lyntai_memory_position (engine, position, moved_at) VALUES ('memory', 11, '2026-01-01 12:42:00+00:00');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (1, 'memory', 'me', 'home', 'Mei cannot sleep.', 'Mei cannot sleep.', '9f43eb286522b7cb53df25efcf00acc82aeaf0afb4f0ad2522078a7e34d97b09', 1, '2026-01-01 12:01:00+00:00', '2026-01-01 12:01:00+00:00', 1, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (2, 'memory', 'me', 'home', 'Mei drank tea at ten.', 'Mei drank tea at ten.', 'da31e9945012bd6af03cd00b59e255965d6683429631c10d917c31502cb3b0d3', 1, '2026-01-01 12:02:00+00:00', '2026-01-01 12:02:00+00:00', 2, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (3, 'memory', 'me', 'home', '小鹿没来上课。', '小鹿没来上课。', 'c5c2f060279acba3374fda5a0221fb0f5bd2c5f41e793f1662ea8f15d3e83ba4', 1, '2026-01-01 12:03:00+00:00', '2026-01-01 12:03:00+00:00', 3, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (4, 'memory', 'me', 'home', '小鹿昨天淋了雨。', '小鹿昨天淋了雨。', 'de548c739e15fa0667cefb248c6fa0a0f45ba0b0c46c973599fe243d68d7e8bb', 1, '2026-01-01 12:04:00+00:00', '2026-01-01 12:04:00+00:00', 4, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, difficulty, salience, valid_to, ended_reason, revision, entry_kind, days, derived, reason_came) VALUES (5, 'memory', 'me', 'home', 'Tea keeps Mei awake.', 'Tea keeps Mei awake.', '71c7811dd9914fbc084832e643b8c161914aeac8d08d4c175882fd2ac8ac21d4:200e614c5be35d47182f89b97b3f952f5a994cd821ccd3f82f9211178acd4280:30fde358b34772de141e11ba599e28f9f44aa80ae89aaf243b73e6b9b9ebc896', 'dream/589c2c97-a32d-480b-ba3a-5a7ce9bbdacc', 1, '{"dream.direction":"default","dream.form":"topic","dream.hunch":"true","dream.id":"1"}', '2026-01-01 12:09:00+00:00', '2026-01-01 12:09:00+00:00', 4, 20, 5, 1, '2026-01-01 12:16:00+00:00', 'entry 7 says otherwise', 1, 'dream', '2026-01-01', 1, 0);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, difficulty, salience, valid_to, ended_reason, revision, entry_kind, days, derived, reason_came) VALUES (6, 'memory', 'me', 'home', '小鹿淋雨病了，所以没来。', '小鹿淋雨病了，所以没来。', '87159c127f62e0f500b67b9513ce4df9dbece1a9c34da380e2788666c446259b:200e614c5be35d47182f89b97b3f952f5a994cd821ccd3f82f9211178acd4280:30fde358b34772de141e11ba599e28f9f44aa80ae89aaf243b73e6b9b9ebc896', 'dream/589c2c97-a32d-480b-ba3a-5a7ce9bbdacc', 1, '{"dream.direction":"default","dream.form":"topic","dream.hunch":"true","dream.id":"1"}', '2026-01-01 12:10:00+00:00', '2026-01-01 12:10:00+00:00', 4, 20, 5, 1, '2026-01-01 12:22:00+00:00', 'entry 8 says otherwise', 1, 'dream', '2026-01-01', 1, 0);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (7, 'memory', 'me', 'home', 'Mei cannot sleep for the drill next door, and tea has nothing to do with it.', 'Mei cannot sleep for the drill next door, and tea has nothing to do with it.', '40c79a88439f631e24d73ac572d0a4b1666c74ce1d70d4bdb414a47c9ef5dae0', 1, '2026-01-01 12:11:00+00:00', '2026-01-01 12:11:00+00:00', 5, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (8, 'memory', 'me', 'home', '小鹿没病，她没来上课是去看外婆了。', '小鹿没病，她没来上课是去看外婆了。', 'c2272ad8bc1deb71430162c141d65709818acddd5f4e0184fb744205de1dffe1', 1, '2026-01-01 12:17:00+00:00', '2026-01-01 12:17:00+00:00', 6, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (9, 'memory', 'said', 'said', 'Let''s stop here', 'Let''s stop here', 'ccc0227dde118c3e26f0483796b01193c1ca65c3f741a50e13a5b55e964bab7c:7a5197ec3f33eab0cb141c434f5be1fd77158d17d5dfbecb25c6f390ca48f289', '7:xiaoman:1', 1, '{"said.by":"xiaoman","said.source":"1"}', '2026-01-01 12:24:00+00:00', '2026-01-01 12:24:00+00:00', 7, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, created_at, written_at, last_recalled_position, stability, difficulty, salience, revision, days) VALUES (10, 'memory', 'ahe', 'lived', 'She shut the door.', 'She shut the door.', '1a1b3b64c09ddeaa6fa736f7d57b19a7ad013f63901130baacfc05df64fcbe24:d4735e3a265e16eee03f59718b9b5d03019c07d8b6c51f90da3a666eec13ab35', '2', 1, '2026-01-01 12:27:00+00:00', '2026-01-01 12:27:00+00:00', 8, 20, 5, 1, 0, '2026-01-01');
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, difficulty, salience, superseded_by, superseded_at, ended_reason, revision, recheck, days, reason_came) VALUES (11, 'memory', 'ahe', 'understood', 'She wants to be alone', 'She wants to be alone', '15d7a773fd97512ba45a4ceeab0d3866d7ede645344ef39f75020f72899f0907:4e07408562bedb8b60ce05c1decfe3ad16b72230967de01f640b7e4729b49fce', '3', 1, '{"understanding":"{\"source\":\"3\",\"why\":\"as last time\",\"because\":[10],\"took\":{\"9\":\"a goodbye\"}}"}', '2026-01-01 12:29:00+00:00', '2026-01-01 12:29:00+00:00', 9, 20, 5, 1, 12, '2026-01-01 12:35:00+00:00', 'it was late', 1, 'rests-on 9 9', '2026-01-01', 1);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, difficulty, salience, valid_from, revision, recheck, days) VALUES (12, 'memory', 'ahe', 'understood', 'She is tired', 'She is tired', '0bc696c0362fb1faf464def0ac2dc46bffecfd25afcd6318b815ee33c35dfe29:4b227777d4dd1fc61c6f884f48641d02b4d121d3fd328cb08b5531fcacdabf8a', '4', 1, '{"understanding":"{\"source\":\"4\",\"why\":\"it was late\",\"before\":11,\"line\":[\"3\"],\"kept\":[{\"source\":\"5\",\"why\":\"she yawned\",\"because\":[10]}]}"}', '2026-01-01 12:35:00+00:00', '2026-01-01 12:42:00+00:00', 11, 20, 5, 1, '2026-01-01 12:35:00+00:00', 1, 'rests-on 9 9', '2026-01-01');
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'follows', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'precedes', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 3, 'follows', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 4, 'precedes', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, seen) VALUES (5, 1, 'comes-from', 1, 4, 0, '|0e2564711e571f4c');
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 5, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, seen) VALUES (5, 2, 'comes-from', 1, 4, 0, '|0e2564711e571f4c');
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 5, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, seen) VALUES (6, 3, 'comes-from', 1, 4, 0, '|0e2564711e571f4c');
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 6, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects, seen) VALUES (6, 4, 'comes-from', 1, 4, 0, '|0e2564711e571f4c');
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 6, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 4, 'follows', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 7, 'precedes', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 7, 'follows', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 8, 'precedes', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 10, 'because-of', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 11, 'because-of', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 11, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 12, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 10, 'because-of', 1, 11, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 12, 'because-of', 1, 11, 1);
INSERT INTO lyntai_memory_note (engine, task_key, name, value) VALUES ('memory', 'me', 'dreaming/1', '{"id":1,"key":"589c2c97-a32d-480b-ba3a-5a7ce9bbdacc","direction":"default","read":[1,2,3,4],"wrote":[5,6],"made":{"5":[1,2],"6":[3,4]},"tied":[],"confirmed":[],"corrected":[]}');
INSERT INTO lyntai_memory_note (engine, task_key, name, value) VALUES ('memory', 'me', 'dreaming/2', '{"id":2,"key":"b3832aab-0d45-498e-b96c-182b939cd07f","direction":"default","read":[7],"wrote":[],"made":{},"tied":[],"confirmed":[],"corrected":[5]}');
INSERT INTO lyntai_memory_note (engine, task_key, name, value) VALUES ('memory', 'me', 'dreaming/3', '{"id":3,"key":"ee5013d2-9486-4ca7-88e5-286dc3d32062","direction":"default","read":[8],"wrote":[],"made":{},"tied":[],"confirmed":[],"corrected":[6]}');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (1, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (2, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (3, '小鹿 鹿没 没来 来上 上课');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (4, '小鹿 鹿昨 昨天 天淋 淋了 了雨');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (5, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (6, '小鹿 鹿淋 淋雨 雨病 病了 所以 以没 没来');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (7, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (8, '小鹿 鹿没 没病 她没 没来 来上 上课 课是 是去 去看 看外 外婆 婆了');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (9, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (10, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (11, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (12, '');
