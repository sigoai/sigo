import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

/** Rewrite retained Task rows, including nested rows in batch results and change receipts. */
export function migrateTaskHistory(
  tx: SqliteExecutor,
  field: string,
  transform: (value: unknown) => unknown,
): void {
  const migrateJson = (table: string, column: string, filter = "1 = 1") => {
    let afterRowId = 0;
    for (;;) {
      const rows = z.array(z.object({ row_id: z.number(), data: z.string() })).parse(
        tx.all(
          `SELECT rowid AS row_id, ${column} AS data FROM ${table}
           WHERE rowid > ? AND (${filter}) AND instr(${column}, ?) > 0
           ORDER BY rowid LIMIT 100`,
          afterRowId,
          `"${field}"`,
        ),
      );
      if (rows.length === 0) break;
      for (const row of rows) {
        const updated = JSON.stringify(transform(JSON.parse(row.data)));
        if (updated !== row.data) {
          tx.run(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, updated, row.row_id);
        }
        afterRowId = row.row_id;
      }
    }
  };
  if (field === "sortKey") migrateJson("task_move_operations", "positions_json");
  migrateJson("task_create_batches", "result_json");
  // WorkspaceStore runs its kernel migrations before the Tasks migrations.
  if (tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_changes'")) {
    migrateJson("ws_changes", "payload", "collection = 'tasks'");
    migrateJson("ws_mutations", "result_json");
    migrateJson("ws_mutations", "changes_json");
  }
}
