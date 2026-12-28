
CREATE TABLE bot_attempt_requests_new (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('bot', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (
        status IN ('open', 'sending', 'answered', 'corrected', 'gone', 'expired')
    ),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);

INSERT INTO bot_attempt_requests_new
    SELECT task_id, id, position, attempt_id, asked_of, status, created_at
    FROM bot_attempt_requests;

DROP TABLE bot_attempt_requests;

ALTER TABLE bot_attempt_requests_new RENAME TO bot_attempt_requests;

CREATE TABLE bot_attempt_asked (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    request_id TEXT NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    chat_id TEXT NOT NULL,
    asked TEXT NOT NULL,
    guardrail TEXT,
    answer TEXT,
    answered_at INTEGER,
    correction TEXT,
    corrected_at INTEGER,
    asked_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, request_id)
);

CREATE INDEX bot_attempt_asked_attempt_idx ON bot_attempt_asked (attempt_id, chat_id);
