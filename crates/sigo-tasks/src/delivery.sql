CREATE TABLE task_delivery_revisions (
    task_id TEXT NOT NULL REFERENCES task_tasks(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    attempt_id TEXT NOT NULL UNIQUE,
    review TEXT NOT NULL,
    reviewer TEXT NOT NULL DEFAULT 'computer_owner' CHECK (reviewer = 'computer_owner'),
    presented_at INTEGER NOT NULL,
    answered_at INTEGER,
    PRIMARY KEY (task_id, number)
);

CREATE TABLE task_delivery_evidence (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL REFERENCES task_tasks(id) ON DELETE CASCADE,
    attempt_id TEXT NOT NULL UNIQUE,
    summary TEXT NOT NULL,
    captured_at INTEGER NOT NULL,
    changes TEXT NOT NULL
        DEFAULT '{"not_captured":{"why":"This was reported before Sigo captured changes."}}',
    commands TEXT NOT NULL
        DEFAULT '{"not_read":{"why":"This was reported before Sigo read commands."}}',
    checks TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX task_delivery_evidence_task_idx ON task_delivery_evidence (task_id);

CREATE TABLE task_delivery_patches (
    attempt_id TEXT NOT NULL REFERENCES task_delivery_evidence(attempt_id) ON DELETE CASCADE,
    path TEXT NOT NULL,
    patch TEXT NOT NULL,
    PRIMARY KEY (attempt_id, path)
);

CREATE TABLE task_delivery_previews (
    attempt_id TEXT PRIMARY KEY REFERENCES task_delivery_evidence(attempt_id) ON DELETE CASCADE,
    preview TEXT NOT NULL
);
