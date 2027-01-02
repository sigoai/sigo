import type { NamespaceMigrationSet, SqliteExecutor } from "@sigo/sqlite-store";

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
function migrateTaskOutcomes(tx: SqliteExecutor): string {
  migrateTaskHistory(tx, "parentTaskId", addOutcome);
  return taskBatchOutcomeGuard;
}

export const taskOutcomeMigrations: NamespaceMigrationSet["migrations"] = [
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
];
