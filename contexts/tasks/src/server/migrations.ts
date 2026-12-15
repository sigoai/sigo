import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { TASKS_COLLECTION } from "../contract.ts";
import { rebuildOrderedTasksSql } from "./task-tree-migration.ts";

// Forward-only SQLite migrations for the Tasks content module inside `WorkspaceStore` (ADR-0059).

export const TASKS_DO_MIGRATIONS: NamespaceMigrationSet = {
  namespace: "tasks",
  prefix: "task_",
  primaryTable: TASKS_COLLECTION,
  migrations: [
    {
      version: 1,
      name: "create_task_items",
      sql: `
        CREATE TABLE task_items (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL UNIQUE,
          title TEXT NOT NULL,
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          deleted_at INTEGER
        );

        CREATE INDEX task_items_deleted_number_idx ON task_items (deleted_at, number);
      `,
    },
    {
      version: 2,
      name: "expand_task_domain_tables",
      sql: `
        CREATE TABLE task_statuses (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          category TEXT NOT NULL,
          position INTEGER NOT NULL,
          anchor TEXT,
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX task_statuses_category_pos_idx ON task_statuses (category, position);

        ALTER TABLE task_items ADD COLUMN status_id TEXT NOT NULL DEFAULT 'status_planned';
        ALTER TABLE task_items ADD COLUMN priority TEXT NOT NULL DEFAULT 'none';
        ALTER TABLE task_items ADD COLUMN owner_id TEXT;
        ALTER TABLE task_items ADD COLUMN due_date TEXT;
        ALTER TABLE task_items ADD COLUMN description_markdown TEXT NOT NULL DEFAULT '';
        ALTER TABLE task_items ADD COLUMN description_source TEXT NOT NULL DEFAULT 'client';
        ALTER TABLE task_items ADD COLUMN project_id TEXT;
        ALTER TABLE task_items ADD COLUMN parent_task_id TEXT;
        ALTER TABLE task_items ADD COLUMN deleted_by TEXT;
        ALTER TABLE task_items ADD COLUMN deleted_by_name TEXT;

        CREATE INDEX task_items_owner_idx ON task_items (owner_id) WHERE deleted_at IS NULL;
        CREATE INDEX task_items_deleted_at_idx ON task_items (deleted_at) WHERE deleted_at IS NOT NULL;

        CREATE TABLE task_events (
          id TEXT PRIMARY KEY,
          task_id TEXT NOT NULL,
          kind TEXT NOT NULL,
          actor_account_id TEXT,
          actor_name TEXT,
          from_value TEXT,
          to_value TEXT,
          note TEXT,
          created_at INTEGER NOT NULL
        );

        CREATE INDEX task_events_task_created_idx ON task_events (task_id, created_at, id);
      `,
    },
    {
      version: 3,
      name: "add_task_event_owner_names",
      sql: `
        ALTER TABLE task_events ADD COLUMN previous_owner_name TEXT;
        ALTER TABLE task_events ADD COLUMN next_owner_name TEXT;
      `,
    },
    {
      version: 4,
      name: "create_task_comments",
      sql: (tx) => {
        // Preview builds recorded a comments-only v3. Published v3 added the owner names.
        const columns = new Set(tx.all("PRAGMA table_info(task_events)").map(({ name }) => name));
        const previousOwner = columns.has("previous_owner_name")
          ? ""
          : "ALTER TABLE task_events ADD COLUMN previous_owner_name TEXT;";
        const nextOwner = columns.has("next_owner_name")
          ? ""
          : "ALTER TABLE task_events ADD COLUMN next_owner_name TEXT;";
        return `
          ${previousOwner}
          ${nextOwner}
          CREATE TABLE IF NOT EXISTS task_comments (
            id TEXT PRIMARY KEY,
            task_id TEXT NOT NULL REFERENCES task_items(id) ON DELETE CASCADE,
            body TEXT NOT NULL,
            author_id TEXT NOT NULL,
            created_at INTEGER NOT NULL
          );
          CREATE INDEX IF NOT EXISTS task_comments_task_created_idx
            ON task_comments (task_id, created_at, id);
        `;
      },
    },
    {
      version: 5,
      name: "rename_task_items_to_tasks",
      sql: `
        ALTER TABLE task_items RENAME TO tasks;
        DROP INDEX task_items_deleted_number_idx;
        DROP INDEX task_items_owner_idx;
        DROP INDEX task_items_deleted_at_idx;
        CREATE INDEX task_deleted_number_idx ON tasks (deleted_at, number);
        CREATE INDEX task_owner_idx ON tasks (owner_id) WHERE deleted_at IS NULL;
        CREATE INDEX task_deleted_at_idx ON tasks (deleted_at) WHERE deleted_at IS NOT NULL;
      `,
    },
    {
      version: 6,
      name: "store_project_only_on_root_tasks",
      sql: `
        UPDATE tasks SET project_id = NULL WHERE parent_task_id IS NOT NULL AND project_id IS NOT NULL;
        CREATE INDEX task_parent_idx ON tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;
      `,
    },
    {
      version: 7,
      name: "rebuild_ordered_tasks",
      sql: rebuildOrderedTasksSql,
    },
  ],
};
