import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  TASK_LABELS_COLLECTION,
  TASKS_COLLECTION,
  UPDATE_MANY_TASKS_MUTATION,
  taskBatchUpdateResultSchema,
  type TaskLabelRow,
  type TaskRow,
} from "../contract.ts";
import { planTaskLabelEdits, type TaskLabelDiff } from "../domain/task-label-diff.ts";
import type { TaskBulkMutationHandle } from "./task-bulk-mutations.ts";
import {
  taskLabelGroupsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
} from "./task-collections.ts";
import { undoTaskLabelsOptimistically } from "./task-label-mutations.ts";

export function updateTaskBatchLabels(
  session: WorkspaceSyncSession,
  selected: readonly TaskRow[],
  edits: readonly TaskLabelDiff[],
  created: readonly TaskLabelRow[],
): TaskBulkMutationHandle | undefined {
  const firstEdit = edits[0];
  if (!firstEdit) return undefined;
  const labels = new Map(
    session
      .getCollection(taskLabelsCollectionDescriptor)
      .list()
      .map((label) => [label.id, label]),
  );
  const groups = new Map(
    session
      .getCollection(taskLabelGroupsCollectionDescriptor)
      .list()
      .map((group) => [group.id, group]),
  );
  for (const label of created) labels.set(label.id, label);
  const optimistic: WorkspaceOptimisticOp[] = created.map((item) => ({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    item,
  }));
  const draft = selected.flatMap((task) => {
    const { nextIds } = planTaskLabelEdits(task.labelIds, edits, labels, groups);
    const next = new Set(nextIds);
    const current = new Set(task.labelIds);
    const added = nextIds.filter((id) => !current.has(id));
    const removed = task.labelIds.filter((id) => !next.has(id));
    if (added.length === 0 && removed.length === 0) return [];
    optimistic.push({
      collection: TASKS_COLLECTION,
      op: "set",
      id: task.id,
      field: "labelIds",
      add: added,
      remove: removed,
    });
    return [{ id: task.id, added, removed }];
  });

  const mutationId = uuidv7();
  const confirmed = session.mutate({
    mutationId,
    type: UPDATE_MANY_TASKS_MUTATION,
    payload: {
      ids: selected.map(({ id }) => id),
      patch: edits.length === 1 ? firstEdit : {},
      undoable: true,
      ...(edits.length > 1 && { labelEdits: edits }),
      ...(created.length > 0 && {
        createLabels: created.map(({ id, name, color }) => ({ id, name, color })),
      }),
    },
    optimistic,
  });
  let changes = draft;
  return {
    mutationId,
    count: draft.length,
    confirmedCount: confirmed.then(({ result }) => {
      changes = taskBatchUpdateResultSchema.parse(result).labelChanges ?? [];
      return changes.length;
    }),
    undo: () => undoTaskLabelsOptimistically(session, { operationId: mutationId, changes }),
  };
}
