import type { WorkspaceHookContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { TASK_LABEL_RESTORE_WINDOW_MS } from "../contract/task-label-lifecycle.ts";
import { TASK_LABELS_COLLECTION } from "../contract/task-labels.ts";
import { taskLabelPurgeAlarmOwner } from "./task-label-records.ts";

const idSchema = z.object({ id: z.string() });
const retryOwner = "tasks:purge-label-retry";

export async function purgeExpiredTaskLabels(ctx: WorkspaceHookContext): Promise<void> {
  try {
    await ctx.runSystemTransaction((system) => {
      const expired = system.tx.all(
        `WITH RECURSIVE expired(id, depth) AS (
           SELECT id, 0 FROM task_labels WHERE deleted_at <= ?
           UNION ALL
           SELECT label.id, parent.depth + 1 FROM task_labels label
           JOIN expired parent ON parent.id = label.merged_into_id
         )
         SELECT id FROM expired ORDER BY depth DESC, id`,
        system.now - TASK_LABEL_RESTORE_WINDOW_MS,
      );
      for (const row of expired) {
        const { id } = idSchema.parse(row);
        // Delete leaf aliases first to avoid SQLite's foreign-key trigger depth limit.
        system.tx.run("DELETE FROM task_labels WHERE id = ?", id);
        system.cancelAlarm(taskLabelPurgeAlarmOwner(id));
        system.emitChange({
          collection: TASK_LABELS_COLLECTION,
          op: "delete",
          entityId: id,
          payload: null,
        });
      }
      system.cancelAlarm(retryOwner);
    });
  } catch (error) {
    // The kernel has already consumed due alarms when it invokes module hooks.
    await ctx.scheduleAlarm(retryOwner, ctx.now + 60_000);
    throw error;
  }
}
