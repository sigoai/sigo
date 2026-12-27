CREATE TABLE chatapp_accounts (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL UNIQUE,
    telegram_id INTEGER NOT NULL UNIQUE,
    name TEXT NOT NULL,
    username TEXT NOT NULL,
    token_envelope TEXT,
    pairing_hash BLOB,
    pairing_expires_ms INTEGER,
    owner_id INTEGER,
    paired_at_ms INTEGER,
    CHECK ((pairing_hash IS NULL) = (pairing_expires_ms IS NULL)),
    CHECK ((owner_id IS NULL) = (paired_at_ms IS NULL)),
    CHECK (owner_id IS NULL OR pairing_hash IS NULL)
);

CREATE TABLE chatapp_updates (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    update_id INTEGER NOT NULL,
    turn_id TEXT NOT NULL,
    PRIMARY KEY (account_id, update_id)
);

CREATE TABLE chatapp_replies (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    reply TEXT,
    sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1)),
    PRIMARY KEY (account_id, turn_id)
);

CREATE TABLE chatapp_private_notices (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    sender_id INTEGER NOT NULL,
    sent_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, sender_id)
);
