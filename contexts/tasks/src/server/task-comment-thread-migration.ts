import type { SqliteExecutor } from "@sigo/sqlite-store";

/**
 * Turns every flat comment into a thread of one comment (ADR-0112). The thread takes the id of the
 * comment that opens it, so the result does not depend on when or where this runs.
 *
 * Old comments kept no author name. The roster has it for members; for people who left, the Task
 * events they caused do.
 */
export function migrateTaskCommentThreads(tx: SqliteExecutor): string {
  const hasRoster =
    tx.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ws_roster'") !== undefined;
  const rosterName = hasRoster
    ? "(SELECT display_name FROM ws_roster WHERE account_id = old.author_id)"
    : "NULL";
  return `
    CREATE TABLE task_comment_threads (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      resolved_by TEXT,
      resolved_by_name TEXT,
      resolved_at INTEGER,
      conclusion_id TEXT,
      CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)),
      CHECK (resolved_at IS NOT NULL OR (resolved_by_name IS NULL AND conclusion_id IS NULL))
    );
    INSERT INTO task_comment_threads (id, task_id) SELECT id, task_id FROM task_comments;

    ALTER TABLE task_comments RENAME TO task_comments_flat;
    CREATE TABLE task_comments (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL REFERENCES task_comment_threads(id) ON DELETE CASCADE,
      -- Null once a deleted comment is forgotten.
      body TEXT,
      author_id TEXT NOT NULL,
      author_name TEXT,
      via TEXT,
      created_at INTEGER NOT NULL,
      edited_at INTEGER,
      deleted_at INTEGER,
      CHECK (body IS NOT NULL OR deleted_at IS NOT NULL)
    );
    INSERT INTO task_comments (id, thread_id, body, author_id, author_name, created_at)
    SELECT old.id, old.id, old.body, old.author_id,
      COALESCE(${rosterName}, seen.actor_name), old.created_at
    FROM task_comments_flat old
    LEFT JOIN (
      SELECT actor_account_id, actor_name, MAX(created_at) FROM task_events
      WHERE actor_name IS NOT NULL GROUP BY actor_account_id
    ) seen ON seen.actor_account_id = old.author_id;
    DROP TABLE task_comments_flat;

    CREATE INDEX task_comment_threads_task_idx ON task_comment_threads (task_id);
    CREATE INDEX task_comments_thread_idx ON task_comments (thread_id);

    -- Every comment needs a thread, so the first one of a Task always starts one.
    CREATE TRIGGER task_batch_item_new_comment AFTER INSERT ON task_comment_threads
    BEGIN
      UPDATE task_create_batch_items SET conflict = 'comment'
      WHERE task_id = NEW.task_id AND conflict IS NULL;
    END;
  `;
}

export const DELETE_TASK_COMMENTS_SQL = `
  -- Who may restore it.
  ALTER TABLE task_comments ADD COLUMN deleted_by TEXT;
  CREATE INDEX task_comments_to_forget_idx ON task_comments (deleted_at)
  WHERE deleted_at IS NOT NULL AND body IS NOT NULL;
`;
