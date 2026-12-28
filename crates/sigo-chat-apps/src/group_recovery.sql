CREATE TABLE chatapp_group_inflight (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    update_id INTEGER NOT NULL,
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    chat INTEGER NOT NULL,
    message INTEGER NOT NULL,
    created INTEGER NOT NULL,
    PRIMARY KEY(account_id, update_id)
);
