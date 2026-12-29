-- Replacing the ID check on the parent cascades into the seven conversation
-- tables and proposal lines. Stage them transactionally with foreign keys on.
-- Preserve relative turn rowid order because queued turns use insertion order.
DROP TRIGGER bot_conversations_create_owner;
CREATE TEMP TABLE saved_conversations AS SELECT * FROM bot_conversations;
CREATE TEMP TABLE saved_conversation_items AS SELECT * FROM bot_conversation_items;
CREATE TEMP TABLE saved_turns AS SELECT * FROM bot_turns ORDER BY rowid;
CREATE TEMP TABLE saved_turn_messages AS SELECT * FROM bot_turn_messages;
CREATE TEMP TABLE saved_tool_idempotency AS SELECT * FROM bot_tool_idempotency;
CREATE TEMP TABLE saved_decision_cards AS SELECT * FROM bot_decision_cards;
CREATE TEMP TABLE saved_compaction_mirror AS SELECT * FROM bot_compaction_mirror;
CREATE TEMP TABLE saved_cli_cursors AS SELECT * FROM bot_cli_cursors;
CREATE TEMP TABLE saved_proposal_lines AS SELECT * FROM bot_proposal_lines;
CREATE TEMP TABLE saved_task_proposals AS SELECT * FROM bot_task_proposals;

DELETE FROM bot_task_proposals;
DROP TABLE bot_conversations;

CREATE TABLE bot_conversations (
    id TEXT PRIMARY KEY NOT NULL,
    bot_id TEXT NOT NULL REFERENCES bot_bots(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    access_level TEXT,
    last_message_preview TEXT NOT NULL DEFAULT '',
    last_message_seq INTEGER NOT NULL DEFAULT 0,
    read_seq INTEGER NOT NULL DEFAULT 0,
    title TEXT,
    source_label TEXT,
    last_activity_at INTEGER NOT NULL DEFAULT 0,
    ended INTEGER NOT NULL DEFAULT 0 CHECK (ended IN (0, 1)),
    scope TEXT,
    UNIQUE (bot_id, id),
    CHECK (
        (kind = 'owner' AND scope IS 'main' AND access_level IS NULL AND ended = 0) OR
        (kind = 'outside' AND scope IS NULL AND access_level IS NOT NULL
            AND access_level IN ('answer_only', 'read'))
    )
);
CREATE UNIQUE INDEX bot_conversations_main_idx ON bot_conversations (bot_id) WHERE scope = 'main';
CREATE INDEX bot_conversations_outside_activity_idx
    ON bot_conversations (bot_id, last_activity_at DESC, id) WHERE kind = 'outside';

INSERT INTO bot_conversations
SELECT *, CASE WHEN kind = 'owner' THEN 'main' END FROM saved_conversations;
DROP TABLE saved_conversations;

CREATE TRIGGER bot_conversations_create_main AFTER INSERT ON bot_bots
BEGIN
    INSERT INTO bot_conversations (id, bot_id, kind, scope) VALUES (NEW.id, NEW.id, 'owner', 'main');
END;

INSERT INTO bot_conversation_items SELECT * FROM saved_conversation_items;
DROP TABLE saved_conversation_items;
INSERT INTO bot_turns SELECT * FROM saved_turns ORDER BY rowid;
DROP TABLE saved_turns;
INSERT INTO bot_turn_messages SELECT * FROM saved_turn_messages;
DROP TABLE saved_turn_messages;
INSERT INTO bot_tool_idempotency SELECT * FROM saved_tool_idempotency;
DROP TABLE saved_tool_idempotency;
INSERT INTO bot_decision_cards SELECT * FROM saved_decision_cards;
DROP TABLE saved_decision_cards;
INSERT INTO bot_compaction_mirror SELECT * FROM saved_compaction_mirror;
DROP TABLE saved_compaction_mirror;
INSERT INTO bot_cli_cursors SELECT * FROM saved_cli_cursors;
DROP TABLE saved_cli_cursors;
INSERT INTO bot_proposal_lines SELECT * FROM saved_proposal_lines;
DROP TABLE saved_proposal_lines;
INSERT INTO bot_task_proposals SELECT * FROM saved_task_proposals;
DROP TABLE saved_task_proposals;
