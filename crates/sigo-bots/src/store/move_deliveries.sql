-- The tasks namespace creates its tables before bots migrations run. Copy the entire
-- evidence, including results still being checked, before removing the old tables.
INSERT INTO task_delivery_evidence (id, task_id, attempt_id, summary, captured_at, changes, commands, checks)
SELECT evidence.id, attempt.task_id, evidence.attempt_id, evidence.summary, evidence.captured_at,
    evidence.changes, evidence.commands, evidence.checks
FROM bot_delivery_evidence evidence JOIN bot_attempts attempt ON attempt.id = evidence.attempt_id;

INSERT INTO task_delivery_patches (attempt_id, path, patch)
SELECT attempt_id, path, patch FROM bot_delivery_patches;
INSERT INTO task_delivery_previews (attempt_id, preview)
SELECT attempt_id, preview FROM bot_delivery_previews;
INSERT INTO task_delivery_revisions (task_id, number, attempt_id, review, presented_at, answered_at)
SELECT task_id, number, attempt_id, review, presented_at, answered_at FROM bot_delivery_revisions;

DROP TABLE bot_delivery_patches;
DROP TABLE bot_delivery_previews;
DROP TABLE bot_delivery_evidence;
DROP TABLE bot_delivery_revisions;
