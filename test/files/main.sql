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
  revision INTEGER NOT NULL DEFAULT 0,
  recheck TEXT NULL,
  confirmed_at TEXT NULL,
  entry_kind TEXT NULL,
  standing TEXT NULL,
  days TEXT NULL,
  asked INTEGER NULL,
  answered INTEGER NULL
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
CREATE TABLE lyntai_memory_claim (
  id INTEGER PRIMARY KEY,
  dream INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  entry INTEGER NOT NULL,
  what TEXT NOT NULL,
  about INTEGER NOT NULL,
  successor INTEGER NOT NULL,
  at TEXT NULL,
  said TEXT NULL
);
CREATE TABLE lyntai_memory_dreamt (
  id INTEGER PRIMARY KEY REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  dream INTEGER NOT NULL
);
CREATE TABLE lyntai_memory_node_meta (
  node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (node_id, key)
);
CREATE TABLE lyntai_memory_scrub (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  forgotten INTEGER NOT NULL,
  scrubbed INTEGER NOT NULL
);
CREATE TABLE lyntai_memory_scrub_mark (forgotten INTEGER NOT NULL);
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
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
CREATE INDEX ix_lyntai_memory_subject_lookup ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
CREATE INDEX ix_lyntai_memory_subject_node ON lyntai_memory_subject(node_id);
CREATE INDEX ix_lyntai_memory_claim_dream ON lyntai_memory_claim(dream);
CREATE INDEX ix_lyntai_memory_claim_entry ON lyntai_memory_claim(entry);
CREATE INDEX ix_lyntai_memory_claim_about ON lyntai_memory_claim(about);
CREATE INDEX ix_lyntai_memory_claim_successor ON lyntai_memory_claim(successor);
CREATE INDEX ix_lyntai_memory_dreamt_dream ON lyntai_memory_dreamt(dream);
CREATE INDEX ix_lyntai_memory_node_authoritative ON lyntai_memory_node(engine, task_key) WHERE grade = 2;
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
INSERT INTO lyntai_memory_position (engine, position) VALUES ('memory', 13);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (1, 'memory', 'me', 'home', 'Mei cannot sleep before a flight.', 'Mei cannot sleep before a flight.', 'cbbe187e589e3b54a58b303e5b4f424247d3aa3d81c9ea45f6bd715b4aa294dd:629ee1564d2589b132bdcf2efad8bd7e201469b5bd8a05893ec7cf75c8352f4f', '6533980077f55a0677de54f6de843b41199a0021d675093c72a2f168041dcc31', 1, '{"said.at":"2025-12-30T09:00:00.0000000+00:00","said.by":"Mei","said.source":"chat/1","thread":"a","yours.said.by":"a key of its own"}', '2026-01-01 12:05:00+00:00', '2026-01-01 12:05:00+00:00', 1, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2025-12-30', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (2, 'memory', 'me', 'home', '小梅晚上喝了茶。', '小梅晚上喝了茶。', 'c7ce54bdfb9af17aabad3c39b58880a29bc8bf60fe4e7373b9d283f2135aa5c5:d5ce3ebfc396d41d2d66fba13b2e1c038dcc6fdd1e7771271720cd9ca86c7e4f:fb46c79b7eb7af175f493755b491afa9b25574a9230b8822c629f224a2df4e58', '#7', 1, '{"said.by":"Mei","thread":"a"}', '2026-01-01 12:06:00+00:00', '2026-01-01 12:06:00+00:00', 2, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'said', NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (3, 'memory', 'me', 'home', 'The landlord owes the deposit.', 'The landlord owes the deposit.', '2cd2109a524604615703a9362c699c28853d1d70f0433a471f939118a787ca05:405181f772a9a5c93adf314abc74e31a2e7a3d284630d389c70aee967ea18fd1:3513d9452af7c1768eeba7e47bdd0920aeb18360dc15a1a7759fc0f0e4f3ca02', 'open-matter/p1', 1, NULL, '2026-01-01 12:07:00+00:00', '2026-01-01 12:07:00+00:00', 3, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, 'open-matter;from=2025-12-30T13:00:00.0000000+00:00', NULL, 'promise', NULL, '2025-12-30', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (4, 'memory/own', 'me', 'home', '', '押金', '6424e3f2122068ffd45af34e54c90ef5b265d483ce03121b4ef5cb5772170feb:aea8f1444ece5908eaae2b6bf496ed2d6597c3313913627fbb8414cdb1359bb8:3513d9452af7c1768eeba7e47bdd0920aeb18360dc15a1a7759fc0f0e4f3ca02', 'cue/3/0', 1, NULL, '2026-01-01 12:07:00+00:00', '2026-01-01 12:07:00+00:00', 3, 1, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'promise', 'cue', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (5, 'memory/own', 'me', 'home', '', 'money back', 'ab8b94e71d3a0f73632452f6fbb122f2ab3d28f244abbd2c71b7e785d269c93a:36715125fd75414d1029bb5b42de7f430be64c921dc64c30db3f4a040757abf0:3513d9452af7c1768eeba7e47bdd0920aeb18360dc15a1a7759fc0f0e4f3ca02', 'cue/3/1', 1, NULL, '2026-01-01 12:07:00+00:00', '2026-01-01 12:07:00+00:00', 3, 1, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'promise', 'cue', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (6, 'memory', 'me', 'home', 'I was glad of it.', 'I was glad of it.', '5655867a4beb0a17472c59bcdc513b626e7bf2a85ca890745fcdb2986b38437f:e3ccfabd072ab7e60480f81809f993ed22f6cda7942f6f5c991674427cde0c2b:1e8abffb973c275e041eddbe542c020d1e4f4098509018ed4e27f7879d97cbe0', '20d55753022c14da81db98cf4a9ba13d924731046ce4012c38e7349ad807b154', 1, '{"said.note":"She smiled.","said.story":"the trip"}', '2026-01-01 12:08:00+00:00', '2026-01-01 12:08:00+00:00', 3, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'feeling', 'beside', '2025-12-30', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (7, 'memory', 'me', 'home', '12:01 opened', '12:01 opened', '12377287aad906fd591014cbb0128eb359d07aa6f2f504e51bf768b7ede1a4d3::836ff184e7b41b1e13cb5fd89fa1de98dbbab99e9d2918913ff43b86a5c7c213', NULL, 1, NULL, '2026-01-01 12:09:00+00:00', '2026-01-01 12:09:00+00:00', 3, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'log', 'beside', '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (8, 'memory', 'me', 'home', 'The fee is nine.', 'The fee is nine.', '806354b5d3caad06a6615669845bc93fa87b14d21d37538466132a7745b64349', NULL, 1, NULL, '2026-01-01 12:10:00+00:00', '2026-01-01 12:10:00+00:00', 4, 20, 1.0000000000000004, NULL, NULL, 9, '2026-01-01 12:11:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (9, 'memory', 'me', 'home', 'The fee is ten.', 'The fee is ten.', '93d661536d4a749db35ece89a9784c3d61f62c98676dcae0b6424f2b8946b809', NULL, 1, NULL, '2026-01-01 12:11:00+00:00', '2026-01-01 12:11:00+00:00', 5, 20, 1.0000000000000004, '2026-01-01 12:11:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (10, 'memory', 'me', 'home', 'So we pay more.', 'So we pay more.', 'f65ce58beda96712de64d292e261178f95127c2196506b3aaf30786f93529bd1', NULL, 1, '{"from.over":"{\"8\":9}"}', '2026-01-01 12:12:00+00:00', '2026-01-01 12:12:00+00:00', 6, 20, 1.0000000000000004, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (11, 'memory', 'me', 'home', 'Otto wants the window.', 'Otto wants the window.', 'c0ad32bf26b69ee460716db71dff76716dbe8f40b42a4e0372a6fb1635c3388a', NULL, 1, NULL, '2026-01-01 12:13:00+00:00', '2026-01-01 12:13:00+00:00', 7, 20, 1.0000000000000004, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (12, 'memory', 'me', 'home', 'Otto booked the aisle, and is content.', 'Otto booked the aisle, and is content.', '3213fa1a3cae19246734fd414b4b33a69e66b0621992e98e6cb61d1d88ed64e1', NULL, 1, NULL, '2026-01-01 12:14:00+00:00', '2026-01-01 12:14:00+00:00', 8, 20, 1.0115831849294983, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (13, 'memory', 'me', 'home', 'The gate is red.', 'The gate is red.', 'a560ea0351d54bdb41c273b2ffa5b2e4e809382f7e0bc875dc231119b9e4e7c7', NULL, 1, NULL, '2026-01-01 12:15:00+00:00', '2026-01-01 12:15:00+00:00', 9, 20, 1.0000000000000004, NULL, NULL, 14, '2026-01-01 12:16:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (14, 'memory', 'me', 'home', 'The gate is green now.', 'The gate is green now.', '89b59d24d68219709ef761041cbcceea7087280164ad8ea1c3f11e111f745785', NULL, 1, NULL, '2026-01-01 12:16:00+00:00', '2026-01-01 12:16:00+00:00', 10, 20, 1.0000000000000004, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (15, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:3123f73fe30d2fe11d8177535ada67f755d6feb4a2ccf73b0805377fd4399d34', 'dream/one', 1, '{"dream.read":"[1,2,11,12,13,14]","dream.wrote":"[16,17,18]"}', '2026-01-01 12:17:00+00:00', '2026-01-01 12:17:00+00:00', 10, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (16, 'memory', 'me', 'home', 'Tea at night keeps Mei awake before a flight.', 'Tea at night keeps Mei awake before a flight.', '0d935c58b01d6e538d0a21fef0a3e70b1f0ca459e60711a698467494308b93bd:dc3fa74d25be9c2d1a8e5a7e037a8c2af2f8c6c6e8a164852a2852d43f25b6b2:30fde358b34772de141e11ba599e28f9f44aa80ae89aaf243b73e6b9b9ebc896', 'dream/one/0', 1, '{"dream.direction":"default","dream.form":"topic","dream.holds":"[1,2]","dream.hunch":"true","dream.id":"15","dream.reason":"she says so","dream.through":"[]","dream.what":"entry"}', '2026-01-01 12:17:00+00:00', '2026-01-01 12:17:00+00:00', 2, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'dream', NULL, '2025-12-30 2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (17, 'memory', 'me', 'home', 'Both are about the seat.', 'Both are about the seat.', '33feb87faf401c6b38238df2dc2bcead0cb4eca366ce044758737045b7e2af62:58bacd85e838812bcf2fababefdbbb51d3ae7c1d22d524de5ad98f82914ed565:4226e2ea0260b0eca8f0067c420464b71643a8903a8d95b1aa92a8f67258e674', 'dream/one/1', 1, '{"dream.direction":"default","dream.holds":"[11,12]","dream.id":"15","dream.through":"[]","dream.what":"link"}', '2026-01-01 12:17:00+00:00', '2026-01-01 12:17:00+00:00', 8, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'dream-note', 'beside', '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (18, 'memory', 'me', 'home', 'The gate was painted.', 'The gate was painted.', '07023fd5ab9a6705c597b344fb23c4fae27ec0b6deeb5f03e160228a75ac35c2:3d6c3fcb0d8e87c25bfcaeb68dfb0ea3ba29e9bd0f7cb870d3f8c7c3bcaa0ad2:4226e2ea0260b0eca8f0067c420464b71643a8903a8d95b1aa92a8f67258e674', 'dream/one/2', 1, '{"dream.direction":"default","dream.holds":"[13,14]","dream.id":"15","dream.through":"[]","dream.what":"correction","from.over":"{\"13\":14}"}', '2026-01-01 12:17:00+00:00', '2026-01-01 12:17:00+00:00', 10, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, 'dream-note', 'beside', '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (19, 'memory/own', 'me', 'home', '', '', 'gone/19', NULL, 1, NULL, '2026-01-01 12:19:00+00:00', '2026-01-01 12:19:00+00:00', 11, 20, 1.0016977934133435, NULL, NULL, 23, '2026-01-01 12:22:00+00:00', NULL, 2, NULL, NULL, NULL, 'gone', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (20, 'memory/own', 'me', 'home', '', '', 'gone/20', NULL, 1, NULL, '2026-01-01 12:20:00+00:00', '2026-01-01 12:20:00+00:00', 12, 20, 1.0007798284904506, NULL, NULL, 23, '2026-01-01 12:22:00+00:00', NULL, 2, NULL, NULL, NULL, 'gone', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (21, 'memory', 'me', 'home', 'So I bought beans.', 'So I bought beans.', 'ed5c59b4d4e59408068e5919bd34e2e7d19314ce68a00b8dfe700615ffadaccf', NULL, 1, NULL, '2026-01-01 12:21:00+00:00', '2026-01-01 12:21:00+00:00', 13, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (22, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:53b602f4245db5d645daa561407dc4103497b810287f14d0e79c5cfcd903964d', 'dream/two', 1, '{"dream.read":"[19,20]","dream.replaced":"[[19,23],[20,23]]","dream.wrote":"[23]"}', '2026-01-01 12:22:00+00:00', '2026-01-01 12:22:00+00:00', 13, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (23, 'memory', 'me', 'home', '豆子 beans: loose soil, after the last frost.', '豆子 beans: loose soil, after the last frost.', '8c6aa580e63b01547fb6263b4aa22a28ca1872eb3af235bfe9d91486334efa4a:9b53503476feb72ee6593b662a71b8abf253d44efbcd58ff82150c8c7492292f', 'dream/two/0', 1, '{"dream.direction":"default","dream.holds":"[19,20]","dream.id":"22","dream.own":"[\"loose\"]","dream.parts":"[{\"id\":19,\"source\":\"garden book\",\"metadata\":{\"pinned\":\"yes\"},\"days\":[\"2026-01-01\"],\"foundBy\":[]},{\"id\":20,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[]","dream.what":"entry","pinned":"yes"}', '2026-01-01 12:22:00+00:00', '2026-01-01 12:22:00+00:00', 12, 20, 1.0000000000000004, '2026-01-01 12:22:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'follows', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'precedes', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'follows-in-thread', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'precedes-in-thread', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'resembles', 1, 2, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'resembles', 1, 2, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 1, 'comes-from', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 3, 'led-to', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 1, 'resembles', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 3, 'resembles', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'resembles', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'resembles', 1, 3, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 1, 'comes-from', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 6, 'led-to', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 3, 'follows', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 8, 'precedes', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 3, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 8, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 1, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 8, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 2, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 8, 'resembles', 1, 4, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 8, 'follows', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 9, 'precedes', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 2, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 9, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 8, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 9, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 3, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 9, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 1, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 9, 'resembles', 1, 5, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 8, 'comes-from', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 10, 'led-to', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 9, 'comes-from', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 10, 'led-to', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 9, 'follows', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 10, 'precedes', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 9, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 10, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 2, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 10, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 8, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 10, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 3, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 10, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 1, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 10, 'resembles', 1, 6, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 10, 'follows', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 11, 'precedes', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 10, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 9, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 2, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 8, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 3, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 1, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 11, 'resembles', 1, 7, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 11, 'follows', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 12, 'precedes', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 1, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 8, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 3, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 11, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 10, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 9, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 12, 'resembles', 1, 8, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 12, 'follows', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 13, 'precedes', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 8, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 3, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 12, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 1, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 11, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 10, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 13, 'resembles', 1, 9, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 13, 'follows', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 14, 'precedes', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 11, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 10, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 9, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 2, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 13, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 8, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 14, 'resembles', 1, 10, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (16, 1, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 16, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (16, 2, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 16, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 11, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 17, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 12, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 17, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 12, 'dreamt', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 11, 'dreamt', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (18, 13, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 18, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (18, 14, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 18, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (19, 14, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 19, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 19, 'follows', 1, 12, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (19, 20, 'precedes', 1, 12, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 19, 'comes-from', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (19, 21, 'led-to', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 20, 'follows', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 21, 'precedes', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 1, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 21, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 12, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 21, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 13, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 21, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 8, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 21, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 16, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (16, 21, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 20, 'needs', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 19, 'comes-from', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (19, 23, 'led-to', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 20, 'comes-from', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 23, 'led-to', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 14, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 21, 'precedes', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 23, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 23, 'follows', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (21, 23, 'needs', 1, 13, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 14, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 11, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (11, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 10, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 9, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 2, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (23, 13, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 23, 'resembles', 1, 13, 1);
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (1, 'stand-in', X'0000a0400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (2, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (3, 'stand-in', X'000000400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (4, 'stand-in', X'000000400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (5, 'stand-in', X'000040400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (6, 'stand-in', X'000040400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (7, 'stand-in', X'0000a0400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (8, 'stand-in', X'000000400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (9, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (10, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (11, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (12, 'stand-in', X'000040400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (13, 'stand-in', X'000000400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (14, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (16, 'stand-in', X'000040400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (17, 'stand-in', X'000040400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (18, 'stand-in', X'000000000000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (21, 'stand-in', X'000080400000803f');
INSERT INTO lyntai_memory_vector (node_id, model, vector) VALUES (23, 'stand-in', X'0000803f0000803f');
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (1, 15, 17, 'linked', 11, 12, NULL, NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (2, 15, 18, 'corrected', 13, 14, '2026-01-01 12:16:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (3, 22, 23, 'placed', 19, 23, '2026-01-01 12:22:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (4, 22, 23, 'placed', 20, 23, '2026-01-01 12:22:00+00:00', NULL);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (16, 15);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (17, 15);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (18, 15);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (23, 22);
INSERT INTO lyntai_memory_scrub (id, forgotten, scrubbed) VALUES (1, 1, 1);
INSERT INTO lyntai_memory_scrub_mark (forgotten) VALUES (1);
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (1, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (2, '小梅 梅晚 晚上 上喝 喝了 了茶');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (3, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (4, '押金');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (5, '');
INSERT INTO lyntai_memory_beside_pairs (rowid, pairs) VALUES (6, '');
INSERT INTO lyntai_memory_beside_pairs (rowid, pairs) VALUES (7, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (8, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (9, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (10, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (11, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (12, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (13, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (14, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (16, '');
INSERT INTO lyntai_memory_beside_pairs (rowid, pairs) VALUES (17, '');
INSERT INTO lyntai_memory_beside_pairs (rowid, pairs) VALUES (18, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (21, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (23, '豆子');
