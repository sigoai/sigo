CREATE TABLE chatapp_routine_reports (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    part INTEGER NOT NULL CHECK (part >= 0),
    message TEXT NOT NULL,
    last_part INTEGER NOT NULL CHECK (last_part IN (0, 1)),
    PRIMARY KEY (account_id, owner, turn_id, part),
    UNIQUE (account_id, owner, message)
);
CREATE INDEX chatapp_reports_by_turn ON chatapp_routine_reports(turn_id);
