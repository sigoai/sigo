import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import type { TaskLabelGroupRow } from "../contract/task-label-groups.ts";
import {
  TASK_LABEL_LIMIT,
  TASK_LABEL_LIMIT_MESSAGE,
  type TaskLabelRow,
  type TaskLabelChanges,
} from "../contract/task-labels.ts";
import { planTaskLabelEdits, type TaskLabelDiff } from "../domain/task-label-diff.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import { readTaskLabelGroups, readTaskLabels } from "./task-label-records.ts";
import { recordTaskLabelWrites } from "./task-label-writes.ts";
import { recordTaskEvent } from "./task-store-records.ts";

interface LabelDiff extends TaskLabelDiff {
  readonly labelOperationId?: string | undefined;
}

export interface TaskLabelBatchPlan {
  readonly edits: readonly TaskLabelDiff[];
  readonly labels: ReadonlyMap<string, TaskLabelRow>;
  readonly groups: ReadonlyMap<string, TaskLabelGroupRow>;
}

export function applyTaskLabelDiff(
  ctx: WorkspaceMutationContext,
  taskId: string,
  currentIds: readonly string[],
  input: LabelDiff,
  onLabelChanges?: (changes: TaskLabelChanges) => void,
  batch?: TaskLabelBatchPlan & { readonly taskRef: string },
): string[] | null {
  if (!batch && !input.addLabelIds?.length && !input.removeLabelIds?.length) return null;

  const labels = batch?.labels ?? new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
  const groups =
    batch?.groups ?? new Map(readTaskLabelGroups(ctx.tx).map((group) => [group.id, group]));
  const { nextIds, unknownAdds } = planTaskLabelEdits(
    currentIds,
    batch?.edits ?? [input],
    labels,
    groups,
  );
  if (unknownAdds.length > 0) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "This label is no longer available.");
  }
  return writeTaskLabelAssignments(ctx, taskId, currentIds, nextIds, labels, {
    operationId: input.labelOperationId,
    onLabelChanges,
    taskRef: batch?.taskRef,
  });
}

/** Writes an exact raw assignment set after the caller has validated its intended changes. */
export function writeTaskLabelAssignments(
  ctx: WorkspaceMutationContext,
  taskId: string,
  currentIds: readonly string[],
  nextIds: readonly string[],
  labels: ReadonlyMap<string, TaskLabelRow>,
  options?: {
    readonly operationId?: string | undefined;
    readonly taskRef?: string | undefined;
    readonly onLabelChanges?: ((changes: TaskLabelChanges) => void) | undefined;
  },
): string[] | null {
  const nextLabels = resolveTaskLabels(nextIds, labels);
  if (nextLabels.length > TASK_LABEL_LIMIT) {
    throw new WorkspaceStoreError(
      "INVALID_MUTATION",
      options?.taskRef
        ? `${options.taskRef} would exceed ${String(TASK_LABEL_LIMIT)} labels. Nothing was changed.`
        : TASK_LABEL_LIMIT_MESSAGE,
    );
  }
  const next = new Set(nextIds);
  const current = new Set(currentIds);
  const removed = currentIds.filter((id) => !next.has(id));
  const added = nextIds.filter((id) => !current.has(id));
  if (removed.length === 0 && added.length === 0) return null;
  const changes = { added, removed };
  recordTaskLabelWrites(ctx, taskId, currentIds, nextIds, changes, labels, options?.operationId);
  for (const id of removed) {
    ctx.tx.run("DELETE FROM task_label_assignments WHERE task_id = ? AND label_id = ?", taskId, id);
  }
  for (const id of added) {
    ctx.tx.run("INSERT INTO task_label_assignments (task_id, label_id) VALUES (?, ?)", taskId, id);
  }

  const previousLabels = resolveTaskLabels(currentIds, labels);
  const previousTargets = new Set(previousLabels.map(({ id }) => id));
  const nextTargets = new Set(nextLabels.map(({ id }) => id));
  const addedLabels = nextLabels
    .filter(({ id }) => !previousTargets.has(id))
    .map(({ id, name }) => ({ id, name }));
  const removedLabels = previousLabels
    .filter(({ id }) => !nextTargets.has(id))
    .map(({ id, name }) => ({ id, name }));
  if (addedLabels.length || removedLabels.length) {
    recordTaskEvent(ctx, {
      taskId,
      kind: "labels_changed",
      actorAccountId: ctx.actorAccountId,
      actorName: ctx.actorName,
      fromValue: null,
      toValue: null,
      payload: { addedLabels, removedLabels },
      note: null,
      createdAt: ctx.now,
    });
  }
  ctx.tx.run(
    "UPDATE task_create_batch_items SET conflict = 'edited' WHERE task_id = ? AND conflict IS NULL",
    taskId,
  );
  options?.onLabelChanges?.(changes);
  return [...nextIds].sort();
}
