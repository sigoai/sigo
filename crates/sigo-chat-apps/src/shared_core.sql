-- Every chat app shares these tables (ADR-0119). What a chat app calls its accounts, chats,
-- threads, messages, people and events is opaque text, so no number has a meaning here.
ALTER TABLE chatapp_accounts RENAME TO chatapp_old_accounts;
ALTER TABLE chatapp_updates RENAME TO chatapp_old_updates;
ALTER TABLE chatapp_replies RENAME TO chatapp_old_replies;
ALTER TABLE chatapp_private_notices RENAME TO chatapp_old_private_notices;
ALTER TABLE chatapp_decision_notices RENAME TO chatapp_old_decision_notices;
ALTER TABLE chatapp_notice_replies RENAME TO chatapp_old_notice_replies;
ALTER TABLE chatapp_groups RENAME TO chatapp_old_groups;
ALTER TABLE chatapp_threads RENAME TO chatapp_old_threads;
ALTER TABLE chatapp_group_turns RENAME TO chatapp_old_group_turns;
ALTER TABLE chatapp_group_replies RENAME TO chatapp_old_group_replies;
ALTER TABLE chatapp_group_inflight RENAME TO chatapp_old_group_inflight;

CREATE TABLE chatapp_accounts (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    app TEXT NOT NULL CHECK (app IN ('telegram', 'lark')),
    -- The account's own id on the chat app: a Telegram bot, or a Lark app.
    app_account TEXT NOT NULL,
    name TEXT NOT NULL,
    username TEXT,
    region TEXT CHECK (region IN ('lark', 'feishu')),
    credential_envelope TEXT,
    connection_state TEXT NOT NULL DEFAULT 'connecting'
        CHECK (connection_state IN ('connecting', 'connected', 'rejected', 'stopped')),
    -- Why the connection waits or stopped, in the words of the chat app's module.
    connection_problem TEXT,
    pairing_hash BLOB,
    pairing_expires_ms INTEGER,
    owner TEXT,
    owner_chat TEXT,
    paired_at_ms INTEGER,
    UNIQUE (bot_id, app),
    UNIQUE (app, app_account),
    CHECK ((app = 'telegram') = (username IS NOT NULL)),
    CHECK ((app = 'lark') = (region IS NOT NULL)),
    CHECK (connection_state != 'stopped' OR connection_problem IS NOT NULL),
    CHECK (connection_state IN ('connecting', 'stopped') OR connection_problem IS NULL),
    CHECK ((pairing_hash IS NULL) = (pairing_expires_ms IS NULL)),
    CHECK ((owner IS NULL) = (paired_at_ms IS NULL)),
    CHECK ((owner IS NULL) = (owner_chat IS NULL)),
    CHECK (owner IS NULL OR pairing_hash IS NULL)
);

-- What was received and dealt with. A turn is absent when the event started none.
CREATE TABLE chatapp_events (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    turn_id TEXT,
    PRIMARY KEY (account_id, event)
);

-- `reply` holds text that is not formatted yet, `parts` the payloads of the chat app.
CREATE TABLE chatapp_replies (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    turn_id TEXT NOT NULL,
    reply TEXT,
    parts TEXT,
    next_part INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1)),
    PRIMARY KEY (account_id, turn_id),
    CHECK (next_part >= 0 AND (parts IS NOT NULL OR next_part = 0))
);

CREATE TABLE chatapp_private_notices (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    sender TEXT NOT NULL,
    sent_at_ms INTEGER NOT NULL,
    PRIMARY KEY (account_id, sender)
);

CREATE TABLE chatapp_decision_notices (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    owner TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('decision', 'task')),
    card_id TEXT NOT NULL,
    version INTEGER NOT NULL,
    message TEXT,
    PRIMARY KEY (account_id, owner, source, card_id, version),
    UNIQUE (account_id, owner, message)
);

CREATE TABLE chatapp_groups (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    chat TEXT NOT NULL,
    name TEXT NOT NULL,
    access TEXT NOT NULL DEFAULT 'answer_only' CHECK (access IN ('answer_only', 'read')),
    state TEXT NOT NULL CHECK (state IN ('allowed', 'pending', 'blocked')),
    question TEXT,
    warned INTEGER NOT NULL DEFAULT 0,
    model_blocked INTEGER NOT NULL DEFAULT 0,
    paused_at INTEGER,
    limited_at INTEGER,
    UNIQUE (account_id, chat)
);

-- `id` is the Outside conversation, `chat_thread` the chat app's own thread. Without one, the
-- conversation is a chain of replies.
CREATE TABLE chatapp_threads (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES chatapp_groups(id) ON DELETE CASCADE,
    chat_thread TEXT,
    UNIQUE (group_id, chat_thread)
);

CREATE TABLE chatapp_group_turns (
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    turn TEXT NOT NULL,
    original_chat TEXT NOT NULL,
    message TEXT NOT NULL,
    created INTEGER NOT NULL,
    reply TEXT,
    parts TEXT,
    next_part INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (thread, event)
);

CREATE TABLE chatapp_group_replies (
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    chat TEXT NOT NULL,
    message TEXT NOT NULL,
    PRIMARY KEY (thread, chat, message)
);

CREATE TABLE chatapp_group_inflight (
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    event TEXT NOT NULL,
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    chat TEXT NOT NULL,
    message TEXT NOT NULL,
    created INTEGER NOT NULL,
    PRIMARY KEY (account_id, event)
);

-- A private chat on Telegram has the id of the person in it.
INSERT INTO chatapp_accounts (id, bot_id, app, app_account, name, username, credential_envelope,
        connection_state, connection_problem, pairing_hash, pairing_expires_ms, owner, owner_chat, paired_at_ms)
    SELECT id, bot_id, 'telegram', CAST(telegram_id AS TEXT), name, username, token_envelope,
        CASE connection_state WHEN 'webhook' THEN 'stopped' WHEN 'polling' THEN 'connecting' ELSE connection_state END,
        CASE WHEN connection_state IN ('webhook', 'polling') THEN connection_state END,
        pairing_hash, pairing_expires_ms, CAST(owner_id AS TEXT), CAST(owner_id AS TEXT), paired_at_ms
    FROM chatapp_old_accounts ORDER BY rowid;
INSERT INTO chatapp_events (account_id, event, turn_id)
    SELECT account_id, CAST(update_id AS TEXT), turn_id FROM chatapp_old_updates ORDER BY update_id;
INSERT INTO chatapp_events (account_id, event)
    SELECT account_id, CAST(update_id AS TEXT) FROM chatapp_old_notice_replies WHERE true ORDER BY update_id
    ON CONFLICT DO NOTHING;
INSERT INTO chatapp_replies (account_id, turn_id, reply, parts, next_part, sent)
    SELECT account_id, turn_id, reply, parts, next_part, sent FROM chatapp_old_replies ORDER BY rowid;
INSERT INTO chatapp_private_notices (account_id, sender, sent_at_ms)
    SELECT account_id, CAST(sender_id AS TEXT), sent_at_ms FROM chatapp_old_private_notices;
INSERT INTO chatapp_decision_notices (account_id, owner, source, card_id, version, message)
    SELECT account_id, CAST(owner_id AS TEXT), source, card_id, version, CAST(message_id AS TEXT)
    FROM chatapp_old_decision_notices;
INSERT INTO chatapp_groups (id, account_id, chat, name, access, state, question, warned, model_blocked, paused_at, limited_at)
    SELECT id, account_id, CAST(chat AS TEXT), name, access, state, question, warned, model_blocked, paused_at, limited_at
    FROM chatapp_old_groups;
INSERT INTO chatapp_threads (id, group_id, chat_thread)
    SELECT id, group_id, CAST(topic AS TEXT) FROM chatapp_old_threads;
-- Turns are delivered in the order of their rows. Update ids were numbers, and text sorts differently.
INSERT INTO chatapp_group_turns (thread, event, turn, original_chat, message, created, parts, next_part, sent)
    SELECT thread, CAST(update_id AS TEXT), turn, CAST(original_chat AS TEXT), CAST(message AS TEXT), created, parts, next_part, sent
    FROM chatapp_old_group_turns ORDER BY update_id;
INSERT INTO chatapp_group_replies (thread, chat, message)
    SELECT thread, CAST(chat AS TEXT), CAST(message AS TEXT) FROM chatapp_old_group_replies;
INSERT INTO chatapp_group_inflight (account_id, event, thread, chat, message, created)
    SELECT account_id, CAST(update_id AS TEXT), thread, CAST(chat AS TEXT), CAST(message AS TEXT), created
    FROM chatapp_old_group_inflight;

DROP TABLE chatapp_old_group_inflight;
DROP TABLE chatapp_old_group_replies;
DROP TABLE chatapp_old_group_turns;
DROP TABLE chatapp_old_threads;
DROP TABLE chatapp_old_groups;
DROP TABLE chatapp_old_notice_replies;
DROP TABLE chatapp_old_decision_notices;
DROP TABLE chatapp_old_private_notices;
DROP TABLE chatapp_old_replies;
DROP TABLE chatapp_old_updates;
DROP TABLE chatapp_old_accounts;
