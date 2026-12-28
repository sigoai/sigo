
CREATE TABLE bot_terminal_loans (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    terminal TEXT NOT NULL,
    title TEXT NOT NULL,
    directory TEXT NOT NULL,
    lent_on TEXT NOT NULL,
    lent_at INTEGER NOT NULL,
    drafted INTEGER NOT NULL CHECK (drafted IN (0, 1)),
    agent TEXT NOT NULL CHECK (agent IN ('busy', 'has_unsent_text', 'waits')),
    given_version INTEGER,
    given_at INTEGER,
    ended_at INTEGER,
    PRIMARY KEY (task_id, terminal)
);

CREATE UNIQUE INDEX bot_terminal_loans_held_idx
    ON bot_terminal_loans (terminal) WHERE ended_at IS NULL;

CREATE TABLE bot_lend_proposals (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    offer TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('open', 'lent', 'dismissed', 'replaced')),
    task_id TEXT,
    created_at INTEGER NOT NULL
);

CREATE INDEX bot_lend_proposals_bot_idx ON bot_lend_proposals (bot_id, created_at);
