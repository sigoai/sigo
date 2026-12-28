-- The version 1 reply column can still hold a pending, unformatted answer.
-- Once rendered, only the exact Telegram payloads and their confirmed prefix remain.
ALTER TABLE chatapp_replies ADD COLUMN parts TEXT;
ALTER TABLE chatapp_replies ADD COLUMN next_part INTEGER NOT NULL DEFAULT 0
    CHECK (next_part >= 0 AND (parts IS NOT NULL OR next_part = 0));
