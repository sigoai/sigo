import { setReviewWaiting } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import { assigneeAccountId, createReviewRule, isStatusCategoryClosed } from "../contract.ts";
import type { ReviewTask } from "../domain/task-review.ts";
import { readCurrentTaskDelivery } from "./task-delivery-records.ts";
import { readStatusById, readTaskStatuses } from "./task-status-records.ts";
import {
  parseAssignee,
  parseDelivery,
  parseWork,
  readStoredTask,
  type StoredTaskRow,
} from "./task-store-schema.ts";

// Who is asked about a result (ADR-0132). Nothing stores a reviewer, so none can be out of date.

type ReviewContext = WorkspaceMutationContext | WorkspaceSystemTxContext;

export function toReviewTask(task: StoredTaskRow): ReviewTask {
  return {
    id: task.id,
    parentTaskId: task.parent_task_id,
    statusId: task.status_id,
    assignee: parseAssignee(task.assignee),
    work: parseWork(task.work_json),
    delivery: parseDelivery(task.delivery_json),
  };
}

function isReviewedAbove(tx: SqliteExecutor, task: StoredTaskRow): boolean {
  if (task.parent_task_id === null) return false;
  const reviewedWith = createReviewRule(readTaskStatuses(tx), (id) => {
    const above = readStoredTask(tx, id);
    return above?.deleted_at === null ? toReviewTask(above) : undefined;
  });
  return reviewedWith(toReviewTask(task)) !== null;
}

/**
 * Asks the person who has the Task while it is open, its newest revision has no decision and no Task above
 * is reviewed in its place. `isNew` asks again, for a revision that takes the place of one the person was
 * asked about already.
 */
export function askForReview(ctx: ReviewContext, task: StoredTaskRow, isNew = false): void {
  const delivery = readCurrentTaskDelivery(ctx.tx, task.id);
  if (!delivery) return;
  const category = readStatusById(ctx.tx, task.status_id)?.category;
  const waits =
    delivery.decision === null &&
    !(category !== undefined && isStatusCategoryClosed(category)) &&
    !isReviewedAbove(ctx.tx, task);
  setReviewWaiting(ctx, task.id, {
    accountId: waits ? assigneeAccountId(parseAssignee(task.assignee)) : null,
    by: {
      actorId: delivery.deliveredBy,
      actorName: delivery.deliveredByName,
      via: delivery.agentName,
    },
    isNew,
  });
}

/** What happens to a Task also decides who is asked about the results below it. */
export function askForReviewsBelow(ctx: ReviewContext, taskId: string): void {
  const below = ctx.tx
    .all(
      `WITH RECURSIVE below(id) AS (
         SELECT id FROM tasks WHERE parent_task_id = ? AND deleted_at IS NULL
         UNION
         SELECT child.id FROM tasks child JOIN below ON child.parent_task_id = below.id
         WHERE child.deleted_at IS NULL
       )
       SELECT id FROM below
       WHERE EXISTS (SELECT 1 FROM task_deliveries d WHERE d.task_id = below.id)`,
      taskId,
    )
    .map((raw) => z.object({ id: z.string() }).parse(raw).id);
  for (const id of below) {
    const task = readStoredTask(ctx.tx, id);
    if (task) askForReview(ctx, task);
  }
}

/** Whether `taskId` is somewhere below `rootId`, through live Tasks only. */
export function isBelow(tx: SqliteExecutor, rootId: string, taskId: string): boolean {
  const visited = new Set<string>();
  let task = readStoredTask(tx, taskId);
  while (task && task.deleted_at === null && task.parent_task_id !== null) {
    if (task.parent_task_id === rootId) return true;
    if (visited.has(task.id)) return false;
    visited.add(task.id);
    task = readStoredTask(tx, task.parent_task_id);
  }
  return false;
}
