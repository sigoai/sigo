import type { WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  MERGE_TASK_LABEL_MUTATION,
  UNDO_TASK_LABEL_MERGE_MUTATION,
  mergeTaskLabelResultSchema,
  type MergeTaskLabelInput,
  type MergeTaskLabelResult,
  type UndoTaskLabelMergeInput,
} from "../contract/task-label-merge.ts";
import {
  TASK_LABELS_COLLECTION,
  WORKSPACE_TASK_LABEL_LIMIT,
  isCanonicalTaskLabel,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { taskLabelsCollectionDescriptor } from "./task-collections.ts";

export function mergeTaskLabelOptimistically(
  session: WorkspaceSyncSession,
  input: MergeTaskLabelInput,
): { mutationId: string; confirmed: Promise<MergeTaskLabelResult> } {
  const mutationId = uuidv7();
  const labels = session.getCollection(taskLabelsCollectionDescriptor);
  const canPreview =
    input.sourceId !== input.targetId &&
    isActive(labels.get(input.sourceId)) &&
    isActive(labels.get(input.targetId));
  const confirmed = session
    .mutate({
      type: MERGE_TASK_LABEL_MUTATION,
      mutationId,
      payload: input,
      optimistic: canPreview
        ? [
            {
              collection: TASK_LABELS_COLLECTION,
              op: "patch",
              id: input.sourceId,
              patch: { mergedIntoId: input.targetId },
            },
          ]
        : [],
    })
    .then(({ result }) => mergeTaskLabelResultSchema.parse(result));
  return { mutationId, confirmed };
}

export function undoTaskLabelMergeOptimistically(
  session: WorkspaceSyncSession,
  input: UndoTaskLabelMergeInput,
  expectedTargetId: string,
): Promise<unknown> {
  const labels = session.getCollection(taskLabelsCollectionDescriptor);
  const source = labels.get(input.sourceId);
  const canonical = labels.list().filter(isCanonicalTaskLabel);
  const canPreview =
    source?.deletedAt === null &&
    canonical.length < WORKSPACE_TASK_LABEL_LIMIT &&
    source.mergedIntoId === expectedTargetId &&
    !canonical.some((label) => label.nameKey === source.nameKey);
  return session.mutate({
    type: UNDO_TASK_LABEL_MERGE_MUTATION,
    mutationId: uuidv7(),
    payload: input,
    optimistic: canPreview
      ? [
          {
            collection: TASK_LABELS_COLLECTION,
            op: "patch",
            id: input.sourceId,
            patch: { mergedIntoId: null },
          },
        ]
      : [],
  });
}

function isActive(label: TaskLabelRow | undefined): boolean {
  return !!label && isCanonicalTaskLabel(label) && label.archivedAt === null;
}
