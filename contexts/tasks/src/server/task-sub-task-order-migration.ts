import type { SqliteExecutor } from "@sigo/sqlite-store";

import { migrateTaskHistory } from "./task-history-migration.ts";

// Task positions are also stored in undo receipts and the Workspace sync log.
// Only rename the field on Task positions, leaving Documents' order intact.
function renameTaskOrder(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(renameTaskOrder);
  if (typeof value !== "object" || value === null) return value;
  const row = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, renameTaskOrder(item)]),
  );
  if (Object.hasOwn(row, "parentTaskId") && Object.hasOwn(row, "sortKey")) {
    row["subTaskOrderKey"] = row["sortKey"];
    delete row["sortKey"];
  }
  return row;
}

export function migrateSubTaskOrder(tx: SqliteExecutor): string {
  migrateTaskHistory(tx, "sortKey", renameTaskOrder);
  return "ALTER TABLE tasks RENAME COLUMN sort_key TO sub_task_order_key;";
}
