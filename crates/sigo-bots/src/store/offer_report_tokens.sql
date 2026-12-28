
CREATE TABLE bot_offered_report_tokens (
    token_hash TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE
);

CREATE INDEX bot_offered_report_tokens_attempt_idx ON bot_offered_report_tokens (attempt_id);
