import { COMMENT_UPDATES_COLLECTION, GET_DOCUMENT_THREAD_QUERY } from "@sigo/comments/contract";
import {
  COMMENT_MIGRATIONS,
  getDocumentThread,
  waitingAlertMigrations,
  sendDueAlerts,
  stopWorkspaceAlerts,
  type SendAlert,
  forgetDeletedComments,
  readUpdates,
  markAllMentionSummaries,
  publishMentionSummaries,
  type PublishMentionSummaries,
  type DescribeSubject,
} from "@sigo/comments/server";
import type { WorkspaceContentModule } from "@sigo/workspaces/server";

import {
  CREATE_TASK_MUTATION,
  START_TASK_WORK_MUTATION,
  END_TASK_WORK_MUTATION,
  DECIDE_TASK_DELIVERY_MUTATION,
  DELIVER_TASK_MUTATION,
  TASK_DELIVERIES_COLLECTION,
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
  taskCompletionSchema,
} from "../contract.ts";
import { MOVE_TASK_BOARD_MUTATION } from "../contract/task-board-move.ts";
import { DELETE_MANY_TASKS_MUTATION, UNDO_TASK_BULK_MUTATION } from "../contract/task-bulk.ts";
import {
  UNDO_TASK_DISPOSITION_MUTATION,
  UPDATE_MANY_TASKS_MUTATION,
} from "../contract/task-disposition.ts";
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
import {
  CHANGE_TASK_RELATIONS_MUTATION,
  TASK_RELATIONS_COLLECTION,
} from "../contract/task-relations.ts";
import { TASKS_SYNC_CONTRACT } from "../contract/task-sync-contract.ts";
import {
  CREATE_TASK_VIEW_MUTATION,
  DELETE_TASK_VIEW_MUTATION,
  RESTORE_TASK_VIEW_MUTATION,
  TASK_VIEWS_COLLECTION,
  UPDATE_TASK_VIEW_MUTATION,
} from "../contract/task-views.ts";
import { TASKS_DO_MIGRATIONS } from "./migrations.ts";
import { commentMutationsForSubjects, readTaskCommentCollections } from "./task-comment-module.ts";
import { handleDecideTaskDelivery, handleDeliverTask } from "./task-deliveries.ts";
import { readTaskDeliveries } from "./task-delivery-records.ts";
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
import { releaseTasksOfMember } from "./task-member-departure.ts";
import { readTaskRelations } from "./task-relation-records.ts";
import { handleChangeTaskRelations } from "./task-relations.ts";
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
import { emitTask, clearAssignments, emitTaskDescendants } from "./task-store-records.ts";
import {
  TASK_SELECT_COLUMNS,
  parseStoredTaskRowFast,
  readStoredTask,
  taskDeliverySql,
  toTaskRow,
} from "./task-store-schema.ts";
import { handleUpdateTask } from "./task-store-update.ts";
import {
  handleCreateTaskView,
  handleDeleteTaskView,
  handleRestoreTaskView,
  handleUpdateTaskView,
  readTaskViews,
} from "./task-view-store.ts";
import {
  handleStartWork,
  handleEndWork,
  prepareStartWork,
  type ResolveEnvironment,
} from "./task-work.ts";
import { withTaskWriteAttribution } from "./task-write-attribution.ts";

export { updateTaskDescriptionSnapshot } from "./task-store-description.ts";

// Full Task content module for `WorkspaceStore` (SIGO-652, ADR-0059, ADR-0060, Decision 0124).
// Executes mutations inside single SQLite transactions, emits entity lifecycle events through the kernel hook bus,
// never calls `CollabRoom` directly, and handles member departure & 30-day permanent purge alarms.

/** Registers the full Tasks content module with `WorkspaceStoreKernel`. */
export function createTasksWorkspaceModule({
  documentComments,
  resolveEnvironment,
  sendAlert = () => Promise.resolve(),
  publishMentions = () => Promise.resolve(),
}: {
  readonly documentComments?: import("@sigo/comments/server").DocumentComments;
  readonly resolveEnvironment?: ResolveEnvironment;
  readonly sendAlert?: SendAlert;
  /** Copies who waits for whom to where the account Inbox reads it. */
  readonly publishMentions?: PublishMentionSummaries | undefined;
} = {}): WorkspaceContentModule {
  const describe: DescribeSubject = (tx, subject) => {
    if (subject.kind === "document") return documentComments?.describe(tx, subject.id) ?? null;
    const task = readStoredTask(tx, subject.id);
    return task && task.deleted_at === null
      ? { kind: "task", id: task.id, number: task.number, title: task.title }
      : null;
  };
  return {
    name: "tasks",
    syncContract: TASKS_SYNC_CONTRACT,
    migrations: [TASKS_DO_MIGRATIONS, COMMENT_MIGRATIONS, waitingAlertMigrations],
    prepareMutations: {
      [START_TASK_WORK_MUTATION]: prepareStartWork(resolveEnvironment),
    },
    mutations: Object.fromEntries(
      Object.entries({
        [START_TASK_WORK_MUTATION]: handleStartWork,
        [END_TASK_WORK_MUTATION]: handleEndWork,
        [DELIVER_TASK_MUTATION]: handleDeliverTask,
        [DECIDE_TASK_DELIVERY_MUTATION]: handleDecideTaskDelivery,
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
        [CHANGE_TASK_RELATIONS_MUTATION]: handleChangeTaskRelations,
        [MANUAL_ORDER_TASKS_MUTATION]: handleTaskManualOrder,
        [MOVE_TASK_BOARD_MUTATION]: handleTaskBoardMove,
        [DELETE_TASK_MUTATION]: handleDeleteTask,
        [RESTORE_TASK_MUTATION]: handleRestoreTask,
        ...commentMutationsForSubjects(documentComments),
        [CREATE_TASK_VIEW_MUTATION]: handleCreateTaskView,
        [UPDATE_TASK_VIEW_MUTATION]: handleUpdateTaskView,
        [DELETE_TASK_VIEW_MUTATION]: handleDeleteTaskView,
        [RESTORE_TASK_VIEW_MUTATION]: handleRestoreTaskView,
      }).map(([type, handler]) => [type, withTaskWriteAttribution(handler)]),
    ),
    queries: {
      [LIST_TASK_EVENTS_QUERY]: (ctx, payload) =>
        handleListEventsQuery(ctx, payload, documentComments),
      [LIST_PROJECT_TASK_COMPLETIONS_QUERY]: handleProjectCompletionsQuery,
      [GET_DELETED_TASK_INFO_QUERY]: handleGetDeletedInfoQuery,
      [GET_TASK_CONTEXT_QUERY]: handleGetTaskContextQuery,
      [GET_DOCUMENT_THREAD_QUERY]: (ctx, payload) =>
        getDocumentThread(ctx, payload, documentComments),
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
        `WITH RECURSIVE task_projects(id, project_id, outcome_id) AS (
           SELECT id, project_id, outcome_id FROM tasks WHERE parent_task_id IS NULL AND project_id IS NOT NULL
           UNION
           SELECT t.id, p.project_id, p.outcome_id FROM tasks t JOIN task_projects p ON t.parent_task_id = p.id
         )
         SELECT t.id, t.number, t.title, t.status_id, t.priority, t.assignee, t.work_json, ${taskDeliverySql("t.id")}, t.due_date,
                t.description_markdown, t.description_source, p.project_id, p.outcome_id, t.parent_task_id,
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
        { collection: COMMENT_UPDATES_COLLECTION, items: readUpdates(tx, accountId) },
        { collection: TASK_VIEWS_COLLECTION, items: readTaskViews(tx, accountId) },
        { collection: TASK_LABEL_GROUPS_COLLECTION, items: readTaskLabelGroups(tx) },
        { collection: TASK_LABELS_COLLECTION, items: readTaskLabels(tx) },
        { collection: TASK_RELATIONS_COLLECTION, items: readTaskRelations(tx) },
        {
          collection: TASK_STATUSES_COLLECTION,
          items: statuses,
        },
        {
          collection: TASKS_COLLECTION,
          items: taskRows.map((raw) => {
            const row = parseStoredTaskRowFast(raw);
            return toTaskRow(row, workspaceKey, {
              projectId: row.project_id,
              outcomeId: row.outcome_id,
            });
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
    // Which Tasks wait for a review is in their rows; what was delivered is read on the page of one.
    readDeferredSnapshot: (tx, workspaceKey, accountId) => [
      { collection: TASK_DELIVERIES_COLLECTION, items: readTaskDeliveries(tx) },
      ...readTaskCommentCollections(tx, workspaceKey, accountId),
    ],
    hooks: {
      onWorkspaceInitialized: async (ctx) => {
        await ctx.runSystemTransaction((txCtx) => {
          seedDefaultStatuses(txCtx.tx, txCtx.now);
        });
      },
      onMemberRemoved: (ctx, event) =>
        ctx.runSystemTransaction((txCtx) => {
          releaseTasksOfMember(txCtx, event.accountId);
          clearAssignments(txCtx, event, false);
        }),
      onMemberRoleChanged: async (ctx, event) => {
        if (event.nextRole === "guest") {
          await ctx.runSystemTransaction((txCtx) => clearAssignments(txCtx, event, true));
        }
      },
      onWorkspaceDeleted: stopWorkspaceAlerts,
      onWorkspaceRestored: markAllMentionSummaries,
    },
    onClearOutcomeReferences: (ctx, outcomeId) => {
      const rows = ctx.tx.all(
        `UPDATE tasks SET outcome_id = NULL, updated_at = ? WHERE outcome_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
        ctx.now,
        outcomeId,
      );
      for (const raw of rows) {
        const task = parseStoredTaskRowFast(raw);
        if (task.deleted_at !== null) continue;
        const placement = { projectId: task.project_id, outcomeId: null };
        emitTask(ctx, toTaskRow(task, ctx.workspaceKey, placement));
        emitTaskDescendants(ctx, task.id, placement);
      }
    },
    onClearProjectReferences: (ctx, projectId) => {
      // Only roots project this reference. Clear old stored child references too.
      const rows = ctx.tx.all(
        `UPDATE tasks SET project_id = NULL, outcome_id = NULL WHERE project_id = ? RETURNING ${TASK_SELECT_COLUMNS}`,
        projectId,
      );
      for (const raw of rows) {
        const task = parseStoredTaskRowFast(raw);
        if (task.parent_task_id !== null) continue;
        if (task.deleted_at === null)
          emitTask(ctx, toTaskRow(task, ctx.workspaceKey, { projectId: null, outcomeId: null }));
        emitTaskDescendants(ctx, task.id, { projectId: null, outcomeId: null });
      }
    },
    async onAlarm(ctx) {
      await publishMentionSummaries(ctx, publishMentions, describe);
      await sendDueAlerts(ctx, sendAlert, describe);
      await purgeExpiredTaskLabels(ctx);
      await purgeExpiredTaskBatches(ctx);
      await forgetDeletedComments(ctx);
    },
  };
}
