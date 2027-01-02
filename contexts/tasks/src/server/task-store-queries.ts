import { readDiscussion, readSubjectUnread } from "@sigo/comments/server";
import {
  WorkspaceStoreError,
  readActiveProject,
  type WorkspaceQueryContext,
} from "@sigo/workspaces/server";
import { z } from "zod";

import {
  formatTaskIdentifier,
  getDeletedTaskInfoInputSchema,
  getTaskContextInputSchema,
  listProjectTaskCompletionsInputSchema,
  listTaskEventsInputSchema,
  resolveTaskByNumberInputSchema,
  taskCompletionSchema,
  taskProjectContext,
  type DeletedTaskInfo,
  type ProjectTaskCompletion,
  type ResolveTaskByNumberResult,
  type TaskContext,
  type TaskEvent,
} from "../contract.ts";
import { readTaskMentionEvents } from "./task-mention-events.ts";
import { buildDeletedTaskInfo, placementForTask } from "./task-store-records.ts";
import {
  TASK_SELECT_COLUMNS,
  parseStoredTaskRow,
  readStatusById,
  toTaskEvent,
  toTaskRow,
} from "./task-store-schema.ts";

// Task read queries for events, completions, context, deletion, and identifier resolution (SIGO-652).

export function handleListEventsQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
  documents?: import("@sigo/comments/server").DocumentComments,
): { events: TaskEvent[] } {
  const parsed = listTaskEventsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid listTaskEvents query.");
  }
  const exists = ctx.store.get("SELECT id FROM tasks WHERE id = ?", parsed.data.taskId);
  if (!exists) {
    throw new WorkspaceStoreError("NOT_FOUND", "Task not found.");
  }
  const rows = ctx.store.all(
    `SELECT id, task_id, kind, actor_account_id, actor_name, from_value, to_value,
            previous_assignee_name, next_assignee_name, note, created_at, payload_json, via, reason
     FROM task_events
     WHERE task_id = ?
     ORDER BY created_at ASC, rowid ASC`,
    parsed.data.taskId,
  );
  const mentions = readTaskMentionEvents(
    ctx.store,
    parsed.data.taskId,
    ctx.workspaceKey,
    documents,
  );
  const events = rows.map(toTaskEvent);
  // The sort is stable, so events of one moment keep the order in which they were written.
  return {
    events:
      mentions.length === 0
        ? events
        : [...events, ...mentions].sort((a, b) => a.createdAt - b.createdAt),
  };
}

const projectCompletionRowSchema = taskCompletionSchema.extend({
  number: z.number().int().positive(),
});

// Completion history follows a Task when it moves. Keep the replica event independent of Project membership.
export const taskCompletionEventColumns: string = `event.id, task.id AS taskId,
  event.actor_account_id AS actorAccountId, event.actor_name AS actorName, event.created_at AS createdAt`;
export const taskCompletionEventJoin: string = `
  JOIN task_events event ON event.task_id = task.id AND event.kind IN ('created', 'status_changed')
  LEFT JOIN task_statuses previous ON event.kind = 'status_changed' AND previous.id = event.from_value
  JOIN task_statuses current ON current.id = CASE event.kind
    WHEN 'created' THEN coalesce((
      SELECT first_change.from_value FROM task_events first_change
      WHERE first_change.task_id = task.id AND first_change.kind = 'status_changed'
      ORDER BY first_change.created_at, first_change.rowid LIMIT 1
    ), task.status_id)
    ELSE event.to_value
  END`;
export const taskCompletionEventPredicate: string =
  "current.category = 'completed' AND previous.category IS NOT 'completed'";

export function handleProjectCompletionsQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): { events: ProjectTaskCompletion[] } {
  const parsed = listProjectTaskCompletionsInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid Project completions query.");
  }
  const rows = ctx.store.all(
    `WITH RECURSIVE project_tasks(id) AS (
       SELECT id FROM tasks WHERE project_id = ? AND parent_task_id IS NULL
       UNION
       SELECT child.id FROM tasks child JOIN project_tasks parent ON child.parent_task_id = parent.id
     )
     SELECT ${taskCompletionEventColumns}, task.number
     FROM project_tasks member
     JOIN tasks task ON task.id = member.id
     ${taskCompletionEventJoin}
     WHERE task.deleted_at IS NULL AND ${taskCompletionEventPredicate}
     ORDER BY event.created_at DESC, event.rowid DESC`,
    parsed.data.projectId,
  );
  return {
    events: rows.map((raw) => {
      const { id, number, actorAccountId, actorName, createdAt } =
        projectCompletionRowSchema.parse(raw);
      return {
        id,
        taskIdentifier: formatTaskIdentifier(ctx.workspaceKey, number),
        actorAccountId,
        actorName,
        createdAt,
      };
    }),
  };
}

export function handleGetTaskContextQuery(
  ctx: WorkspaceQueryContext,
  payload: unknown,
): TaskContext | null {
  const parsed = getTaskContextInputSchema.safeParse(payload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Use a Task ID or number.");
  }
  const { taskId, number } = parsed.data;
  const row = ctx.store.get(
    `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE ${taskId === undefined ? "number" : "id"} = ?`,
    taskId ?? number ?? null,
  );
  if (!row) return null;
  const record = parseStoredTaskRow(row);
  if (record.deleted_at !== null) return null;
  const placement = placementForTask(ctx.store, record);
  const { projectId } = placement;
  return {
    unread: readSubjectUnread(ctx.store, ctx.actorAccountId, { kind: "task", id: record.id }),
    task: toTaskRow(record, ctx.workspaceKey, placement),
    status: readStatusById(ctx.store, record.status_id),
    commentThreads: readDiscussion(ctx.store, { kind: "task", id: record.id }),
    project: taskProjectContext(
      projectId === null ? null : readActiveProject(ctx.store, projectId),
    ),
    contentTrust: "untrusted",
  };
}

export function handleGetDeletedInfoQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): { deletedInfo: DeletedTaskInfo } {
  const parsed = getDeletedTaskInfoInputSchema.safeParse(rawPayload);
  if (!parsed.success || (parsed.data.taskId === undefined && parsed.data.number === undefined)) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid getDeletedTaskInfo query.");
  }
  const { taskId, number } = parsed.data;
  const raw =
    taskId !== undefined
      ? ctx.store.get(
          `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE id = ? AND deleted_at IS NOT NULL`,
          taskId,
        )
      : number !== undefined
        ? ctx.store.get(
            `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE number = ? AND deleted_at IS NOT NULL`,
            number,
          )
        : undefined;
  if (!raw) {
    throw new WorkspaceStoreError("NOT_FOUND", "Deleted Task not found.");
  }
  const row = parseStoredTaskRow(raw);
  return { deletedInfo: buildDeletedTaskInfo(row, ctx) };
}

export function handleResolveByNumberQuery(
  ctx: WorkspaceQueryContext,
  rawPayload: unknown,
): ResolveTaskByNumberResult {
  const parsed = resolveTaskByNumberInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid resolveTaskByNumber query.");
  }
  const raw = ctx.store.get(
    `SELECT ${TASK_SELECT_COLUMNS} FROM tasks WHERE number = ?`,
    parsed.data.number,
  );
  if (!raw) return { found: false };
  const row = parseStoredTaskRow(raw);
  const identifier = formatTaskIdentifier(ctx.workspaceKey, row.number);
  if (row.deleted_at !== null) {
    return {
      found: true,
      resolved: {
        workspaceId: ctx.workspaceId,
        workspaceKey: ctx.workspaceKey,
        taskId: row.id,
        number: row.number,
        identifier,
        status: "deleted",
        task: null,
        deletedInfo: buildDeletedTaskInfo(row, ctx),
      },
    };
  }
  return {
    found: true,
    resolved: {
      workspaceId: ctx.workspaceId,
      workspaceKey: ctx.workspaceKey,
      taskId: row.id,
      number: row.number,
      identifier,
      status: "active",
      task: toTaskRow(row, ctx.workspaceKey, placementForTask(ctx.store, row)),
      deletedInfo: null,
    },
  };
}
