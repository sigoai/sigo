import type { NamespaceMigrationSet } from "@sigo/sqlite-store";

export const taskBulkMigration: NamespaceMigrationSet["migrations"][number] = {
  version: 15,
  name: "track_task_bulk_operations",
  sql: `
    CREATE TABLE task_field_writes (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      field TEXT NOT NULL,
      operation_id TEXT NOT NULL,
      actor_account_id TEXT NOT NULL,
      actor_name TEXT,
      previous_value TEXT,
      PRIMARY KEY (task_id, field)
    );

    INSERT INTO task_field_writes (task_id, field, operation_id, actor_account_id, previous_value)
      SELECT task_id, 'statusId', operation_id, actor_account_id, previous_status_id
      FROM task_status_writes;
    DROP TABLE task_status_writes;

    CREATE TRIGGER task_field_writes_clear_on_lifecycle AFTER UPDATE OF deleted_at ON tasks
      WHEN OLD.deleted_at IS NOT NEW.deleted_at
      BEGIN
        DELETE FROM task_field_writes WHERE task_id = NEW.id;
      END;

    CREATE TRIGGER task_field_writes_clear_on_owner_change AFTER UPDATE OF owner_id ON tasks
      WHEN OLD.owner_id IS NOT NEW.owner_id
      BEGIN
        DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'ownerId';
      END;

    CREATE TABLE task_bulk_operations (
      id TEXT PRIMARY KEY,
      actor_account_id TEXT NOT NULL,
      inverse_json TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    );
  `,
};
