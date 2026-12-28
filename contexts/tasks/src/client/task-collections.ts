import {
  definePartitionedWorkspaceCollection,
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
  type WorkspaceSyncPartitionedCollectionDescriptor,
} from "@sigo/workspaces/client";

import {
  TASKS_COLLECTION,
  TASK_COMPLETIONS_COLLECTION,
  TASK_STATUSES_COLLECTION,
  TASK_LABELS_COLLECTION,
  taskLabelRowSchema,
  type TaskLabelRow,
  taskCompletionSchema,
  taskRowSchema,
  taskWorkSchema,
  taskAssigneeSchema,
  taskStatusRowSchema,
  type TaskCompletion,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "../contract.ts";
import {
  TASK_COMMENT_REACTIONS_COLLECTION,
  taskCommentReactionSchema,
  type TaskCommentReaction,
} from "../contract/task-comment-reactions.ts";
import {
  TASK_COMMENTS_COLLECTION,
  TASK_COMMENT_THREADS_COLLECTION,
  isTaskComment,
  taskCommentSchema,
  taskCommentThreadSchema,
  type TaskComment,
  type TaskCommentThread,
} from "../contract/task-comments.ts";
import {
  TASK_FOLLOWERS_COLLECTION,
  taskFollowerSchema,
  type TaskFollower,
} from "../contract/task-followers.ts";
import {
  TASK_LABEL_GROUPS_COLLECTION,
  taskLabelGroupRowSchema,
  type TaskLabelGroupRow,
} from "../contract/task-label-groups.ts";
import {
  TASK_UPDATES_COLLECTION,
  isTaskUpdate,
  taskUpdateSchema,
  type TaskUpdate,
} from "../contract/task-updates.ts";
import {
  TASK_VIEWS_COLLECTION,
  taskViewRowSchema,
  type TaskViewRow,
} from "../contract/task-views.ts";

// Task sync collections owned by `@sigo/tasks` (SIGO-652).

function isValidTaskPriority(value: unknown): value is TaskPriority {
  return (
    value === "none" ||
    value === "urgent" ||
    value === "high" ||
    value === "medium" ||
    value === "low"
  );
}

function isValidDescriptionSource(value: unknown): value is TaskRow["descriptionSource"] {
  return value === "client" || value === "markdown";
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isNullableInt(value: unknown): value is number | null {
  return value === null || (typeof value === "number" && Number.isInteger(value));
}

function isTaskLabelIds(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((id) => typeof id === "string" && id.length > 0 && id.length <= 64)
  );
}

function isTaskRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === "object" && !Array.isArray(raw);
}

function fastParseTaskRow(raw: unknown): TaskRow | undefined {
  if (!isTaskRecord(raw)) return undefined;
  const {
    id,
    number,
    identifier,
    title,
    statusId,
    priority,
    assignee,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    subTaskOrderKey,
    manualOrderKey,
    createdBy,
    createdAt,
    updatedAt,
    deletedAt,
    deletedBy,
  } = raw;
  const labelIds = Object.hasOwn(raw, "labelIds") ? raw.labelIds : [];

  const parsedWork = raw.work === undefined ? undefined : taskWorkSchema.safeParse(raw.work);
  const parsedAssignee = taskAssigneeSchema.safeParse(assignee);
  if (
    typeof id !== "string" ||
    id.length === 0 ||
    !(number === null || (typeof number === "number" && Number.isInteger(number) && number > 0)) ||
    !isNullableString(identifier) ||
    typeof title !== "string" ||
    typeof statusId !== "string" ||
    statusId.length === 0 ||
    !isValidTaskPriority(priority) ||
    parsedWork?.success === false ||
    !parsedAssignee.success ||
    !(dueDate === null || (typeof dueDate === "string" && dueDate.length === 10)) ||
    typeof descriptionMarkdown !== "string" ||
    !isValidDescriptionSource(descriptionSource) ||
    !isNullableString(projectId) ||
    !isNullableString(parentTaskId) ||
    !isNullableString(subTaskOrderKey) ||
    typeof manualOrderKey !== "string" ||
    manualOrderKey.length === 0 ||
    !isTaskLabelIds(labelIds) ||
    typeof createdBy !== "string" ||
    typeof createdAt !== "number" ||
    !Number.isInteger(createdAt) ||
    typeof updatedAt !== "number" ||
    !Number.isInteger(updatedAt) ||
    !isNullableInt(deletedAt) ||
    !isNullableString(deletedBy)
  ) {
    return undefined;
  }

  return {
    id,
    number,
    identifier,
    title,
    statusId,
    priority,
    assignee: parsedAssignee.data,
    ...(parsedWork && { work: parsedWork.data }),
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    subTaskOrderKey,
    manualOrderKey,
    labelIds,
    createdBy,
    createdAt,
    updatedAt,
    deletedAt,
    deletedBy,
  };
}

export const tasksCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskRow> =
  defineWorkspaceCollection({
    name: TASKS_COLLECTION,
    schema: taskRowSchema,
    getKey: (task) => task.id,
    fastParse: fastParseTaskRow,
  });

export const taskStatusesCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskStatusRow> =
  defineWorkspaceCollection({
    name: TASK_STATUSES_COLLECTION,
    schema: taskStatusRowSchema,
    getKey: (status) => status.id,
  });

export const taskCompletionsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskCompletion> =
  defineWorkspaceCollection({
    name: TASK_COMPLETIONS_COLLECTION,
    schema: taskCompletionSchema,
    getKey: (event) => event.id,
  });

export const taskLabelsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskLabelRow> =
  defineWorkspaceCollection({
    name: TASK_LABELS_COLLECTION,
    schema: taskLabelRowSchema,
    getKey: (label) => label.id,
  });

export const taskLabelGroupsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskLabelGroupRow> =
  defineWorkspaceCollection({
    name: TASK_LABEL_GROUPS_COLLECTION,
    schema: taskLabelGroupRowSchema,
    getKey: (group) => group.id,
  });

export const taskViewsCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskViewRow> =
  defineWorkspaceCollection({
    name: TASK_VIEWS_COLLECTION,
    schema: taskViewRowSchema,
    getKey: (view) => view.id,
  });

/** Every list shows which Tasks have something new, so this belongs to the first view. */
export const taskUpdatesCollectionDescriptor: WorkspaceSyncCollectionDescriptor<TaskUpdate> =
  defineWorkspaceCollection({
    name: TASK_UPDATES_COLLECTION,
    schema: taskUpdateSchema,
    getKey: (update) => update.id,
    fastParse: (raw) => (isTaskUpdate(raw) ? raw : undefined),
  });

// What was said about a Task is a partition of its own (ADR-0112): a session holds it only while the
// Task is open. A collection that is added to a discussion belongs to the same partition.

export const taskCommentThreadsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<TaskCommentThread> =
  definePartitionedWorkspaceCollection({
    name: TASK_COMMENT_THREADS_COLLECTION,
    schema: taskCommentThreadSchema,
    getKey: (thread) => thread.id,
    partitionOf: (thread) => thread.taskId,
  });

export const taskCommentsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<TaskComment> =
  definePartitionedWorkspaceCollection({
    name: TASK_COMMENTS_COLLECTION,
    schema: taskCommentSchema,
    getKey: (comment) => comment.id,
    fastParse: (raw) => (isTaskComment(raw) ? raw : undefined),
    partitionOf: (comment) => comment.taskId,
  });

export const taskCommentReactionsCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<TaskCommentReaction> =
  definePartitionedWorkspaceCollection({
    name: TASK_COMMENT_REACTIONS_COLLECTION,
    schema: taskCommentReactionSchema,
    getKey: (reaction) => reaction.id,
    partitionOf: (reaction) => reaction.taskId,
  });

export const taskFollowersCollectionDescriptor: WorkspaceSyncPartitionedCollectionDescriptor<TaskFollower> =
  definePartitionedWorkspaceCollection({
    name: TASK_FOLLOWERS_COLLECTION,
    schema: taskFollowerSchema,
    getKey: (follower) => follower.id,
    partitionOf: (follower) => follower.taskId,
  });

/** Convenience list of all sync collections owned by `@sigo/tasks` for `openWorkspaceSyncSession`. */
export const TASK_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  taskCompletionsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  taskLabelGroupsCollectionDescriptor,
  taskViewsCollectionDescriptor,
  taskUpdatesCollectionDescriptor,
  taskCommentThreadsCollectionDescriptor,
  taskCommentsCollectionDescriptor,
  taskCommentReactionsCollectionDescriptor,
  taskFollowersCollectionDescriptor,
];
