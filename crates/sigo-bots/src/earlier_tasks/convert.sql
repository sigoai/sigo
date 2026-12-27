-- Turns Bot tasks, runs, proofs and delegated answers into Local Tasks with their Attempts.
--
-- Reads `bot_tasks`, `bot_runs`, `bot_delegated_answers` and `bot_delivery_proofs`: the stored tables
-- in migration 11, and TEMP tables when an older cloud snapshot is imported. A damaged value never
-- stops the conversion; the whole row is in `bot_earlier_records`.

CREATE TEMP TABLE earlier_now AS
    SELECT CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) AS ms;

CREATE TEMP TABLE earlier_tasks AS
SELECT id, bot_id, number, status, attempt_count, created_at, updated_at,
    COALESCE(completed_at, updated_at) AS closed_at,
    CASE status WHEN 'done' THEN 'accepted' WHEN 'canceled' THEN 'canceled' ELSE 'open' END
        AS outcome,
    CASE WHEN json_valid(acceptance_criteria_json) THEN
        CASE WHEN json_type(acceptance_criteria_json) = 'array'
            THEN acceptance_criteria_json ELSE '[]' END
        ELSE '[]' END AS criteria,
    title,
    CASE WHEN COALESCE(pr_url, '') = '' THEN ''
        ELSE 'Pull request: ' || COALESCE(NULLIF(pr_label, '') || ' ', '') || pr_url END AS pull_request
FROM bot_tasks
WHERE bot_id IN (SELECT id FROM bot_bots);

CREATE UNIQUE INDEX earlier_tasks_idx ON earlier_tasks (id);

CREATE TEMP TABLE earlier_results AS
SELECT proof.id AS proof_id, proof.task_id, proof.created_at, proof.additions, proof.deletions,
    proof.total_files, proof.terminal_core_id, proof.terminal_address, proof.preview_json,
    proof.summary_json,
    -- The first proof of a run belongs to it. Every other one becomes a result of its own.
    CASE WHEN proof.run_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM bot_runs run
                WHERE run.id = proof.run_id AND run.task_id != proof.task_id)
            AND row_number() OVER (
                PARTITION BY proof.run_id ORDER BY proof.created_at, proof.id) = 1
        THEN proof.run_id ELSE proof.id END AS attempt_id,
    CASE WHEN COALESCE(proof.pr_url, '') = '' THEN ''
        ELSE 'Pull request: ' || COALESCE(NULLIF(proof.pr_label, '') || ' ', '') || proof.pr_url END
        AS pull_request,
    CASE WHEN json_valid(proof.criteria_json) THEN
        CASE WHEN json_type(proof.criteria_json) = 'array' THEN proof.criteria_json ELSE '[]' END
        ELSE '[]' END AS criteria,
    CASE WHEN json_valid(proof.files_json) THEN
        CASE WHEN json_type(proof.files_json) = 'array' THEN proof.files_json END
        END AS files,
    COALESCE(
        (SELECT id FROM bot_decision_cards WHERE id = proof.card_id AND scope_id = task.bot_id),
        (SELECT card.id FROM bot_decision_cards card
            WHERE card.scope_id = task.bot_id AND card.kind = 'delivery'
                AND CASE WHEN json_valid(card.payload_json)
                    THEN json_extract(card.payload_json, '$.proofId') END = proof.id
            ORDER BY card.created_at DESC LIMIT 1)
    ) AS card_id
FROM bot_delivery_proofs proof
JOIN earlier_tasks task ON task.id = proof.task_id;

CREATE UNIQUE INDEX earlier_results_idx ON earlier_results (attempt_id);

-- A list of files counts only as a whole: every entry has a path of its own.
UPDATE earlier_results SET files = NULL
WHERE files IS NOT NULL AND (
    EXISTS (SELECT 1 FROM json_each(earlier_results.files) file
        WHERE file.type != 'object'
            OR CASE WHEN file.type = 'object' THEN
                COALESCE(json_type(file.value, '$.path') != 'text', 1)
                OR COALESCE(json_type(file.value, '$.diff') NOT IN ('text', 'null'), 0) END)
    OR (SELECT COUNT(*) != COUNT(DISTINCT json_extract(file.value, '$.path'))
        FROM json_each(earlier_results.files) file WHERE file.type = 'object')
);

INSERT OR REPLACE INTO bot_earlier_records (kind, id, bot_id, task_id, record)
SELECT 'task', id, bot_id, id, json_object(
    'id', id, 'bot_id', bot_id, 'number', number, 'title', title, 'source', source,
    'acceptance_criteria_json', acceptance_criteria_json, 'status', status,
    'waiting_reason', waiting_reason, 'attempt_count', attempt_count, 'retry_count', retry_count,
    'max_retries', max_retries, 'active_core_id', active_core_id,
    'active_terminal_address', active_terminal_address, 'active_space_id', active_space_id,
    'pr_url', pr_url, 'pr_label', pr_label, 'read', read, 'created_at', created_at,
    'updated_at', updated_at, 'completed_at', completed_at)
FROM bot_tasks WHERE bot_id IN (SELECT id FROM bot_bots);

INSERT OR REPLACE INTO bot_earlier_records (kind, id, bot_id, task_id, record)
SELECT 'run', id, bot_id, task_id, json_object(
    'id', id, 'task_id', task_id, 'bot_id', bot_id, 'attempt', attempt, 'status', status,
    'core_id', core_id, 'terminal_address', terminal_address, 'space_id', space_id,
    'worktree_path', worktree_path, 'repo_root', repo_root, 'branch', branch, 'command', command,
    'started_at', started_at, 'finished_at', finished_at, 'exit_summary', exit_summary,
    'last_prompt_key', last_prompt_key)
FROM bot_runs WHERE bot_id IN (SELECT id FROM bot_bots);

INSERT OR REPLACE INTO bot_earlier_records (kind, id, bot_id, task_id, record)
SELECT 'answer', id, bot_id, task_id, json_object(
    'id', id, 'bot_id', bot_id, 'task_id', task_id, 'task_number', task_number, 'run_id', run_id,
    'question', question, 'answer', answer, 'policy_reason', policy_reason,
    'corrected', corrected, 'correction_text', correction_text, 'corrected_at', corrected_at,
    'created_at', created_at)
FROM bot_delegated_answers WHERE bot_id IN (SELECT id FROM bot_bots);

INSERT OR REPLACE INTO bot_earlier_records (kind, id, bot_id, task_id, record)
SELECT 'proof', proof.id, proof.bot_id, proof.task_id, json_object(
    'id', proof.id, 'bot_id', proof.bot_id, 'task_id', proof.task_id,
    'task_number', proof.task_number, 'run_id', proof.run_id, 'card_id', proof.card_id,
    'title', proof.title, 'elapsed_ms', proof.elapsed_ms, 'additions', proof.additions,
    'deletions', proof.deletions, 'summary_json', proof.summary_json,
    'criteria_json', proof.criteria_json, 'checks_json', proof.checks_json,
    'media_json', proof.media_json, 'preview_json', proof.preview_json,
    -- The lines themselves move to `bot_delivery_patches`, when all of them can.
    'files_json', CASE WHEN result.files IS NULL THEN proof.files_json ELSE (
        SELECT json_group_array(json_remove(file.value, '$.diff')) FROM json_each(result.files) file
    ) END,
    'total_files', proof.total_files, 'pr_url', proof.pr_url, 'pr_label', proof.pr_label,
    'terminal_core_id', proof.terminal_core_id, 'terminal_address', proof.terminal_address,
    'terminal_space_id', proof.terminal_space_id, 'created_at', proof.created_at,
    'updated_at', proof.updated_at)
FROM bot_delivery_proofs proof
LEFT JOIN earlier_results result ON result.proof_id = proof.id
WHERE proof.bot_id IN (SELECT id FROM bot_bots);

-- `state` is how it ended; `cut` marks a run that was still at work.
CREATE TEMP TABLE earlier_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    state TEXT NOT NULL,
    cut INTEGER NOT NULL DEFAULT 0,
    number INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL,
    core_id TEXT,
    terminal TEXT,
    worktree TEXT,
    repository TEXT,
    summary TEXT,
    position INTEGER,
    last INTEGER,
    revision INTEGER,
    review TEXT,
    origin TEXT,
    question TEXT
);

INSERT INTO earlier_attempts (id, task_id, state, cut, number, started_at, ended_at, core_id,
    terminal, worktree, repository, summary)
SELECT run.id, run.task_id,
    CASE run.status WHEN 'succeeded' THEN 'delivered' WHEN 'canceled' THEN 'canceled'
        ELSE 'lost' END,
    run.status NOT IN ('succeeded', 'failed', 'canceled'),
    run.attempt, run.started_at,
    CASE WHEN run.status IN ('succeeded', 'failed', 'canceled')
        THEN COALESCE(run.finished_at, run.started_at) ELSE (SELECT ms FROM earlier_now) END,
    NULLIF(run.core_id, ''), NULLIF(run.terminal_address, ''), NULLIF(run.worktree_path, ''),
    NULLIF(run.repo_root, ''), run.exit_summary
FROM bot_runs run JOIN earlier_tasks task ON task.id = run.task_id;

UPDATE earlier_attempts SET state = 'delivered', cut = 0, ended_at = result.created_at
FROM earlier_results result
WHERE result.attempt_id = earlier_attempts.id AND earlier_attempts.state != 'delivered';

INSERT INTO earlier_attempts (id, task_id, state, started_at, ended_at, core_id, terminal)
SELECT attempt_id, task_id, 'delivered', created_at, created_at, NULLIF(terminal_core_id, ''),
    NULLIF(terminal_address, '')
FROM earlier_results WHERE attempt_id NOT IN (SELECT id FROM earlier_attempts);

-- An accepted Task has a result.
INSERT INTO earlier_attempts (id, task_id, state, started_at, ended_at)
SELECT task.id || '-earlier', task.id, 'delivered',
    MAX(task.closed_at, COALESCE((SELECT MAX(started_at) FROM earlier_attempts
        WHERE task_id = task.id), 0)),
    task.closed_at
FROM earlier_tasks task
WHERE task.outcome = 'accepted' AND NOT EXISTS (
    SELECT 1 FROM earlier_attempts WHERE task_id = task.id AND state = 'delivered');

-- Work of which nothing but the Task is left, as in a cloud snapshot, which has no runs.
INSERT INTO earlier_attempts (id, task_id, state, started_at, ended_at)
SELECT task.id || '-earlier', task.id,
    CASE task.outcome WHEN 'canceled' THEN 'canceled' ELSE 'lost' END,
    MAX(task.updated_at, COALESCE((SELECT MAX(started_at) FROM earlier_attempts
        WHERE task_id = task.id), 0)),
    task.updated_at
FROM earlier_tasks task
WHERE task.outcome != 'accepted' AND CASE
    WHEN NOT EXISTS (SELECT 1 FROM earlier_attempts WHERE task_id = task.id) THEN
        task.status = 'failed' OR task.attempt_count > 0
        OR task.id IN (SELECT task_id FROM bot_delegated_answers)
    WHEN task.status = 'failed' THEN 'lost' != (
        SELECT state FROM earlier_attempts WHERE task_id = task.id
        ORDER BY started_at DESC, number DESC, id DESC LIMIT 1)
    ELSE task.status IN ('in_progress', 'waiting') AND task.attempt_count > (
        SELECT COUNT(*) FROM earlier_attempts WHERE task_id = task.id)
    END;

UPDATE earlier_attempts SET position = placed.position, last = placed.last
FROM (SELECT id,
        row_number() OVER (PARTITION BY task_id ORDER BY started_at, number, id) - 1 AS position,
        row_number() OVER (PARTITION BY task_id
            ORDER BY started_at DESC, number DESC, id DESC) = 1 AS last
    FROM earlier_attempts) placed
WHERE placed.id = earlier_attempts.id;

UPDATE earlier_attempts SET revision = numbered.number
FROM (SELECT id, row_number() OVER (PARTITION BY task_id ORDER BY position) AS number
    FROM earlier_attempts WHERE state = 'delivered') numbered
WHERE numbered.id = earlier_attempts.id;

-- What the owner said about each result, on its card.
CREATE TEMP TABLE earlier_reviews AS
SELECT result.attempt_id, card.settled_at,
    json_extract(card.answer_json, '$.decision') AS decision,
    json_extract(card.answer_json, '$.note') AS note
FROM earlier_results result JOIN bot_decision_cards card ON card.id = result.card_id
WHERE card.status = 'answered' AND json_valid(card.answer_json);

UPDATE earlier_attempts AS attempt SET review = (
    SELECT CASE
        WHEN task.outcome = 'accepted' AND attempt.revision = latest.number THEN '"accepted"'
        WHEN (SELECT decision FROM earlier_reviews WHERE attempt_id = attempt.id)
            = 'request_changes' THEN '"changes_requested"'
        WHEN attempt.revision < latest.number
            THEN json_object('superseded', json_object('by', attempt.revision + 1))
        WHEN task.outcome = 'canceled' THEN '"expired"'
        WHEN NOT attempt.last THEN '"changes_requested"'
        ELSE '"open"' END
    FROM earlier_tasks task, (SELECT MAX(revision) AS number FROM earlier_attempts
        WHERE task_id = attempt.task_id) latest
    WHERE task.id = attempt.task_id)
WHERE state = 'delivered';

UPDATE earlier_attempts AS attempt SET origin = COALESCE((
    SELECT CASE
        WHEN before.state = 'lost' THEN '"restarted"'
        WHEN before.review = '"changes_requested"'
            THEN json_object('changes_requested', before.revision)
        ELSE '"dispatched"' END
    FROM earlier_attempts before
    WHERE before.task_id = attempt.task_id AND before.position = attempt.position - 1),
    '"dispatched"');

-- The owner told the Bot what to try after this failure.
UPDATE earlier_attempts SET question = 'answered'
WHERE state = 'lost' AND NOT last AND id IN (
    SELECT json_extract(payload_json, '$.runId') FROM bot_decision_cards
    WHERE kind = 'error' AND status = 'answered'
        AND json_valid(payload_json) AND json_valid(answer_json)
        AND json_extract(answer_json, '$.decision') = 'retry_direction');

-- A Bot starts work again once by itself. After that, only its owner can move the Task on.
UPDATE earlier_attempts AS attempt SET question = 'open'
WHERE state = 'lost' AND last
    AND task_id IN (SELECT id FROM earlier_tasks WHERE outcome = 'open')
    AND (NOT cut OR EXISTS (
        SELECT 1 FROM earlier_attempts other
        WHERE other.task_id = attempt.task_id AND other.origin = '"restarted"'
            AND other.position > COALESCE((SELECT MAX(position) FROM earlier_attempts answered
                WHERE answered.task_id = attempt.task_id AND answered.question = 'answered'), -1)));

-- Every text that must be one line: `kind` and `id` say of what, `place` where in its list.
CREATE TEMP TABLE earlier_lines AS
SELECT 'title' AS kind, id, 0 AS place, title AS text, NULL AS status, NULL AS note
FROM earlier_tasks
UNION ALL
SELECT 'item', task.id, item.key, CAST(CASE WHEN item.type = 'object'
    THEN json_extract(item.value, '$.text') ELSE item.atom END AS TEXT), NULL, NULL
FROM earlier_tasks task, json_each(task.criteria) item
UNION ALL
SELECT 'check', result.attempt_id, item.key, CAST(CASE WHEN item.type = 'object'
    THEN json_extract(item.value, '$.text') ELSE item.atom END AS TEXT),
    CASE WHEN item.type = 'object' THEN json_extract(item.value, '$.status') END,
    CASE WHEN item.type = 'object' THEN CAST(json_extract(item.value, '$.note') AS TEXT) END
FROM earlier_results result, json_each(result.criteria) item;

-- Control characters become spaces, then the white space around the text goes.
UPDATE earlier_lines SET text = trim(clean.text, char(32, 160, 5760, 8192, 8193, 8194, 8195, 8196,
    8197, 8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288))
FROM (
    WITH RECURSIVE clean (line, text, code) AS (
        SELECT rowid, substr(text, 1, 20000), 1 FROM earlier_lines
        UNION ALL
        SELECT line, replace(text, char(code), ' '), CASE code WHEN 31 THEN 127 ELSE code + 1 END
        FROM clean WHERE code < 160
    )
    SELECT line, text FROM clean WHERE code = 160
) clean
WHERE clean.line = earlier_lines.rowid;

DELETE FROM earlier_lines WHERE kind != 'title' AND COALESCE(text, '') = '';

INSERT INTO task_tasks (id, created_by_bot, requirements_version, presented_revision, outcome,
    accepted_revision, created_at, updated_at, closed_at)
SELECT task.id, task.bot_id, 1, latest.revision, task.outcome,
    CASE task.outcome WHEN 'accepted' THEN latest.revision END, task.created_at, task.updated_at,
    CASE task.outcome WHEN 'open' THEN NULL ELSE task.closed_at END
FROM earlier_tasks task
LEFT JOIN (SELECT task_id, MAX(revision) AS revision FROM earlier_attempts GROUP BY task_id) latest
    ON latest.task_id = task.id;

INSERT INTO task_requirements (task_id, version, title, description, created_at)
SELECT task.id, 1,
    COALESCE((SELECT NULLIF(trim(substr(text, 1, 200)), '') FROM earlier_lines
        WHERE kind = 'title' AND id = task.id), 'Task #' || task.number),
    trim(substr(task.pull_request || CASE WHEN task.pull_request = '' THEN ''
        ELSE char(10, 10) END || COALESCE((
            SELECT group_concat('- [ ] ' || text, char(10)) FROM (
                SELECT text FROM earlier_lines WHERE kind = 'item' AND id = task.id ORDER BY place
            )), ''), 1, 20000), char(10, 32)),
    task.created_at
FROM earlier_tasks task;

INSERT INTO bot_task_work (task_id, bot_id, created_at, updated_at)
SELECT id, bot_id, created_at, updated_at FROM earlier_tasks;

INSERT INTO bot_attempts (id, task_id, position, terminal, origin, requirements_version, directory,
    status, ending, failure_question, created_at, started_at, ended_at, placed)
SELECT id, task_id, position, json_object('bot', id), origin, 1,
    CASE WHEN repository IS NOT NULL
            THEN json_object('new_worktree', json_object('repository', repository))
        WHEN worktree IS NOT NULL THEN json_object('named', worktree) END,
    'ended',
    CASE state WHEN 'delivered' THEN json_object('delivered', id || '-evidence')
        WHEN 'canceled' THEN '"canceled"' ELSE '{"lost":"terminal_gone"}' END,
    question, started_at, started_at, ended_at, 1
FROM earlier_attempts;

INSERT INTO bot_attempt_launches (attempt_id, core_id, directory, terminal_id)
SELECT id, core_id, COALESCE(worktree, repository, ''), terminal
FROM earlier_attempts WHERE core_id IS NOT NULL;

INSERT INTO bot_attempt_baselines (attempt_id, baseline)
SELECT id, json_object('not_taken', json_object('why',
    'This work began before Sigo recorded where work starts.'))
FROM earlier_attempts WHERE core_id IS NOT NULL;

INSERT INTO bot_task_terminals (task_id, terminal, hold)
SELECT attempt.task_id, json_object('bot', attempt.id),
    CASE WHEN task.outcome = 'open' AND attempt.last AND attempt.state != 'canceled'
        THEN 'held' ELSE 'let_go' END
FROM earlier_attempts attempt JOIN earlier_tasks task ON task.id = attempt.task_id;

INSERT INTO bot_attempt_feedback (attempt_id, feedback)
SELECT attempt.id, review.note
FROM earlier_attempts attempt
JOIN earlier_attempts before
    ON before.task_id = attempt.task_id AND before.position = attempt.position - 1
JOIN earlier_reviews review ON review.attempt_id = before.id
WHERE attempt.origin LIKE '{"changes_requested"%' AND typeof(review.note) = 'text'
    AND trim(review.note) != '';

INSERT INTO bot_delivery_evidence (id, attempt_id, summary, captured_at, changes, commands, checks)
SELECT attempt.id || '-evidence', attempt.id,
    CASE WHEN result.attempt_id IS NULL THEN COALESCE(attempt.summary, '') ELSE
        trim(CASE WHEN json_valid(result.summary_json) THEN
            CASE WHEN json_type(result.summary_json) = 'array' THEN COALESCE((
                SELECT group_concat(line.atom, char(10)) FROM json_each(result.summary_json) line), '')
            ELSE result.summary_json END
        ELSE result.summary_json END || char(10) || result.pull_request, char(10, 32)) END,
    attempt.ended_at,
    CASE WHEN result.files IS NOT NULL THEN json_object('captured', json_object(
        'base', '',
        'end', json_object('repository', COALESCE(attempt.repository, attempt.worktree, ''),
            'commit', '', 'tree', '', 'head', NULL, 'left_out', json_array()),
        'files', json((SELECT json_group_array(json_object(
                'path', json_extract(file.value, '$.path'),
                'previous_path', NULL,
                'kind', CASE json_extract(file.value, '$.status') WHEN 'added' THEN 'added'
                    WHEN 'deleted' THEN 'deleted' WHEN 'renamed' THEN 'renamed'
                    ELSE 'modified' END,
                'lines', json(CASE WHEN json_type(file.value, '$.add') = 'integer'
                        AND json_type(file.value, '$.del') = 'integer'
                        AND json_extract(file.value, '$.add') BETWEEN 0 AND 4294967295
                        AND json_extract(file.value, '$.del') BETWEEN 0 AND 4294967295
                        AND COALESCE(json_extract(file.value, '$.status'), '')
                            NOT IN ('binary', 'oversized')
                    THEN json_array(json_extract(file.value, '$.add'),
                        json_extract(file.value, '$.del'))
                    ELSE 'null' END)))
            FROM json_each(result.files) file)),
        'total_files', MAX(result.total_files, json_array_length(result.files)),
        'added', MAX(result.additions, 0), 'removed', MAX(result.deletions, 0)))
    ELSE json_object('not_captured', json_object('why', CASE WHEN result.attempt_id IS NULL
        THEN 'Sigo recorded no changed files for this result.'
        ELSE 'The list of changed files of this result is damaged.' END)) END,
    json_object('not_read', json_object('why', 'This was reported before Sigo read commands.')),
    COALESCE((SELECT json_group_array(json_object(
        'item', text,
        'finding', json(CASE status WHEN 'failed' THEN '{"not_met":{"basis":null}}'
            ELSE '"not_verified"' END),
        'note', CASE status
            WHEN 'verified' THEN 'Marked as verified before Sigo recorded what shows it.'
                || COALESCE(' ' || note, '')
            ELSE COALESCE(note, '') END))
        FROM (SELECT * FROM earlier_lines WHERE kind = 'check' AND id = attempt.id ORDER BY place)
    ), '[]')
FROM earlier_attempts attempt LEFT JOIN earlier_results result ON result.attempt_id = attempt.id
WHERE attempt.state = 'delivered';

INSERT INTO bot_delivery_patches (attempt_id, path, patch)
SELECT result.attempt_id, json_extract(file.value, '$.path'), json_extract(file.value, '$.diff')
FROM earlier_results result, json_each(result.files) file
WHERE result.files IS NOT NULL AND json_type(file.value, '$.diff') = 'text';

INSERT INTO bot_delivery_previews (attempt_id, preview)
SELECT attempt_id, preview_json FROM earlier_results
WHERE CASE WHEN json_valid(preview_json) THEN CASE WHEN json_type(preview_json) = 'object'
    THEN COALESCE(json_extract(preview_json, '$.targetUrl'), '') != '' END END;

INSERT INTO bot_delivery_revisions (task_id, number, attempt_id, review, presented_at, answered_at)
SELECT attempt.task_id, attempt.revision, attempt.id, attempt.review, attempt.ended_at,
    CASE attempt.review
        WHEN '"accepted"' THEN task.closed_at
        WHEN '"changes_requested"' THEN review.settled_at END
FROM earlier_attempts attempt
JOIN earlier_tasks task ON task.id = attempt.task_id
LEFT JOIN earlier_reviews review ON review.attempt_id = attempt.id
WHERE attempt.state = 'delivered';

-- Each answer goes to the Attempt of its run, or else to the last one that had begun.
CREATE TEMP TABLE earlier_answers AS
SELECT answer.*, row_number() OVER (PARTITION BY answer.task_id
        ORDER BY answer.created_at, answer.id) - 1 AS position,
    COALESCE(
        (SELECT id FROM earlier_attempts WHERE id = answer.run_id AND task_id = answer.task_id),
        (SELECT id FROM earlier_attempts
            WHERE task_id = answer.task_id AND started_at <= answer.created_at
            ORDER BY position DESC LIMIT 1),
        (SELECT id FROM earlier_attempts WHERE task_id = answer.task_id ORDER BY position LIMIT 1)
    ) AS attempt_id
FROM bot_delegated_answers answer JOIN earlier_tasks task ON task.id = answer.task_id;

INSERT INTO bot_attempt_requests (task_id, id, position, attempt_id, asked_of, status, created_at)
SELECT task_id, id, position, attempt_id, 'bot',
    CASE WHEN corrected THEN 'corrected' ELSE 'answered' END, created_at
FROM earlier_answers;

INSERT INTO bot_attempt_asked (task_id, request_id, attempt_id, chat_id, asked, answer, answered_at,
    correction, corrected_at, asked_at)
SELECT task_id, id, attempt_id, '', json_object('kind', 'question', 'about', '', 'command', '',
        'files', json_array(), 'questions', json_array(json_object('id', '', 'text', question,
            'several', json('false'), 'options', json_array(), 'own_words', json('true'))),
        'cut', json('false')),
    answer, created_at, CASE WHEN corrected THEN COALESCE(correction_text, '') END,
    CASE WHEN corrected THEN corrected_at END, created_at
FROM earlier_answers;

-- What startup does for any lost Attempt.
INSERT INTO bot_attempt_effects (task_id, effect, created_at)
SELECT attempt.task_id, json_object('wake_bot', json_object('attempt_ended', attempt.id)), now.ms
FROM earlier_attempts attempt, earlier_now now
WHERE attempt.cut AND attempt.last
    AND attempt.task_id IN (SELECT id FROM earlier_tasks WHERE outcome = 'open')
ORDER BY attempt.started_at, attempt.id;

INSERT INTO bot_attempt_effects (task_id, effect, created_at)
SELECT attempt.task_id, json_object('ask_owner', json_object('failure', attempt.id)), now.ms
FROM earlier_attempts attempt, earlier_now now
WHERE attempt.cut AND attempt.question = 'open'
ORDER BY attempt.started_at, attempt.id;

-- The Local Task asks its owner now. A card that a turn waits for is about a call of the Bot itself.
UPDATE bot_decision_cards SET status = 'superseded', version = version + 1,
    stale_reason = CASE WHEN kind IN ('delivery', 'error') THEN 'Moved to the card of its Task'
        ELSE 'The agent that asked does not wait any more' END,
    updated_at = (SELECT ms FROM earlier_now), settled_at = (SELECT ms FROM earlier_now)
WHERE status = 'pending' AND kind IN ('question', 'guardrail', 'delivery', 'error')
    AND CASE WHEN json_valid(payload_json) THEN json_extract(payload_json, '$.taskId') END
        IN (SELECT id FROM earlier_tasks)
    AND id NOT IN (SELECT parked_card_id FROM bot_turns
        WHERE status = 'parked_decision' AND parked_card_id IS NOT NULL);

UPDATE bot_bots SET
    needs_you_count = (
        SELECT COUNT(*) FROM bot_decision_cards
        WHERE scope_id = bot_bots.id AND status = 'pending' AND kind != 'setting'
    ) + (
        SELECT COUNT(*) FROM bot_task_work work JOIN bot_delivery_revisions revision USING (task_id)
        WHERE work.bot_id = bot_bots.id AND revision.review = '"open"'
    ) + (
        SELECT COUNT(*) FROM bot_task_work work JOIN bot_attempts attempt USING (task_id)
        WHERE work.bot_id = bot_bots.id AND attempt.failure_question = 'open'
    ) + (
        SELECT COUNT(*) FROM bot_task_work work JOIN bot_attempt_requests request USING (task_id)
        WHERE work.bot_id = bot_bots.id AND request.status = 'open' AND request.asked_of != 'bot'
    ),
    in_progress_count = (
        SELECT COUNT(*) FROM bot_task_work work JOIN bot_attempts attempt USING (task_id)
        WHERE work.bot_id = bot_bots.id AND attempt.ended_at IS NULL
    )
WHERE id IN (SELECT bot_id FROM earlier_tasks);

DROP TABLE earlier_answers;
DROP TABLE earlier_lines;
DROP TABLE earlier_reviews;
DROP TABLE earlier_attempts;
DROP TABLE earlier_results;
DROP TABLE earlier_tasks;
DROP TABLE earlier_now;
