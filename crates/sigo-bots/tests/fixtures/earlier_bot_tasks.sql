-- Bot tasks as Sigo stored them before ADR-0103 (bots migrations 1 to 5), in every state and with
-- damaged rows. Times are milliseconds and small, so that a test can name them.
INSERT INTO bot_bots (id, environment_id, name, preset, avatar_seed, avatar_tone, responsibility,
    runtime, agent_driver, status, created_at, updated_at, last_activity_at, last_message_preview,
    needs_you_count, in_progress_count, soul_updated_at, soul_updated_by, memory_updated_at,
    memory_updated_by, autonomy_level, guardrails_json, next_task_number)
VALUES
    ('bot_iris', 'env', 'Iris', 'blank', 1, 1, '', 'local', 'claude-code', 'active', 1, 1, 1, '',
        3, 2, 1, 'user', 1, 'user', 'routine_questions',
        '[{"id":"merge_main","label":"Merge","description":"","enabled":true,"nonDelegable":true},
          {"id":"max_run_duration","label":"Time","description":"","enabled":true,
           "nonDelegable":true,"maxDurationMs":7200000},
          {"id":"mine","label":"Mine","description":"","enabled":false,"nonDelegable":true,
           "pattern":"deploy"}]', 12),
    ('bot_nova', 'env', 'Nova', 'blank', 1, 1, '', 'local', 'codex', 'active', 1, 1, 1, '',
        0, 0, 1, 'user', 1, 'user', 'all_except_guardrails', 'not json', 6),
    ('bot_vega', 'env', 'Vega', 'blank', 1, 1, '', 'local', 'codex', 'active', 1, 1, 1, '',
        0, 0, 1, 'user', 1, 'user', 'ask_everything', '[]', 1);

INSERT INTO bot_tasks (id, bot_id, number, title, source, acceptance_criteria_json, status,
    waiting_reason, attempt_count, retry_count, pr_url, pr_label, read, created_at, updated_at,
    completed_at)
VALUES
    ('task_done', 'bot_iris', 1, 'Fix the login page', 'conversation',
        '[{"id":"c1","text":"The button works","status":"verified","note":"Clicked it"},
          {"id":"c2","text":"Tests pass","status":"failed","note":"One is red"},
          {"id":"c3","text":"Docs","status":"pending"}]',
        'done', NULL, 2, 1, 'https://example.test/pr/7', '#7', 1, 100, 400, 390),
    ('task_quiet', 'bot_iris', 2, 'Look at the logs', 'conversation', '[]', 'done', NULL, 1, 0,
        NULL, NULL, 0, 100, 300, 290),
    ('task_review', 'bot_iris', 3, 'Add a dark theme', 'conversation',
        '[{"id":"c1","text":"It is dark","status":"pending"}]',
        'needs_you', NULL, 2, 0, NULL, NULL, 0, 100, 500, NULL),
    ('task_running', 'bot_iris', 4, 'Rename the module', 'conversation', '[]', 'in_progress', NULL,
        1, 0, NULL, NULL, 0, 100, 200, NULL),
    ('task_blocked', 'bot_iris', 5, 'Update the packages', 'conversation', '[]', 'needs_you',
        'Waiting', 2, 1, NULL, NULL, 0, 100, 300, NULL),
    ('task_failed', 'bot_iris', 6, 'Port the build', 'conversation', '[]', 'failed', NULL, 3, 2,
        NULL, NULL, 0, 100, 400, NULL),
    ('task_told', 'bot_iris', 7, 'Speed up the tests', 'conversation', '[]', 'in_progress', NULL,
        2, 0, NULL, NULL, 0, 100, 300, NULL),
    ('task_canceled', 'bot_iris', 8, 'Write a poem', 'conversation', '[]', 'canceled', NULL, 1, 0,
        NULL, NULL, 1, 100, 250, 240),
    ('task_planned', 'bot_iris', 9, 'Later', 'conversation', '[]', 'planned', NULL, 0, 0,
        NULL, NULL, 0, 100, 100, NULL),
    -- Damaged: no JSON, a title of two lines, a status nobody knows, no list where one is expected.
    ('task_torn', 'bot_nova', 1, char(9) || ' Two' || char(10) || 'lines ', 'conversation',
        '[{"text":', 'paused?', NULL, 2, 0, NULL, NULL, 0, 100, 300, NULL),
    ('task_blank', 'bot_nova', 2, char(12288) || ' ', 'conversation',
        '["plain", 7, {"text":"a' || '\n' || 'b"}, {"text":""}, null, {"id":"x"}]', 'done', NULL, 0,
        0, NULL, NULL, 0, 100, 300, NULL),
    ('task_proofs', 'bot_nova', 3, 'Two proofs for one run', 'conversation', '{}', 'done', NULL, 1,
        0, NULL, NULL, 0, 100, 600, 590),
    ('task_no_runs', 'bot_nova', 4, 'Its run is lost', 'conversation', '[]', 'failed', NULL, 1, 0,
        NULL, NULL, 0, 100, 300, NULL);

INSERT INTO bot_runs (id, task_id, bot_id, attempt, status, core_id, terminal_address,
    worktree_path, repo_root, branch, command, started_at, finished_at, exit_summary,
    last_prompt_key)
VALUES
    ('run_done1', 'task_done', 'bot_iris', 1, 'failed', 'core', 't1', '/state/bot-worktrees/1',
        '/repo', 'main', 'claude', 110, 150, 'Task process exited with code 2', NULL),
    ('run_done2', 'task_done', 'bot_iris', 2, 'succeeded', 'core', 't2', '/state/bot-worktrees/2',
        '/repo', NULL, 'claude', 160, 200, NULL, 'k'),
    ('run_quiet', 'task_quiet', 'bot_iris', 1, 'succeeded', 'core', 't3', '/home/me', NULL, NULL,
        'claude', 110, 290, 'Nothing is wrong', NULL),
    ('run_review1', 'task_review', 'bot_iris', 1, 'succeeded', 'core', 't4', '/w/4', '/repo', NULL,
        'claude', 110, 200, NULL, NULL),
    ('run_review2', 'task_review', 'bot_iris', 2, 'succeeded', 'core', 't5', '/w/5', '/repo', NULL,
        'claude', 310, 400, NULL, NULL),
    ('run_running', 'task_running', 'bot_iris', 1, 'running', 'core', 't6', '/w/6', '/repo', NULL,
        'claude', 110, NULL, NULL, NULL),
    ('run_blocked1', 'task_blocked', 'bot_iris', 1, 'failed', 'core', 't7', '/w/7', '/repo', NULL,
        'claude', 110, 150, 'Coding agent reported an error', NULL),
    ('run_blocked2', 'task_blocked', 'bot_iris', 2, 'blocked', 'core', 't8', '/w/8', '/repo', NULL,
        'claude', 160, NULL, NULL, '170:May I'),
    ('run_failed1', 'task_failed', 'bot_iris', 1, 'failed', 'core', 't9', '/w/9', '/repo', NULL,
        'claude', 110, 150, 'x', NULL),
    ('run_failed2', 'task_failed', 'bot_iris', 2, 'failed', 'core', 't10', '/w/10', '/repo', NULL,
        'claude', 160, 200, 'x', NULL),
    ('run_failed3', 'task_failed', 'bot_iris', 3, 'failed', 'core', 't11', '/w/11', '/repo', NULL,
        'claude', 210, 250, 'x', NULL),
    ('run_told1', 'task_told', 'bot_iris', 1, 'failed', 'core', 't12', '/w/12', '/repo', NULL,
        'claude', 110, 150, 'x', NULL),
    ('run_told2', 'task_told', 'bot_iris', 2, 'running', 'core', 't13', '/w/13', '/repo', NULL,
        'claude', 210, NULL, NULL, NULL),
    ('run_canceled', 'task_canceled', 'bot_iris', 1, 'canceled', 'core', 't14', '/w/14', '/repo',
        NULL, 'claude', 110, 240, 'Canceled by user', NULL),
    -- Both say that they are the first, and neither knows its folder.
    ('run_torn1', 'task_torn', 'bot_nova', 1, 'failed', 'core', 't15', NULL, NULL, NULL, NULL,
        110, NULL, NULL, NULL),
    ('run_torn2', 'task_torn', 'bot_nova', 1, 'odd', '', '', '/plain', NULL, NULL, NULL, 120, NULL,
        NULL, NULL),
    ('run_proofs', 'task_proofs', 'bot_nova', 1, 'succeeded', 'core', 't16', '/w/16', '/repo', NULL,
        'codex', 110, 200, NULL, NULL);

INSERT INTO bot_decision_cards (id, scope_id, kind, intent_hash, status, version, payload_json,
    answer_json, answered_by, created_at, updated_at, settled_at)
VALUES
    ('card_done', 'bot_iris', 'delivery', 'h1', 'answered', 2,
        '{"taskId":"task_done","taskNumber":1,"proofId":"proof_done","runId":"run_done2","title":"t"}',
        '{"decision":"approve_merge"}', 'phone', 200, 390, 390),
    ('card_review1', 'bot_iris', 'delivery', 'h2', 'answered', 2,
        '{"taskId":"task_review","proofId":"proof_review1","runId":"run_review1","title":"t"}',
        '{"decision":"request_changes","note":"Darker, please"}', 'phone', 200, 300, 300),
    ('card_review2', 'bot_iris', 'delivery', 'h3', 'pending', 1,
        '{"taskId":"task_review","proofId":"proof_review2","runId":"run_review2","title":"t"}',
        NULL, NULL, 400, 400, NULL),
    ('card_blocked', 'bot_iris', 'guardrail', 'h4', 'pending', 1,
        '{"taskId":"task_blocked","runId":"run_blocked2","title":"t","ruleId":"merge_main"}',
        NULL, NULL, 170, 170, NULL),
    ('card_failed', 'bot_iris', 'error', 'h5', 'pending', 1,
        '{"taskId":"task_failed","runId":"run_failed3","title":"t","summary":"x","tried":[]}',
        NULL, NULL, 250, 250, NULL),
    ('card_told', 'bot_iris', 'error', 'h6', 'answered', 2,
        '{"taskId":"task_told","runId":"run_told1","title":"t","summary":"x","tried":[]}',
        '{"decision":"retry_direction","instruction":"Use a cache"}', 'phone', 150, 200, 200),
    -- These have nothing to do with an old Task, or a turn waits for them.
    ('card_turn', 'bot_iris', 'error', 'h7', 'pending', 1,
        '{"title":"t","summary":"x","tried":[],"cause":"model","turnId":"turn_1"}',
        NULL, NULL, 250, 250, NULL),
    ('card_parked', 'bot_iris', 'guardrail', 'h8', 'pending', 1,
        '{"taskId":"task_running","title":"t","ruleId":"external"}', NULL, NULL, 250, 250, NULL),
    ('card_torn', 'bot_nova', 'delivery', 'h9', 'pending', 1, '{"taskId":', NULL, NULL, 250, 250,
        NULL);

INSERT INTO bot_turns (id, bot_id, operation_id, kind, status, started_at, parked_card_id, updated_at)
VALUES ('turn_parked', 'bot_iris', 'op', 'user', 'parked_decision', 240, 'card_parked', 250);

INSERT INTO bot_conversation_items (bot_id, seq, id, kind, turn_id, payload_json, created_at)
VALUES ('bot_iris', 1, 'item_card', 'decision_card', NULL,
    '{"kind":"decision_card","cardId":"card_done","taskId":"task_done","taskNumber":1}', 200);

INSERT INTO bot_delegated_answers (id, bot_id, task_id, task_number, run_id, question, answer,
    policy_reason, corrected, correction_text, corrected_at, created_at)
VALUES
    ('del_1', 'bot_iris', 'task_done', 1, 'run_done1', 'Run the tests?', 'yes', 'Routine', 0, NULL,
        NULL, 120),
    ('del_2', 'bot_iris', 'task_done', 1, 'run_done2', 'Which port?', '3000', 'Routine', 1,
        'Use 4000', 180, 170),
    -- Its run is not known.
    ('del_3', 'bot_iris', 'task_done', 1, NULL, 'Go on?', 'yes', 'Routine', 0, NULL, NULL, 165),
    ('del_4', 'bot_nova', 'task_no_runs', 4, 'run_gone', 'Go on?', 'yes', 'Routine', 0, NULL, NULL,
        165);

INSERT INTO bot_delivery_proofs (id, bot_id, task_id, task_number, run_id, card_id, title,
    elapsed_ms, additions, deletions, summary_json, criteria_json, checks_json, media_json,
    preview_json, files_json, total_files, pr_url, pr_label, terminal_core_id, terminal_address,
    created_at, updated_at)
VALUES
    ('proof_done', 'bot_iris', 'task_done', 1, 'run_done2', 'card_done', 'Fix the login page', 100,
        12, 3, '["Fixed the button","Changed 4 files (+12 -3)"]',
        '[{"id":"c1","text":"The button works","status":"verified","note":"Clicked it"},
          {"id":"c2","text":"Tests pass","status":"failed","note":"One is red"},
          {"id":"c3","text":"Docs","status":"pending"}]',
        '["Changes captured"]', '[]', '{"state":"unavailable"}',
        '[{"path":"src/login.ts","status":"modified","add":10,"del":3,"diff":"@@ -1 +1 @@\n-a\n+b\n"},
          {"path":"new.md","status":"added","add":2,"del":0,"diff":"@@ -0,0 +1,2 @@\n+x\n+y\n"},
          {"path":"logo.png","status":"binary","add":0,"del":0,"binary":true},
          {"path":"lock.json","status":"oversized","add":0,"del":0,"oversized":true}]',
        4, 'https://example.test/pr/7', '#7', 'core', 't2', 200, 200),
    ('proof_review1', 'bot_iris', 'task_review', 3, 'run_review1', NULL, 't', 100, 1, 0,
        '["First"]', '[]', '[]', '[]', '{"state":"unavailable"}', '[]', 0, NULL, NULL, NULL, NULL,
        200, 200),
    ('proof_review2', 'bot_iris', 'task_review', 3, 'run_review2', 'card_review2', 't', 100, 1, 0,
        '["Second"]', '[{"id":"c1","text":"It is dark","status":"pending"}]', '[]',
        '[{"id":"m1","kind":"screenshot","label":"Dark"}]',
        '{"state":"ready","title":"App","targetUrl":"http://127.0.0.1:3000/"}', '[]', 0, NULL, NULL,
        NULL, NULL, 400, 400),
    ('proof_first', 'bot_nova', 'task_proofs', 3, 'run_proofs', NULL, 't', 100, 0, 0, 'no json',
        'null', '', '', '', '[{"path":"a"},{"path":"a"}]', 2, NULL, NULL, NULL, NULL, 200, 200),
    ('proof_second', 'bot_nova', 'task_proofs', 3, 'run_proofs', NULL, 't', 100, -5, 0, '{"a":1}',
        '[]', '', '', '[]', '[{"path":"b","add":"many","del":1}]', 1, NULL, NULL, NULL, NULL, 300,
        300),
    ('proof_alone', 'bot_nova', 'task_proofs', 3, NULL, NULL, 't', 100, 0, 0, '["Alone"]', '[]', '',
        '', '', 'no json', 9, NULL, NULL, NULL, NULL, 400, 400);
