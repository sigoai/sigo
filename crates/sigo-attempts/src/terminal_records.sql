-- A terminal belongs to the work. Its origin is in its address and its
-- current supervisor is the Task's assignee. Preserve the first baseline.
ALTER TABLE attempt_terminals ADD COLUMN title TEXT;
ALTER TABLE attempt_terminals ADD COLUMN directory TEXT;
ALTER TABLE attempt_terminals ADD COLUMN device_label TEXT;
ALTER TABLE attempt_terminals ADD COLUMN attached_at INTEGER;
ALTER TABLE attempt_terminals ADD COLUMN drafted INTEGER CHECK (drafted IN (0, 1));
ALTER TABLE attempt_terminals ADD COLUMN agent TEXT CHECK (agent IN ('busy', 'has_unsent_text', 'waits'));
ALTER TABLE attempt_terminals ADD COLUMN given_version INTEGER;
ALTER TABLE attempt_terminals ADD COLUMN given_at INTEGER;
ALTER TABLE attempt_terminals ADD COLUMN released_at INTEGER;
ALTER TABLE attempt_terminals ADD COLUMN conversation_id TEXT;

UPDATE attempt_terminals AS terminal
SET (conversation_id, attached_at, given_version, given_at, title, directory, device_label, drafted, agent) = (
    SELECT conversation_id, created_at, requirements_version, started_at, '', '', '', 1, 'busy'
    FROM attempt_history AS history
    WHERE history.task_id = terminal.task_id AND history.terminal = terminal.terminal AND conversation_id IS NOT NULL
    ORDER BY position DESC LIMIT 1
)
WHERE EXISTS (
    SELECT 1 FROM attempt_history AS history
    WHERE history.task_id = terminal.task_id AND history.terminal = terminal.terminal
      AND history.conversation_id IS NOT NULL
);

INSERT INTO attempt_terminals (
    task_id, terminal, hold, title, directory, device_label, attached_at, drafted, agent,
    given_version, given_at, released_at, conversation_id
)
SELECT task_id, terminal, CASE WHEN ended_at IS NULL THEN 'held' ELSE 'let_go' END,
    title, directory, lent_on, lent_at, drafted, agent, given_version, given_at, ended_at, conversation_id
FROM attempt_terminal_loans WHERE true
ON CONFLICT (task_id, terminal) DO UPDATE SET
    title = excluded.title, directory = excluded.directory, device_label = excluded.device_label,
    attached_at = excluded.attached_at, drafted = excluded.drafted, agent = excluded.agent,
    given_version = excluded.given_version, given_at = excluded.given_at, released_at = excluded.released_at,
    conversation_id = COALESCE(excluded.conversation_id, attempt_terminals.conversation_id);

DROP TABLE attempt_terminal_loans;
ALTER TABLE attempt_history DROP COLUMN conversation_id;
