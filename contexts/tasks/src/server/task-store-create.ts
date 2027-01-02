import { redactExplainerMentionMarkdown } from "@sigo/collab/schema";
import { followSubject, recordTaskChangeNews } from "@sigo/comments/server";
import {
  WorkspaceStoreError,
  startProjectForTask,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";

import {
  createTaskInputSchema,
  formatTaskIdentifier,
  assigneeAccountId,
  type CreateTaskInput,
  type CreateTaskResult,
  type TaskRow,
} from "../contract.ts";
import { generateManualOrderKey } from "../contract/task-manual-order.ts";
import { assignNewTaskLabels } from "./task-label-assignments.ts";
import { recordTaskParentRecovery, resolveTaskParentRecovery } from "./task-parent-recovery.ts";
import { resolveTaskStatusForTaskWrite, taskStatusMoveNotice } from "./task-status-resolution.ts";
import { emitRebalancedTaskManualOrder } from "./task-store-manual-order.ts";
import { taskInsertionKeys } from "./task-store-position.ts";
import {
  assertActiveProject,
  assertValidAssignee,
  emitTask,
  emitTaskCompletion,
  placementFromParent,
  assertActiveOutcome,
  recordParentChange,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  TASK_NUMBER_COUNTER,
  ensureStatusesPresent,
  readStoredTask,
  parseAssignee,
  storeAssignee,
  readTaskStatusRoleStatusId,
} from "./task-store-schema.ts";
import { taskWriteVia } from "./task-write-attribution.ts";

// Task creation mutation (SIGO-652, ADR-0059, ADR-0060).

// Task create and update mutations (SIGO-652, ADR-0059, ADR-0060).

export function handleCreateTask(
  ctx: WorkspaceMutationContext,
  rawPayload: unknown,
): CreateTaskResult {
  const parsed = createTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid create task input.");
  }
  return createTask(ctx, parsed.data);
}

export function createTask(
  ctx: WorkspaceMutationContext,
  input: CreateTaskInput,
): CreateTaskResult {
  ensureStatusesPresent(ctx.tx, ctx.now);
  const existing = ctx.tx.get("SELECT id FROM tasks WHERE id = ?", input.id);
  if (existing || ctx.tx.get("SELECT id FROM task_purged_ids WHERE id = ?", input.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Task id already exists.");
  }

  const descriptionSource = input.descriptionSource ?? "client";
  if (
    descriptionSource === "client" &&
    input.descriptionMarkdown !== undefined &&
    input.descriptionMarkdown.length > 0
  ) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Client Task creation must not supply descriptionMarkdown.",
    );
  }
  const descriptionMarkdown =
    descriptionSource === "markdown"
      ? redactExplainerMentionMarkdown(input.descriptionMarkdown ?? "")
      : "";

  const requestedParent = input.parentTaskId ?? null;
  if (requestedParent === input.id) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Task cannot be its own parent.");
  }
  const recovery =
    requestedParent === null
      ? null
      : resolveTaskParentRecovery(ctx, requestedParent, input.parentRecovery);
  const parentTaskId = recovery ? null : requestedParent;

  const requestedStatusId = input.statusId ?? readTaskStatusRoleStatusId(ctx.tx, "new_task");
  if (requestedStatusId === null) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "No Task status holds the new_task role.");
  }
  const resolvedStatus = resolveTaskStatusForTaskWrite(ctx, requestedStatusId);
  if (!resolvedStatus) {
    throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${requestedStatusId}`);
  }
  const status = resolvedStatus.status;
  const statusId = status.id;

  const dueDate = input.dueDate ?? null;
  if (requestedParent !== null && input.outcomeId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Sub-task follows its parent's outcome.");
  }
  const { projectId, outcomeId } =
    parentTaskId === null
      ? {
          projectId: recovery ? recovery.projectId : (input.projectId ?? null),
          outcomeId: input.outcomeId ?? null,
        }
      : placementFromParent(ctx.tx, input.id, parentTaskId, input.projectId);
  if (parentTaskId === null && !recovery) {
    assertActiveProject(ctx.tx, projectId);
    assertActiveOutcome(ctx.tx, projectId, outcomeId);
  }
  const parent =
    parentTaskId !== null && (input.priority === undefined || input.assignee === undefined)
      ? readStoredTask(ctx.tx, parentTaskId)
      : null;
  const priority = input.priority ?? parent?.priority ?? "none";
  const assignee =
    input.assignee === undefined ? parseAssignee(parent?.assignee ?? null) : input.assignee;
  assertValidAssignee(ctx, assignee);

  const [subTaskOrderKey = null] = taskInsertionKeys(
    ctx.tx,
    parentTaskId,
    new Set([input.id]),
    recovery ? undefined : input.beforeTaskId,
  );
  const firstKey = ctx.tx.get(
    "SELECT manual_order_key FROM tasks WHERE deleted_at IS NULL ORDER BY manual_order_key LIMIT 1",
  )?.["manual_order_key"];
  let manualOrderKey = generateManualOrderKey(null, typeof firstKey === "string" ? firstKey : null);
  const number = ctx.nextCounter(TASK_NUMBER_COUNTER);
  const identifier = formatTaskIdentifier(ctx.workspaceKey, number);

  ctx.tx.run(
    `INSERT INTO tasks (
       id, number, title, status_id, priority, assignee, due_date,
       description_markdown, description_source, project_id, outcome_id, parent_task_id, sub_task_order_key, manual_order_key,
       created_by, created_at, updated_at, deleted_at, deleted_by, deleted_by_name
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)`,
    input.id,
    number,
    input.title,
    statusId,
    priority,
    storeAssignee(assignee),
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    parentTaskId === null ? projectId : null,
    parentTaskId === null ? outcomeId : null,
    parentTaskId,
    subTaskOrderKey,
    manualOrderKey,
    ctx.actorAccountId,
    ctx.now,
    ctx.now,
  );
  if (manualOrderKey.length > 64) {
    emitRebalancedTaskManualOrder(ctx);
    manualOrderKey = readStoredTask(ctx.tx, input.id)?.manual_order_key ?? manualOrderKey;
  }

  const creationEventId = recordTaskEvent(ctx, {
    taskId: input.id,
    kind: "created",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: null,
    toValue: input.title,
    note: null,
    createdAt: ctx.now,
  });

  const accountId = assigneeAccountId(assignee);
  if (accountId !== null) {
    recordTaskEvent(ctx, {
      taskId: input.id,
      kind: "assigned",
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: null,
      toValue: accountId,
      nextAssigneeName: ctx.getMember(accountId)?.name ?? null,
      note: null,
      createdAt: ctx.now,
    });
  }

  if (recovery && requestedParent) {
    recordTaskParentRecovery(ctx, input.id, identifier, requestedParent, recovery, "created");
  } else {
    recordParentChange(ctx, input.id, null, parentTaskId);
  }

  const { labelIds, skippedLabels } = assignNewTaskLabels(ctx, input, identifier);
  const task: TaskRow = {
    id: input.id,
    number,
    identifier,
    title: input.title,
    statusId,
    priority,
    assignee,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    outcomeId,
    parentTaskId,
    subTaskOrderKey,
    manualOrderKey,
    labelIds,
    createdBy: ctx.actorAccountId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    deletedAt: null,
    deletedBy: null,
  };

  emitTask(ctx, task);
  followSubject(ctx, { kind: "task", id: task.id }, ctx.actorAccountId);
  recordTaskChangeNews(ctx, task.id, { owner: { from: null, to: accountId } }, taskWriteVia(ctx));
  if (status.category === "completed") emitTaskCompletion(ctx, creationEventId, task.id);

  if (task.projectId !== null && status.category === "started") {
    startProjectForTask(ctx, task.projectId);
  }

  const statusMoves =
    resolvedStatus.move === undefined ? [] : [taskStatusMoveNotice(ctx, task, resolvedStatus.move)];
  return {
    task,
    ...(recovery && { recovery }),
    ...(skippedLabels.length && { skippedLabels }),
    ...(statusMoves.length && { statusMoves }),
  };
}
