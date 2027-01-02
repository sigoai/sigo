import { workspaceAttachmentPath } from "@sigo/collab/schema";
import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  assigneeAccountId,
  decideTaskDeliveryInputSchema,
  deliverTaskInputSchema,
  isStatusCategoryClosed,
  selectIncludedResults,
  type DecideTaskDeliveryInput,
  type TaskDeliveryDecision,
  type TaskDeliveryResult,
  type TaskDeliveryRow,
} from "../contract.ts";
import {
  readCurrentTaskDelivery,
  readTaskDelivery,
  writeTaskDelivery,
} from "./task-delivery-records.ts";
import { askForReview, isBelow, toReviewTask } from "./task-review.ts";
import { readTaskStatuses } from "./task-status-records.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import {
  buildDeletedTaskConflictError,
  placementForTask,
  recordTaskEvent,
  recordWorkEnd,
} from "./task-store-records.ts";
import {
  parseAssignee,
  readStatusById,
  readStoredTask,
  readTaskStatusRoleStatusId,
  toTaskRow,
  type StoredTaskRow,
} from "./task-store-schema.ts";
import { requireActiveWork } from "./task-work.ts";
import { taskWriteVia } from "./task-write-attribution.ts";

// Presenting a result and deciding about it (ADR-0132, "Delivering and reviewing a Workspace Task").

function readLiveTask(ctx: WorkspaceMutationContext, taskId: string): StoredTaskRow {
  const task = readStoredTask(ctx.tx, taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  return task;
}

function resultOf(ctx: WorkspaceMutationContext, delivery: TaskDeliveryRow): TaskDeliveryResult {
  const task = readLiveTask(ctx, delivery.taskId);
  return {
    task: toTaskRow(task, ctx.workspaceKey, placementForTask(ctx.tx, task)),
    delivery,
  };
}

/** Ends the work, adds the revision, asks for the review and moves the Task, or does none of it. */
export function handleDeliverTask(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): TaskDeliveryResult {
  const input = deliverTaskInputSchema.safeParse(payload);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task report.");
  const { taskId, workId, environmentId, ...report } = input.data;
  // A repeat finds its revision also after the kernel forgot the receipt.
  const known = readTaskDelivery(ctx.tx, workId);
  if (known?.taskId === taskId && known.deliveredBy === ctx.actorAccountId)
    return resultOf(ctx, known);

  const task = readLiveTask(ctx, taskId);
  const work = requireActiveWork(ctx, task, { workId, environmentId });
  const revision = (readCurrentTaskDelivery(ctx.tx, taskId)?.revision ?? 0) + 1;
  const delivery: TaskDeliveryRow = {
    ...report,
    id: work.id,
    taskId,
    revision,
    environmentName: work.environmentName,
    agentName: work.agentName,
    deliveredBy: ctx.actorAccountId,
    deliveredByName: ctx.actorName,
    deliveredAt: ctx.now,
    decision: null,
  };
  writeTaskDelivery(ctx, delivery);
  // The files stay for as long as something refers to them, as those of a comment do.
  ctx.syncTextReferences({
    entityType: "task_delivery",
    entityId: delivery.id,
    markdown: report.files.map(({ id }) => workspaceAttachmentPath(ctx.workspaceId, id)).join("\n"),
  });
  const updated = applyTaskUpdate(
    ctx,
    { id: taskId, statusId: readTaskStatusRoleStatusId(ctx.tx, "review_requested") ?? undefined },
    { work: null, isReview: true },
  );
  recordWorkEnd(ctx, taskId, work, "completed", revision);
  askForReview(ctx, readLiveTask(ctx, taskId), true);
  return { task: updated, delivery };
}

export function handleDecideTaskDelivery(
  ctx: WorkspaceMutationContext,
  payload: unknown,
): TaskDeliveryResult {
  // It stops an agent that means well. An agent that hides itself has the rights of its person.
  if (taskWriteVia(ctx) !== null) {
    throw new WorkspaceStoreError("FORBIDDEN", "Only a person decides about a result.", {
      reason: "person_only",
    });
  }
  const input = decideTaskDeliveryInputSchema.safeParse(payload);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid review decision.");
  const task = readLiveTask(ctx, input.data.taskId);
  const current = readCurrentTaskDelivery(ctx.tx, task.id);
  if (!current) throw new WorkspaceStoreError("NOT_FOUND", "This Task has no result yet.");
  if (isRepeated(ctx, current, input.data)) return resultOf(ctx, current);
  assertDecides(ctx, task, current, input.data.revision);

  const by = { accountId: ctx.actorAccountId, name: ctx.actorName, at: ctx.now };
  const decision: TaskDeliveryDecision =
    input.data.decision === "accepted"
      ? { kind: "accepted", ...by }
      : { kind: "changes_requested", ...by, feedback: input.data.feedback };
  // First, so that closing the Task above does not ask about them in between.
  if (input.data.decision === "accepted") acceptIncluded(ctx, task, input.data.includes, decision);
  return recordDecision(ctx, task, current, decision);
}

/**
 * Accepts what the person saw below the Task. A result that changed since is left out, and is asked about
 * by itself once the Task above is closed.
 */
function acceptIncluded(
  ctx: WorkspaceMutationContext,
  root: StoredTaskRow,
  includes: Extract<DecideTaskDeliveryInput, { decision: "accepted" }>["includes"] = [],
  decision: TaskDeliveryDecision,
): void {
  const statuses = readTaskStatuses(ctx.tx);
  for (const { taskId, revision } of includes) {
    const task = readStoredTask(ctx.tx, taskId);
    if (!task || !isBelow(ctx.tx, root.id, taskId)) continue;
    const delivery = readCurrentTaskDelivery(ctx.tx, taskId);
    if (delivery?.revision !== revision) continue;
    if (selectIncludedResults(toReviewTask(root), [toReviewTask(task)], statuses).length === 0)
      continue;
    recordDecision(ctx, task, delivery, decision);
  }
}

function recordDecision(
  ctx: WorkspaceMutationContext,
  task: StoredTaskRow,
  current: TaskDeliveryRow,
  decision: TaskDeliveryDecision,
): TaskDeliveryResult {
  const delivery = { ...current, decision };
  writeTaskDelivery(ctx, delivery);
  const updated = applyTaskUpdate(
    ctx,
    { id: task.id, statusId: readTaskStatusRoleStatusId(ctx.tx, decision.kind) ?? undefined },
    { isReview: true },
  );
  recordTaskEvent(ctx, {
    taskId: task.id,
    kind: "review_decided",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: delivery.id,
    toValue: decision.kind,
    payload: { revision: delivery.revision, decision: decision.kind },
    note: null,
    createdAt: ctx.now,
  });
  askForReview(ctx, readLiveTask(ctx, task.id));
  return { task: updated, delivery };
}

/** The same decision by the same person, sent again after its receipt was forgotten. */
function isRepeated(
  ctx: WorkspaceMutationContext,
  { revision, decision }: TaskDeliveryRow,
  input: DecideTaskDeliveryInput,
): boolean {
  if (revision !== input.revision || decision?.accountId !== ctx.actorAccountId) return false;
  if (decision.kind === "accepted") return input.decision === "accepted";
  return input.decision === "changes_requested" && input.feedback === decision.feedback;
}

function assertDecides(
  ctx: WorkspaceMutationContext,
  task: StoredTaskRow,
  { revision, decision }: TaskDeliveryRow,
  read: number,
): void {
  const label = `r${String(revision)}`;
  const refuse = (message: string, reason: string) =>
    new WorkspaceStoreError("CONFLICT", message, { reason, revision });
  if (read !== revision)
    throw refuse(`${label} came in after r${String(read)}. Look at it first.`, "review_superseded");
  if (decision) {
    const did = decision.kind === "accepted" ? "accepted" : "asked for changes to";
    throw refuse(`${decision.name ?? "Someone"} already ${did} ${label}.`, "review_decided");
  }
  const category = readStatusById(ctx.tx, task.status_id)?.category;
  if (category !== undefined && isStatusCategoryClosed(category))
    throw refuse(`This Task is closed. Reopen it to decide about ${label}.`, "task_closed");
  const reviewer = assigneeAccountId(parseAssignee(task.assignee));
  if (reviewer === null)
    throw refuse(
      `Nobody has this Task. Assign it to yourself to decide about ${label}.`,
      "not_reviewer",
    );
  if (reviewer !== ctx.actorAccountId)
    throw refuse(
      `${ctx.getMember(reviewer)?.name ?? "Its Assignee"} has this Task and decides about ${label}.`,
      "not_reviewer",
    );
}
