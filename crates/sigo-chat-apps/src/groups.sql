CREATE TABLE chatapp_groups (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES chatapp_accounts(id) ON DELETE CASCADE,
    chat INTEGER NOT NULL CHECK(chat < 0),
    name TEXT NOT NULL,
    access TEXT NOT NULL DEFAULT 'answer_only' CHECK(access IN ('answer_only','read')),
    state TEXT NOT NULL CHECK(state IN ('allowed','pending','blocked')),
    question TEXT,
    warned INTEGER NOT NULL DEFAULT 0,
    model_blocked INTEGER NOT NULL DEFAULT 0,
    paused_at INTEGER,
    limited_at INTEGER,
    UNIQUE(account_id, chat)
);

CREATE TABLE chatapp_threads (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES chatapp_groups(id) ON DELETE CASCADE,
    topic INTEGER,
    UNIQUE(group_id, topic)
);

CREATE TABLE chatapp_group_turns (
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    update_id INTEGER NOT NULL,
    turn TEXT NOT NULL,
    original_chat INTEGER NOT NULL,
    message INTEGER NOT NULL,
    created INTEGER NOT NULL,
    parts TEXT,
    next_part INTEGER NOT NULL DEFAULT 0,
    sent INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(thread, update_id)
);

CREATE TABLE chatapp_group_replies (
    thread TEXT NOT NULL REFERENCES chatapp_threads(id) ON DELETE CASCADE,
    chat INTEGER NOT NULL,
    message INTEGER NOT NULL,
    PRIMARY KEY(thread, chat, message)
);
