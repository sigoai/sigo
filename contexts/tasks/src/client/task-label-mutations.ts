import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_LABEL_MUTATION,
  UPDATE_TASK_LABEL_MUTATION,
  updateTaskLabelInputSchema,
  taskLabelRowSchema,
  type UpdateTaskLabelInput,
  UNDO_TASK_LABELS_MUTATION,
  TASK_LABEL_LIMIT,
  TASKS_COLLECTION,
  TASK_LABELS_COLLECTION,
  createTaskLabelResultSchema,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  type CreateTaskLabelInput,
  type TaskLabelRow,
  type TaskLabelChanges,
  type TaskRow,
} from "../contract.ts";
import {
  diffTaskLabelAssignments,
  planTaskLabelDiff,
  type TaskLabelDiff,
} from "../domain/task-label-diff.ts";
import { resolveTaskLabel, resolveTaskLabels, taskLabelNameKey } from "../domain/task-labels.ts";
import {
  taskLabelGroupsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
  tasksCollectionDescriptor,
} from "./task-collections.ts";

export function previewTaskLabelIds(
  session: WorkspaceSyncSession,
  currentIds: readonly string[],
  input: TaskLabelDiff,
  extraLabel?: TaskLabelRow,
): readonly string[] {
  if (!input.addLabelIds?.length && !input.removeLabelIds?.length) return currentIds;
  const labels = new Map(
    session
      .getCollection(taskLabelsCollectionDescriptor)
      .list()
      .map((label) => [label.id, label]),
  );
  if (extraLabel) labels.set(extraLabel.id, extraLabel);
  const groups = new Map(
    session
      .getCollection(taskLabelGroupsCollectionDescriptor)
      .list()
      .map((group) => [group.id, group]),
  );
  const { nextIds, unknownAdds } = planTaskLabelDiff(currentIds, input, labels, groups);
  return [...new Set([...nextIds, ...unknownAdds.filter((id) => !labels.has(id))])];
}

export function optimisticTaskLabelDiff(
  session: WorkspaceSyncSession,
  task: TaskRow,
  input: TaskLabelDiff,
  extraLabel?: TaskLabelRow,
): WorkspaceOptimisticOp[] {
  if (!input.addLabelIds?.length && !input.removeLabelIds?.length) return [];
  const next = previewTaskLabelIds(session, task.labelIds, input, extraLabel);
  const { added: add, removed: remove } = diffTaskLabelAssignments(task.labelIds, next);
  if (add.length === 0 && remove.length === 0) return [];
  return [{ collection: TASKS_COLLECTION, op: "set", id: task.id, field: "labelIds", add, remove }];
}

export type CreateTaskLabelOptimisticallyInput = Omit<CreateTaskLabelInput, "id"> & {
  readonly id?: string | undefined;
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | undefined;
  readonly onLabelChanges?: ((changes: TaskLabelChanges | undefined) => void) | undefined;
  readonly now?: number | undefined;
};

export function createTaskLabelOptimistically(
  session: WorkspaceSyncSession,
  input: CreateTaskLabelOptimisticallyInput,
): { id: string; mutationId: string; confirmed: Promise<TaskLabelRow> } {
  const now = input.now ?? Date.now();
  const id = input.id ?? uuidv7(now);
  const mutationId = input.mutationId ?? uuidv7(now);
  const name = input.name.trim();
  const nameKey = taskLabelNameKey(name);
  const labels = session.getCollection(taskLabelsCollectionDescriptor).list();
  const existing = labels.find((label) => label.nameKey === nameKey && isCanonicalTaskLabel(label));
  const label: TaskLabelRow = {
    id,
    name,
    nameKey,
    description: input.description ?? "",
    color: existing?.color ?? input.color ?? leastUsedTaskLabelColor(labels),
    groupId: existing ? null : (input.groupId ?? null),
    mergedIntoId: existing?.id ?? null,
    archivedAt: null,
    deletedAt: null,
    createdBy: input.actorAccountId ?? "",
    updatedBy: input.actorAccountId ?? "",
    createdAt: now,
    updatedAt: now,
  };
  const optimistic: WorkspaceOptimisticOp[] = [
    { collection: TASK_LABELS_COLLECTION, op: "upsert", item: label },
  ];
  const task =
    input.taskId === undefined
      ? undefined
      : session.getCollection(tasksCollectionDescriptor).get(input.taskId);
  if (task) {
    const assignments = optimisticTaskLabelDiff(session, task, { addLabelIds: [id] }, label);
    if (assignments.length > 0) {
      optimistic.push(...assignments, {
        collection: TASKS_COLLECTION,
        op: "patch",
        id: task.id,
        patch: { updatedAt: now },
      });
    }
  }
  const confirmed = session
    .mutate({
      type: CREATE_TASK_LABEL_MUTATION,
      mutationId,
      payload: {
        id,
        name,
        ...(input.color !== undefined && { color: input.color }),
        ...(input.description !== undefined && { description: input.description }),
        ...(input.groupId !== undefined && { groupId: input.groupId }),
        ...(input.taskId !== undefined && { taskId: input.taskId }),
        ...(input.labelOperationId !== undefined && { labelOperationId: input.labelOperationId }),
      },
      optimistic,
    })
    .then((ack) => {
      const result = createTaskLabelResultSchema.parse(ack.result);
      input.onLabelChanges?.(result.labelChanges);
      return result.label;
    });
  return { id, mutationId, confirmed };
}

export function updateTaskLabelOptimistically(
  session: WorkspaceSyncSession,
  input: UpdateTaskLabelInput,
  actorAccountId: string | null,
): Promise<TaskLabelRow> {
  const { id, name, description, color } = updateTaskLabelInputSchema.parse(input);
  const now = Date.now();
  return session
    .mutate({
      type: UPDATE_TASK_LABEL_MUTATION,
      mutationId: uuidv7(now),
      payload: { id, name, description, color },
      optimistic: [
        {
          collection: TASK_LABELS_COLLECTION,
          op: "patch",
          id,
          patch: {
            ...(name !== undefined && { name, nameKey: taskLabelNameKey(name) }),
            ...(description !== undefined && { description }),
            ...(color !== undefined && { color }),
            ...(actorAccountId !== null && { updatedBy: actorAccountId }),
            updatedAt: now,
          },
        },
      ],
    })
    .then(({ result }) => taskLabelRowSchema.parse(result));
}

export interface TaskLabelRestorePreview {
  readonly label: TaskLabelRow;
  readonly archivedAt: number;
}

export function undoTaskLabelsOptimistically(
  session: WorkspaceSyncSession,
  input: {
    readonly operationId: string;
    readonly mutationId?: string;
    readonly changes?: readonly (TaskLabelChanges & { readonly id: string })[];
    readonly restored?: readonly TaskLabelRestorePreview[];
  },
): Promise<void> {
  const tasks = session.getCollection(tasksCollectionDescriptor);
  const labels = new Map(
    session
      .getCollection(taskLabelsCollectionDescriptor)
      .list()
      .map((label) => [label.id, label]),
  );
  const optimistic: WorkspaceOptimisticOp[] = [];
  let canPreview = true;
  for (const { id, added, removed } of input.changes ?? []) {
    const task = tasks.get(id);
    if (!task || task.deletedAt !== null || !canPreviewUndo(task, { added, removed }, labels)) {
      canPreview = false;
      break;
    }
    if (!added.length && !removed.length) continue;
    optimistic.push({
      collection: TASKS_COLLECTION,
      op: "set",
      id,
      field: "labelIds",
      add: removed,
      remove: added,
    });
  }
  for (const { label, archivedAt } of input.restored ?? []) {
    const current = labels.get(label.id);
    if (!current || !sameRestoredLabel(current, label)) {
      canPreview = false;
      break;
    }
    optimistic.push({
      collection: TASK_LABELS_COLLECTION,
      op: "patch",
      id: label.id,
      patch: { archivedAt },
    });
  }
  return session
    .mutate({
      type: UNDO_TASK_LABELS_MUTATION,
      mutationId: input.mutationId ?? uuidv7(),
      payload: { operationId: input.operationId },
      optimistic: canPreview ? optimistic : [],
    })
    .then(() => undefined);
}

function sameRestoredLabel(current: TaskLabelRow, expected: TaskLabelRow): boolean {
  return (
    current.archivedAt === null &&
    current.deletedAt === null &&
    current.mergedIntoId === null &&
    current.updatedAt === expected.updatedAt &&
    current.updatedBy === expected.updatedBy &&
    current.name === expected.name &&
    current.description === expected.description &&
    current.color === expected.color &&
    current.groupId === expected.groupId
  );
}

function canPreviewUndo(
  task: TaskRow,
  { added, removed }: TaskLabelChanges,
  labels: ReadonlyMap<string, TaskLabelRow>,
): boolean {
  const current = new Set(task.labelIds);
  if (added.some((id) => !current.has(id)) || removed.some((id) => current.has(id))) return false;
  const touched = new Set(resolveTaskLabels([...added, ...removed], labels).map(({ id }) => id));
  for (const id of task.labelIds) {
    const canonical = resolveTaskLabel(id, labels);
    if (canonical && touched.has(canonical.id) && !added.includes(id)) return false;
  }
  for (const id of added) current.delete(id);
  for (const id of removed) {
    if (!resolveTaskLabel(id, labels)) return false;
    current.add(id);
  }
  return resolveTaskLabels([...current], labels).length <= TASK_LABEL_LIMIT;
}
