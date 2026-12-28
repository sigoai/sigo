CREATE TABLE chatapp_decision_notices (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    owner_id INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('decision', 'task')),
    card_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    message_id INTEGER,
    PRIMARY KEY (account_id, owner_id, source, card_id, version),
    UNIQUE (account_id, owner_id, message_id)
);

CREATE TABLE chatapp_notice_replies (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    update_id INTEGER NOT NULL,
    PRIMARY KEY (account_id, update_id)
);
