import type { WorkspaceSystemTxContext } from "@sigo/workspaces/server";

import type { TaskRow } from "../contract.ts";
import { emitTask, placementForTask } from "./task-store-records.ts";
import { readStoredTask, toTaskRow } from "./task-store-schema.ts";

// Task description snapshot back-write from CollabRoom (SIGO-651).

/**
 * Updates a Task's derived `descriptionMarkdown` snapshot inside a `WorkspaceStore` system transaction
 * (called by `CollabRoom` back-write in SIGO-651) and emits a sync delta to connected clients.
 */
export function updateTaskDescriptionSnapshot(
  txCtx: WorkspaceSystemTxContext,
  input: { readonly taskId: string; readonly descriptionMarkdown: string },
): TaskRow | null {
  const existing = readStoredTask(txCtx.tx, input.taskId);
  if (!existing || existing.deleted_at !== null) return null;
  if (existing.description_markdown === input.descriptionMarkdown) {
    return toTaskRow(existing, txCtx.workspaceKey, placementForTask(txCtx.tx, existing));
  }
  txCtx.tx.run(
    "UPDATE tasks SET description_markdown = ?, updated_at = ? WHERE id = ?",
    input.descriptionMarkdown,
    txCtx.now,
    existing.id,
  );
  const task = toTaskRow(
    {
      ...existing,
      description_markdown: input.descriptionMarkdown,
      updated_at: txCtx.now,
    },
    txCtx.workspaceKey,
    placementForTask(txCtx.tx, existing),
  );
  emitTask(txCtx, task);
  return task;
}
