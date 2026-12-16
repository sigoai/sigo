import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskLabelRow } from "../contract/task-labels.ts";

const restoreReceiptSchema = z.object({
  id: z.string(),
  archivedAt: z.number().int(),
  currentVersion: z.number().int().nullable(),
  restoredVersion: z.number().int(),
});

export function recordTaskLabelRestore(
  ctx: WorkspaceMutationContext,
  operationId: string,
  id: string,
  archivedAt: number,
): void {
  ctx.tx.run(
    `INSERT OR IGNORE INTO task_label_undo_restores
       (actor_id, operation_id, label_id, archived_at, catalog_version)
       SELECT ?, ?, id, ?, catalog_version FROM task_labels WHERE id = ?`,
    ctx.actorAccountId,
    operationId,
    archivedAt,
    id,
  );
}

export function planTaskLabelRestoreUndo(
  ctx: WorkspaceMutationContext,
  operationId: string,
  labels: ReadonlyMap<string, TaskLabelRow>,
): TaskLabelRow[] {
  const rows = ctx.tx.all(
    `SELECT receipt.label_id AS id, receipt.archived_at AS archivedAt,
            receipt.catalog_version AS restoredVersion, label.catalog_version AS currentVersion
       FROM task_label_undo_restores receipt
       LEFT JOIN task_labels label ON label.id = receipt.label_id
       WHERE receipt.actor_id = ? AND receipt.operation_id = ?
       ORDER BY receipt.label_id`,
    ctx.actorAccountId,
    operationId,
  );
  const archives: TaskLabelRow[] = [];
  for (const row of rows) {
    const { id, archivedAt, restoredVersion, currentVersion } = restoreReceiptSchema.parse(row);
    const label = labels.get(id);
    if (!label || currentVersion !== restoredVersion) {
      const name = (label && ctx.getMember(label.updatedBy)?.name) ?? "Someone";
      throw new WorkspaceStoreError(
        "CONFLICT",
        `${name} changed ${label?.name ?? "a label"} after you did. Nothing was changed.`,
      );
    }
    archives.push({ ...label, archivedAt });
  }
  return archives;
}
