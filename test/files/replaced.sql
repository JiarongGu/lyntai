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
INSERT INTO lyntai_memory_position (engine, position) VALUES ('memory', 11);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (1, 'memory', 'me', 'home', 'Mei drank tea at ten.', 'Mei drank tea at ten.', 'da31e9945012bd6af03cd00b59e255965d6683429631c10d917c31502cb3b0d3:52895e93d2630c1088654896f739d7bdb02ca715a6c0431dde732bfa95bf401f', '0043a2fafada61a61fca8be3e980a6caf3833052609f0ea3ac4d091bb1c4a5bd', 1, '{"said.by":"Mei"}', '2026-01-01 12:01:00+00:00', '2026-01-01 12:01:00+00:00', 1, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (2, 'memory', 'me', 'home', '小梅躺着睡不着。', '小梅躺着睡不着。', '7f84279f6e00f691ab27db7202271c19dd292b51602c24d3a58599ec9dc9c5c8', NULL, 1, NULL, '2026-01-01 12:02:00+00:00', '2026-01-01 12:02:00+00:00', 2, 20, 1, NULL, NULL, 6, '2026-01-01 12:05:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (3, 'memory/own', 'me', 'home', '', '', 'gone/3', NULL, 1, NULL, '2026-01-01 12:03:00+00:00', '2026-01-01 12:03:00+00:00', 3, 20, 1, NULL, NULL, 7, '2026-01-01 12:05:00+00:00', NULL, 2, NULL, NULL, NULL, 'gone', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (4, 'memory', 'me', 'home', '豆子要松土。', '豆子要松土。', '3e2bcd5e9575ab7ae542a8d29f939e8906b8c9ae7b918afa3a9c9a6df48f9ca6', NULL, 1, NULL, '2026-01-01 12:04:00+00:00', '2026-01-01 12:04:00+00:00', 4, 20, 1, NULL, NULL, 7, '2026-01-01 12:05:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (5, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:3123f73fe30d2fe11d8177535ada67f755d6feb4a2ccf73b0805377fd4399d34', 'dream/one', 1, '{"dream.read":"[1,2,3,4]","dream.replaced":"[[2,6],[3,7],[4,7]]","dream.wrote":"[6,7]"}', '2026-01-01 12:05:00+00:00', '2026-01-01 12:05:00+00:00', 4, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (6, 'memory', 'me', 'home', 'Caffeine keeps her up 咖啡因让人失眠.', 'Caffeine keeps her up 咖啡因让人失眠.', '54796ede2c83b2c4edb177f19580a21e3bf8c7cd7cf2ea44e07166a0fc2c5b9d:dc3fa74d25be9c2d1a8e5a7e037a8c2af2f8c6c6e8a164852a2852d43f25b6b2', 'dream/one/0', 1, '{"dream.direction":"default","dream.holds":"[1,2]","dream.id":"5","dream.own":"[\"caffeine\",\"keeps\",\"咖啡\",\"啡因\",\"因让\",\"让人\",\"人失\",\"失眠\"]","dream.parts":"[{\"id\":2,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[]","dream.what":"entry"}', '2026-01-01 12:05:00+00:00', '2026-01-01 12:05:00+00:00', 2, 20, 1, '2026-01-01 12:05:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (7, 'memory', 'me', 'home', 'Legumes 豆类: loose soil, no frost.', 'Legumes 豆类: loose soil, no frost.', '5cd1cf621156fb513bb8ebe4d3a34f38638b778e19e278bd9527ecd720cbcdcd:58bacd85e838812bcf2fababefdbbb51d3ae7c1d22d524de5ad98f82914ed565', 'dream/one/1', 1, '{"dream.direction":"default","dream.holds":"[3,4]","dream.id":"5","dream.own":"[\"legumes\",\"loose\",\"豆类\"]","dream.parts":"[{\"id\":3,\"days\":[\"2026-01-01\"],\"foundBy\":[]},{\"id\":4,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[]","dream.what":"entry"}', '2026-01-01 12:05:00+00:00', '2026-01-01 12:05:00+00:00', 4, 20, 1, '2026-01-01 12:05:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (8, 'memory', 'me', 'home', 'A word after that.', 'A word after that.', '76c99b8af96fdc517f95c7e42d069dcdda1117fd353eea2a57167e70c134ec63', NULL, 1, NULL, '2026-01-01 12:08:00+00:00', '2026-01-01 12:08:00+00:00', 5, 20, 1, NULL, NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (9, 'memory', 'me', 'home', 'The fee is nine.', 'The fee is nine.', '806354b5d3caad06a6615669845bc93fa87b14d21d37538466132a7745b64349', NULL, 1, NULL, '2026-01-01 12:09:00+00:00', '2026-01-01 12:09:00+00:00', 6, 20, 1, NULL, NULL, 12, '2026-01-01 12:11:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (10, 'memory', 'me', 'home', '费用是九块。', '费用是九块。', '266fde412960df8f36b84ce25353aaebe7f92a0585eee872237050d210eb5004', NULL, 1, NULL, '2026-01-01 12:10:00+00:00', '2026-01-01 12:10:00+00:00', 7, 20, 1, NULL, NULL, 12, '2026-01-01 12:11:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (11, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:53b602f4245db5d645daa561407dc4103497b810287f14d0e79c5cfcd903964d', 'dream/two', 1, '{"dream.read":"[9,10]","dream.replaced":"[[9,12],[10,12]]","dream.wrote":"[12]"}', '2026-01-01 12:11:00+00:00', '2026-01-01 12:11:00+00:00', 7, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (12, 'memory', 'me', 'home', 'Charge: nine 九块钱.', 'Charge: nine 九块钱.', '19a5ed4215450d9a402a537cd760da0be64a6daf5c73b8b9acf918a58a0763bb:9b53503476feb72ee6593b662a71b8abf253d44efbcd58ff82150c8c7492292f', 'dream/two/0', 1, '{"dream.direction":"default","dream.holds":"[9,10]","dream.id":"11","dream.own":"[\"charge\",\"块钱\"]","dream.parts":"[{\"id\":9,\"days\":[\"2026-01-01\"],\"foundBy\":[]},{\"id\":10,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[]","dream.what":"entry"}', '2026-01-01 12:11:00+00:00', '2026-01-01 12:11:00+00:00', 7, 20, 1, '2026-01-01 12:11:00+00:00', NULL, 13, '2026-01-01 12:13:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (13, 'memory', 'me', 'home', 'It costs ten now.', 'It costs ten now.', '180f1450f8323253a6bbfe14cc598429a94fc49b3fbf1f9e3fd3a2b57e470ae2', NULL, 1, NULL, '2026-01-01 12:13:00+00:00', '2026-01-01 12:13:00+00:00', 8, 20, 1, '2026-01-01 12:13:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (14, 'memory', 'me', 'home', 'Otto likes fruit.', 'Otto likes fruit.', '66a3b92870cf4976435bea9ea56612d4c232692a29c922e90463329bd5269164', NULL, 1, NULL, '2026-01-01 12:14:00+00:00', '2026-01-01 12:14:00+00:00', 9, 20, 1, NULL, NULL, 17, '2026-01-01 12:16:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (15, 'memory', 'me', 'home', '小鹿天天吃。', '小鹿天天吃。', 'a98e9f92313bf927082759f1387ac523922672d9417f19661a245959b4af629e', NULL, 1, NULL, '2026-01-01 12:15:00+00:00', '2026-01-01 12:15:00+00:00', 10, 20, 1, NULL, NULL, 17, '2026-01-01 12:16:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (16, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:61f90d0aeb7df9644c652de1268ea70ba2c63a98c68218c60853bf0823a3e08e', 'dream/three', 1, '{"dream.read":"[14,15]","dream.replaced":"[[14,17],[15,17]]","dream.wrote":"[17]"}', '2026-01-01 12:16:00+00:00', '2026-01-01 12:16:00+00:00', 10, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (17, 'memory', 'me', 'home', 'Otto, orchard 果园.', 'Otto, orchard 果园.', 'e92ef825d61258a6cc7276a9294df1287fa41ed0696ee0d045c5ca44c0b467b0:cee149b9582b1602f68face5eced6966b2f405b51605b638e749f7ea30e95013', 'dream/three/0', 1, '{"dream.direction":"default","dream.holds":"[14,15]","dream.id":"16","dream.own":"[\"orchard\",\"果园\"]","dream.parts":"[{\"id\":14,\"days\":[\"2026-01-01\"],\"foundBy\":[]},{\"id\":15,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[]","dream.what":"entry"}', '2026-01-01 12:16:00+00:00', '2026-01-01 12:16:00+00:00', 10, 20, 1, '2026-01-01 12:16:00+00:00', NULL, 20, '2026-01-01 12:19:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (18, 'memory', 'me', 'home', 'He planted a tree.', 'He planted a tree.', 'e677f53f0d005c91ccd2b21ba13599148099d04c986e6dd19ecaaafbcf1ed44b', NULL, 1, NULL, '2026-01-01 12:18:00+00:00', '2026-01-01 12:18:00+00:00', 11, 20, 1, NULL, NULL, 20, '2026-01-01 12:19:00+00:00', NULL, 1, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (19, 'memory/own', 'me', '', '', 'default', '37a8eec1ce19687d132fe29051dca629d164e2c4958ba141d5f4133a33f0688f:9ec54d5a401f563c164779cc6f1ec2066cb031692b8ab08931e512ba2d3d254b', 'dream/four', 1, '{"dream.read":"[18]","dream.replaced":"[[17,20],[18,20]]","dream.wrote":"[20]"}', '2026-01-01 12:19:00+00:00', '2026-01-01 12:19:00+00:00', 11, 20, 1, NULL, NULL, NULL, NULL, NULL, 1, NULL, NULL, NULL, 'dreaming', NULL, NULL, NULL);
INSERT INTO lyntai_memory_node (id, engine, task_key, scope, headline, content, content_hash, occurrence, grade, metadata, created_at, written_at, last_recalled_position, stability, salience, valid_from, valid_to, superseded_by, superseded_at, ended_reason, revision, recheck, confirmed_at, entry_kind, standing, days, asked, answered) VALUES (20, 'memory', 'me', 'home', 'Orchard 果园 in full.', 'Orchard 果园 in full.', 'e40a3dd56ab09f70229c256f3651215362a6422ef79b491acfb46d0c70f3330f:efc985c935e6cab04530700987ebda034949ce8820ca2b9937725a727d191f50', 'dream/four/0', 1, '{"dream.direction":"default","dream.holds":"[14,15,18]","dream.id":"19","dream.own":"[\"orchard\",\"果园\"]","dream.parts":"[{\"id\":14,\"days\":[\"2026-01-01\"],\"foundBy\":[],\"under\":17},{\"id\":15,\"days\":[\"2026-01-01\"],\"foundBy\":[],\"under\":17},{\"id\":17,\"days\":[\"2026-01-01\"],\"foundBy\":[]},{\"id\":18,\"days\":[\"2026-01-01\"],\"foundBy\":[]}]","dream.through":"[17]","dream.what":"entry"}', '2026-01-01 12:19:00+00:00', '2026-01-01 12:19:00+00:00', 11, 20, 1, '2026-01-01 12:19:00+00:00', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL, NULL, '2026-01-01', NULL, NULL);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 1, 'follows', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 2, 'precedes', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 2, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 3, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 3, 'follows', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 4, 'precedes', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 1, 'comes-from', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 6, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 2, 'comes-from', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 6, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 1, 'follows', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 3, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (1, 6, 'precedes', 1, 2, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 6, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 3, 'comes-from', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (3, 7, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 4, 'comes-from', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 7, 'led-to', 1, 4, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 2, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 6, 'follows', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (2, 7, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (6, 7, 'precedes', 1, 3, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 4, 'follows', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (4, 8, 'precedes', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 7, 'follows', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (7, 8, 'precedes', 1, 5, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 8, 'follows', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 9, 'precedes', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 9, 'follows', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 10, 'precedes', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 9, 'comes-from', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (9, 12, 'led-to', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 10, 'comes-from', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 12, 'led-to', 1, 7, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 8, 'follows', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (8, 12, 'precedes', 1, 6, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 10, 'follows', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (10, 13, 'precedes', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 12, 'follows', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (12, 13, 'precedes', 1, 8, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 13, 'follows', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 14, 'precedes', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (15, 14, 'follows', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 15, 'precedes', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 14, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (14, 17, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 15, 'comes-from', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (15, 17, 'led-to', 1, 10, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 13, 'follows', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 17, 'precedes', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (18, 15, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (15, 18, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (18, 17, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 18, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 17, 'comes-from', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (17, 20, 'led-to', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 18, 'comes-from', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (18, 20, 'led-to', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 17, 'builds-on', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 13, 'follows', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (20, 15, 'follows', 1, 11, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (13, 20, 'precedes', 1, 9, 0);
INSERT INTO lyntai_memory_edge (from_id, to_id, kind, weight, strengthened_position, connects) VALUES (15, 20, 'precedes', 1, 11, 0);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (1, 5, 6, 'placed', 2, 6, '2026-01-01 12:05:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (2, 5, 7, 'placed', 3, 7, '2026-01-01 12:05:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (3, 5, 7, 'placed', 4, 7, '2026-01-01 12:05:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (4, 11, 12, 'placed', 9, 12, '2026-01-01 12:11:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (5, 11, 12, 'placed', 10, 12, '2026-01-01 12:11:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (6, 16, 17, 'placed', 14, 17, '2026-01-01 12:16:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (7, 16, 17, 'placed', 15, 17, '2026-01-01 12:16:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (8, 19, 20, 'placed', 17, 20, '2026-01-01 12:19:00+00:00', NULL);
INSERT INTO lyntai_memory_claim (id, dream, entry, what, about, successor, at, said) VALUES (9, 19, 20, 'placed', 18, 20, '2026-01-01 12:19:00+00:00', NULL);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (6, 5);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (7, 5);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (12, 11);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (17, 16);
INSERT INTO lyntai_memory_dreamt (id, dream) VALUES (20, 19);
INSERT INTO lyntai_memory_scrub (id, forgotten, scrubbed) VALUES (1, 1, 1);
INSERT INTO lyntai_memory_scrub_mark (forgotten) VALUES (1);
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (1, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (2, '小梅 梅躺 躺着 着睡 睡不 不着');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (4, '豆子 子要 要松 松土');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (6, '咖啡 啡因 因让 让人 人失 失眠');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (7, '豆类');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (8, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (9, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (10, '费用 用是 是九 九块');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (12, '九块 块钱');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (13, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (14, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (15, '小鹿 鹿天 天天 天吃');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (17, '果园');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (18, '');
INSERT INTO lyntai_memory_node_pairs (rowid, pairs) VALUES (20, '果园');
