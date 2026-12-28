/**
 * What is new for one person. The row that a client gets is read from these, so that it is right again
 * when a comment is edited, deleted or restored. They hold no text of a comment.
 */
export const TASK_UPDATES_SQL = `
  CREATE TABLE task_update_items (
    -- Never used twice, so that reading up to a number cannot cover something newer.
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id TEXT NOT NULL,
    task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('comment', 'status', 'owner')),
    -- Empty for a change of the Task.
    comment_id TEXT NOT NULL DEFAULT '',
    -- 1 when they hear of it as a follower. Otherwise only a mention that is still there shows it.
    follows INTEGER NOT NULL,
    -- 1 when the comment named them for the first time.
    is_mention INTEGER NOT NULL DEFAULT 0,
    -- Who changed the Task. A comment knows its own author.
    actor_id TEXT,
    actor_name TEXT,
    via TEXT,
    -- The status that the person knew.
    known_status_id TEXT,
    at INTEGER NOT NULL,
    -- The mutation that read it. Undo finds its items by it.
    read_by TEXT,
    read_at INTEGER,
    UNIQUE (account_id, task_id, kind, comment_id)
  );
  CREATE INDEX task_update_items_task_idx ON task_update_items (task_id);
  CREATE INDEX task_update_items_read_idx ON task_update_items (account_id, read_at)
    WHERE read_at IS NOT NULL;
  -- How a comment starts, for the rows above. It lives and goes with the text.
  ALTER TABLE task_comments ADD COLUMN excerpt TEXT;
`;
