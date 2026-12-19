import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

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
  const migrateJson = (table: string, column: string, filter = "1 = 1") => {
    let afterRowId = 0;
    for (;;) {
      const rows = z.array(z.object({ row_id: z.number(), data: z.string() })).parse(
        tx.all(
          `SELECT rowid AS row_id, ${column} AS data FROM ${table}
           WHERE rowid > ? AND (${filter}) AND instr(${column}, '"sortKey"') > 0
           ORDER BY rowid LIMIT 100`,
          afterRowId,
        ),
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        const updated = JSON.stringify(renameTaskOrder(JSON.parse(row.data)));
        if (updated !== row.data) {
          tx.run(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, updated, row.row_id);
        }
        afterRowId = row.row_id;
      }
    }
  };
  migrateJson("task_move_operations", "positions_json");
  migrateJson("task_create_batches", "result_json");
  // WorkspaceStore runs its kernel migrations before the Tasks migrations.
  if (tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_changes'")) {
    migrateJson("ws_changes", "payload", "collection = 'tasks'");
    migrateJson("ws_mutations", "result_json");
    migrateJson("ws_mutations", "changes_json");
  }
  return "ALTER TABLE tasks RENAME COLUMN sort_key TO sub_task_order_key;";
}
