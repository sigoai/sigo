-- Task conversations (ADR-0116). The check of `bot_conversations` names every scope, so the table
-- is rebuilt as migration 38 did: dropping it cascades into the conversation tables, which
-- are staged with foreign keys on. Conversation IDs and the rowid order of turns are kept, because
-- queued turns use insertion order.
DROP TRIGGER bot_conversations_create_main;
CREATE TEMP TABLE saved_conversations AS SELECT * FROM bot_conversations;
CREATE TEMP TABLE saved_conversation_items AS SELECT * FROM bot_conversation_items;
CREATE TEMP TABLE saved_turns AS SELECT * FROM bot_turns ORDER BY rowid;
CREATE TEMP TABLE saved_turn_messages AS SELECT * FROM bot_turn_messages;
CREATE TEMP TABLE saved_tool_idempotency AS SELECT * FROM bot_tool_idempotency;
CREATE TEMP TABLE saved_decision_cards AS SELECT * FROM bot_decision_cards;
CREATE TEMP TABLE saved_compaction_mirror AS SELECT * FROM bot_compaction_mirror;
CREATE TEMP TABLE saved_cli_cursors AS SELECT * FROM bot_cli_cursors;
CREATE TEMP TABLE saved_proposal_lines AS SELECT * FROM bot_proposal_lines;
CREATE TEMP TABLE saved_attachments AS SELECT * FROM bot_attachments ORDER BY rowid;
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
    routine_context TEXT,
    webhook_verified INTEGER,
    -- Where the title of a Side conversation came from: the first message, the Bot or the owner.
    title_source TEXT,
    -- When the owner archived a Side conversation. A new message clears it.
    archived_at INTEGER,
    -- The operation of the message that created a Side conversation.
    opened_by_operation TEXT,
    -- The Task that a Task conversation is about. It outlives the Task, to be read.
    task_id TEXT,
    -- The conversation in which the owner asked for the Task. Its result is shown there.
    asked_in TEXT,
    UNIQUE (bot_id, id),
    CHECK (
        (kind = 'owner' AND scope IS NOT NULL AND scope IN ('main', 'routine', 'side', 'task')
            AND access_level IS NULL AND ended = 0) OR
        (kind = 'outside' AND scope IS NULL AND access_level IS NOT NULL
            AND access_level IN ('answer_only', 'read'))
    ),
    CHECK (webhook_verified IS NULL OR (scope IS 'routine' AND webhook_verified IN (0, 1))),
    CHECK ((scope IS 'side') = (title_source IS NOT NULL)),
    CHECK (title_source IS NULL OR
        (title_source IN ('first_words', 'bot', 'owner') AND title IS NOT NULL AND title <> '')),
    CHECK ((scope IS 'side') = (opened_by_operation IS NOT NULL)),
    CHECK (archived_at IS NULL OR scope IS 'side'),
    CHECK ((scope IS 'task') = (task_id IS NOT NULL)),
    CHECK (asked_in IS NULL OR scope IS 'task')
);
CREATE UNIQUE INDEX bot_conversations_main_idx ON bot_conversations (bot_id) WHERE scope = 'main';
CREATE INDEX bot_conversations_outside_activity_idx
    ON bot_conversations (bot_id, last_activity_at DESC, id) WHERE kind = 'outside';
CREATE INDEX bot_conversations_routine_idx ON bot_conversations (bot_id) WHERE scope = 'routine';
CREATE INDEX bot_conversations_side_activity_idx
    ON bot_conversations (bot_id, last_activity_at DESC, id) WHERE scope = 'side';
-- A Task that comes back to a Bot goes on in the conversation it had with that Bot.
CREATE UNIQUE INDEX bot_conversations_task_idx
    ON bot_conversations (bot_id, task_id) WHERE scope = 'task';
-- One operation creates one conversation at most, whatever ID the message names.
CREATE UNIQUE INDEX bot_conversations_opened_by_idx
    ON bot_conversations (bot_id, opened_by_operation) WHERE opened_by_operation IS NOT NULL;

INSERT INTO bot_conversations (
    id, bot_id, kind, access_level, last_message_preview, last_message_seq, read_seq, title,
    source_label, last_activity_at, ended, scope, routine_context, webhook_verified,
    title_source, archived_at, opened_by_operation
)
SELECT id, bot_id, kind, access_level, last_message_preview, last_message_seq, read_seq, title,
    source_label, last_activity_at, ended, scope, routine_context, webhook_verified,
    title_source, archived_at, opened_by_operation
FROM saved_conversations;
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
INSERT INTO bot_attachments SELECT * FROM saved_attachments ORDER BY rowid;
DROP TABLE saved_attachments;
INSERT INTO bot_task_proposals SELECT * FROM saved_task_proposals;
DROP TABLE saved_task_proposals;
