import type { WorkspaceContentModule } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  COMMENT_TASK_MUTATION,
  CREATE_TASK_MUTATION,
  DEFAULT_TASK_STATUSES,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  GET_TASK_CONTEXT_QUERY,
  LIST_PROJECT_TASK_COMPLETIONS_QUERY,
  LIST_TASK_EVENTS_QUERY,
  MOVE_TASK_MUTATION,
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_RESTORE_WINDOW_MS,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  formatOwnerClearedNote,
  taskCommentSchema,
  taskCompletionSchema,
} from "../contract.ts";
import { TASKS_DO_MIGRATIONS } from "./migrations.ts";
import { handleSearchTasksQuery } from "./task-search-query.ts";
import { handleCommentTask, handleDeleteTask, handleRestoreTask } from "./task-store-deletion.ts";
import { updateTaskDescriptionSnapshot } from "./task-store-description.ts";
import { handleMoveTask } from "./task-store-move.ts";
import { handleCreateTask, handleUpdateTask } from "./task-store-mutations.ts";
import {
  handleGetDeletedInfoQuery,
  handleGetTaskContextQuery,
  handleListEventsQuery,
  handleProjectCompletionsQuery,
  handleResolveByNumberQuery,
  taskCompletionEventColumns,
  taskCompletionEventJoin,
  taskCompletionEventPredicate,
} from "./task-store-queries.ts";
import {
  emitTask,
  emitTaskDescendants,
  projectForTask,
  recordTaskEvent,
} from "./task-store-records.ts";
import {
  TASK_SELECT_COLUMNS,
  parseStoredTaskRow,
  parseStoredTaskRowFast,
  readStoredTask,
  seedDefaultStatuses,
  taskPurgeAlarmOwner,
  toStatusRow,
  toTaskRow,
} from "./task-store-schema.ts";

export { updateTaskDescriptionSnapshot } from "./task-store-description.ts";

// Full Task content module for `WorkspaceStore` (SIGO-652, ADR-0059, ADR-0060, Decision 0124).
// Executes mutations inside single SQLite transactions, emits entity lifecycle events through the kernel hook bus,
// never calls `CollabRoom` directly, and handles member departure & 30-day permanent purge alarms.

/** Registers the full Tasks content module with `WorkspaceStoreKernel`. */
export function createTasksWorkspaceModule(): WorkspaceContentModule {
  return {
    name: "tasks",
    migrations: TASKS_DO_MIGRATIONS,
    mutations: {
      [CREATE_TASK_MUTATION]: handleCreateTask,
      [UPDATE_TASK_MUTATION]: handleUpdateTask,
      [MOVE_TASK_MUTATION]: handleMoveTask,
      [DELETE_TASK_MUTATION]: handleDeleteTask,
      [RESTORE_TASK_MUTATION]: handleRestoreTask,
      [COMMENT_TASK_MUTATION]: handleCommentTask,
    },
    queries: {
      [LIST_TASK_EVENTS_QUERY]: handleListEventsQuery,
      [LIST_PROJECT_TASK_COMPLETIONS_QUERY]: handleProjectCompletionsQuery,
      [GET_DELETED_TASK_INFO_QUERY]: handleGetDeletedInfoQuery,
      [GET_TASK_CONTEXT_QUERY]: handleGetTaskContextQuery,
      [RESOLVE_TASK_BY_NUMBER_QUERY]: handleResolveByNumberQuery,
      [SEARCH_TASKS_QUERY]: handleSearchTasksQuery,
    },
    bodyAdapters: [
      {
        entityType: "task",
        getBodyState(tx, entityId, bodyKind) {
          if (bodyKind !== "description") {
            return { exists: false, deleted: false, seedMarkdown: null };
          }
          const row = readStoredTask(tx, entityId);
          if (!row) {
            return { exists: false, deleted: false, seedMarkdown: null };
          }
          return {
            exists: true,
            deleted: row.deleted_at !== null,
            // ADR-0060: client-created Tasks never seed from markdown; only markdown-sourced Bot/API/import Tasks seed once.
            seedMarkdown:
              row.description_source === "markdown" && row.description_markdown.length > 0
                ? row.description_markdown
                : null,
          };
        },
        applyBodyMarkdownSnapshot(ctx, input) {
          if (input.bodyKind !== "description") return;
          updateTaskDescriptionSnapshot(ctx, {
            taskId: input.entityId,
            descriptionMarkdown: input.markdown,
          });
        },
      },
    ],
    readSnapshot: (tx, workspaceKey) => {
      const statusRows = tx.all(
        `SELECT id, name, category, position, anchor, is_default
         FROM task_statuses
         ORDER BY
           CASE category
             WHEN 'backlog' THEN 0
             WHEN 'unstarted' THEN 1
             WHEN 'started' THEN 2
             WHEN 'completed' THEN 3
             WHEN 'canceled' THEN 4
             ELSE 5
           END ASC,
           position ASC`,
      );
      const statuses =
        statusRows.length > 0 ? statusRows.map(toStatusRow) : [...DEFAULT_TASK_STATUSES];

      // Stream open Tasks before closed Tasks (ADR-0059 / SIGO-647 spec).
      const taskRows = tx.all(
        `WITH RECURSIVE task_projects(id, project_id) AS (
           SELECT id, project_id FROM tasks WHERE parent_task_id IS NULL AND project_id IS NOT NULL
           UNION
           SELECT t.id, p.project_id FROM tasks t JOIN task_projects p ON t.parent_task_id = p.id
         )
         SELECT t.id, t.number, t.title, t.status_id, t.priority, t.owner_id, t.due_date,
                t.description_markdown, t.description_source, p.project_id, t.parent_task_id,
                t.sort_key, t.delete_root_id, t.position_operation_id,
                t.created_by, t.created_at, t.updated_at, t.deleted_at, t.deleted_by, t.deleted_by_name
         FROM tasks t
         LEFT JOIN task_statuses s ON s.id = t.status_id
         LEFT JOIN task_projects p ON p.id = t.id
         WHERE t.deleted_at IS NULL
         ORDER BY
           CASE WHEN s.category IN ('completed', 'canceled') THEN 1 ELSE 0 END ASC,
           t.number ASC`,
      );

      return [
        {
          collection: TASK_STATUSES_COLLECTION,
          items: statuses,
        },
        {
          collection: TASKS_COLLECTION,
          items: taskRows.map((raw) => {
            const row = parseStoredTaskRowFast(raw);
            return toTaskRow(row, workspaceKey, row.project_id);
          }),
        },
        {
          collection: TASK_COMPLETIONS_COLLECTION,
          items: tx
            .all(`SELECT ${taskCompletionEventColumns}
              FROM tasks task ${taskCompletionEventJoin}
              WHERE ${taskCompletionEventPredicate}`)
            .map((raw) => taskCompletionSchema.parse(raw)),
        },
        {
          collection: TASK_COMMENTS_COLLECTION,
          items: tx
            .all(`SELECT id, task_id AS taskId, body, author_id AS authorId, created_at AS createdAt
            FROM task_comments ORDER BY created_at, id`)
            .map((raw) => taskCommentSchema.parse(raw)),
        },
      ];
    },
    hooks: {
      onWorkspaceInitialized: async (ctx) => {
        await ctx.runSystemTransaction((txCtx) => {
          seedDefaultStatuses(txCtx.tx, txCtx.now);
        });
      },
      onMemberRemoved: async (ctx, event) => {
        const affected = ctx.store.all(
          `SELECT ${TASK_SELECT_COLUMNS}
           FROM tasks
           WHERE owner_id = ? AND deleted_at IS NULL`,
          event.accountId,
        );
        if (affected.length === 0) return;

        const memberLabel = event.previousName ?? event.accountId;
        const note = formatOwnerClearedNote(memberLabel);

        await ctx.runSystemTransaction((txCtx) => {
          for (const raw of affected) {
            const row = parseStoredTaskRow(raw);
            txCtx.tx.run(
              "UPDATE tasks SET owner_id = NULL, updated_at = ? WHERE id = ?",
              txCtx.now,
              row.id,
            );
            recordTaskEvent(txCtx.tx, {
              taskId: row.id,
              kind: "owner_cleared",
              actorAccountId: null,
              actorName: null,
              fromValue: event.accountId,
              toValue: null,
              previousOwnerName: event.previousName,
              nextOwnerName: null,
              note,
              createdAt: txCtx.now,
            });
            const updatedTask = toTaskRow(
              { ...row, owner_id: null, updated_at: txCtx.now },
              txCtx.workspaceKey,
              projectForTask(txCtx.tx, row),
            );
            emitTask(txCtx, updatedTask);
          }
        });
      },
    },
    onClearProjectReferences: (ctx, projectId) => {
      // Only roots project this reference. Clear old stored child references too.
      const rows = ctx.tx.all(
        `UPDATE tasks SET project_id = NULL WHERE project_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
        projectId,
      );
      for (const raw of rows) {
        const task = parseStoredTaskRowFast(raw);
        if (task.parent_task_id !== null) continue;
        if (task.deleted_at === null) emitTask(ctx, toTaskRow(task, ctx.workspaceKey, null));
        emitTaskDescendants(ctx, task.id, null);
      }
    },
    onAlarm: async (ctx) => {
      const expiredCutoff = ctx.now - TASK_RESTORE_WINDOW_MS;
      const expiredRows = ctx.store.all(
        `SELECT id FROM tasks
         WHERE deleted_at IS NOT NULL AND deleted_at <= ?
         ORDER BY number`,
        expiredCutoff,
      );
      if (expiredRows.length === 0) return;

      await ctx.runSystemTransaction((txCtx) => {
        for (const raw of expiredRows) {
          const id = typeof raw["id"] === "string" ? raw["id"] : null;
          if (!id) continue;
          const task = readStoredTask(txCtx.tx, id);
          if (!task || task.deleted_at === null || task.deleted_at > expiredCutoff) continue;
          for (const raw of txCtx.tx.all("SELECT id FROM task_comments WHERE task_id = ?", id)) {
            const commentId = z.object({ id: z.string() }).parse(raw).id;
            txCtx.emitChange({
              collection: TASK_COMMENTS_COLLECTION,
              op: "delete",
              entityId: commentId,
              payload: null,
            });
          }
          txCtx.tx.run("DELETE FROM task_comments WHERE task_id = ?", id);
          for (const raw of txCtx.tx.all(
            `SELECT event.id FROM tasks task ${taskCompletionEventJoin}
             WHERE task.id = ? AND ${taskCompletionEventPredicate}`,
            id,
          )) {
            const eventId = z.object({ id: z.string() }).parse(raw).id;
            txCtx.emitChange({
              collection: TASK_COMPLETIONS_COLLECTION,
              op: "delete",
              entityId: eventId,
              payload: null,
            });
          }
          txCtx.tx.run("DELETE FROM task_events WHERE task_id = ?", id);
          const projectId = projectForTask(txCtx.tx, task);
          const children = txCtx.tx.all(
            `UPDATE tasks SET parent_task_id = NULL, sort_key = NULL, position_operation_id = NULL,
                             project_id = ?, updated_at = ?
             WHERE parent_task_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
            projectId,
            txCtx.now,
            id,
          );
          for (const rawChild of children) {
            const child = parseStoredTaskRowFast(rawChild);
            if (child.deleted_at === null) {
              emitTask(txCtx, toTaskRow(child, txCtx.workspaceKey, projectId));
            }
          }
          txCtx.tx.run("DELETE FROM tasks WHERE id = ?", id);
          txCtx.cancelAlarm(taskPurgeAlarmOwner(id));
          txCtx.emitLifecycleEvent({
            kind: "entity_purged",
            workspaceId: txCtx.workspaceId,
            entityType: "task",
            entityId: id,
            actorAccountId: null,
            now: txCtx.now,
          });
        }
      });
    },
  };
}
