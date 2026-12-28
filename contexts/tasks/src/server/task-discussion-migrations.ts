import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { keepTaskCommentAttachments } from "./task-comment-attachment-migration.ts";
import { TASK_COMMENT_MENTIONS_SQL } from "./task-comment-mentions.ts";
import { TASK_COMMENT_REACTIONS_SQL } from "./task-comment-reactions.ts";
import {
  DELETE_TASK_COMMENTS_SQL,
  migrateTaskCommentThreads,
} from "./task-comment-thread-migration.ts";
import { migrateTaskFollowers } from "./task-followers-migration.ts";
import { TASK_MENTION_OUTBOX_SQL } from "./task-mention-outbox.ts";
import { TASK_UPDATES_SQL } from "./task-updates-migration.ts";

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
