import { setReviewWaiting } from "@sigo/comments/server";
import type { SqliteExecutor } from "@sigo/sqlite-store";
import type { WorkspaceMutationContext, WorkspaceSystemTxContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_DELIVERIES_COLLECTION,
  assigneeAccountId,
  isStatusCategoryClosed,
  taskDeliveryDecisionSchema,
  taskDeliveryRowSchema,
  type TaskDeliveryRow,
} from "../contract.ts";
import { readStatusById } from "./task-status-records.ts";
import { parseAssignee, type StoredTaskRow } from "./task-store-schema.ts";

// Stored Delivery revisions (ADR-0132).

const storedDeliverySchema = z.object({
  id: z.string(),
  task_id: z.string(),
  revision: z.number(),
  environment_name: z.string(),
  agent_name: z.string(),
  delivered_by: z.string(),
  delivered_by_name: z.string().nullable(),
  delivered_at: z.number(),
  report_json: z.string(),
  decision_json: z.string().nullable(),
});

function toDelivery(raw: unknown): TaskDeliveryRow {
  const row = storedDeliverySchema.parse(raw);
  const report: unknown = JSON.parse(row.report_json);
  return taskDeliveryRowSchema.parse({
    ...z.record(z.string(), z.unknown()).parse(report),
    id: row.id,
    taskId: row.task_id,
    revision: row.revision,
    environmentName: row.environment_name,
    agentName: row.agent_name,
    deliveredBy: row.delivered_by,
    deliveredByName: row.delivered_by_name,
    deliveredAt: row.delivered_at,
    decision:
      row.decision_json === null
        ? null
        : taskDeliveryDecisionSchema.parse(JSON.parse(row.decision_json)),
  });
}

/** Those of deleted Tasks too: they are there again once the Task is restored. */
export function readTaskDeliveries(tx: SqliteExecutor): TaskDeliveryRow[] {
  return tx.all("SELECT * FROM task_deliveries ORDER BY task_id, revision").map(toDelivery);
}

export function readTaskDelivery(tx: SqliteExecutor, id: string): TaskDeliveryRow | null {
  const raw = tx.get("SELECT * FROM task_deliveries WHERE id = ?", id);
  return raw ? toDelivery(raw) : null;
}

export function readCurrentTaskDelivery(
  tx: SqliteExecutor,
  taskId: string,
): TaskDeliveryRow | null {
  const raw = tx.get(
    "SELECT * FROM task_deliveries WHERE task_id = ? ORDER BY revision DESC LIMIT 1",
    taskId,
  );
  return raw ? toDelivery(raw) : null;
}

export function writeTaskDelivery(ctx: WorkspaceMutationContext, delivery: TaskDeliveryRow): void {
  const { id, taskId, revision, environmentName, agentName, deliveredAt } = delivery;
  const { deliveredBy, deliveredByName } = delivery;
  const { summary, findings, checks, pullRequest, files, source, decision } = delivery;
  ctx.tx.run(
    `INSERT INTO task_deliveries (id, task_id, revision, environment_name, agent_name, delivered_by,
       delivered_by_name, delivered_at, report_json, decision_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET decision_json = excluded.decision_json`,
    id,
    taskId,
    revision,
    environmentName,
    agentName,
    deliveredBy,
    deliveredByName,
    deliveredAt,
    JSON.stringify({ summary, findings, checks, pullRequest, files, source }),
    decision && JSON.stringify(decision),
  );
  ctx.emitChange({
    collection: TASK_DELIVERIES_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: delivery,
  });
}

/** Before a permanent deletion, because a cascade would not reach the replicas or the files. */
export function purgeTaskDeliveries(ctx: WorkspaceSystemTxContext, taskId: string): void {
  for (const raw of ctx.tx.all("SELECT id FROM task_deliveries WHERE task_id = ?", taskId)) {
    const { id } = z.object({ id: z.string() }).parse(raw);
    ctx.syncTextReferences({ entityType: "task_delivery", entityId: id, markdown: "" });
    ctx.tx.run("DELETE FROM task_deliveries WHERE id = ?", id);
    ctx.emitChange({
      collection: TASK_DELIVERIES_COLLECTION,
      op: "delete",
      entityId: id,
      payload: null,
    });
  }
}

/**
 * Keeps who is asked to review in step with the Task: the person who has it, while it is open and its
 * newest revision has no decision. Nothing stores a reviewer, so none can be out of date. `isNew` asks
 * again, for a revision that takes the place of one the person was asked about already.
 */
export function askForReview(
  ctx: WorkspaceMutationContext | WorkspaceSystemTxContext,
  task: StoredTaskRow,
  isNew = false,
): void {
  const delivery = readCurrentTaskDelivery(ctx.tx, task.id);
  if (!delivery) return;
  const category = readStatusById(ctx.tx, task.status_id)?.category;
  const waits =
    delivery.decision === null && !(category !== undefined && isStatusCategoryClosed(category));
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
