import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

import { TASKS_COLLECTION, TASK_STATUS_ROLES } from "../contract.ts";
import { migrateTaskAssignees } from "./task-assignee-migration.ts";
import { taskBulkMigration } from "./task-bulk-migration.ts";
import { taskCreateBatchSql } from "./task-create-batch-migration.ts";
import { taskDeliveriesSql } from "./task-delivery-migration.ts";
import { TASK_DISCUSSION_MIGRATIONS } from "./task-discussion-migrations.ts";
import {
  taskLabelsSql,
  taskLabelUndoSql,
  taskLabelGroupsSql,
  taskLabelRestoreUndoSql,
} from "./task-label-migration.ts";
import { migrateTaskManualOrder, normalizeManualOrderKeys } from "./task-manual-order-migration.ts";
import { migrateTaskOutcomes } from "./task-outcome-migration.ts";
import { taskRelationsSql } from "./task-relation-migration.ts";
import { migrateTaskStatuses } from "./task-status-migration.ts";
import { renameDefaultTaskStatuses } from "./task-status-rename-migration.ts";
import { migrateSubTaskOrder } from "./task-sub-task-order-migration.ts";
import { rebuildOrderedTasksSql } from "./task-tree-migration.ts";
import { CREATE_TASK_VIEWS_SQL } from "./task-view-migration.ts";
import { taskWorkSql, taskBatchWorkGuardSql } from "./task-work-migration.ts";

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
    {
      version: 8,
      name: "retain_task_deletion_recovery",
      sql: `
        CREATE TABLE task_deletion_recovery (
          root_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
          mutation_id TEXT,
          parent_number INTEGER,
          project_id TEXT
        );

        WITH RECURSIVE tree(id, project_id) AS (
          SELECT id, project_id FROM tasks WHERE parent_task_id IS NULL
          UNION
          SELECT child.id, parent.project_id
          FROM tasks child JOIN tree parent ON child.parent_task_id = parent.id
        )
        INSERT INTO task_deletion_recovery (root_id, parent_number, project_id)
        SELECT task.id, parent.number, tree.project_id
        FROM tasks task
        LEFT JOIN tasks parent ON parent.id = task.parent_task_id
        LEFT JOIN tree ON tree.id = task.id
        WHERE task.deleted_at IS NOT NULL AND task.delete_root_id = task.id;

        UPDATE tasks AS child
        SET parent_task_id = NULL, sort_key = NULL, position_operation_id = NULL,
            project_id = (
              SELECT recovery.project_id
              FROM tasks parent
              JOIN task_deletion_recovery recovery ON recovery.root_id = parent.delete_root_id
              WHERE parent.id = child.parent_task_id
            )
        WHERE child.deleted_at IS NULL AND child.parent_task_id IN (
          SELECT id FROM tasks WHERE deleted_at IS NOT NULL
        );

        CREATE TABLE task_purged_ids (
          id TEXT PRIMARY KEY,
          number INTEGER NOT NULL,
          project_id TEXT
        );
      `,
    },
    {
      version: 9,
      name: "record_guarded_task_creation_batches",
      sql: taskCreateBatchSql,
    },
    {
      version: 10,
      name: "track_task_status_write_ownership",
      sql: `
        CREATE TABLE task_status_writes (
          task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
          operation_id TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          previous_status_id TEXT NOT NULL
        );
      `,
    },
    {
      version: 11,
      name: "reserve_description_conversion_sources",
      sql: `
        CREATE TABLE task_description_conversions (
          batch_id TEXT PRIMARY KEY REFERENCES task_create_batches(id) ON DELETE CASCADE,
          source_task_id TEXT NOT NULL,
          source_json TEXT NOT NULL
        );

        CREATE TABLE task_conversion_claims (
          source_task_id TEXT NOT NULL,
          source_key TEXT NOT NULL,
          block_id TEXT NOT NULL,
          range_from INTEGER NOT NULL,
          range_to INTEGER NOT NULL,
          whole_item INTEGER NOT NULL,
          batch_id TEXT NOT NULL REFERENCES task_description_conversions(batch_id) ON DELETE CASCADE,
          PRIMARY KEY (source_task_id, source_key)
        );

        CREATE INDEX task_conversion_claims_block_idx
          ON task_conversion_claims (source_task_id, block_id);
        CREATE INDEX task_conversion_claims_batch_idx
          ON task_conversion_claims (batch_id);
      `,
    },
    {
      version: 12,
      name: "record_stable_conversion_ranges_and_purged_batches",
      sql: `
        ALTER TABLE task_conversion_claims ADD COLUMN spans_json TEXT;
        ALTER TABLE task_create_batches ADD COLUMN purged INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX task_create_batch_items_batch_idx ON task_create_batch_items (batch_id);
        CREATE INDEX task_description_conversions_source_idx
          ON task_description_conversions (source_task_id);
      `,
    },
    { version: 13, name: "task_labels_and_assignments", sql: taskLabelsSql },
    {
      version: 14,
      name: "record_task_write_attribution",
      sql: `
        ALTER TABLE task_events ADD COLUMN via TEXT;
        ALTER TABLE task_events ADD COLUMN reason TEXT;
      `,
    },
    taskBulkMigration,
    { version: 16, name: "task_label_undo", sql: taskLabelUndoSql },
    { version: 17, name: "task_label_groups", sql: taskLabelGroupsSql },
    {
      version: 18,
      name: "task_label_merge_undo",
      sql: `
        ALTER TABLE task_labels ADD COLUMN merge_operation_id TEXT;
        ALTER TABLE task_labels ADD COLUMN merge_actor_id TEXT;
      `,
    },
    {
      version: 19,
      name: "task_label_lifecycle",
      sql: `
        ALTER TABLE task_labels ADD COLUMN lifecycle_operation_id TEXT;
        ALTER TABLE task_labels ADD COLUMN lifecycle_actor_id TEXT;
        ALTER TABLE task_labels ADD COLUMN deleted_by_name TEXT;
        CREATE INDEX task_labels_deleted_idx ON task_labels (deleted_at) WHERE deleted_at IS NOT NULL;
      `,
    },
    { version: 20, name: "task_label_restore_undo", sql: taskLabelRestoreUndoSql },
    {
      version: 21,
      name: "task_statuses_roles_and_fields",
      sql: migrateTaskStatuses,
    },
    {
      version: 22,
      name: "drop_legacy_task_status_columns",
      sql: `
        ALTER TABLE task_statuses DROP COLUMN anchor;
        ALTER TABLE task_statuses DROP COLUMN is_default;
      `,
    },
    {
      version: 23,
      name: "task_status_settings_and_undo",
      sql: `
        CREATE TABLE task_status_versions (
          status_id TEXT PRIMARY KEY,
          version INTEGER NOT NULL
        );
        CREATE TABLE task_status_category_versions (
          category TEXT PRIMARY KEY,
          version INTEGER NOT NULL
        );
        CREATE TABLE task_status_undo_operations (
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          undone INTEGER NOT NULL DEFAULT 0,
          receipt_json TEXT NOT NULL,
          PRIMARY KEY (actor_id, operation_id)
        );
      `,
    },
    {
      version: 24,
      name: "task_status_role_moves_and_undo",
      sql: `
        CREATE TABLE task_status_role_moves (
          role TEXT PRIMARY KEY CHECK (role IN (${TASK_STATUS_ROLES.map((role) => `'${role}'`).join(", ")})),
          version INTEGER NOT NULL,
          actor_id TEXT NOT NULL,
          actor_name TEXT
        );
        CREATE TABLE task_status_role_move_undo_operations (
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          undone INTEGER NOT NULL DEFAULT 0,
          receipt_json TEXT NOT NULL,
          PRIMARY KEY (actor_id, operation_id)
        );
      `,
    },
    {
      version: 25,
      name: "task_status_delete_merge_and_audit",
      sql: `
        CREATE TABLE task_status_delete_operations (
          status_id TEXT PRIMARY KEY REFERENCES task_statuses(id) ON DELETE CASCADE,
          operation_id TEXT NOT NULL,
          actor_account_id TEXT NOT NULL,
          actor_name TEXT,
          target_status_id TEXT,
          deleted_at INTEGER NOT NULL
        );
        CREATE TABLE task_status_delete_undo_operations (
          actor_id TEXT NOT NULL,
          operation_id TEXT NOT NULL,
          undone INTEGER NOT NULL DEFAULT 0,
          receipt_json TEXT NOT NULL,
          PRIMARY KEY (actor_id, operation_id)
        );
      `,
    },
    { version: 26, name: "rename_sub_task_order_key", sql: migrateSubTaskOrder },
    { version: 27, name: "add_manual_order_key", sql: migrateTaskManualOrder },
    {
      version: 28,
      name: "protect_board_move_undo",
      sql: `
        ALTER TABLE task_manual_order_operations ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX task_manual_order_operation_time ON task_manual_order_operations(created_at);
        CREATE TRIGGER task_manual_order_clear_on_lifecycle AFTER UPDATE OF deleted_at ON tasks
        WHEN OLD.deleted_at IS NOT NEW.deleted_at
        BEGIN
          UPDATE tasks SET manual_order_operation_id = NULL WHERE id = NEW.id;
        END;
        CREATE TRIGGER task_batch_item_manual_move AFTER UPDATE OF manual_order_operation_id ON tasks
        WHEN OLD.manual_order_operation_id IS NOT NEW.manual_order_operation_id
        BEGIN
          UPDATE task_create_batch_items SET conflict = 'moved'
          WHERE task_id = NEW.id AND conflict IS NULL;
        END;
        CREATE TRIGGER task_field_writes_clear_on_project_change AFTER UPDATE OF project_id, parent_task_id ON tasks
        WHEN OLD.project_id IS NOT NEW.project_id OR OLD.parent_task_id IS NOT NEW.parent_task_id
        BEGIN
          DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'projectId';
        END;
        CREATE TRIGGER task_field_writes_clear_on_status_change AFTER UPDATE OF status_id ON tasks
        WHEN OLD.status_id IS NOT NEW.status_id
        BEGIN
          DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'statusId';
        END;
        CREATE TRIGGER task_field_writes_clear_on_priority_change AFTER UPDATE OF priority ON tasks
        WHEN OLD.priority IS NOT NEW.priority
        BEGIN
          DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'priority';
        END;
      `,
    },
    { version: 29, name: "normalize_manual_order_keys", sql: normalizeManualOrderKeys },
    { version: 30, name: "create_task_views", sql: CREATE_TASK_VIEWS_SQL },
    ...TASK_DISCUSSION_MIGRATIONS,
    {
      version: 39,
      name: "task_assignee",
      sql: migrateTaskAssignees,
    },
    { version: 40, name: "task_work", sql: taskWorkSql },
    { version: 41, name: "task_batch_work_guard", sql: taskBatchWorkGuardSql },
    { version: 42, name: "rename_default_task_statuses", sql: renameDefaultTaskStatuses },
    { version: 43, name: "task_relations", sql: taskRelationsSql },
    { version: 44, name: "task_deliveries", sql: taskDeliveriesSql },
    {
      version: 45,
      name: "task_outcomes",
      sql: `
        ALTER TABLE tasks ADD COLUMN outcome_id TEXT
          CHECK (outcome_id IS NULL OR (parent_task_id IS NULL AND project_id IS NOT NULL));
        CREATE INDEX task_by_outcome ON tasks(outcome_id) WHERE outcome_id IS NOT NULL;
      `,
    },
    { version: 46, name: "task_outcome_history_and_undo", sql: migrateTaskOutcomes },
  ],
};
