import type { SqliteExecutor } from "@sigo/sqlite-store";

import { taskBatchOutcomeGuard } from "./task-create-batch-migration.ts";
import { migrateTaskHistory } from "./task-history-migration.ts";

function addOutcome(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(addOutcome);
  if (typeof value !== "object" || value === null) return value;
  const row = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, addOutcome(item)]),
  );
  if ("title" in row && "statusId" in row && "parentTaskId" in row && !("outcomeId" in row)) {
    row.outcomeId = null;
  }
  return row;
}

/** v8 and early v9 receipts predate outcome membership. Preserve their IDs, sequences and results. */
export function migrateTaskOutcomes(tx: SqliteExecutor): string {
  migrateTaskHistory(tx, "parentTaskId", addOutcome);
  return taskBatchOutcomeGuard;
}
