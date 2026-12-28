import type { WorkspaceHookContext } from "@sigo/workspaces/server";

import { formatOwnerClearedNote } from "../contract.ts";
import { forgetTaskFollower } from "./task-followers.ts";
import { emitTask, projectForTask, recordTaskEvent } from "./task-store-records.ts";
import { TASK_SELECT_COLUMNS, parseStoredTaskRow, toTaskRow } from "./task-store-schema.ts";
import { forgetTaskUpdates } from "./task-updates.ts";
import { deletePrivateTaskViews } from "./task-view-store.ts";

/** A person who left keeps no private View, follows no Task, has no updates and owns none. */
export async function releaseTasksOfMember(
  ctx: WorkspaceHookContext,
  event: { readonly accountId: string; readonly previousName: string | null },
): Promise<void> {
  await ctx.runSystemTransaction((txCtx) => {
    deletePrivateTaskViews(txCtx, event.accountId);
    forgetTaskFollower(txCtx, event.accountId);
    forgetTaskUpdates(txCtx, event.accountId);
  });
  const affected = ctx.store.all(
    `SELECT ${TASK_SELECT_COLUMNS}
     FROM tasks
     WHERE owner_id = ? AND deleted_at IS NULL`,
    event.accountId,
  );
  if (affected.length === 0) return;

  const memberLabel = event.previousName ?? event.accountId;
  const note = formatOwnerClearedNote(memberLabel);

  await ctx.runSystemTransaction((txCtx) => {
    for (const raw of affected) {
      const row = parseStoredTaskRow(raw);
      txCtx.tx.run(
        "UPDATE tasks SET owner_id = NULL, updated_at = ? WHERE id = ?",
        txCtx.now,
        row.id,
      );
      recordTaskEvent(txCtx, {
        taskId: row.id,
        kind: "owner_cleared",
        actorAccountId: null,
        actorName: null,
        fromValue: event.accountId,
        toValue: null,
        previousOwnerName: event.previousName,
        nextOwnerName: null,
        note,
        createdAt: txCtx.now,
      });
      const updatedTask = toTaskRow(
        { ...row, owner_id: null, updated_at: txCtx.now },
        txCtx.workspaceKey,
        projectForTask(txCtx.tx, row),
      );
      emitTask(txCtx, updatedTask);
    }
  });
}
