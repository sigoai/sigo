import type { SqliteExecutor } from "@sigo/sqlite-store";
import { z } from "zod";

import { memberAssignee } from "../domain/assignee.ts";

const oldAccountId = z.string().nullable();

function migrateValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(migrateValues);
  if (typeof value !== "object" || value === null) return value;
  if (
    "previousWrites" in value &&
    value.previousWrites &&
    typeof value.previousWrites === "object" &&
    "ownerId" in value.previousWrites
  ) {
    const writes = value.previousWrites;
    const write = writes.ownerId;
    if (write && typeof write === "object" && "previousValue" in write) {
      const previous = memberAssignee(oldAccountId.parse(write.previousValue));
      write.previousValue = previous === null ? null : JSON.stringify(previous);
    }
    Object.assign(writes, { assignee: write });
    delete writes.ownerId;
  }
  const row = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, migrateValues(item)]),
  );
  if ("ownerIds" in row) {
    row.assignees = z
      .array(oldAccountId)
      .parse(row.ownerIds)
      .map((id) => (id === "me" ? id : memberAssignee(id)));
    delete row.ownerIds;
  }
  if (row.grouping === "owner") row.grouping = "assignee";
  if (row.swimlanes === "owner") row.swimlanes = "assignee";
  for (const [before, after] of [
    ["ownerId", "assignee"],
    ["previousOwnerId", "previousAssignee"],
    ["nextOwnerId", "nextAssignee"],
  ] as const) {
    if (!(before in row)) continue;
    row[after] = memberAssignee(oldAccountId.parse(row[before]));
    delete row[before];
  }
  return row;
}

export function migrateTaskAssignees(tx: SqliteExecutor): string {
  const rows = z.array(z.object({ rowid: z.number(), data: z.string() }));
  function rewrite(table: string, column: string, filter = "1 = 1") {
    let cursor = 0;
    for (;;) {
      const batch = rows.parse(
        tx.all(
          `SELECT rowid, ${column} AS data FROM ${table}
         WHERE rowid > ? AND (${filter}) AND instr(lower(${column}), 'owner') > 0
         ORDER BY rowid LIMIT 100`,
          cursor,
        ),
      );
      if (batch.length === 0) return;
      for (const { rowid, data } of batch) {
        const updated = JSON.stringify(migrateValues(JSON.parse(data)));
        if (updated !== data)
          tx.run(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, updated, rowid);
        cursor = rowid;
      }
    }
  }
  rewrite("task_views", "definition");
  rewrite("task_create_batches", "result_json");
  rewrite("task_bulk_operations", "inverse_json");
  rewrite("task_manual_order_operations", "positions_json");
  if (tx.get("SELECT 1 FROM sqlite_master WHERE name = 'ws_mutations'")) {
    rewrite(
      "ws_mutations",
      "result_json",
      "mutation_type LIKE 'tasks.%' OR mutation_type LIKE 'taskViews.%'",
    );
  }
  // Encoding existing assignments must not invalidate creation Undo as a user edit.
  const { sql } = z
    .object({ sql: z.string() })
    .parse(tx.get("SELECT sql FROM sqlite_master WHERE name = 'task_batch_item_updated'"));
  const batchTrigger = sql.replaceAll("owner_id", "assignee");
  return `
        DROP INDEX task_owner_idx;
        DROP TRIGGER task_field_writes_clear_on_owner_change;
        UPDATE task_field_writes SET field = 'assignee',
          previous_value = CASE WHEN previous_value IS NOT NULL THEN json_object('kind', 'member', 'accountId', previous_value) END
        WHERE field = 'ownerId';
        DROP TRIGGER task_batch_item_updated;

        ALTER TABLE tasks RENAME COLUMN owner_id TO assignee;
        UPDATE tasks SET assignee = json_object('kind', 'member', 'accountId', assignee) WHERE assignee IS NOT NULL;
        ${batchTrigger};
        CREATE INDEX task_assignee_idx ON tasks (assignee) WHERE deleted_at IS NULL;
        ALTER TABLE task_events RENAME COLUMN previous_owner_name TO previous_assignee_name;
        ALTER TABLE task_events RENAME COLUMN next_owner_name TO next_assignee_name;
        UPDATE task_events SET note = substr(note, length('Owner cleared: ') + 1) || ', so the Task is unassigned'
        WHERE kind = 'owner_cleared' AND note LIKE 'Owner cleared: %';
        UPDATE task_events SET kind = CASE WHEN to_value IS NULL THEN 'unassigned' ELSE 'assigned' END
        WHERE kind IN ('owner_changed', 'owner_cleared');
        CREATE TRIGGER task_field_writes_clear_on_assignee_change AFTER UPDATE OF assignee ON tasks
        WHEN OLD.assignee IS NOT NEW.assignee
        BEGIN
          DELETE FROM task_field_writes WHERE task_id = NEW.id AND field = 'assignee';
        END;
  `;
}
