-- The agent's own conversation of an Attempt, to read what it did once its terminal is gone.
CREATE TABLE attempt_conversations (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    agent TEXT NOT NULL,
    conversation_id TEXT NOT NULL
);
