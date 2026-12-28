-- A person can start work directly in an existing conversation, without a loan.
ALTER TABLE bot_attempts ADD COLUMN conversation_id TEXT;

-- Rebuild the CHECK constraint and preserve positions, IDs and answer status.
CREATE TABLE bot_attempt_requests_new (
    task_id TEXT NOT NULL REFERENCES bot_task_work(task_id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attempt_id TEXT NOT NULL REFERENCES bot_attempts(id) ON DELETE CASCADE,
    asked_of TEXT NOT NULL CHECK (asked_of IN ('supervisor', 'owner_question', 'owner_guardrail')),
    status TEXT NOT NULL CHECK (status IN ('open', 'sending', 'answered', 'corrected', 'gone', 'expired')),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (task_id, id)
);
INSERT INTO bot_attempt_requests_new
SELECT task_id, id, position, attempt_id,
       CASE asked_of WHEN 'bot' THEN 'supervisor' ELSE asked_of END, status, created_at
FROM bot_attempt_requests;
DROP TABLE bot_attempt_requests;
ALTER TABLE bot_attempt_requests_new RENAME TO bot_attempt_requests;

-- Rename only the outer JSON tag. An agent's text can contain either old word.
UPDATE bot_attempt_effects
SET effect = json_object('wake_supervisor', effect -> '$.wake_bot')
WHERE json_type(effect, '$.wake_bot') IS NOT NULL;
UPDATE bot_attempt_effects
SET effect = json_object('after_supervisor_turn', effect -> '$.after_bot_turn')
WHERE json_type(effect, '$.after_bot_turn') IS NOT NULL;

-- The author of an answer is historical, independent of who supervises now.
ALTER TABLE bot_attempt_asked ADD COLUMN answered_by_bot TEXT;
UPDATE bot_attempt_asked SET answered_by_bot = (
    SELECT task_tasks.assignee_bot FROM task_tasks WHERE task_tasks.id = bot_attempt_asked.task_id
)
WHERE answer IS NOT NULL AND EXISTS (
    SELECT 1 FROM bot_attempt_requests
    WHERE task_id = bot_attempt_asked.task_id AND id = bot_attempt_asked.request_id
        AND asked_of = 'supervisor'
);
