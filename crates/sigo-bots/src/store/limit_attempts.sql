
ALTER TABLE bot_attempts ADD COLUMN placed INTEGER NOT NULL DEFAULT 0 CHECK (placed IN (0, 1));
ALTER TABLE bot_attempts ADD COLUMN limit_resets_at INTEGER;
ALTER TABLE bot_attempts ADD COLUMN limit_since INTEGER;
ALTER TABLE bot_attempts ADD COLUMN limit_waited_ms INTEGER NOT NULL DEFAULT 0;

UPDATE bot_attempts SET placed = 1 WHERE id IN (SELECT attempt_id FROM bot_attempt_launches);
