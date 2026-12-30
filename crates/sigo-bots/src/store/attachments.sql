-- An image or a file that came with one message (ADR-0124). The bytes are files beside the
-- documents of the Bot, never in here.
CREATE TABLE bot_attachments (
    id TEXT PRIMARY KEY NOT NULL,
    bot_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    -- Both are NULL while it is staged: uploaded, and not sent yet.
    item_id TEXT,
    position INTEGER,
    name TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size INTEGER NOT NULL CHECK (size >= 0),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
    -- Both are set for an image, and neither for a file.
    width INTEGER CHECK (width > 0),
    height INTEGER CHECK (height > 0),
    -- It came with a message that this one quotes or forwards.
    quoted INTEGER NOT NULL DEFAULT 0 CHECK (quoted IN (0, 1)),
    bytes TEXT NOT NULL CHECK (bytes IN ('kept', 'awaited', 'removed')),
    awaited_environment TEXT,
    awaited_computer TEXT,
    removed_reason TEXT CHECK (removed_reason IN ('by_owner', 'no_room', 'not_moved')),
    -- What the original and its smaller forms take on the disk.
    stored_size INTEGER NOT NULL CHECK (stored_size >= 0),
    created_at INTEGER NOT NULL,
    FOREIGN KEY (bot_id, conversation_id) REFERENCES bot_conversations(bot_id, id) ON DELETE CASCADE,
    CHECK ((item_id IS NULL) = (position IS NULL)),
    CHECK ((width IS NULL) = (height IS NULL)),
    CHECK ((bytes = 'awaited') = (awaited_environment IS NOT NULL)),
    CHECK ((bytes = 'awaited') = (awaited_computer IS NOT NULL)),
    CHECK ((bytes = 'removed') = (removed_reason IS NOT NULL)),
    CHECK (bytes = 'kept' OR stored_size = 0)
);
CREATE UNIQUE INDEX bot_attachments_item_idx
    ON bot_attachments (conversation_id, item_id, position) WHERE item_id IS NOT NULL;
CREATE INDEX bot_attachments_staged_idx ON bot_attachments (created_at) WHERE item_id IS NULL;
CREATE INDEX bot_attachments_kept_idx ON bot_attachments (bot_id, created_at) WHERE bytes = 'kept';

-- What a Task names for its agents, in order. A Task keeps ids and names, and no bytes. A record goes
-- with its conversation, as when the owner deletes a Routine, and the Task then still says what it is
-- missing.
CREATE TABLE bot_task_attachments (
    task_id TEXT NOT NULL,
    position INTEGER NOT NULL,
    attachment_id TEXT NOT NULL,
    name TEXT NOT NULL,
    PRIMARY KEY (task_id, position),
    UNIQUE (task_id, attachment_id)
);
CREATE INDEX bot_task_attachments_attachment_idx ON bot_task_attachments (attachment_id);

-- JSON arrays beside the text, which stays text.
ALTER TABLE bot_turn_messages ADD COLUMN attachment_ids TEXT NOT NULL DEFAULT '[]';
ALTER TABLE bot_turn_messages ADD COLUMN skipped_attachments TEXT NOT NULL DEFAULT '[]';

-- The CLI sessions that the turns of a Bot began (ADR-0124). Their files hold what the turns read, and
-- Sigo deletes them with it. A row outlives its conversation until its file is gone.
CREATE TABLE bot_cli_sessions (
    adapter TEXT NOT NULL,
    cli_session_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    used_at INTEGER NOT NULL,
    -- The owner removed what may be in it.
    discarded INTEGER NOT NULL DEFAULT 0 CHECK (discarded IN (0, 1)),
    PRIMARY KEY (adapter, cli_session_id)
);
CREATE INDEX bot_cli_sessions_conversation_idx ON bot_cli_sessions (conversation_id);
INSERT OR IGNORE INTO bot_cli_sessions (adapter, cli_session_id, conversation_id, used_at)
SELECT adapter, cli_session_id, conversation_id, updated_at FROM bot_cli_cursors
WHERE adapter IN ('claude-agent-sdk', 'codex-app-server');
