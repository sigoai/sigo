import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";
import type { z } from "zod";

import {
  ARCHIVE_TASK_LABEL_MUTATION,
  DELETE_TASK_LABEL_MUTATION,
  RESTORE_TASK_LABEL_MUTATION,
  TASK_LABEL_RESTORE_WINDOW_MS,
  UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
  taskLabelLifecycleResultSchema,
  type restoreTaskLabelInputSchema,
  type TaskLabelLifecycleResult,
} from "../contract/task-label-lifecycle.ts";
import {
  TASK_LABELS_COLLECTION,
  WORKSPACE_TASK_LABEL_LIMIT,
  isCanonicalTaskLabel,
  type TaskLabelChanges,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import { taskLabelsCollectionDescriptor, tasksCollectionDescriptor } from "./task-collections.ts";
import { optimisticTaskLabelDiff } from "./task-label-mutations.ts";

type LifecycleKind = "archive" | "delete";

export function editTaskLabelLifecycleOptimistically(
  session: WorkspaceSyncSession,
  kind: LifecycleKind,
  id: string,
): { mutationId: string; confirmed: Promise<TaskLabelLifecycleResult> } {
  const now = Date.now();
  const mutationId = uuidv7(now);
  const confirmed = session
    .mutate({
      type: kind === "archive" ? ARCHIVE_TASK_LABEL_MUTATION : DELETE_TASK_LABEL_MUTATION,
      mutationId,
      payload: { id },
      optimistic: [
        {
          collection: TASK_LABELS_COLLECTION,
          op: "patch",
          id,
          patch: kind === "archive" ? { archivedAt: now } : { deletedAt: now },
        },
      ],
    })
    .then(({ result }) => taskLabelLifecycleResultSchema.parse(result));
  return { mutationId, confirmed };
}

function canRestoreName(session: WorkspaceSyncSession, nameKey: string): boolean {
  const canonical = session
    .getCollection(taskLabelsCollectionDescriptor)
    .list()
    .filter(isCanonicalTaskLabel);
  return (
    canonical.length < WORKSPACE_TASK_LABEL_LIMIT &&
    !canonical.some((row) => row.nameKey === nameKey)
  );
}

export function restoreTaskLabelOptimistically(
  session: WorkspaceSyncSession,
  input: z.input<typeof restoreTaskLabelInputSchema>,
  onLabelChanges?: (
    changes: TaskLabelChanges | undefined,
    result: TaskLabelLifecycleResult,
  ) => void,
): Promise<TaskLabelLifecycleResult> {
  const { id, taskId, name } = input;
  const now = Date.now();
  const label = session.getCollection(taskLabelsCollectionDescriptor).get(id);
  const nameKey = taskLabelNameKey(name ?? label?.name ?? "");
  const optimistic: WorkspaceOptimisticOp[] = [];
  if (label?.mergedIntoId === null) {
    if (label.deletedAt === null) {
      const restored = { ...label, archivedAt: null };
      optimistic.push({
        collection: TASK_LABELS_COLLECTION,
        op: "patch",
        id,
        patch: { archivedAt: null },
      });
      const task =
        taskId === undefined
          ? undefined
          : session.getCollection(tasksCollectionDescriptor).get(taskId);
      if (task)
        optimistic.push(...optimisticTaskLabelDiff(session, task, { addLabelIds: [id] }, restored));
    } else if (
      taskId === undefined &&
      now < label.deletedAt + TASK_LABEL_RESTORE_WINDOW_MS &&
      canRestoreName(session, nameKey)
    ) {
      optimistic.push({
        collection: TASK_LABELS_COLLECTION,
        op: "patch",
        id,
        patch: { deletedAt: null, name: name?.trim() ?? label.name, nameKey },
      });
    }
  }
  return session
    .mutate({
      type: RESTORE_TASK_LABEL_MUTATION,
      mutationId: uuidv7(now),
      payload: input,
      optimistic,
    })
    .then(({ result }) => {
      const parsed = taskLabelLifecycleResultSchema.parse(result);
      onLabelChanges?.(parsed.labelChanges, parsed);
      return parsed;
    });
}

export function undoTaskLabelLifecycleOptimistically(
  session: WorkspaceSyncSession,
  kind: LifecycleKind,
  prior: TaskLabelRow,
  operationId: string,
  expectedAt: number,
): Promise<unknown> {
  const current = session.getCollection(taskLabelsCollectionDescriptor).get(prior.id);
  const canPreview =
    current?.mergedIntoId === null &&
    (kind === "delete"
      ? current.deletedAt === expectedAt &&
        Date.now() < current.deletedAt + TASK_LABEL_RESTORE_WINDOW_MS &&
        canRestoreName(session, current.nameKey)
      : current.deletedAt === null && current.archivedAt === expectedAt);
  return session.mutate({
    type: UNDO_TASK_LABEL_LIFECYCLE_MUTATION,
    mutationId: uuidv7(),
    payload: { id: prior.id, operationId },
    optimistic: canPreview
      ? [
          {
            collection: TASK_LABELS_COLLECTION,
            op: "patch",
            id: prior.id,
            patch: { archivedAt: prior.archivedAt, deletedAt: prior.deletedAt },
          },
        ]
      : [],
  });
}
