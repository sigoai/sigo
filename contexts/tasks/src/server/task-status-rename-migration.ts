import type { SqliteExecutor } from "@sigo/sqlite-store";

const RENAMED_DEFAULTS = [
  { id: "status_planned", fromKey: "planned", name: "Todo", nameKey: "todo" },
  { id: "status_accepted", fromKey: "accepted", name: "Done", nameKey: "done" },
] as const;

/**
 * Renames the default statuses `Planned` and `Accepted` to `Todo` and `Done`. A status that members
 * renamed or deleted keeps its name, and so does one whose new name another live status holds.
 */
export function renameDefaultTaskStatuses(tx: SqliteExecutor): string {
  let renamed = false;
  for (const { id, fromKey, name, nameKey } of RENAMED_DEFAULTS) {
    const applies = tx.get(
      `SELECT 1 FROM task_statuses AS status
       WHERE id = ? AND name_key = ? AND merged_into_id IS NULL AND deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM task_statuses AS other
           WHERE other.name_key = ? AND other.merged_into_id IS NULL AND other.deleted_at IS NULL
         )`,
      id,
      fromKey,
      nameKey,
    );
    if (!applies) continue;
    tx.run("UPDATE task_statuses SET name = ?, name_key = ? WHERE id = ?", name, nameKey, id);
    renamed = true;
  }
  if (
    renamed &&
    tx.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ws_changes'")
  ) {
    // Existing replica cursors must request a snapshot that holds the new names.
    tx.run("DELETE FROM ws_changes");
    tx.run("UPDATE ws_meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'seq'");
  }
  return "SELECT 1;";
}
