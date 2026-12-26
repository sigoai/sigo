-- What the tables from before ADR-0103 held, row by row and whole, for what has no other place now.
CREATE TABLE bot_earlier_records (
    kind TEXT NOT NULL CHECK (kind IN ('task', 'run', 'answer', 'proof')),
    id TEXT NOT NULL,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    task_id TEXT NOT NULL,
    record TEXT NOT NULL,
    PRIMARY KEY (kind, id)
);

CREATE INDEX bot_earlier_records_bot_idx ON bot_earlier_records (bot_id);

-- Changes that Sigo kept as text, before it took snapshots with Git.
CREATE TABLE bot_delivery_patches (
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    patch TEXT NOT NULL,
    PRIMARY KEY (attempt_id, path)
);

-- The Live Preview that came with a result.
CREATE TABLE bot_delivery_previews (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    preview TEXT NOT NULL
);

