-- Proposal links belong to the conversation that created the Task.
CREATE TABLE bot_task_proposals (
    task_id TEXT PRIMARY KEY REFERENCES task_tasks(id) ON DELETE CASCADE,
    proposal_id TEXT NOT NULL UNIQUE REFERENCES bot_decision_cards(id)
);
INSERT INTO bot_task_proposals (task_id, proposal_id)
SELECT task_id, proposal_id FROM bot_task_work WHERE proposal_id IS NOT NULL;

INSERT INTO attempt_work (task_id, created_at, updated_at)
SELECT task_id, created_at, updated_at FROM bot_task_work;
INSERT INTO attempt_history SELECT * FROM bot_attempts;
INSERT INTO attempt_terminals SELECT * FROM bot_task_terminals;
INSERT INTO attempt_inputs SELECT * FROM bot_attempt_inputs;
INSERT INTO attempt_effects SELECT * FROM bot_attempt_effects;
INSERT INTO attempt_requests SELECT * FROM bot_attempt_requests;
INSERT INTO attempt_asked SELECT * FROM bot_attempt_asked;
INSERT INTO attempt_launches SELECT * FROM bot_attempt_launches;
INSERT INTO attempt_report_tokens SELECT * FROM bot_attempt_report_tokens;
INSERT INTO attempt_offered_report_tokens SELECT * FROM bot_offered_report_tokens;
INSERT INTO attempt_baselines SELECT * FROM bot_attempt_baselines;
INSERT INTO attempt_feedback SELECT * FROM bot_attempt_feedback;
INSERT INTO attempt_kept_worktrees SELECT * FROM bot_kept_worktrees;
INSERT INTO attempt_terminal_loans SELECT * FROM bot_terminal_loans;
INSERT INTO attempt_result_branches SELECT * FROM bot_result_branches;
INSERT INTO attempt_message_waits SELECT * FROM bot_message_waits;

-- A completed effect can still be named by a stored input. Never reuse its ID.
DELETE FROM sqlite_sequence WHERE name = 'attempt_effects';
UPDATE sqlite_sequence SET name = 'attempt_effects' WHERE name = 'bot_attempt_effects';

DROP TRIGGER task_removes_work;
DROP TABLE bot_message_waits;
DROP TABLE bot_result_branches;
DROP TABLE bot_terminal_loans;
DROP TABLE bot_kept_worktrees;
DROP TABLE bot_attempt_feedback;
DROP TABLE bot_attempt_baselines;
DROP TABLE bot_offered_report_tokens;
DROP TABLE bot_attempt_report_tokens;
DROP TABLE bot_attempt_launches;
DROP TABLE bot_attempt_asked;
DROP TABLE bot_attempt_requests;
DROP TABLE bot_attempt_effects;
DROP TABLE bot_attempt_inputs;
DROP TABLE bot_task_terminals;
DROP TABLE bot_attempts;
DROP TABLE bot_task_work;

CREATE TRIGGER task_removes_work AFTER DELETE ON task_tasks
BEGIN
    DELETE FROM attempt_work WHERE task_id = OLD.id;
END;
