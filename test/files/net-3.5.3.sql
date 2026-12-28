CREATE TABLE "lyntai_version_info" ("Version" INTEGER NOT NULL, "AppliedOn" DATETIME, "Description" TEXT);
CREATE TABLE "lyntai_kv" ("key" TEXT NOT NULL, "value" TEXT NOT NULL, "updated_at" TEXT NOT NULL, CONSTRAINT "PK_lyntai_kv" PRIMARY KEY ("key"));
CREATE TABLE "lyntai_thread" ("id" TEXT NOT NULL, "title" TEXT, "created_at" TEXT NOT NULL, "metadata" TEXT, CONSTRAINT "PK_lyntai_thread" PRIMARY KEY ("id"));
CREATE TABLE lyntai_message (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL REFERENCES lyntai_thread(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    metadata TEXT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE lyntai_memory_entry (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_key TEXT NOT NULL,
    scope TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
, expires_at TEXT NULL, last_accessed_at TEXT NULL);
CREATE VIRTUAL TABLE lyntai_memory_fts USING fts5(content, content='lyntai_memory_entry', content_rowid='id', tokenize='trigram');
CREATE TABLE lyntai_score_result (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    scorer_id TEXT NOT NULL,
    scorer_name TEXT NOT NULL,
    score_group TEXT NOT NULL,
    is_llm INTEGER NOT NULL,
    score REAL NOT NULL,
    reason TEXT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(session_id, scorer_id)
);
CREATE TABLE "lyntai_run_trace" ("session_id" TEXT NOT NULL, "mode" TEXT NOT NULL, "started_at" TEXT NOT NULL, "ended_at" TEXT, trace_id TEXT NULL, CONSTRAINT "PK_lyntai_run_trace" PRIMARY KEY ("session_id"));
CREATE TABLE lyntai_trace_step (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES lyntai_run_trace(session_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    offset_ms INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    input_tokens INTEGER NOT NULL,
    output_tokens INTEGER NOT NULL,
    cost_usd REAL NOT NULL,
    duration_ms INTEGER NOT NULL,
    detail TEXT NULL
);
CREATE TABLE lyntai_prompt_version (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    version INTEGER NOT NULL,
    template TEXT NOT NULL,
    author TEXT NULL,
    created_at TEXT NOT NULL,
    is_active INTEGER NOT NULL
);
CREATE TABLE lyntai_job (
    id TEXT PRIMARY KEY,
    lane TEXT NOT NULL,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL,
    checkpoint TEXT NULL,
    attempts INTEGER NOT NULL,
    max_attempts INTEGER NOT NULL,
    last_error TEXT NULL,
    available_at TEXT NOT NULL,
    claimed_at TEXT NULL,
    claimed_by TEXT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 0,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    progress INTEGER NOT NULL DEFAULT 0,
    total INTEGER NOT NULL DEFAULT 0,
    stage TEXT NULL,
    step_log TEXT NULL,
    partition_key TEXT NULL
, stage_detail TEXT NULL);
CREATE TABLE lyntai_response_cache (
    cache_key  TEXT PRIMARY KEY,
    reply_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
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
);
CREATE TABLE lyntai_curated_memory (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    content    TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
, task TEXT NULL, scope TEXT NULL, metadata TEXT NULL);
CREATE TABLE lyntai_curated_meta (
    memory_id INTEGER NOT NULL REFERENCES lyntai_curated_memory(id) ON DELETE CASCADE,
    key       TEXT NOT NULL,
    value     TEXT NOT NULL,
    PRIMARY KEY (memory_id, key)
);
CREATE VIRTUAL TABLE lyntai_curated_fts USING fts5(content, content='lyntai_curated_memory', content_rowid='id', tokenize='trigram');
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
, signals TEXT NULL, salience REAL NOT NULL DEFAULT 1, encoding_ordinal INTEGER NOT NULL DEFAULT 0, encoding_chars INTEGER NOT NULL DEFAULT 0, encoding_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00', provenance_retrievability INTEGER NOT NULL DEFAULT 0, provenance_salience INTEGER NOT NULL DEFAULT 0, difficulty REAL NOT NULL DEFAULT 5);
CREATE TABLE lyntai_memory_position (
    engine TEXT PRIMARY KEY,
    position REAL NOT NULL
, ordinal INTEGER NOT NULL DEFAULT 0, chars INTEGER NOT NULL DEFAULT 0, encoded_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00');
CREATE TABLE lyntai_memory_edge (
    from_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    to_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT '',
    weight REAL NOT NULL,
    strengthened_position REAL NOT NULL, strengthened_ordinal INTEGER NOT NULL DEFAULT 0, strengthened_chars INTEGER NOT NULL DEFAULT 0, strengthened_at TEXT NOT NULL DEFAULT '1970-01-01T00:00:00.0000000+00:00',
    PRIMARY KEY (from_id, to_id, kind)
);
CREATE VIRTUAL TABLE lyntai_memory_node_fts USING fts5(
    headline, content, content='lyntai_memory_node', content_rowid='id', tokenize='trigram');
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
    -- What an IMemoryVerificationPolicy judged about this entry for the recall that logged it:
    -- 1 = it answered the query, 0 = it did not, NULL = no verifier ran.
    --
    -- NULLABLE, and the three states are NOT collapsible. `grade` above is derived from the
    -- curve's own prediction, so a fit against it recovers whatever produced the log (design
    -- DECISIONS D51). This column is the external observation that breaks that circularity —
    -- and, because a row is now written for entries that were NOT reinforced, it is also what
    -- lets the log contain FAILURES rather than only successes, which was D51's second and
    -- harder blocker.
    verified INTEGER NULL
);
CREATE TABLE lyntai_memory_subject (
    engine TEXT NOT NULL,
    node_id INTEGER NOT NULL REFERENCES lyntai_memory_node(id) ON DELETE CASCADE,
    task_key TEXT NOT NULL,
    scope TEXT NOT NULL,
    subject TEXT NOT NULL,
    PRIMARY KEY (engine, node_id, subject)
);
CREATE TABLE lyntai_job_slot (
    slot_index INTEGER PRIMARY KEY,
    worker_id TEXT NULL,
    acquired_at TEXT NULL
);
CREATE TABLE bookings (id INTEGER PRIMARY KEY, who TEXT);
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280001, '2026-12-24 20:25:04', 'M202607280001_KeyValue');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280002, '2026-12-24 20:25:04', 'M202607280002_Conversation');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280003, '2026-12-24 20:25:04', 'M202607280003_Memory');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280004, '2026-12-24 20:25:04', 'M202607280004_Score');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280005, '2026-12-24 20:25:04', 'M202607280005_Trace');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280006, '2026-12-24 20:25:04', 'M202607280006_PromptVersion');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280007, '2026-12-24 20:25:04', 'M202607280007_Jobs');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280008, '2026-12-24 20:25:04', 'M202607280008_Governance');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202607280009, '2026-12-24 20:25:04', 'M202607280009_CuratedMemory');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202608081215, '2026-12-24 20:25:04', 'M202608081215_MemoryGraph');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202608121100, '2026-12-24 20:25:04', 'M202608121100_MemoryRetentionModel');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202608161159, '2026-12-24 20:25:04', 'M202608161159_JobSlots');
INSERT INTO "lyntai_version_info" (Version, AppliedOn, Description) VALUES (202609262244, '2026-12-24 20:25:04', 'M202609262244_JobStageDetail');
INSERT INTO "lyntai_kv" (key, value, updated_at) VALUES ('app.greeting', '你好，礼堂', '2026-12-24 20:25:05.7568979+00:00');
INSERT INTO "lyntai_thread" (id, title, created_at, metadata) VALUES ('talk-1', 'The key', '2026-12-24 20:25:05.7663478+00:00', '{"place":"hall"}');
INSERT INTO "lyntai_message" (id, thread_id, seq, kind, payload, metadata, created_at) VALUES ('3dba1e52-2035-41dc-96b1-7cc2e06e2e1e', 'talk-1', 1, 'user', 'Who has the key?', NULL, '2026-12-24 20:25:05.7864528+00:00');
INSERT INTO "lyntai_message" (id, thread_id, seq, kind, payload, metadata, created_at) VALUES ('546ea732-f17f-43fd-a230-fc375f8eefd7', 'talk-1', 2, 'assistant', 'Tom has it.', '{"from":"notes/memory#2"}', '2026-12-24 20:25:05.7940162+00:00');
INSERT INTO "lyntai_memory_entry" (id, task_key, scope, content, created_at, expires_at, last_accessed_at) VALUES (1, 'hall', 'facts', 'The piano was tuned in February.', '2026-12-24 20:25:05.7324334+00:00', NULL, '2026-12-24 20:25:05.7324334+00:00');
INSERT INTO "lyntai_score_result" (id, session_id, scorer_id, scorer_name, score_group, is_llm, score, reason, created_at) VALUES (1, 'run-1', 'exact', 'Exact', 'quality', 0, 0.5, 'half', '2026-12-24 20:25:05.8194319+00:00');
INSERT INTO "lyntai_run_trace" (session_id, mode, started_at, ended_at, trace_id) VALUES ('run-1', 'chat', '1970-01-01 00:00:00+00:00', NULL, NULL);
INSERT INTO "lyntai_trace_step" (id, session_id, seq, offset_ms, kind, label, input_tokens, output_tokens, cost_usd, duration_ms, detail) VALUES (1, 'run-1', 0, 0, 'llm', 'answer', 0, 0, 0, 0, NULL);
INSERT INTO "lyntai_prompt_version" (id, name, version, template, author, created_at, is_active) VALUES (1, 'greet', 1, 'Hello {name}', 'Mei', '2026-12-24 20:25:05.8015611+00:00', 0);
INSERT INTO "lyntai_prompt_version" (id, name, version, template, author, created_at, is_active) VALUES (2, 'greet', 2, 'Good day {name}', 'Tom', '2026-12-24 20:25:05.81226+00:00', 1);
INSERT INTO "lyntai_job" (id, lane, type, payload, status, checkpoint, attempts, max_attempts, last_error, available_at, claimed_at, claimed_by, created_at, updated_at, priority, cancel_requested, progress, total, stage, step_log, partition_key, stage_detail) VALUES ('2caa35b6-6d2a-47da-b0b7-ca1fd1bbd28d', 'mail', 'send', 'first', 'Succeeded', NULL, 1, 3, NULL, '2026-12-24 20:25:05.9573707+00:00', '2026-12-24 20:25:05.9701551+00:00', 'w', '2026-12-24 20:25:05.9573707+00:00', '2026-12-24 20:25:05.9900297+00:00', 0, 0, 0, 0, NULL, NULL, NULL, NULL);
INSERT INTO "lyntai_job" (id, lane, type, payload, status, checkpoint, attempts, max_attempts, last_error, available_at, claimed_at, claimed_by, created_at, updated_at, priority, cancel_requested, progress, total, stage, step_log, partition_key, stage_detail) VALUES ('16a55cc1-aa45-4d68-ab4e-a8b6e77d250a', 'mail', 'send', 'second', 'Dead', NULL, 1, 3, 'no such address', '2026-12-24 20:25:05.9969374+00:00', '2026-12-24 20:25:06.003644+00:00', 'w', '2026-12-24 20:25:05.9969374+00:00', '2026-12-24 20:25:06.0114325+00:00', 0, 0, 0, 0, NULL, NULL, NULL, NULL);
INSERT INTO "lyntai_job" (id, lane, type, payload, status, checkpoint, attempts, max_attempts, last_error, available_at, claimed_at, claimed_by, created_at, updated_at, priority, cancel_requested, progress, total, stage, step_log, partition_key, stage_detail) VALUES ('333c96ca-ccc4-4fc1-9eb8-d93087de1e90', 'mail', 'send', 'third', 'Running', NULL, 1, 3, NULL, '2026-12-24 20:25:06.0171412+00:00', '2026-12-24 20:25:06.0216888+00:00', 'w', '2026-12-24 20:25:06.0171412+00:00', '2026-12-24 20:25:06.0216888+00:00', 0, 0, 0, 0, NULL, NULL, NULL, NULL);
INSERT INTO "lyntai_job" (id, lane, type, payload, status, checkpoint, attempts, max_attempts, last_error, available_at, claimed_at, claimed_by, created_at, updated_at, priority, cancel_requested, progress, total, stage, step_log, partition_key, stage_detail) VALUES ('4b5064d8-bc46-4e75-afa9-c3c659505c12', 'mail', 'send', 'fourth', 'Pending', NULL, 0, 3, NULL, '2026-12-24 20:25:06.0251892+00:00', NULL, NULL, '2026-12-24 20:25:06.0251892+00:00', '2026-12-24 20:25:06.0251892+00:00', 0, 0, 0, 0, NULL, NULL, NULL, NULL);
INSERT INTO "lyntai_response_cache" (cache_key, reply_json, expires_at, created_at) VALUES ('a-key', '{"Text":"cached","Verdict":0,"Usage":null,"Detail":null,"ToolCalls":null}', '2026-12-24 21:25:05.8882991+00:00', '2026-12-24 20:25:05.8882991+00:00');
INSERT INTO "lyntai_usage" (consumer, input_tokens, output_tokens, cost_usd, calls) VALUES ('CHAT', 100, 20, 0.25, 1);
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('notes/graphhallpeople', '1', '[0.11704115,0,0,0,0,0,0,0.11704115,0.11704115,0.11704115,0,0.11704115,0,0.2340823,0,0.11704115,0,0,0.11704115,0.11704115,0.11704115,0,0,0.2340823,0.11704115,0,0.11704115,0.35112345,0,0.11704115,0,0,0,0,0,0,0.11704115,0.11704115,0,0,0,0,0.11704115,0.2340823,0,0,0,0,0,0.2340823,0,0.11704115,0.58520573,0,0,0,0.11704115,0.11704115,0.11704115,0,0,0.2340823,0,0]', 'The spare key of the hall is with Mei.');
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('notes/graphhallpeople', '2', '[0.0860663,0.1721326,0,0,0,0,0,0.0860663,0.0860663,0.0860663,0,0.0860663,0,0.1721326,0.1721326,0.0860663,0,0,0.1721326,0.1721326,0.1721326,0.0860663,0,0.2581989,0.0860663,0,0.0860663,0.2581989,0,0.0860663,0.0860663,0,0,0,0,0,0.0860663,0.1721326,0,0,0.0860663,0,0.0860663,0.2581989,0.0860663,0,0,0,0,0.1721326,0,0.0860663,0.6024641,0,0,0,0.1721326,0.0860663,0.0860663,0.0860663,0,0.1721326,0,0]', 'The spare key of the hall is with Tom now, not with Mei.');
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('notes/graphhallrules', '3', '[0.18569534,0.18569534,0,0.18569534,0,0,0,0,0.18569534,0,0,0,0.18569534,0.18569534,0.18569534,0,0,0,0,0,0,0,0,0,0.18569534,0,0,0.18569534,0,0,0.18569534,0.18569534,0,0.37139067,0,0,0.18569534,0,0,0,0,0,0,0.18569534,0.18569534,0,0,0,0.18569534,0,0,0,0.37139067,0,0,0,0.18569534,0.18569534,0.18569534,0.18569534,0,0.18569534,0,0.18569534]', 'The hall costs 80 a night.');
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('notes/graphhallpeople', '4', '[0.114707865,0.114707865,0,0.114707865,0,0,0,0.114707865,0.114707865,0.114707865,0,0,0,0.114707865,0,0.114707865,0,0,0.22941573,0.114707865,0.114707865,0,0,0,0,0.114707865,0.22941573,0.3441236,0.114707865,0,0,0.114707865,0,0,0.114707865,0.114707865,0,0.22941573,0,0,0,0.114707865,0,0.114707865,0,0,0.22941573,0,0,0.114707865,0.22941573,0.114707865,0.3441236,0,0.114707865,0,0.114707865,0.114707865,0,0,0,0.45883146,0,0]', 'The choir rehearses in the hall on Sundays.');
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('notes/graphhallpeople', '5', '[0,0.23570228,0.23570228,0.23570228,0,0,0.47140455,0,0.23570228,0,0,0,0,0,0,0,0,0,0,0,0.23570228,0,0.23570228,0,0,0,0,0,0,0,0,0,0,0.23570228,0,0.23570228,0.23570228,0,0.23570228,0,0,0,0,0,0,0.23570228,0,0.23570228,0,0,0,0,0,0,0.23570228,0,0,0,0,0,0,0.23570228,0,0]', '老李说礼堂的备用钥匙周三可以去拿。');
INSERT INTO "lyntai_vector" (collection, vec_id, vector, payload) VALUES ('hallfacts', '228c01b8132b781f64dd53f508822a47813607f110fc6eabfa7c047da32b8983', '[0.118678175,0.118678175,0.118678175,0,0,0,0,0,0,0,0.118678175,0,0.35603452,0.118678175,0.118678175,0.118678175,0,0,0,0.118678175,0.118678175,0,0,0.118678175,0,0,0,0.4747127,0,0,0.23735635,0.118678175,0,0.35603452,0,0,0,0,0.118678175,0,0,0,0,0.118678175,0.118678175,0.118678175,0,0,0,0.118678175,0.118678175,0.118678175,0.23735635,0,0,0,0,0.118678175,0,0,0,0.35603452,0,0.118678175]', 'The stage lights are on the left wall.');
INSERT INTO "lyntai_curated_memory" (id, kind, content, enabled, created_at, updated_at, task, scope, metadata) VALUES (1, 'preference', 'Mei drinks tea.', 1, '2026-12-24 20:25:05.663755+00:00', '2026-12-24 20:25:05.6772012+00:00', 'hall', 'people', '{"source":"chat, 3 March"}');
INSERT INTO "lyntai_curated_memory" (id, kind, content, enabled, created_at, updated_at, task, scope, metadata) VALUES (2, 'rule', 'No shoes on the stage.', 0, '2026-12-24 20:25:05.7155688+00:00', '2026-12-24 20:25:05.7155688+00:00', 'hall', NULL, NULL);
INSERT INTO "lyntai_curated_meta" (memory_id, key, value) VALUES (1, 'source', 'chat, 3 March');
INSERT INTO "lyntai_memory_node" (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, recall_count, stability, signals, salience, encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, difficulty) VALUES (1, 'notes/graph', 'hall', 'people', 'The spare key of the hall is with Mei.', 'The spare key of the hall is with Mei.', '38038ce130a2afdd3c0296d240eb576e7055c2f9b4a8d35d089b933f090683d9', 1, '{"source":"chat, 3 March"}', '2026-12-24 20:25:04.7232018+00:00', 2.5928571428571425, 3, 20, NULL, 1, 7, 288, '2026-12-24 20:25:05.1272734+00:00', 2, 0, 3.495040823555408);
INSERT INTO "lyntai_memory_node" (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, recall_count, stability, signals, salience, encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, difficulty) VALUES (2, 'notes/graph', 'hall', 'people', 'The spare key of the hall is with Tom now, not with Mei.', 'The spare key of the hall is with Tom now, not with Mei.', 'a8b3b3400b2005eacca7b20fbb5c09df25bd159e84d30367616818229e222696', 1, '{"source":"letter of 9 March"}', '2026-12-24 20:25:04.9037149+00:00', 2.5928571428571425, 3, 14.14213562373095, NULL, 1, 7, 288, '2026-12-24 20:25:05.1272734+00:00', 2, 0, 3.485532457326965);
INSERT INTO "lyntai_memory_node" (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, recall_count, stability, signals, salience, encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, difficulty) VALUES (3, 'notes/graph', 'hall', 'rules', 'The hall costs 80 a night.', 'The hall costs 80 a night.', '3a960db64bf9988b64d46cb2f74fd5f20bec608cfe7908fdc40fa2fe4c97e68a', 2, '{"source":"contract, page 2"}', '2026-12-24 20:25:04.9640351+00:00', 1.8333333333333333, 0, 11.547005383792516, NULL, 1, 3, 120, '2026-12-24 20:25:04.9640351+00:00', 2, 0, 5);
INSERT INTO "lyntai_memory_node" (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, recall_count, stability, signals, salience, encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, difficulty) VALUES (4, 'notes/graph', 'hall', 'people', 'The choir rehearses in the hall on Sundays.', 'The choir rehearses in the hall on Sundays.', '15334d742fb7f90f0894ba8bf530d38db2b2c818b54509c2e6a06213261a7c88', 1, '{"source":"chat, 5 March"}', '2026-12-24 20:25:04.9868325+00:00', 2.5928571428571425, 3, 10, '{"salience":1.4125312257948384}', 1.4125312257948384, 7, 288, '2026-12-24 20:25:05.1272734+00:00', 2, 1, 5);
INSERT INTO "lyntai_memory_node" (id, engine, task_key, scope, headline, content, content_hash, grade, metadata, created_at, last_recalled_position, recall_count, stability, signals, salience, encoding_ordinal, encoding_chars, encoding_at, provenance_retrievability, provenance_salience, difficulty) VALUES (5, 'notes/graph', 'hall', 'people', '老李说礼堂的备用钥匙周三可以去拿。', '老李说礼堂的备用钥匙周三可以去拿。', '5f8cfdd5f1ce27cd1531239cb96d8d6d2379fd16da1e51bc213e01fc5765dbff', 1, '{"source":"\u5FAE\u4FE1\uFF0C3\u67086\u65E5"}', '2026-12-24 20:25:05.075453+00:00', 2.283333333333333, 0, 8.94427190999916, '{"salience":2.094446449252708}', 2.094446449252708, 5, 180, '2026-12-24 20:25:05.075453+00:00', 2, 1, 5);
INSERT INTO "lyntai_memory_position" (engine, position, ordinal, chars, encoded_at) VALUES ('notes/graph', 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 1, 'similar', 1, 1.5, 2, 94, '2026-12-24 20:25:04.9037149+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 2, 'similar', 1, 1.5, 2, 94, '2026-12-24 20:25:04.9037149+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 1, 'subject', 2, 1.5, 2, 94, '2026-12-24 20:25:04.9037149+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 2, 'subject', 2, 1.5, 2, 94, '2026-12-24 20:25:04.9037149+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 1, 'similar', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 4, 'similar', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 2, 'similar', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 4, 'similar', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 2, 'subject', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 4, 'subject', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 1, 'subject', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 4, 'subject', 2, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 1, 'corrects', 1, 2.4499999999999997, 6, 245, '2026-12-24 20:25:05.0944104+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 3, '', 4, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 1, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 4, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (4, 2, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 4, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (3, 4, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 2, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 1, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (1, 3, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (3, 1, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (2, 3, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_edge" (from_id, to_id, kind, weight, strengthened_position, strengthened_ordinal, strengthened_chars, strengthened_at) VALUES (3, 2, '', 3, 2.5928571428571425, 7, 288, '2026-12-24 20:25:05.1272734+00:00');
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (1, 'notes/graph', 4, 'f91a6aa9-bc9c-4d36-b487-a5ccdf0a951e', '2026-12-24 20:25:05.4241738+00:00', 0, 10, 5, 9, 0, NULL, 10, 5, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (2, 'notes/graph', 1, 'f91a6aa9-bc9c-4d36-b487-a5ccdf0a951e', '2026-12-24 20:25:05.4241738+00:00', 1.5928571428571425, 20, 5, 7, 0, 3.892241687803013, 20, 3.495040823555408, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (3, 'notes/graph', 2, 'f91a6aa9-bc9c-4d36-b487-a5ccdf0a951e', '2026-12-24 20:25:05.4241738+00:00', 1.0928571428571425, 14.14213562373095, 5, 8, 0, 3.8979157261558646, 14.14213562373095, 3.485532457326965, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (4, 'notes/graph', 1, '049ec51f-451f-421f-82be-3ecac28e6b0e', '2026-12-24 20:25:05.5357088+00:00', 0, 20, 3.495040823555408, 10, 0, NULL, 20, 3.495040823555408, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (5, 'notes/graph', 2, '049ec51f-451f-421f-82be-3ecac28e6b0e', '2026-12-24 20:25:05.5357088+00:00', 0, 14.14213562373095, 3.485532457326965, 11, 0, NULL, 14.14213562373095, 3.485532457326965, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (6, 'notes/graph', 4, '049ec51f-451f-421f-82be-3ecac28e6b0e', '2026-12-24 20:25:05.5357088+00:00', 0, 10, 5, 12, 0, NULL, 10, 5, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (7, 'notes/graph', 4, 'fd7401f0-4a3a-423e-b71e-89ce08e656b1', '2026-12-24 20:25:05.621451+00:00', 0, 10, 5, 15, 0, NULL, 10, 5, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (8, 'notes/graph', 1, 'fd7401f0-4a3a-423e-b71e-89ce08e656b1', '2026-12-24 20:25:05.621451+00:00', 0, 20, 3.495040823555408, 13, 0, NULL, 20, 3.495040823555408, 2, NULL);
INSERT INTO "lyntai_memory_review" (id, engine, node_id, batch_id, created_at, pre_age, pre_stability, pre_difficulty, pre_strength, pre_strength_age, grade, post_stability, post_difficulty, provenance_retrievability, verified) VALUES (9, 'notes/graph', 2, 'fd7401f0-4a3a-423e-b71e-89ce08e656b1', '2026-12-24 20:25:05.621451+00:00', 0, 14.14213562373095, 3.485532457326965, 14, 0, NULL, 14.14213562373095, 3.485532457326965, 2, NULL);
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 1, 'hall', 'people', 'hall');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 1, 'hall', 'people', 'spare key');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 2, 'hall', 'people', 'hall');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 2, 'hall', 'people', 'spare key');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 3, 'hall', 'rules', 'hall');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 4, 'hall', 'people', 'hall');
INSERT INTO "lyntai_memory_subject" (engine, node_id, task_key, scope, subject) VALUES ('notes/graph', 4, 'hall', 'people', 'choir');
INSERT INTO "bookings" (id, who) VALUES (1, 'choir');
INSERT INTO lyntai_memory_fts(lyntai_memory_fts) VALUES ('rebuild');
INSERT INTO lyntai_curated_fts(lyntai_curated_fts) VALUES ('rebuild');
INSERT INTO lyntai_memory_node_fts(lyntai_memory_node_fts) VALUES ('rebuild');
CREATE UNIQUE INDEX "ux_lyntai_version_info" ON "lyntai_version_info" ("Version" ASC);
CREATE UNIQUE INDEX ix_lyntai_message_thread_seq ON lyntai_message(thread_id, seq);
CREATE UNIQUE INDEX ux_lyntai_memory_dedup ON lyntai_memory_entry(task_key, scope, content);
CREATE INDEX ix_lyntai_memory_expiry ON lyntai_memory_entry(task_key, scope, expires_at);
CREATE TRIGGER lyntai_memory_entry_ai AFTER INSERT ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER lyntai_memory_entry_ad AFTER DELETE ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER lyntai_memory_entry_au AFTER UPDATE OF content ON lyntai_memory_entry BEGIN
    INSERT INTO lyntai_memory_fts(lyntai_memory_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO lyntai_memory_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE INDEX ix_lyntai_trace_step_session ON lyntai_trace_step(session_id, seq);
CREATE UNIQUE INDEX ux_lyntai_prompt_name_version ON lyntai_prompt_version(name, version);
CREATE INDEX ix_lyntai_prompt_active ON lyntai_prompt_version(name) WHERE is_active = 1;
CREATE INDEX ix_lyntai_job_claim ON lyntai_job(lane, status, priority DESC, available_at);
CREATE INDEX ix_lyntai_job_partition ON lyntai_job(lane, partition_key);
CREATE INDEX ix_lyntai_response_cache_expiry ON lyntai_response_cache(expires_at);
CREATE INDEX ix_lyntai_response_cache_created ON lyntai_response_cache(created_at);
CREATE INDEX ix_lyntai_curated_memory_kind ON lyntai_curated_memory(kind, enabled);
CREATE INDEX ix_lyntai_curated_memory_task ON lyntai_curated_memory(task, enabled);
CREATE INDEX ix_lyntai_curated_meta_kv ON lyntai_curated_meta(key, value);
CREATE TRIGGER lyntai_curated_memory_ai AFTER INSERT ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE TRIGGER lyntai_curated_memory_ad AFTER DELETE ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content);
END;
CREATE TRIGGER lyntai_curated_memory_au AFTER UPDATE ON lyntai_curated_memory BEGIN
    INSERT INTO lyntai_curated_fts(lyntai_curated_fts, rowid, content) VALUES ('delete', old.id, old.content);
    INSERT INTO lyntai_curated_fts(rowid, content) VALUES (new.id, new.content);
END;
CREATE UNIQUE INDEX ux_lyntai_memory_node_dedup
ON lyntai_memory_node(engine, task_key, scope, content_hash);
CREATE INDEX ix_lyntai_memory_node_scope ON lyntai_memory_node(engine, task_key, scope);
CREATE INDEX ix_lyntai_memory_edge_to ON lyntai_memory_edge(to_id);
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
END;
CREATE INDEX ix_lyntai_memory_node_salience
ON lyntai_memory_node(engine, task_key, scope, salience DESC);
CREATE INDEX ix_lyntai_memory_review_engine_id ON lyntai_memory_review(engine, id);
CREATE INDEX ix_lyntai_memory_subject_lookup
ON lyntai_memory_subject(engine, subject, task_key, scope, node_id DESC);
UPDATE sqlite_sequence SET seq = 7 WHERE name = 'lyntai_memory_node';
UPDATE sqlite_sequence SET seq = 9 WHERE name = 'lyntai_memory_review';
UPDATE sqlite_sequence SET seq = 3 WHERE name = 'lyntai_curated_memory';
UPDATE sqlite_sequence SET seq = 1 WHERE name = 'lyntai_memory_entry';
UPDATE sqlite_sequence SET seq = 2 WHERE name = 'lyntai_prompt_version';
UPDATE sqlite_sequence SET seq = 1 WHERE name = 'lyntai_score_result';
UPDATE sqlite_sequence SET seq = 1 WHERE name = 'lyntai_trace_step';
