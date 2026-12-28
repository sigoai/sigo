
ALTER TABLE bot_attempts ADD COLUMN nudged INTEGER NOT NULL DEFAULT 0 CHECK (nudged IN (0, 1));

ALTER TABLE bot_delivery_evidence ADD COLUMN changes TEXT NOT NULL
    DEFAULT '{"not_captured":{"why":"This was reported before Sigo captured changes."}}';
ALTER TABLE bot_delivery_evidence ADD COLUMN commands TEXT NOT NULL
    DEFAULT '{"not_read":{"why":"This was reported before Sigo read commands."}}';
ALTER TABLE bot_delivery_evidence ADD COLUMN checks TEXT NOT NULL DEFAULT '[]';

CREATE TABLE bot_attempt_baselines (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    baseline TEXT NOT NULL
);

CREATE TABLE bot_attempt_feedback (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    feedback TEXT NOT NULL
);

ALTER TABLE bot_attempt_launches ADD COLUMN terminal_id TEXT;

ALTER TABLE bot_delivery_revisions ADD COLUMN answered_at INTEGER;

CREATE TABLE bot_kept_worktrees (
    attempt_id TEXT PRIMARY KEY REFERENCES bot_attempts(id) ON DELETE CASCADE,
    directory TEXT NOT NULL,
    reason TEXT NOT NULL,
    base TEXT,
    changes TEXT NOT NULL,
    content_token TEXT,
    kept_at INTEGER NOT NULL,
    follow_up_task TEXT,
    holds_result INTEGER NOT NULL DEFAULT 0 CHECK (holds_result IN (0, 1))
);
