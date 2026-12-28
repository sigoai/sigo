-- A card in the chat that shows that a turn is at work (ADR-0119). It is saved before it is sent,
-- and until it says how the turn ended, so that no restart leaves one behind.
CREATE TABLE chatapp_working_cards (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    -- The Outside conversation of a turn in a group. It can outlive the group's own records.
    thread TEXT,
    chat TEXT NOT NULL,
    -- Absent until the chat app has said which message it is.
    message TEXT,
    begun_ms INTEGER NOT NULL,
    -- Who pressed Stop first.
    stopped_by TEXT,
    PRIMARY KEY (account_id, turn)
);

-- The people whose messages a turn in a group answers. Each of them may stop it.
CREATE TABLE chatapp_turn_askers (
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    turn TEXT NOT NULL,
    person TEXT NOT NULL,
    PRIMARY KEY (thread, turn, person)
);
