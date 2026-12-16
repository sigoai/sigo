import {
  defineWorkspaceCollection,
  type WorkspaceSyncCollectionDescriptor,
  type WorkspaceSyncCollectionEntry,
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
  taskStatusRowSchema,
  type TaskCompletion,
  type TaskPriority,
  type TaskRow,
  type TaskStatusRow,
} from "../contract.ts";
import {
  TASK_LABEL_GROUPS_COLLECTION,
  taskLabelGroupRowSchema,
  type TaskLabelGroupRow,
} from "../contract/task-label-groups.ts";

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

function fastParseTaskRow(raw: unknown): TaskRow | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const id: unknown = Reflect.get(raw, "id");
  const number: unknown = Reflect.get(raw, "number");
  const identifier: unknown = Reflect.get(raw, "identifier");
  const title: unknown = Reflect.get(raw, "title");
  const statusId: unknown = Reflect.get(raw, "statusId");
  const priority: unknown = Reflect.get(raw, "priority");
  const ownerId: unknown = Reflect.get(raw, "ownerId");
  const dueDate: unknown = Reflect.get(raw, "dueDate");
  const descriptionMarkdown: unknown = Reflect.get(raw, "descriptionMarkdown");
  const descriptionSource: unknown = Reflect.get(raw, "descriptionSource");
  const projectId: unknown = Reflect.get(raw, "projectId");
  const parentTaskId: unknown = Reflect.get(raw, "parentTaskId");
  const sortKey: unknown = Reflect.get(raw, "sortKey");
  const labelIds: unknown = Object.hasOwn(raw, "labelIds") ? Reflect.get(raw, "labelIds") : [];
  const createdBy: unknown = Reflect.get(raw, "createdBy");
  const createdAt: unknown = Reflect.get(raw, "createdAt");
  const updatedAt: unknown = Reflect.get(raw, "updatedAt");
  const deletedAt: unknown = Reflect.get(raw, "deletedAt");
  const deletedBy: unknown = Reflect.get(raw, "deletedBy");

  if (
    typeof id !== "string" ||
    id.length === 0 ||
    !(number === null || (typeof number === "number" && Number.isInteger(number) && number > 0)) ||
    !isNullableString(identifier) ||
    typeof title !== "string" ||
    typeof statusId !== "string" ||
    statusId.length === 0 ||
    !isValidTaskPriority(priority) ||
    !isNullableString(ownerId) ||
    !(dueDate === null || (typeof dueDate === "string" && dueDate.length === 10)) ||
    typeof descriptionMarkdown !== "string" ||
    !isValidDescriptionSource(descriptionSource) ||
    !isNullableString(projectId) ||
    !isNullableString(parentTaskId) ||
    !isNullableString(sortKey) ||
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
    ownerId,
    dueDate,
    descriptionMarkdown,
    descriptionSource,
    projectId,
    parentTaskId,
    sortKey,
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

/** Convenience list of all sync collections owned by `@sigo/tasks` for `openWorkspaceSyncSession`. */
export const TASK_SYNC_COLLECTIONS: readonly WorkspaceSyncCollectionEntry[] = [
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
  taskCompletionsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  taskLabelGroupsCollectionDescriptor,
];
