import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { allocateManualOrderKeys } from "../contract/task-manual-order.ts";
import { rebalanceStoredTaskManualOrder } from "./task-manual-order-records.ts";

export function normalizeManualOrderKeys(tx: SqliteExecutor): string {
  if (tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_mutations'")) {
    tx.run(
      "UPDATE task_manual_order_operations SET created_at = COALESCE((SELECT created_at FROM ws_mutations WHERE mutation_id = task_manual_order_operations.id LIMIT 1), 0) WHERE created_at = 0",
    );
  }
  if (
    tx.get("SELECT id FROM tasks WHERE manual_order_key LIKE '%0' LIMIT 1") ||
    tx.get(
      "SELECT id FROM task_manual_order_operations WHERE undone = 0 AND EXISTS (SELECT 1 FROM json_each(positions_json) WHERE json_extract(value, '$.previousKey') LIKE '%0') LIMIT 1",
    )
  ) {
    rebalanceStoredTaskManualOrder(tx, true);
    if (tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_changes'")) {
      tx.run("DELETE FROM ws_changes");
      tx.run(
        "UPDATE ws_meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq'",
      );
    }
  }
  return "SELECT 1;";
}

export function migrateTaskManualOrder(tx: SqliteExecutor): string {
  tx.run("ALTER TABLE tasks ADD COLUMN manual_order_key TEXT NOT NULL DEFAULT 'aV'");
  tx.run("ALTER TABLE tasks ADD COLUMN manual_order_operation_id TEXT");
  tx.run(
    "CREATE TABLE task_manual_order_operations (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, positions_json TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0)",
  );
  const rows = z.array(z.object({ id: z.string() })).parse(
    tx.all(
      `SELECT id FROM tasks ORDER BY CASE priority
       WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 WHEN 'low' THEN 3 ELSE 4 END,
       updated_at DESC, number DESC`,
    ),
  );
  const keys = allocateManualOrderKeys(rows.length);
  const byId = new Map(rows.map(({ id }, index) => [id, keys[index]!]));
  for (const [id, key] of byId) {
    tx.run("UPDATE tasks SET manual_order_key = ? WHERE id = ?", key, id);
  }

  function upgrade(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(upgrade);
    if (value === null || typeof value !== "object") return value;
    const row = Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, upgrade(item)]),
    );
    if (
      typeof row.id === "string" &&
      Object.hasOwn(row, "subTaskOrderKey") &&
      Object.hasOwn(row, "title")
    ) {
      row.manualOrderKey = byId.get(row.id) ?? "aV";
    }
    return row;
  }
  function updateReceipts(table: string, column: string) {
    const rows = z
      .array(z.object({ rowid: z.number(), data: z.string() }))
      .parse(
        tx.all(
          `SELECT rowid, ${column} AS data FROM ${table} WHERE instr(${column}, '"subTaskOrderKey"') > 0`,
        ),
      );
    for (const { rowid, data } of rows) {
      tx.run(
        `UPDATE ${table} SET ${column} = ? WHERE rowid = ?`,
        JSON.stringify(upgrade(JSON.parse(data))),
        rowid,
      );
    }
  }
  updateReceipts("task_create_batches", "result_json");
  if (tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_changes'")) {
    updateReceipts("ws_mutations", "result_json");
    updateReceipts("ws_mutations", "changes_json");
    // Existing replica cursors must request a snapshot of the newly keyed Tasks.
    tx.run("DELETE FROM ws_changes");
    tx.run("UPDATE ws_meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq'");
  }
  return "CREATE INDEX task_manual_order_idx ON tasks(manual_order_key) WHERE deleted_at IS NULL;";
}
