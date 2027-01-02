import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  assigneeAccountId,
  endTaskWorkInputSchema,
  formatTaskIdentifier,
  memberAssignee,
  startTaskWorkInputSchema,
  taskWorkSchema,
  type TaskWork,
  type TaskWorkResult,
} from "../contract.ts";
import { readCurrentTaskDelivery } from "./task-delivery-records.ts";
import { readOpenBlockers } from "./task-relation-records.ts";
import { resolveTaskStatusForTaskWrite } from "./task-status-resolution.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import {
  placementForTask,
  buildDeletedTaskConflictError,
  recordTaskEvent,
  recordWorkEnd,
} from "./task-store-records.ts";
import {
  toTaskRow,
  parseAssignee,
  readStoredTask,
  readTaskStatusRoleStatusId,
  parseWork,
  type StoredTaskRow,
} from "./task-store-schema.ts";

export type ResolveEnvironment = (
  id: string,
) => Promise<{ accountId: string; name: string | null } | undefined>;

/** Only a start needs the link. Work ends also when its computer was unlinked or is gone. */
export function prepareStartWork(resolveEnvironment?: ResolveEnvironment) {
  return async (accountId: string, payload: unknown): Promise<unknown> => {
    const input = startTaskWorkInputSchema.safeParse(payload);
    if (!input.success)
      throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task work input.");
    const link = await resolveEnvironment?.(input.data.environmentId);
    if (!link || link.accountId !== accountId) {
      throw new WorkspaceStoreError(
        "FORBIDDEN",
        "Link this computer to your Account before registering work.",
        {
          reason: "environment_not_linked",
        },
      );
    }
    return { ...input.data, environmentName: link.name || input.data.environmentId };
  };
}

export function handleStartWork(ctx: WorkspaceMutationContext, payload: unknown): TaskWorkResult {
  const { taskId, ...fields } = startTaskWorkInputSchema
    .extend({
      environmentName: taskWorkSchema.shape.environmentName,
    })
    .parse(payload);
  const task = readStoredTask(ctx.tx, taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  const status = resolveTaskStatusForTaskWrite(ctx, task.status_id)?.status;
  if (!status) throw new WorkspaceStoreError("CONFLICT", "The Task status is unavailable.");
  if (status.category === "completed" || status.category === "canceled") {
    const closed = status.category === "completed";
    throw new WorkspaceStoreError(
      "CONFLICT",
      `This Task is ${closed ? "closed" : "canceled"}. Reopen it to start work.`,
      {
        reason: closed ? "task_closed" : "task_canceled",
      },
    );
  }
  const active = parseWork(task.work_json);
  // Activity survives the kernel's mutation receipt retention window.
  const previous = ctx.tx.get(
    "SELECT actor_account_id FROM task_events WHERE kind = 'work_started' AND to_value = ?",
    ctx.mutationId,
  );
  if (previous) {
    if (
      active?.id === ctx.mutationId &&
      active.environmentId === fields.environmentId &&
      previous.actor_account_id === ctx.actorAccountId
    ) {
      return { task: toTaskRow(task, ctx.workspaceKey, placementForTask(ctx.tx, task)) };
    }
    throw new WorkspaceStoreError("CONFLICT", "This work has already ended.", {
      reason: "work_ended",
    });
  }
  if (active) {
    const { environmentName } = active;
    throw new WorkspaceStoreError(
      "CONFLICT",
      `This Task is already being worked on ${environmentName}.`,
      {
        reason: "task_already_worked",
        environmentName,
      },
    );
  }
  const assignee = parseAssignee(task.assignee);
  const accountId = assigneeAccountId(assignee);
  if (assignee !== null && accountId !== ctx.actorAccountId) {
    const name = accountId ? (ctx.getMember(accountId)?.name ?? accountId) : "a Bot";
    throw new WorkspaceStoreError("CONFLICT", `This Task is assigned to ${name}.`, {
      reason: "task_assigned_elsewhere",
      assigneeName: name,
    });
  }
  assertNotBlocked(ctx, taskId);

  const first = !ctx.tx.get(
    "SELECT 1 FROM task_events WHERE task_id = ? AND kind = 'work_started'",
    taskId,
  );
  // New work on what a person asked for. A review that is still open stays open: the next report
  // takes its place.
  const answersReview =
    readCurrentTaskDelivery(ctx.tx, taskId)?.decision?.kind === "changes_requested";
  const work = { ...fields, id: ctx.mutationId };
  const updated = applyTaskUpdate(
    ctx,
    {
      id: taskId,
      ...(assignee === null && { assignee: memberAssignee(ctx.actorAccountId) }),
      ...((first || answersReview) && {
        statusId: readTaskStatusRoleStatusId(ctx.tx, "work_started") ?? undefined,
      }),
    },
    { work },
  );
  recordTaskEvent(ctx, {
    taskId,
    kind: "work_started",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: work.id,
    payload: { work },
    note: null,
    createdAt: ctx.now,
  });
  return { task: updated };
}

/** An old replica can miss a relation or a status, so the Service decides at the start itself. */
function assertNotBlocked(ctx: WorkspaceMutationContext, taskId: string): void {
  const blockers = readOpenBlockers(ctx.tx, taskId).map(({ id, number, title }) => ({
    taskId: id,
    identifier: formatTaskIdentifier(ctx.workspaceKey, number),
    title,
  }));
  if (blockers.length === 0) return;
  const names = blockers.map(({ identifier }) => identifier);
  throw new WorkspaceStoreError(
    "CONFLICT",
    `This Task is waiting on ${new Intl.ListFormat("en").format(names)}.`,
    { reason: "task_blocked", blockers },
  );
}

/** The work that this write ends, if it is still the work on the Task and its person sends it. */
export function requireActiveWork(
  ctx: WorkspaceMutationContext,
  task: StoredTaskRow,
  { workId, environmentId }: { readonly workId: string; readonly environmentId: string },
): TaskWork {
  const work = parseWork(task.work_json);
  if (!work || work.id !== workId) {
    throw new WorkspaceStoreError("CONFLICT", "This work has already ended.", {
      reason: "work_ended",
    });
  }
  if (
    assigneeAccountId(parseAssignee(task.assignee)) !== ctx.actorAccountId ||
    work.environmentId !== environmentId
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      `Only the Assignee on ${work.environmentName} can end this work.`,
      {
        reason: "task_already_worked",
        environmentName: work.environmentName,
      },
    );
  }
  return work;
}

/**
 * Ends work without a result. `completed` moves the Task to the status for review and adds no revision:
 * only clients from before v8 send it, and a report is `tasks.deliver` since.
 */
export function handleEndWork(ctx: WorkspaceMutationContext, payload: unknown): TaskWorkResult {
  const input = endTaskWorkInputSchema.safeParse(payload);
  if (!input.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Task work input.");
  const { taskId, workId, environmentId, outcome } = input.data;
  const task = readStoredTask(ctx.tx, taskId);
  if (!task) throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  if (task.deleted_at !== null) throw buildDeletedTaskConflictError(task, ctx.workspaceKey);
  const work = requireActiveWork(ctx, task, { workId, environmentId });
  const updated = applyTaskUpdate(
    ctx,
    {
      id: taskId,
      ...(outcome === "completed" && {
        statusId: readTaskStatusRoleStatusId(ctx.tx, "review_requested") ?? undefined,
      }),
    },
    { work: null },
  );
  recordWorkEnd(ctx, taskId, work, outcome);
  return { task: updated };
}
