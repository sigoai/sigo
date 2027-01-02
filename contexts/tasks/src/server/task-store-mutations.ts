import { redactExplainerMentionMarkdown } from "@sigo/collab/schema";
import { announceSubjectTitle, recordTaskChangeNews } from "@sigo/comments/server";
import {
  WorkspaceStoreError,
  readActiveProject,
  startProjectForTask,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";

import {
  MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE,
  formatTaskIdentifier,
  assigneeAccountId,
  isStatusCategoryClosed,
  type TaskEventKind,
  type TaskRow,
  type TaskWork,
  type TaskStatusMoveNotice,
  type TaskStatusRow,
  type UpdateTaskInput,
} from "../contract.ts";
import { applyTaskLabelDiff, type TaskLabelWriteOptions } from "./task-label-assignments.ts";
import { askForReview, askForReviewsBelow } from "./task-review.ts";
import {
  resolveTaskStatusForTaskWrite,
  taskStatusLookup,
  taskStatusMoveNotice,
} from "./task-status-resolution.ts";
import { recordTaskFieldWrite } from "./task-status-writes.ts";
import {
  assertActiveProject,
  assertActiveOutcome,
  assertValidAssignee,
  buildDeletedTaskConflictError,
  cancelTaskWork,
  emitTask,
  emitTaskCompletion,
  emitTaskDescendants,
  placementForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  ensureStatusesPresent,
  readStatusById,
  readStoredTask,
  parseAssignee,
  parseDelivery,
  storeAssignee,
  toTaskRow,
  type StoredTaskRow,
} from "./task-store-schema.ts";
import { taskWriteVia } from "./task-write-attribution.ts";

// Task update mutation (SIGO-652, ADR-0059, ADR-0060).

export interface TaskUpdateWriteOptions extends TaskLabelWriteOptions {
  readonly work?: TaskWork | null;
  /** Its newest Delivery revision is new or was decided, so the Task changes also in the same status. */
  readonly isReview?: boolean;
  readonly statusMoves?: TaskStatusMoveNotice[] | undefined;
}

export function applyTaskUpdate(
  ctx: WorkspaceMutationContext,
  input: UpdateTaskInput,
  options?: TaskUpdateWriteOptions,
): TaskRow {
  ensureStatusesPresent(ctx.tx, ctx.now);
  return writeTask(ctx, input, options);
}

/** `sigo task done` from an agent. This stops a mistake and is no trust boundary (ADR-0063). */
function assertNoOpenReview(ctx: WorkspaceMutationContext, task: StoredTaskRow): void {
  const delivery = parseDelivery(task.delivery_json);
  if (taskWriteVia(ctx) === null || delivery?.state !== "open") return;
  const { revision } = delivery;
  throw new WorkspaceStoreError(
    "CONFLICT",
    `r${String(revision)} of this Task waits for a review. A person accepts it on the page of the Task.`,
    { reason: "review_open", revision },
  );
}

type TaskUpdater = (input: UpdateTaskInput, options?: TaskUpdateWriteOptions) => TaskRow;

/** A batch changes Tasks, never the status definitions or their roles. */
export function createBatchUpdater(ctx: WorkspaceMutationContext): TaskUpdater {
  ensureStatusesPresent(ctx.tx, ctx.now);
  let statuses: ReturnType<typeof taskStatusLookup> | undefined;
  return (input, options) => {
    if (input.statusId !== undefined) statuses ??= taskStatusLookup(ctx);
    return writeTask(ctx, input, options, statuses);
  };
}

function writeTask(
  ctx: WorkspaceMutationContext,
  input: UpdateTaskInput,
  options?: TaskUpdateWriteOptions,
  statuses?: ReturnType<typeof taskStatusLookup>,
): TaskRow {
  const hasField =
    options?.work !== undefined ||
    options?.isReview ||
    options?.batch !== undefined ||
    input.descriptionMarkdown !== undefined ||
    input.title !== undefined ||
    input.statusId !== undefined ||
    input.priority !== undefined ||
    input.assignee !== undefined ||
    input.dueDate !== undefined ||
    input.projectId !== undefined ||
    input.outcomeId !== undefined ||
    input.addLabelIds !== undefined ||
    input.removeLabelIds !== undefined;
  if (!hasField) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Task update must include at least one field.",
    );
  }

  const existing = readStoredTask(ctx.tx, input.id);
  if (!existing) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  // Delete wins over concurrent edits (ADR-0059, Decision 0124).
  if (existing.deleted_at !== null) {
    throw buildDeletedTaskConflictError(existing, ctx.workspaceKey);
  }

  if (
    (input.descriptionMarkdown === undefined) !==
    (input.expectedDescriptionMarkdown === undefined)
  ) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Provide both the new and previous description.",
    );
  }
  if (
    input.expectedDescriptionMarkdown !== undefined &&
    existing.description_markdown !== input.expectedDescriptionMarkdown
  ) {
    throw new WorkspaceStoreError(
      "CONFLICT",
      "The description changed. Read the Task again before editing.",
    );
  }
  const descriptionMarkdown =
    input.descriptionMarkdown === undefined
      ? existing.description_markdown
      : redactExplainerMentionMarkdown(input.descriptionMarkdown);

  let nextStatusRow: TaskStatusRow | null = null;
  let resolvedStatusWrite: ReturnType<typeof resolveTaskStatusForTaskWrite>;
  if (input.statusId !== undefined) {
    resolvedStatusWrite = statuses
      ? statuses.resolve(input.statusId)
      : resolveTaskStatusForTaskWrite(ctx, input.statusId);
    if (!resolvedStatusWrite) {
      throw new WorkspaceStoreError("INVALID_MUTATION", `Unknown Task status: ${input.statusId}`);
    }
    nextStatusRow = resolvedStatusWrite.status;
  }
  if (input.assignee !== undefined) {
    assertValidAssignee(ctx, input.assignee);
  }
  if (nextStatusRow?.category === "completed" && !options?.isReview) {
    assertNoOpenReview(ctx, existing);
  }
  // Per-field LWW: only fields explicitly present in the patch overwrite existing columns.
  const nextTitle = input.title ?? existing.title;
  const nextStatusId =
    input.statusId !== undefined
      ? (resolvedStatusWrite?.status.id ?? input.statusId)
      : existing.status_id;
  const nextPriority = input.priority ?? existing.priority;
  const nextAssignee =
    input.assignee !== undefined ? storeAssignee(input.assignee) : existing.assignee;
  const nextDueDate = input.dueDate !== undefined ? input.dueDate : existing.due_date;
  const parentTaskId = existing.parent_task_id;
  const previous = placementForTask(ctx.tx, existing);
  const previousProjectId = previous.projectId;
  let nextProjectId = previousProjectId;
  if (parentTaskId === null) {
    assertActiveProject(ctx.tx, input.projectId);
    if (input.projectId !== undefined) nextProjectId = input.projectId;
  } else if (input.projectId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A sub-task follows its parent's Project.");
  }

  if (parentTaskId !== null && input.outcomeId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A Sub-task follows its parent's outcome.");
  }
  const outcomeId =
    input.outcomeId !== undefined
      ? input.outcomeId
      : nextProjectId === previousProjectId
        ? previous.outcomeId
        : null;
  if (input.outcomeId !== undefined) assertActiveOutcome(ctx.tx, nextProjectId, outcomeId);
  const placement = { projectId: nextProjectId, outcomeId };

  const events: Array<{
    readonly kind: TaskEventKind;
    readonly fromValue: string | null;
    readonly toValue: string | null;
    readonly previousAssigneeName?: string | null | undefined;
    readonly nextAssigneeName?: string | null | undefined;
    readonly note: string | null;
  }> = [];

  if (nextTitle !== existing.title) {
    events.push({
      kind: "title_changed",
      fromValue: existing.title,
      toValue: nextTitle,
      note: null,
    });
  }
  if (nextStatusId !== existing.status_id) {
    const acceptedManually = nextStatusRow?.category === "completed";
    events.push({
      kind: "status_changed",
      fromValue: existing.status_id,
      toValue: nextStatusId,
      note: acceptedManually && !options?.isReview ? MARKED_ACCEPTED_WITHOUT_REVIEW_NOTE : null,
    });
  }
  if (nextPriority !== existing.priority) {
    events.push({
      kind: "priority_changed",
      fromValue: existing.priority,
      toValue: nextPriority,
      note: null,
    });
  }
  if (nextAssignee !== existing.assignee) {
    const fromValue = assigneeAccountId(parseAssignee(existing.assignee));
    const toValue = assigneeAccountId(parseAssignee(nextAssignee));
    events.push({
      kind: toValue === null ? "unassigned" : "assigned",
      fromValue,
      toValue,
      previousAssigneeName: fromValue ? ctx.getMember(fromValue)?.name : null,
      nextAssigneeName: toValue ? ctx.getMember(toValue)?.name : null,
      note: null,
    });
  }
  if (nextDueDate !== existing.due_date) {
    events.push({
      kind: "due_date_changed",
      fromValue: existing.due_date,
      toValue: nextDueDate,
      note: null,
    });
  }
  if (nextProjectId !== previousProjectId) {
    events.push({
      kind: "project_changed",
      fromValue: previousProjectId,
      toValue: nextProjectId,
      note:
        nextProjectId !== null ? (readActiveProject(ctx.tx, nextProjectId)?.name ?? null) : null,
    });
  }
  const taskBeforeUpdate = toTaskRow(existing, ctx.workspaceKey, previous);
  if (resolvedStatusWrite?.move && options?.statusMoves) {
    options.statusMoves.push(taskStatusMoveNotice(ctx, taskBeforeUpdate, resolvedStatusWrite.move));
  }
  const changedLabelIds = applyTaskLabelDiff(
    ctx,
    { id: existing.id, identifier: formatTaskIdentifier(ctx.workspaceKey, existing.number) },
    taskBeforeUpdate.labelIds,
    input,
    options,
  );
  if (
    events.length === 0 &&
    outcomeId === previous.outcomeId &&
    changedLabelIds === null &&
    options?.work === undefined &&
    !options?.isReview &&
    descriptionMarkdown === existing.description_markdown
  ) {
    return taskBeforeUpdate;
  }

  const cancel =
    nextAssignee !== existing.assignee ||
    (nextStatusRow !== null && isStatusCategoryClosed(nextStatusRow.category));
  if (cancel) cancelTaskWork(ctx, existing.id, existing.work_json);
  let workJson = cancel ? null : existing.work_json;
  if (options?.work !== undefined)
    workJson = options.work === null ? null : JSON.stringify(options.work);
  ctx.tx.run(
    `UPDATE tasks
     SET title = ?, status_id = ?, priority = ?, assignee = ?, due_date = ?,
         project_id = ?, outcome_id = ?, work_json = ?, description_markdown = ?, updated_at = ?
     WHERE id = ?`,
    nextTitle,
    nextStatusId,
    nextPriority,
    nextAssignee,
    nextDueDate,
    parentTaskId === null ? nextProjectId : null,
    parentTaskId === null ? outcomeId : null,
    workJson,
    descriptionMarkdown,
    ctx.now,
    existing.id,
  );

  if (nextStatusId !== existing.status_id)
    recordTaskFieldWrite(ctx, existing.id, "statusId", existing.status_id);
  if (nextPriority !== existing.priority)
    recordTaskFieldWrite(ctx, existing.id, "priority", existing.priority);
  if (nextAssignee !== existing.assignee)
    recordTaskFieldWrite(ctx, existing.id, "assignee", existing.assignee);
  if (nextProjectId !== previousProjectId)
    recordTaskFieldWrite(ctx, existing.id, "projectId", previousProjectId);

  const previousCategory =
    nextStatusRow &&
    (statuses
      ? statuses.category(existing.status_id)
      : readStatusById(ctx.tx, existing.status_id)?.category);
  for (const ev of events) {
    const eventId = recordTaskEvent(ctx, {
      taskId: existing.id,
      kind: ev.kind,
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: ev.fromValue,
      toValue: ev.toValue,
      previousAssigneeName: ev.previousAssigneeName ?? null,
      nextAssigneeName: ev.nextAssigneeName ?? null,
      note: ev.note,
      createdAt: ctx.now,
    });
    if (
      ev.kind === "status_changed" &&
      nextStatusRow?.category === "completed" &&
      previousCategory !== "completed"
    ) {
      emitTaskCompletion(ctx, eventId, existing.id);
    }
  }

  const updated: StoredTaskRow = {
    ...existing,
    title: nextTitle,
    status_id: nextStatusId,
    priority: nextPriority,
    assignee: nextAssignee,
    work_json: workJson,
    description_markdown: descriptionMarkdown,
    due_date: nextDueDate,
    project_id: parentTaskId === null ? nextProjectId : null,
    outcome_id: parentTaskId === null ? outcomeId : null,
    updated_at: ctx.now,
    label_ids: changedLabelIds === null ? existing.label_ids : JSON.stringify(changedLabelIds),
  };
  const task = toTaskRow(updated, ctx.workspaceKey, placement);

  emitTask(ctx, task);
  const previousAccountId = assigneeAccountId(parseAssignee(existing.assignee));
  const nextAccountId = assigneeAccountId(task.assignee);
  const ownerChanged = nextAccountId !== previousAccountId;
  if (nextTitle !== existing.title) announceSubjectTitle(ctx, { kind: "task", id: task.id });
  recordTaskChangeNews(
    ctx,
    task.id,
    {
      ...(nextStatusId !== existing.status_id && {
        status: { from: existing.status_id, to: nextStatusId },
      }),
      ...(ownerChanged && { owner: { from: previousAccountId, to: nextAccountId } }),
    },
    taskWriteVia(ctx),
  );
  // The review follows the Task: to its new Assignee, and away from it while it is closed.
  const isMoved = ownerChanged || nextStatusId !== existing.status_id;
  if (isMoved) askForReview(ctx, updated);
  if (isMoved || options?.work !== undefined || options?.isReview) askForReviewsBelow(ctx, task.id);
  if (nextProjectId !== previousProjectId || outcomeId !== previous.outcomeId) {
    emitTaskDescendants(ctx, task.id, placement);
  }

  if (
    task.projectId !== null &&
    nextStatusRow?.category === "started" &&
    previousCategory !== "started"
  ) {
    startProjectForTask(ctx, task.projectId);
  }

  return task;
}
