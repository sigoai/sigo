import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { NOTIFICATION_MIGRATION } from "./notification-migration.ts";

// The Task namespace runs first. Copy the four tables together so no foreign key
// points at a dropped table and no cascade can erase a reply during the upgrade.
export const COMMENT_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "comments",
  primaryTable: "comments",
  prefix: "comment_",
  migrations: [
    {
      version: 1,
      name: "move_task_discussions_to_subjects",
      sql: (tx) => {
        const attachments = tx.get(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'collab_attachment_entity_refs'",
        );
        return `
      CREATE TABLE comment_threads (
        id TEXT PRIMARY KEY,
        subject_kind TEXT NOT NULL CHECK (subject_kind IN ('task','document')),
        subject_id TEXT NOT NULL,
        resolved_by TEXT, resolved_by_name TEXT, resolved_at INTEGER, conclusion_id TEXT,
        CHECK ((resolved_at IS NULL) = (resolved_by IS NULL)),
        CHECK (resolved_at IS NOT NULL OR (resolved_by_name IS NULL AND conclusion_id IS NULL))
      );
      CREATE TABLE comments (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
        body TEXT, author_id TEXT NOT NULL, author_name TEXT, via TEXT,
        created_at INTEGER NOT NULL, edited_at INTEGER, deleted_at INTEGER, deleted_by TEXT, excerpt TEXT,
        CHECK (body IS NOT NULL OR deleted_at IS NOT NULL)
      );
      CREATE TABLE comment_mentions (
        comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('member','task')),
        target_id TEXT NOT NULL, first_at INTEGER NOT NULL, is_current INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (comment_id, kind, target_id)
      ) WITHOUT ROWID;
      CREATE TABLE comment_reactions (
        comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL, emoji TEXT NOT NULL, account_name TEXT, created_at INTEGER NOT NULL,
        PRIMARY KEY (comment_id, account_id, emoji)
      );
      INSERT INTO comment_threads SELECT id,'task',task_id,resolved_by,resolved_by_name,resolved_at,conclusion_id FROM task_comment_threads;
      INSERT INTO comments SELECT id,thread_id,body,author_id,author_name,via,created_at,edited_at,deleted_at,deleted_by,excerpt FROM task_comments;
      INSERT INTO comment_mentions SELECT comment_id,kind,target_id,first_at,is_current FROM task_comment_mentions;
      INSERT INTO comment_reactions SELECT comment_id,account_id,emoji,account_name,created_at FROM task_comment_reactions;
      CREATE INDEX comment_threads_subject_idx ON comment_threads(subject_kind,subject_id);
      CREATE INDEX comment_thread_idx ON comments(thread_id);
      CREATE INDEX comment_mentions_target_idx ON comment_mentions(kind,target_id);
      CREATE INDEX comment_to_forget_idx ON comments(deleted_at) WHERE deleted_at IS NOT NULL AND body IS NOT NULL;
      CREATE TRIGGER comment_task_purged AFTER DELETE ON tasks BEGIN
        DELETE FROM comment_threads WHERE subject_kind='task' AND subject_id=OLD.id;
      END;
      DROP TABLE task_comment_mentions;
      DROP TABLE task_comment_reactions;
      DROP TABLE task_comments;
      DROP TABLE task_comment_threads;
      ${attachments ? "UPDATE collab_attachment_entity_refs SET entity_type = 'comment' WHERE entity_type = 'task_comment';" : ""}
      `;
      },
    },
    { version: 2, name: "move_notifications_to_subjects", sql: NOTIFICATION_MIGRATION },
    {
      version: 3,
      name: "follow_existing_documents",
      sql: (tx) => {
        // The Documents module is optional. New Documents register the creator on insertion.
        if (!tx.get("SELECT 1 FROM sqlite_master WHERE name='documents'")) return "";
        return `INSERT INTO comment_followers(subject_key,account_id,following)
          SELECT 'document:' || d.id, r.account_id, 1 FROM documents d
          JOIN ws_roster r ON r.account_id = d.created_by
          WHERE true ON CONFLICT DO NOTHING;`;
      },
    },
    {
      version: 4,
      name: "publish_unread_assignments",
      sql: `
        INSERT INTO ws_counters(name,value) VALUES('comment_mention_summary',1)
          ON CONFLICT(name) DO UPDATE SET value=value+1;
        INSERT INTO comment_mention_outbox(account_id,revision)
          SELECT DISTINCT account_id,(SELECT value FROM ws_counters WHERE name='comment_mention_summary')
          FROM comment_update_items WHERE kind='owner' AND read_by IS NULL AND hidden=0
          ON CONFLICT(account_id) DO UPDATE SET revision=excluded.revision;
        INSERT INTO ws_alarms(owner,scheduled_at)
          SELECT 'comments:mention-summary',0 WHERE EXISTS (SELECT 1 FROM comment_mention_outbox)
          ON CONFLICT(owner) DO UPDATE SET scheduled_at=0;
      `,
    },
  ],
};
