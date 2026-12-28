-- When the owner last spoke to the Bot through the account. With several accounts, notices go to the
-- direct chat that was used last.
ALTER TABLE chatapp_accounts ADD COLUMN used_at_ms INTEGER;
UPDATE chatapp_accounts SET used_at_ms = paired_at_ms;
-- Whether the message shows a Question that still waits, with its buttons. They go once it is over.
ALTER TABLE chatapp_decision_notices ADD COLUMN waits INTEGER NOT NULL DEFAULT 0
    CHECK (waits IN (0, 1));
