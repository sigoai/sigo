
CREATE TABLE bot_result_branches (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    branch TEXT,
    problem TEXT,
    CHECK ((branch IS NULL) != (problem IS NULL))
);

ALTER TABLE bot_terminal_loans ADD COLUMN conversation_id TEXT;
