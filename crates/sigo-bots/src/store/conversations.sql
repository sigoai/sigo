-- The owner conversation has a stable identity across local upgrades and Bot imports.
CREATE TABLE bot_conversations (
    id TEXT PRIMARY KEY NOT NULL,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    access_level TEXT,
    last_message_preview TEXT NOT NULL DEFAULT '',
    last_message_seq INTEGER NOT NULL DEFAULT 0,
    read_seq INTEGER NOT NULL DEFAULT 0,
    UNIQUE (bot_id, id),
    CHECK (
        (kind = 'owner' AND id = bot_id AND access_level IS NULL) OR
        (kind = 'outside' AND id != bot_id AND access_level IS NOT NULL
            AND access_level IN ('answer_only', 'read'))
    )
);

CREATE UNIQUE INDEX bot_conversations_owner_idx ON bot_conversations (bot_id) WHERE kind = 'owner';

INSERT INTO bot_conversations (id, bot_id, kind, last_message_preview, last_message_seq, read_seq)
SELECT id, id, 'owner', last_message_preview, last_message_seq, read_seq FROM bot_bots;

ALTER TABLE bot_bots DROP COLUMN last_message_preview;
ALTER TABLE bot_bots DROP COLUMN last_message_seq;
ALTER TABLE bot_bots DROP COLUMN read_seq;

CREATE TRIGGER bot_conversations_create_owner AFTER INSERT ON bot_bots
BEGIN
    INSERT INTO bot_conversations (id, bot_id, kind) VALUES (NEW.id, NEW.id, 'owner');
END;

CREATE TABLE bot_conversation_items_new (
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    turn_id TEXT,
    payload_json TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, seq),
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_conversation_items_new (
    bot_id, conversation_id, seq, id, kind,
    turn_id, payload_json, created_at
)
SELECT
    bot_id, bot_id, seq, id, kind,
    turn_id, payload_json, created_at
FROM bot_conversation_items;
DROP TABLE bot_conversation_items;
ALTER TABLE bot_conversation_items_new RENAME TO bot_conversation_items;
CREATE INDEX bot_conversation_items_turn_idx
    ON bot_conversation_items (conversation_id, turn_id);

CREATE TABLE bot_turns_new (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    steering_count INTEGER NOT NULL DEFAULT 0,
    taint_source TEXT,
    parked_card_id TEXT,
    parked_call_id TEXT,
    prompt_text TEXT,
    updated_at INTEGER NOT NULL DEFAULT 0,
    UNIQUE (conversation_id, operation_id),
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_turns_new (
    id, bot_id, conversation_id, operation_id, kind,
    status, tainted, started_at, finished_at, steering_count,
    taint_source, parked_card_id, parked_call_id, prompt_text, updated_at
)
SELECT
    id, bot_id, bot_id, operation_id, kind,
    status, tainted, started_at, finished_at, steering_count,
    taint_source, parked_card_id, parked_call_id, prompt_text, updated_at
FROM bot_turns;
DROP TABLE bot_turns;
ALTER TABLE bot_turns_new RENAME TO bot_turns;
CREATE INDEX bot_turns_conversation_status_idx
    ON bot_turns (conversation_id, status, started_at DESC);

CREATE TABLE bot_turn_messages_new (
    id TEXT PRIMARY KEY,
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    role TEXT NOT NULL,
    tool_name TEXT,
    tool_call_id TEXT,
    content TEXT NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_turn_messages_new (
    id, bot_id, conversation_id, turn_id, seq,
    role, tool_name, tool_call_id, content, tainted,
    created_at
)
SELECT
    id, bot_id, bot_id, turn_id, seq,
    role, tool_name, tool_call_id, content, tainted,
    created_at
FROM bot_turn_messages;
DROP TABLE bot_turn_messages;
ALTER TABLE bot_turn_messages_new RENAME TO bot_turn_messages;
CREATE INDEX bot_turn_messages_turn_idx
    ON bot_turn_messages (conversation_id, turn_id, seq);

CREATE TABLE bot_tool_idempotency_new (
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    pi_tool_call_id TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    effect_class TEXT NOT NULL,
    args_json TEXT NOT NULL,
    args_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('parked', 'in_flight', 'committed', 'uncertain')),
    result_json TEXT,
    task_id TEXT,
    signal_key TEXT,
    card_id TEXT,
    tainted_at_call INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, pi_tool_call_id),
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_tool_idempotency_new (
    bot_id, conversation_id, pi_tool_call_id, turn_id, tool_name,
    effect_class, args_json, args_hash, status, result_json,
    task_id, signal_key, card_id, tainted_at_call, updated_at
)
SELECT
    bot_id, bot_id, pi_tool_call_id, turn_id, tool_name,
    effect_class, args_json, args_hash, status, result_json,
    task_id, signal_key, card_id, tainted_at_call, updated_at
FROM bot_tool_idempotency;
DROP TABLE bot_tool_idempotency;
ALTER TABLE bot_tool_idempotency_new RENAME TO bot_tool_idempotency;
CREATE INDEX bot_tool_idempotency_turn_idx
    ON bot_tool_idempotency (conversation_id, turn_id, status);

CREATE TABLE bot_decision_cards_new (
    id TEXT PRIMARY KEY,
    scope_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    intent_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'expired', 'superseded')),
    version INTEGER NOT NULL DEFAULT 1,
    payload_json TEXT NOT NULL,
    answer_json TEXT,
    answered_by TEXT,
    superseded_by TEXT,
    stale_reason TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    expires_at INTEGER,
    settled_at INTEGER,
    FOREIGN KEY (scope_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_decision_cards_new (
    id, scope_id, conversation_id, kind, intent_hash,
    status, version, payload_json, answer_json, answered_by,
    superseded_by, stale_reason, created_at, updated_at, expires_at,
    settled_at
)
SELECT
    id, scope_id, scope_id, kind, intent_hash,
    status, version, payload_json, answer_json, answered_by,
    superseded_by, stale_reason, created_at, updated_at, expires_at,
    settled_at
FROM bot_decision_cards;
DROP TABLE bot_decision_cards;
ALTER TABLE bot_decision_cards_new RENAME TO bot_decision_cards;
CREATE UNIQUE INDEX bot_decision_cards_pending_intent_idx
    ON bot_decision_cards (conversation_id, intent_hash)
    WHERE status = 'pending';
CREATE INDEX bot_decision_cards_scope_status_idx
    ON bot_decision_cards (scope_id, status, created_at);
CREATE INDEX bot_decision_cards_pending_expiry_idx
    ON bot_decision_cards (expires_at)
    WHERE status = 'pending' AND expires_at IS NOT NULL;

CREATE TABLE bot_compaction_mirror_new (
    bot_id TEXT NOT NULL,
    conversation_id TEXT PRIMARY KEY NOT NULL,
    compaction_epoch INTEGER NOT NULL,
    summary TEXT NOT NULL,
    constraints_json TEXT NOT NULL,
    compacted_through_seq INTEGER NOT NULL,
    tainted INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_compaction_mirror_new (
    bot_id, conversation_id, compaction_epoch, summary, constraints_json,
    compacted_through_seq, tainted, updated_at
)
SELECT
    bot_id, bot_id, compaction_epoch, summary, constraints_json,
    compacted_through_seq, tainted, updated_at
FROM bot_compaction_mirror;
DROP TABLE bot_compaction_mirror;
ALTER TABLE bot_compaction_mirror_new RENAME TO bot_compaction_mirror;

CREATE TABLE bot_cli_cursors_new (
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    adapter TEXT NOT NULL,
    compaction_epoch INTEGER NOT NULL,
    cli_session_id TEXT NOT NULL,
    synced_message_count INTEGER NOT NULL,
    prefix_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, adapter, compaction_epoch),
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE
);
INSERT INTO bot_cli_cursors_new (
    bot_id, conversation_id, adapter, compaction_epoch, cli_session_id,
    synced_message_count, prefix_hash, updated_at
)
SELECT
    bot_id, bot_id, adapter, compaction_epoch, cli_session_id,
    synced_message_count, prefix_hash, updated_at
FROM bot_cli_cursors;
DROP TABLE bot_cli_cursors;
ALTER TABLE bot_cli_cursors_new RENAME TO bot_cli_cursors;
