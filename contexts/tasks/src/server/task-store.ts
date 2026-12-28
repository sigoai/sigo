import {
  WorkspaceStoreError,
  type WorkspaceContentModule,
  type WorkspaceMutationContext,
} from "@sigo/workspaces/server";

import {
  CREATE_TASK_MUTATION,
  CREATE_TASK_LABEL_MUTATION,
  UPDATE_TASK_LABEL_MUTATION,
  CREATE_MANY_TASKS_MUTATION,
  DEFAULT_TASK_STATUSES,
  DELETE_TASK_MUTATION,
  GET_DELETED_TASK_INFO_QUERY,
  GET_TASK_CONTEXT_QUERY,
  LIST_PROJECT_TASK_COMPLETIONS_QUERY,
  LIST_TASK_EVENTS_QUERY,
  MERGE_TASK_LABEL_MUTATION,
  MOVE_TASK_MUTATION,
  RESOLVE_TASK_BY_NUMBER_QUERY,
  SEARCH_TASKS_QUERY,
  SEARCH_TASK_LABELS_QUERY,
  RESTORE_TASK_MUTATION,
  TASKS_COLLECTION,
  TASK_LABELS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  UPDATE_TASK_MUTATION,
  UNDO_TASK_LABELS_MUTATION,
  UNDO_TASK_LABEL_MERGE_MUTATION,
  CREATE_TASK_STATUS_MUTATION,
  UPDATE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_MUTATION,
  MOVE_TASK_STATUS_ROLE_MUTATION,
  UNDO_TASK_STATUS_MUTATION,
  UNDO_TASK_STATUS_ROLE_MOVE_MUTATION,
  DELETE_TASK_STATUS_MUTATION,
  UNDO_TASK_STATUS_DELETE_MUTATION,
  formatOwnerClearedNote,
  taskCompletionSchema,
  updateTaskInputSchema,
  type TaskLabelChanges,
  type SkippedTaskLabel,
  type TaskStatusMoveNotice,
  type UpdateTaskResult,
} from "../contract.ts";
import { MOVE_TASK_BOARD_MUTATION } from "../contract/task-board-move.ts";
import { DELETE_MANY_TASKS_MUTATION, UNDO_TASK_BULK_MUTATION } from "../contract/task-bulk.ts";
import {
  DELETE_TASK_COMMENT_MUTATION,
  EDIT_TASK_COMMENT_MUTATION,
  POST_TASK_COMMENT_MUTATION,
  RESTORE_TASK_COMMENT_MUTATION,
  SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION,
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
} from "../contract/task-comments.ts";
import {
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
} from "../contract/task-disposition.ts";
import {
  SET_TASK_FOLLOWING_MUTATION,
  TASK_FOLLOWERS_COLLECTION,
} from "../contract/task-followers.ts";
import {
  EDIT_TASK_LABEL_GROUPS_MUTATION,
  TASK_LABEL_GROUPS_COLLECTION,
} from "../contract/task-label-groups.ts";
import {
  ARCHIVE_TASK_LABEL_MUTATION,
  DELETE_TASK_LABEL_MUTATION,
  RESTORE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
} from "../contract/task-label-lifecycle.ts";
import { MANUAL_ORDER_TASKS_MUTATION } from "../contract/task-manual-order.ts";
import { TASKS_SYNC_CONTRACT } from "../contract/task-sync-contract.ts";
import {
  CREATE_TASK_VIEW_MUTATION,
  DELETE_TASK_VIEW_MUTATION,
  RESTORE_TASK_VIEW_MUTATION,
  TASK_VIEWS_COLLECTION,
  UPDATE_TASK_VIEW_MUTATION,
} from "../contract/task-views.ts";
import { TASKS_DO_MIGRATIONS } from "./migrations.ts";
import {
  forgetDeletedTaskComments,
  handleDeleteTaskComment,
  handleEditTaskComment,
  handleRestoreTaskComment,
} from "./task-comment-changes.ts";
import {
  handlePostTaskComment,
  readTaskCommentThreads,
  readTaskComments,
} from "./task-comment-store.ts";
import { handleSetTaskCommentThreadResolution } from "./task-comment-thread-resolution.ts";
import { forgetTaskFollower, readTaskFollowers } from "./task-followers.ts";
import { handleSetTaskFollowing } from "./task-following.ts";
import { handleEditTaskLabelGroups } from "./task-label-group-store.ts";
import {
  handleArchiveTaskLabel,
  handleDeleteTaskLabel,
  handleRestoreTaskLabel,
  handleUndoTaskLabelLifecycle,
} from "./task-label-lifecycle.ts";
import { handleMergeTaskLabel, handleUndoTaskLabelMerge } from "./task-label-merge.ts";
import { purgeExpiredTaskLabels } from "./task-label-purge.ts";
import { readTaskLabelGroups, readTaskLabels, taskLabelIdsSql } from "./task-label-records.ts";
import { handleSearchTaskLabelsQuery } from "./task-label-search-query.ts";
import { handleCreateTaskLabel, handleUpdateTaskLabel } from "./task-label-store.ts";
import { handleUndoTaskLabels } from "./task-label-undo.ts";
import { handleSearchTasksQuery } from "./task-search-query.ts";
import { handleDeleteTaskStatus, handleUndoTaskStatusDelete } from "./task-status-delete.ts";
import { readTaskStatuses, seedDefaultStatuses } from "./task-status-records.ts";
import {
  handleMoveTaskStatusRole,
  handleUndoTaskStatusRoleMove,
} from "./task-status-role-settings.ts";
import { handleUndoTaskStatus } from "./task-status-settings-undo.ts";
import {
  handleCreateTaskStatus,
  handleMoveTaskStatus,
  handleUpdateTaskStatus,
} from "./task-status-settings.ts";
import { handleDeleteManyTasks, handleUndoTaskBulk } from "./task-store-bulk.ts";
import { handleCreateManyTasks } from "./task-store-create-batch.ts";
import { handleCreateTask } from "./task-store-create.ts";
import { handleDeleteTask, handleRestoreTask } from "./task-store-deletion.ts";
import { updateTaskDescriptionSnapshot } from "./task-store-description.ts";
import { handleUndoTaskDisposition, handleUpdateManyTasks } from "./task-store-disposition.ts";
import { handleTaskBoardMove, handleTaskManualOrder } from "./task-store-manual-order.ts";
import { handleMoveTask } from "./task-store-move.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";
import { purgeExpiredTaskBatches } from "./task-store-purge.ts";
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
  toTaskRow,
} from "./task-store-schema.ts";
import {
  deletePrivateTaskViews,
  handleCreateTaskView,
  handleDeleteTaskView,
  handleRestoreTaskView,
  handleUpdateTaskView,
  readTaskViews,
} from "./task-view-store.ts";
import { withTaskWriteAttribution } from "./task-write-attribution.ts";

export { updateTaskDescriptionSnapshot } from "./task-store-description.ts";

function handleUpdateTask(ctx: WorkspaceMutationContext, rawPayload: unknown): UpdateTaskResult {
  const parsed = updateTaskInputSchema.safeParse(rawPayload);
  if (!parsed.success) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid update task input.");
  }
  let labelChanges: TaskLabelChanges | undefined;
  const skippedLabels: SkippedTaskLabel[] = [];
  const statusMoves: TaskStatusMoveNotice[] = [];
  const task = applyTaskUpdate(ctx, parsed.data, {
    ...(parsed.data.labelOperationId && {
      onLabelChanges: (changes) => {
        labelChanges = changes;
      },
    }),
    skippedLabels,
    statusMoves,
  });
  return {
    task,
    ...(labelChanges && { labelChanges }),
    ...(skippedLabels.length && { skippedLabels }),
    ...(statusMoves.length && { statusMoves }),
  };
}

// Full Task content module for `WorkspaceStore` (SIGO-652, ADR-0059, ADR-0060, Decision 0124).
// Executes mutations inside single SQLite transactions, emits entity lifecycle events through the kernel hook bus,
// never calls `CollabRoom` directly, and handles member departure & 30-day permanent purge alarms.

/** Registers the full Tasks content module with `WorkspaceStoreKernel`. */
export function createTasksWorkspaceModule(): WorkspaceContentModule {
  return {
    name: "tasks",
    syncContract: TASKS_SYNC_CONTRACT,
    migrations: TASKS_DO_MIGRATIONS,
    mutations: Object.fromEntries(
      Object.entries({
        [CREATE_TASK_MUTATION]: handleCreateTask,
        [ARCHIVE_TASK_LABEL_MUTATION]: handleArchiveTaskLabel,
        [DELETE_TASK_LABEL_MUTATION]: handleDeleteTaskLabel,
        [RESTORE_TASK_LABEL_MUTATION]: handleRestoreTaskLabel,
        [UNDO_TASK_LABEL_LIFECYCLE_MUTATION]: handleUndoTaskLabelLifecycle,
        [EDIT_TASK_LABEL_GROUPS_MUTATION]: handleEditTaskLabelGroups,
        [CREATE_TASK_LABEL_MUTATION]: handleCreateTaskLabel,
        [MERGE_TASK_LABEL_MUTATION]: handleMergeTaskLabel,
        [UNDO_TASK_LABEL_MERGE_MUTATION]: handleUndoTaskLabelMerge,
        [UPDATE_TASK_LABEL_MUTATION]: handleUpdateTaskLabel,
        [UNDO_TASK_LABELS_MUTATION]: handleUndoTaskLabels,
        [CREATE_TASK_STATUS_MUTATION]: handleCreateTaskStatus,
        [UPDATE_TASK_STATUS_MUTATION]: handleUpdateTaskStatus,
        [MOVE_TASK_STATUS_MUTATION]: handleMoveTaskStatus,
        [MOVE_TASK_STATUS_ROLE_MUTATION]: handleMoveTaskStatusRole,
        [UNDO_TASK_STATUS_MUTATION]: handleUndoTaskStatus,
        [UNDO_TASK_STATUS_ROLE_MOVE_MUTATION]: handleUndoTaskStatusRoleMove,
        [DELETE_TASK_STATUS_MUTATION]: handleDeleteTaskStatus,
        [UNDO_TASK_STATUS_DELETE_MUTATION]: handleUndoTaskStatusDelete,
        [CREATE_MANY_TASKS_MUTATION]: handleCreateManyTasks,
        [UPDATE_TASK_MUTATION]: handleUpdateTask,
        [UPDATE_MANY_TASKS_MUTATION]: handleUpdateManyTasks,
        [UNDO_TASK_DISPOSITION_MUTATION]: handleUndoTaskDisposition,
        [DELETE_MANY_TASKS_MUTATION]: handleDeleteManyTasks,
        [UNDO_TASK_BULK_MUTATION]: handleUndoTaskBulk,
        [MOVE_TASK_MUTATION]: handleMoveTask,
        [MANUAL_ORDER_TASKS_MUTATION]: handleTaskManualOrder,
        [MOVE_TASK_BOARD_MUTATION]: handleTaskBoardMove,
        [DELETE_TASK_MUTATION]: handleDeleteTask,
        [RESTORE_TASK_MUTATION]: handleRestoreTask,
        [POST_TASK_COMMENT_MUTATION]: handlePostTaskComment,
        [EDIT_TASK_COMMENT_MUTATION]: handleEditTaskComment,
        [DELETE_TASK_COMMENT_MUTATION]: handleDeleteTaskComment,
        [RESTORE_TASK_COMMENT_MUTATION]: handleRestoreTaskComment,
        [SET_TASK_COMMENT_THREAD_RESOLUTION_MUTATION]: handleSetTaskCommentThreadResolution,
        [SET_TASK_FOLLOWING_MUTATION]: handleSetTaskFollowing,
        [CREATE_TASK_VIEW_MUTATION]: handleCreateTaskView,
        [UPDATE_TASK_VIEW_MUTATION]: handleUpdateTaskView,
        [DELETE_TASK_VIEW_MUTATION]: handleDeleteTaskView,
        [RESTORE_TASK_VIEW_MUTATION]: handleRestoreTaskView,
      }).map(([type, handler]) => [
        type,
        {
          minimumRole: TASKS_SYNC_CONTRACT.mutations[type]?.minimumRole ?? "member",
          handler: withTaskWriteAttribution(handler),
        },
      ]),
    ),
    queries: {
      [LIST_TASK_EVENTS_QUERY]: handleListEventsQuery,
      [LIST_PROJECT_TASK_COMPLETIONS_QUERY]: handleProjectCompletionsQuery,
      [GET_DELETED_TASK_INFO_QUERY]: handleGetDeletedInfoQuery,
      [GET_TASK_CONTEXT_QUERY]: handleGetTaskContextQuery,
      [RESOLVE_TASK_BY_NUMBER_QUERY]: handleResolveByNumberQuery,
      [SEARCH_TASKS_QUERY]: handleSearchTasksQuery,
      [SEARCH_TASK_LABELS_QUERY]: handleSearchTaskLabelsQuery,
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
        reserveBodyWrite(tx, taskId) {
          tx.run(
            "UPDATE task_create_batch_items SET conflict = 'edited' WHERE task_id = ? AND conflict IS NULL",
            taskId,
          );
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
    readSnapshot: (tx, workspaceKey, accountId) => {
      const statusRows = readTaskStatuses(tx);
      const statuses = statusRows.length > 0 ? statusRows : [...DEFAULT_TASK_STATUSES];

      // Stream open Tasks before closed Tasks (ADR-0059 / SIGO-647 spec).
      const taskRows = tx.all(
        `WITH RECURSIVE task_projects(id, project_id) AS (
           SELECT id, project_id FROM tasks WHERE parent_task_id IS NULL AND project_id IS NOT NULL
           UNION
           SELECT t.id, p.project_id FROM tasks t JOIN task_projects p ON t.parent_task_id = p.id
         )
         SELECT t.id, t.number, t.title, t.status_id, t.priority, t.owner_id, t.due_date,
                t.description_markdown, t.description_source, p.project_id, t.parent_task_id,
                t.sub_task_order_key, t.manual_order_key, t.delete_root_id, t.position_operation_id, ${taskLabelIdsSql("t.id")},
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
        { collection: TASK_VIEWS_COLLECTION, items: readTaskViews(tx, accountId) },
        { collection: TASK_LABEL_GROUPS_COLLECTION, items: readTaskLabelGroups(tx) },
        { collection: TASK_LABELS_COLLECTION, items: readTaskLabels(tx) },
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
      ];
    },
    // The Task list is ready before the comments arrive (ADR-0112).
    readDeferredSnapshot: (tx) => [
      { collection: TASK_COMMENT_THREADS_COLLECTION, items: readTaskCommentThreads(tx) },
      { collection: TASK_COMMENTS_COLLECTION, items: readTaskComments(tx) },
      { collection: TASK_FOLLOWERS_COLLECTION, items: readTaskFollowers(tx) },
    ],
    hooks: {
      onWorkspaceInitialized: async (ctx) => {
        await ctx.runSystemTransaction((txCtx) => {
          seedDefaultStatuses(txCtx.tx, txCtx.now);
        });
      },
      onMemberRemoved: async (ctx, event) => {
        await ctx.runSystemTransaction((txCtx) => {
          deletePrivateTaskViews(txCtx, event.accountId);
          forgetTaskFollower(txCtx, event.accountId);
        });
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
            recordTaskEvent(txCtx, {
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
    async onAlarm(ctx) {
      await purgeExpiredTaskLabels(ctx);
      await purgeExpiredTaskBatches(ctx);
      await forgetDeletedTaskComments(ctx);
    },
  };
}
