import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { keepTaskCommentAttachments } from "./task-comment-attachment-migration.ts";
import {
  DELETE_TASK_COMMENTS_SQL,
  migrateTaskCommentThreads,
} from "./task-comment-thread-migration.ts";
import { migrateTaskFollowers } from "./task-followers-migration.ts";
import { TASK_MENTION_OUTBOX_SQL } from "./task-mention-outbox-migration.ts";
import { TASK_UPDATES_SQL } from "./task-updates-migration.ts";

export const TASK_COMMENT_REACTIONS_SQL = `
  CREATE TABLE task_comment_reactions (
    comment_id TEXT NOT NULL REFERENCES task_comments(id) ON DELETE CASCADE,
    account_id TEXT NOT NULL,
    emoji TEXT NOT NULL,
    account_name TEXT,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (comment_id, account_id, emoji)
  );
`;

export const TASK_COMMENT_MENTIONS_SQL = `
  CREATE TABLE task_comment_mentions (
    comment_id TEXT NOT NULL REFERENCES task_comments(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('member', 'task')),
    target_id TEXT NOT NULL,
    first_at INTEGER NOT NULL,
    -- 0 once the text does not name it any more.
    is_current INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY (comment_id, kind, target_id)
  ) WITHOUT ROWID;
  CREATE INDEX task_comment_mentions_target_idx ON task_comment_mentions (kind, target_id);
`;

/** What people say about a Task, and who follows it (ADR-0112). New ones take the next free number. */
export const TASK_DISCUSSION_MIGRATIONS: NamespaceMigrationSet["migrations"] = [
  { version: 31, name: "thread_task_comments", sql: migrateTaskCommentThreads },
  { version: 32, name: "delete_task_comments", sql: DELETE_TASK_COMMENTS_SQL },
  { version: 33, name: "react_to_task_comments", sql: TASK_COMMENT_REACTIONS_SQL },
  { version: 34, name: "create_task_followers", sql: migrateTaskFollowers },
  { version: 35, name: "record_task_comment_mentions", sql: TASK_COMMENT_MENTIONS_SQL },
  { version: 36, name: "keep_task_comment_attachments", sql: keepTaskCommentAttachments },
  { version: 37, name: "create_task_update_items", sql: TASK_UPDATES_SQL },
  { version: 38, name: "create_task_mention_outbox", sql: TASK_MENTION_OUTBOX_SQL },
];
