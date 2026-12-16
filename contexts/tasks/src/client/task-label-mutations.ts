import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_LABEL_MUTATION,
  TASKS_COLLECTION,
  TASK_LABELS_COLLECTION,
  createTaskLabelResultSchema,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  type CreateTaskLabelInput,
  type TaskLabelRow,
  type TaskRow,
} from "../contract.ts";
import { resolveTaskLabel, taskLabelNameKey } from "../domain/task-labels.ts";
import { taskLabelsCollectionDescriptor } from "./task-collections.ts";

interface LabelDiff {
  readonly addLabelIds?: readonly string[] | undefined;
  readonly removeLabelIds?: readonly string[] | undefined;
}

export function optimisticTaskLabelDiff(
  session: WorkspaceSyncSession,
  task: TaskRow,
  input: LabelDiff,
): WorkspaceOptimisticOp[] {
  if (!input.addLabelIds?.length && !input.removeLabelIds?.length) return [];

  const labels = new Map(
    session
      .getCollection(taskLabelsCollectionDescriptor)
      .list()
      .map((label) => [label.id, label]),
  );
  const removals = new Set(
    (input.removeLabelIds ?? []).map((id) => resolveTaskLabel(id, labels)?.id ?? id),
  );
  const remove = new Set(input.removeLabelIds ?? []);
  for (const id of task.labelIds) {
    if (removals.has(resolveTaskLabel(id, labels)?.id ?? id)) remove.add(id);
  }
  return [
    {
      collection: TASKS_COLLECTION,
      op: "set",
      id: task.id,
      field: "labelIds",
      ...(input.addLabelIds && { add: input.addLabelIds }),
      remove: [...remove],
    },
  ];
}

export type CreateTaskLabelOptimisticallyInput = Omit<CreateTaskLabelInput, "id"> & {
  readonly id?: string | undefined;
  readonly mutationId?: string | undefined;
  readonly actorAccountId?: string | undefined;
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
    color: existing?.color ?? leastUsedTaskLabelColor(labels),
    groupId: null,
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
  if (input.taskId !== undefined) {
    optimistic.push(
      { collection: TASKS_COLLECTION, op: "set", id: input.taskId, field: "labelIds", add: [id] },
      { collection: TASKS_COLLECTION, op: "patch", id: input.taskId, patch: { updatedAt: now } },
    );
  }
  const confirmed = session
    .mutate({
      type: CREATE_TASK_LABEL_MUTATION,
      mutationId,
      payload: {
        id,
        name,
        ...(input.description !== undefined && { description: input.description }),
        ...(input.taskId !== undefined && { taskId: input.taskId }),
      },
      optimistic,
    })
    .then((ack) => createTaskLabelResultSchema.parse(ack.result).label);
  return { id, mutationId, confirmed };
}
