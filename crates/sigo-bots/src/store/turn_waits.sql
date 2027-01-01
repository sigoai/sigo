-- What a turn of the owner waits for before a model can answer it (ADR-0133). The turn is `queued`.
-- `blocked` waits for the end of its reason, `asks` waits for the owner, because its messages are old,
-- `released` may start, and `started` was given to a model since. A start that no model saw is undone
-- after a crash, so each wait ends in one answer.
CREATE TABLE bot_turn_waits (
    turn_id TEXT PRIMARY KEY REFERENCES bot_turns(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK (state IN ('blocked', 'asks', 'released', 'started')),
    reason TEXT NOT NULL CHECK (json_valid(reason)),
    since INTEGER NOT NULL
);

-- The message of the owner that these words come from, when it was last asked for, and until when a
-- device holds it to change its words.
ALTER TABLE bot_turn_messages ADD COLUMN item_id TEXT;
ALTER TABLE bot_turn_messages ADD COLUMN wanted_at INTEGER;
ALTER TABLE bot_turn_messages ADD COLUMN editing_until INTEGER;
-- A turn that ran has given these words to its model after its first ones, so they cannot be taken back.
ALTER TABLE bot_turn_messages ADD COLUMN is_read INTEGER NOT NULL DEFAULT 0;
