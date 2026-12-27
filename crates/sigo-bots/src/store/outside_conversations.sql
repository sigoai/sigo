ALTER TABLE bot_conversations ADD COLUMN title TEXT;
ALTER TABLE bot_conversations ADD COLUMN source_label TEXT;
ALTER TABLE bot_conversations ADD COLUMN last_activity_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bot_conversations ADD COLUMN ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0, 1));

CREATE INDEX bot_conversations_outside_activity_idx
    ON bot_conversations (bot_id, last_activity_at DESC, id) WHERE kind = 'outside';
