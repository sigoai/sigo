
CREATE TABLE bot_task_work (
    task_id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE INDEX bot_task_work_bot_idx ON bot_task_work (bot_id, created_at DESC);

CREATE TABLE bot_attempts (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    terminal TEXT NOT NULL,
    origin TEXT NOT NULL,
    requirements_version INTEGER NOT NULL,
    directory TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'ended')),
    ending TEXT,
    failure_question TEXT CHECK (failure_question IN ('open', 'answered', 'expired')),
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    ended_at INTEGER,
    UNIQUE (task_id, position),
    CHECK ((status = 'ended') = (ending IS NOT NULL)),
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

CREATE UNIQUE INDEX bot_attempts_unfinished_terminal_idx
    ON bot_attempts (terminal) WHERE ended_at IS NULL;

CREATE TABLE bot_task_terminals (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    terminal TEXT NOT NULL,
    hold TEXT NOT NULL CHECK (hold IN ('held', 'let_go')),
    PRIMARY KEY (task_id, terminal)
);

CREATE TABLE bot_attempt_requests (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('bot', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (status IN ('open', 'answered', 'expired')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE bot_delivery_revisions (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    review TEXT NOT NULL,
    presented_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, number)
);

CREATE TABLE bot_attempt_inputs (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE bot_attempt_effects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    effect TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE INDEX bot_attempt_effects_task_idx ON bot_attempt_effects (task_id, id);

CREATE TABLE bot_attempt_launches (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    core_id TEXT NOT NULL,
    directory TEXT NOT NULL
);

CREATE TABLE bot_attempt_report_tokens (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE
);

CREATE TABLE bot_delivery_evidence (
    id TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL UNIQUE REFERENCES bot_attempts(id) ON DELETE CASCADE,
    summary TEXT NOT NULL,
    captured_at INTEGER NOT NULL
);
