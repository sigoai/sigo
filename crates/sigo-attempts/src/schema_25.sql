CREATE TABLE attempt_work (
    task_id TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE attempt_history (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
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
    nudged INTEGER NOT NULL DEFAULT 0 CHECK (nudged IN (0, 1)),
    placed INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0, 1)),
    limit_resets_at INTEGER,
    limit_since INTEGER,
    limit_waited_ms INTEGER NOT NULL DEFAULT 0,
    conversation_id TEXT,
    UNIQUE (task_id, position),
    CHECK ((status = 'ended') = (ending IS NOT NULL)),
    CHECK ((status = 'ended') = (ended_at IS NOT NULL))
);

CREATE TABLE attempt_terminals (
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    terminal TEXT NOT NULL,
    hold TEXT NOT NULL CHECK (hold IN ('held', 'let_go')),
    PRIMARY KEY (task_id, terminal)
);

CREATE TABLE attempt_inputs (
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    applied_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE attempt_effects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    effect TEXT NOT NULL,
    created_at INTEGER NOT NULL
);

CREATE TABLE attempt_requests (
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES attempt_history(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('supervisor', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (status IN ('open', 'sending', 'answered', 'corrected', 'gone', 'expired')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

CREATE TABLE attempt_asked (
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES attempt_history(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    asked TEXT NOT NULL,
    guardrail TEXT,
    answer TEXT,
    answered_at INTEGER,
    correction TEXT,
    corrected_at INTEGER,
    asked_at INTEGER NOT NULL,
    answered_by_bot TEXT,
    PRIMARY KEY (task_id, request_id)
);

CREATE TABLE attempt_launches (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    core_id TEXT NOT NULL,
    directory TEXT NOT NULL,
    terminal_id TEXT,
    earlier_work TEXT
);

CREATE TABLE attempt_report_tokens (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE
);

CREATE TABLE attempt_offered_report_tokens (
    token_hash TEXT PRIMARY KEY,
    attempt_id TEXT NOT NULL REFERENCES attempt_history(id) ON DELETE CASCADE
);

CREATE TABLE attempt_baselines (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    baseline TEXT NOT NULL
);

CREATE TABLE attempt_feedback (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    feedback TEXT NOT NULL
);

CREATE TABLE attempt_kept_worktrees (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    directory TEXT NOT NULL,
    reason TEXT NOT NULL,
    base TEXT,
    changes TEXT NOT NULL,
    content_token TEXT,
    kept_at INTEGER NOT NULL,
    follow_up_task TEXT,
    holds_result INTEGER NOT NULL DEFAULT 0 CHECK (holds_result IN (0, 1))
);

CREATE TABLE attempt_terminal_loans (
    task_id TEXT NOT NULL REFERENCES attempt_work(task_id) ON DELETE CASCADE,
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
    conversation_id TEXT,
    PRIMARY KEY (task_id, terminal)
);

CREATE TABLE attempt_result_branches (
    attempt_id TEXT PRIMARY KEY REFERENCES attempt_history(id) ON DELETE CASCADE,
    branch TEXT,
    problem TEXT,
    CHECK ((branch IS NULL) != (problem IS NULL))
);

CREATE TABLE attempt_message_waits (
    effect_id INTEGER PRIMARY KEY REFERENCES attempt_effects(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('unsent_text', 'field_not_readable')),
    since INTEGER NOT NULL,
    is_shown INTEGER NOT NULL CHECK (is_shown IN (0, 1))
);

CREATE UNIQUE INDEX attempt_unfinished_task_idx
    ON attempt_history (task_id) WHERE ended_at IS NULL;
CREATE UNIQUE INDEX attempt_unfinished_terminal_idx
    ON attempt_history (terminal) WHERE ended_at IS NULL;
CREATE INDEX attempt_effects_task_idx ON attempt_effects (task_id, id);
CREATE INDEX attempt_asked_attempt_idx ON attempt_asked (attempt_id, chat_id);
CREATE INDEX attempt_offered_report_tokens_attempt_idx ON attempt_offered_report_tokens (attempt_id);
CREATE UNIQUE INDEX attempt_terminal_loans_held_idx
    ON attempt_terminal_loans (terminal) WHERE ended_at IS NULL;
