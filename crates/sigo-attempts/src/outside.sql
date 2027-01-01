-- An agent can work outside of a terminal (ADR-0132). Then the Attempt has a directory instead.
DROP INDEX attempt_unfinished_terminal_idx;
ALTER TABLE attempt_history ADD COLUMN in_terminal TEXT;
UPDATE attempt_history SET in_terminal = terminal;
ALTER TABLE attempt_history DROP COLUMN terminal;
ALTER TABLE attempt_history RENAME COLUMN in_terminal TO terminal;
ALTER TABLE attempt_history ADD COLUMN outside_directory TEXT
    CHECK ((terminal IS NULL) != (outside_directory IS NULL));
CREATE UNIQUE INDEX attempt_unfinished_terminal_idx
    ON attempt_history (terminal) WHERE ended_at IS NULL;

-- What Sigo has of a finished Workspace Attempt: the words of its agent, and what it saw itself. It
-- stays on this computer.
CREATE TABLE attempt_workspace_evidence (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    changes TEXT NOT NULL,
    commands TEXT NOT NULL
);
INSERT INTO attempt_workspace_evidence (attempt_id, summary, changes, commands)
SELECT a.id, r.summary,
    json_object('not_captured', json_object('why', 'Sigo did not record this work.')),
    json_object('not_read', json_object('why', 'Sigo did not record this work.'))
FROM attempt_workspace_requirements r
JOIN attempt_history a ON a.task_id = r.task_id AND a.requirements_version = r.version
WHERE r.summary IS NOT NULL AND json_type(a.ending, '$.delivered') IS NOT NULL;
ALTER TABLE attempt_workspace_requirements DROP COLUMN summary;
