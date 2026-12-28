
CREATE TABLE bot_message_waits (
    effect_id INTEGER PRIMARY KEY REFERENCES bot_attempt_effects(id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('unsent_text', 'field_not_readable')),
    since INTEGER NOT NULL,
    is_shown INTEGER NOT NULL CHECK (is_shown IN (0, 1))
);
