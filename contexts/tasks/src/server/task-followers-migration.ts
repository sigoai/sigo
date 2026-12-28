import type { SqliteExecutor } from "@sigo/sqlite-store";

/**
 * Makes everyone who created, owns or commented on a Task follow it (ADR-0112). People who left follow
 * nothing, so without a roster there is nobody to add.
 */
export function migrateTaskFollowers(tx: SqliteExecutor): string {
  const hasRoster =
    tx.get("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ws_roster'") !== undefined;
  const follow = `
    INSERT INTO task_followers (task_id, account_id, following)
    SELECT task_id, account_id, 1 FROM (
      SELECT id AS task_id, created_by AS account_id FROM tasks
      UNION SELECT id, owner_id FROM tasks
      UNION SELECT t.task_id, c.author_id
      FROM task_comments c JOIN task_comment_threads t ON t.id = c.thread_id
    )
    WHERE account_id IN (SELECT account_id FROM ws_roster);
  `;
  return `
    CREATE TABLE task_followers (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL,
      -- 0 is somebody who stopped. Only they can change it.
      following INTEGER NOT NULL CHECK (following IN (0, 1)),
      PRIMARY KEY (task_id, account_id)
    ) WITHOUT ROWID;
    CREATE INDEX task_followers_account_idx ON task_followers (account_id);
    ${hasRoster ? follow : ""}
  `;
}
