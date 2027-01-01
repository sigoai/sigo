import type { SqliteExecutor } from "@sigo/sqlite-store";
import { uuidv7 } from "@sigo/workspaces/contract";
import {
  WorkspaceStoreError,
  readActiveProject,
  hasActiveOutcome,
  type WorkspaceMutationContext,
  type WorkspaceQueryContext,
  type WorkspaceSystemTxContext,
} from "@sigo/workspaces/server";

import {
  TASK_COMPLETIONS_COLLECTION,
  TASKS_COLLECTION,
  canBeTaskAssignee,
  formatUnassignedNote,
  memberAssignee,
  canRestoreTask,
  formatTaskIdentifier,
  taskRestoreDeadline,
  type DeletedTaskConflictData,
  type DeletedTaskInfo,
  type TaskEventKind,
  type TaskEventPayload,
  type TaskRow,
  type TaskWork,
  type TaskWorkOutcome,
} from "../contract.ts";
import { askForReview } from "./task-delivery-records.ts";
import {
  TASK_SELECT_COLUMNS,
  parseStoredTaskRowFast,
  parseStoredTaskRow,
  storeAssignee,
  parseWork,
  readStoredTask,
  toTaskRow,
  type StoredTaskRow,
  type TaskPlacement,
} from "./task-store-schema.ts";
import type { TaskEventContext } from "./task-write-attribution.ts";

// Stored Task reads, lifecycle emission, and parent/project validation (SIGO-652).

export function recordTaskEvent(
  { tx, taskWriteAttribution }: TaskEventContext,
  event: {
    readonly taskId: string;
    readonly kind: TaskEventKind;
    readonly actorAccountId: string | null;
    readonly actorName: string | null;
    readonly fromValue: string | null;
    readonly toValue: string | null;
    readonly previousAssigneeName?: string | null | undefined;
    readonly nextAssigneeName?: string | null | undefined;
    readonly payload?: TaskEventPayload;
    readonly note: string | null;
    readonly createdAt: number;
  },
): string {
  const id = uuidv7(event.createdAt);
  tx.run(
    `INSERT INTO task_events (
       id, task_id, kind, actor_account_id, actor_name,
       from_value, to_value, previous_assignee_name, next_assignee_name, note, created_at, payload_json,
       via, reason
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    event.taskId,
    event.kind,
    event.actorAccountId,
    event.actorName,
    event.fromValue,
    event.toValue,
    event.previousAssigneeName ?? null,
    event.nextAssigneeName ?? null,
    event.note,
    event.createdAt,
    event.payload ? JSON.stringify(event.payload) : null,
    taskWriteAttribution?.via ?? null,
    taskWriteAttribution?.reason ?? null,
  );
  return id;
}

export function recordWorkEnd(
  ctx: TaskEventContext & { now: number; actorAccountId?: string; actorName?: string | null },
  taskId: string,
  work: TaskWork,
  outcome: TaskWorkOutcome,
  revision?: number,
): void {
  recordTaskEvent(ctx, {
    taskId,
    kind: "work_ended",
    actorAccountId: ctx.actorAccountId ?? null,
    actorName: ctx.actorName ?? null,
    fromValue: work.id,
    toValue: outcome,
    payload: { work, outcome, ...(revision !== undefined && { revision }) },
    note: null,
    createdAt: ctx.now,
  });
}

export function cancelTaskWork(
  ctx: WorkspaceMutationContext | WorkspaceSystemTxContext,
  taskId: string,
  workJson: string | null,
): void {
  const work = parseWork(workJson);
  if (work) recordWorkEnd(ctx, taskId, work, "canceled");
}

export function emitTaskCompletion(
  ctx: WorkspaceMutationContext,
  id: string,
  taskId: string,
): void {
  ctx.emitChange({
    collection: TASK_COMPLETIONS_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: {
      id,
      taskId,
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      createdAt: ctx.now,
    },
  });
}

export function readTaskRoot(
  tx: SqliteExecutor,
  task: StoredTaskRow,
  childId?: string,
): StoredTaskRow | null {
  const visited = new Set(childId === undefined ? [] : [childId]);
  let current: StoredTaskRow | null = task;
  while (current) {
    if (visited.has(current.id)) {
      if (childId !== undefined) {
        throw new WorkspaceStoreError("INVALID_MUTATION", "Task parent would create a cycle.");
      }
      return null;
    }
    if (current.parent_task_id === null) return current;
    visited.add(current.id);
    current = readStoredTask(tx, current.parent_task_id);
  }
  return null;
}

export function placementForTask(tx: SqliteExecutor, task: StoredTaskRow): TaskPlacement {
  const root = readTaskRoot(tx, task);
  return { projectId: root?.project_id ?? null, outcomeId: root?.outcome_id ?? null };
}

export function assertActiveOutcome(
  tx: SqliteExecutor,
  projectId: string | null,
  outcomeId: string | null,
): void {
  if (outcomeId !== null && !hasActiveOutcome(tx, projectId, outcomeId)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose an active outcome in this Task's Project.",
    );
  }
}

export function assertActiveProject(
  tx: SqliteExecutor,
  projectId: string | null | undefined,
): void {
  if (projectId && !readActiveProject(tx, projectId)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose an active Project in this Workspace.",
    );
  }
}

export function placementFromParent(
  tx: SqliteExecutor,
  taskId: string,
  parentId: string,
  assignedProjectId: string | null | undefined,
): TaskPlacement {
  if (assignedProjectId !== undefined) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "A sub-task follows its parent's Project.");
  }
  const parent = readStoredTask(tx, parentId);
  if (!parent || parent.deleted_at !== null) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Choose an active parent Task in this Workspace.",
    );
  }
  const root = readTaskRoot(tx, parent, taskId);
  if (!root) throw new WorkspaceStoreError("INVALID_MUTATION", "Parent Task has no root.");
  return { projectId: root.project_id, outcomeId: root.outcome_id };
}

export function emitTask(ctx: Pick<WorkspaceSystemTxContext, "emitChange">, task: TaskRow): void {
  ctx.emitChange({ collection: TASKS_COLLECTION, op: "upsert", entityId: task.id, payload: task });
}

export function emitTaskDescendants(
  ctx: Pick<WorkspaceSystemTxContext, "tx" | "emitChange" | "workspaceKey">,
  parentId: string,
  placement: TaskPlacement,
): void {
  const descendants = ctx.tx.all(
    `WITH RECURSIVE descendants(id) AS (
       SELECT id FROM tasks WHERE parent_task_id = ?
       UNION
       SELECT t.id FROM tasks t JOIN descendants d ON t.parent_task_id = d.id
     )
     SELECT ${TASK_SELECT_COLUMNS} FROM tasks
     WHERE id IN (SELECT id FROM descendants) AND id != ? AND deleted_at IS NULL
     ORDER BY number`,
    parentId,
    parentId,
  );
  for (const row of descendants) {
    emitTask(ctx, toTaskRow(parseStoredTaskRowFast(row), ctx.workspaceKey, placement));
  }
}

export function assertValidAssignee(
  ctx: WorkspaceMutationContext,
  assignee: TaskRow["assignee"],
): void {
  if (assignee === null) return;
  if (assignee.kind === "bot") {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Bot assignments are not supported yet.");
  }
  const member = ctx.getMember(assignee.accountId);
  if (!member || !canBeTaskAssignee(member.role)) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      "Task assignee must be a Workspace Owner or Member.",
    );
  }
}

export function buildDeletedTaskConflictError(
  row: StoredTaskRow,
  workspaceKey: string,
): WorkspaceStoreError {
  const identifier = formatTaskIdentifier(workspaceKey, row.number);
  const deletedBy = row.deleted_by ?? "";
  const deletedByName = row.deleted_by_name ?? (deletedBy || "someone");
  const deletedAt = row.deleted_at ?? row.updated_at;
  const data: DeletedTaskConflictData = {
    reason: "task_deleted",
    taskId: row.id,
    identifier,
    deletedBy,
    deletedByName,
    deletedAt,
  };
  return new WorkspaceStoreError("CONFLICT", `${identifier} was deleted by ${deletedByName}`, data);
}

export function buildDeletedTaskInfo(
  row: StoredTaskRow,
  ctx: Pick<
    WorkspaceQueryContext,
    "workspaceKey" | "actorAccountId" | "actorRole" | "now" | "store"
  >,
): DeletedTaskInfo {
  const deletedAt = row.deleted_at ?? row.updated_at;
  const deletedBy = row.deleted_by ?? "";
  const deletedByName = row.deleted_by_name ?? (deletedBy || "Former member");
  const rootId = row.delete_root_id ?? row.id;
  const root = rootId === row.id ? row : readStoredTask(ctx.store, rootId);
  const batch = ctx.store.get(
    "SELECT count(*) AS count FROM tasks WHERE delete_root_id = ? AND deleted_at IS NOT NULL",
    rootId,
  );
  const subTaskCount = Number(batch?.["count"] ?? 1) - 1;
  return {
    taskId: row.id,
    number: row.number,
    identifier: formatTaskIdentifier(ctx.workspaceKey, row.number),
    title: row.title,
    deletedBy,
    deletedByName,
    deletedAt,
    restoreDeadline: taskRestoreDeadline(deletedAt),
    ...(root &&
      (rootId !== row.id || subTaskCount > 0) && {
        deletionRoot: {
          taskId: root.id,
          identifier: formatTaskIdentifier(ctx.workspaceKey, root.number),
          subTaskCount,
          title: root.title,
        },
      }),
    canRestore: canRestoreTask({
      actorAccountId: ctx.actorAccountId,
      actorRole: ctx.actorRole,
      deletedBy: row.deleted_by,
      deletedAt,
      now: ctx.now,
    }),
  };
}

export function recordParentChange(
  ctx: WorkspaceMutationContext,
  id: string,
  fromId: string | null,
  toId: string | null,
): void {
  if (fromId === toId) return;
  const from = fromId === null ? null : readStoredTask(ctx.tx, fromId);
  const to = toId === null ? null : readStoredTask(ctx.tx, toId);
  const snapshot = (row: StoredTaskRow | null) =>
    row && {
      number: row.number,
      identifier: formatTaskIdentifier(ctx.workspaceKey, row.number),
      title: row.title,
    };
  recordTaskEvent(ctx, {
    taskId: id,
    kind: "parent_task_changed",
    actorAccountId: ctx.actorAccountId,
    actorName: ctx.actorName,
    fromValue: fromId,
    toValue: toId,
    payload: { previousParent: snapshot(from), nextParent: snapshot(to) },
    note: null,
    createdAt: ctx.now,
  });
}

export function clearAssignments(
  txCtx: WorkspaceSystemTxContext,
  event: { accountId: string; previousName: string | null },
  demoted: boolean,
): void {
  const affected = txCtx.tx.all(
    `SELECT ${TASK_SELECT_COLUMNS}
           FROM tasks
           WHERE assignee = ? AND deleted_at IS NULL`,
    storeAssignee(memberAssignee(event.accountId)),
  );
  if (affected.length === 0) return;

  const memberLabel = event.previousName ?? event.accountId;
  const note = formatUnassignedNote(memberLabel, demoted);

  for (const raw of affected) {
    const row = parseStoredTaskRow(raw);
    cancelTaskWork(txCtx, row.id, row.work_json);
    txCtx.tx.run(
      "UPDATE tasks SET assignee = NULL, work_json = NULL, updated_at = ? WHERE id = ?",
      txCtx.now,
      row.id,
    );
    recordTaskEvent(txCtx, {
      taskId: row.id,
      kind: "unassigned",
      actorAccountId: null,
      actorName: null,
      fromValue: event.accountId,
      toValue: null,
      previousAssigneeName: event.previousName,
      nextAssigneeName: null,
      note,
      createdAt: txCtx.now,
    });
    const released = { ...row, assignee: null, work_json: null, updated_at: txCtx.now };
    askForReview(txCtx, released);
    const updatedTask = toTaskRow(released, txCtx.workspaceKey, placementForTask(txCtx.tx, row));
    emitTask(txCtx, updatedTask);
  }
}
