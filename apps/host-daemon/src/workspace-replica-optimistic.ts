import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  MOVE_TASK_MUTATION,
  UPDATE_TASK_MUTATION,
  DEFAULT_NEW_TASK_STATUS_ID,
  commentTaskResultSchema,
  createTaskResultSchema,
  moveTaskResultSchema,
  orderTaskInsertion,
  previewTaskMove,
  taskSiblings,
  type TaskComment,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";

import type { OutboxEntry } from "./workspace-replica-outbox.ts";

export function optimisticTaskRows(
  tasks: readonly TaskRow[],
  statuses: readonly TaskStatusRow[],
  entries: readonly OutboxEntry[],
  accountId: string,
): TaskRow[] {
  const rows = new Map(tasks.map((task) => [task.id, task]));
  for (const entry of entries) {
    const { mutation } = entry;
    if (mutation.type === MOVE_TASK_MUTATION) {
      const confirmed = moveTaskResultSchema.safeParse(entry.result);
      if (confirmed.success) {
        for (const task of confirmed.data.tasks) rows.set(task.id, task);
      } else if ("ids" in mutation.payload) {
        for (const [id, patch] of previewTaskMove(
          [...rows.values()],
          mutation.payload,
          entry.queued_at,
        )) {
          const task = rows.get(id);
          if (task) rows.set(id, { ...task, ...patch });
        }
      }
      continue;
    }
    if (mutation.type !== CREATE_TASK_MUTATION && mutation.type !== UPDATE_TASK_MUTATION) continue;
    const parsed = createTaskResultSchema.safeParse(entry.result);
    if (parsed.success) {
      rows.set(parsed.data.task.id, parsed.data.task);
      continue;
    }
    const input = mutation.payload;
    const current = rows.get(input.id);
    if (mutation.type === CREATE_TASK_MUTATION) {
      if (!current) {
        const payload = mutation.payload;
        const parentTaskId = payload.parentTaskId ?? null;
        const siblings = parentTaskId === null ? [] : taskSiblings(rows.values(), parentTaskId);
        const sortKey =
          parentTaskId === null
            ? null
            : (orderTaskInsertion(siblings, 1, payload.beforeTaskId)?.[0] ??
              orderTaskInsertion(siblings, 1)?.[0] ??
              null);
        rows.set(payload.id, {
          id: payload.id,
          number: null,
          identifier: null,
          title: payload.title,
          statusId:
            payload.statusId ??
            statuses.find((status) => status.isDefault)?.id ??
            DEFAULT_NEW_TASK_STATUS_ID,
          priority: payload.priority ?? "none",
          ownerId: payload.ownerId ?? null,
          dueDate: payload.dueDate ?? null,
          descriptionSource: payload.descriptionSource ?? "client",
          descriptionMarkdown: payload.descriptionMarkdown ?? "",
          projectId:
            parentTaskId === null
              ? (payload.projectId ?? null)
              : (rows.get(parentTaskId)?.projectId ?? null),
          parentTaskId,
          sortKey,
          labelIds: [],
          createdBy: accountId,
          createdAt: entry.queued_at,
          updatedAt: entry.queued_at,
          deletedAt: null,
          deletedBy: null,
        });
      }
    } else if (current && current.deletedAt === null) {
      rows.set(input.id, {
        ...current,
        ...(input.title !== undefined && { title: input.title }),
        ...(input.statusId !== undefined && { statusId: input.statusId }),
        ...(input.priority !== undefined && { priority: input.priority }),
        ...(input.ownerId !== undefined && { ownerId: input.ownerId }),
        ...(input.dueDate !== undefined && { dueDate: input.dueDate }),
        ...(input.projectId !== undefined && { projectId: input.projectId }),
        updatedAt: entry.queued_at,
      });
    }
  }
  return [...rows.values()];
}

export function optimisticTaskComments(
  comments: readonly TaskComment[],
  entries: readonly OutboxEntry[],
  taskId: string,
  accountId: string,
): TaskComment[] {
  const rows = new Map(comments.map((comment) => [comment.id, comment]));
  for (const entry of entries) {
    const { mutation } = entry;
    if (mutation.type !== COMMENT_TASK_MUTATION || mutation.payload.taskId !== taskId) continue;
    const accepted = commentTaskResultSchema.safeParse(entry.result);
    const { id } = mutation.payload;
    if (accepted.success) rows.set(id, accepted.data.comment);
    else if (!rows.has(id))
      rows.set(id, { ...mutation.payload, authorId: accountId, createdAt: entry.queued_at });
  }
  return [...rows.values()];
}
