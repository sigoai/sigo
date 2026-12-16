import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import type { TaskLabelGroupRow } from "../contract/task-label-groups.ts";
import {
  TASK_LABEL_LIMIT,
  TASK_LABEL_LIMIT_MESSAGE,
  type SkippedTaskLabel,
  type TaskLabelRow,
  type TaskLabelChanges,
} from "../contract/task-labels.ts";
import {
  diffTaskLabelAssignments,
  planTaskLabelEdits,
  type TaskLabelDiff,
} from "../domain/task-label-diff.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import {
  readTaskLabelGroups,
  readTaskLabels,
  restoreSelectedArchivedLabels,
} from "./task-label-records.ts";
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

export interface TaskLabelWriteOptions {
  readonly guardLabelId?: string | undefined;
  readonly onLabelChanges?: ((changes: TaskLabelChanges) => void) | undefined;
  readonly batch?: TaskLabelBatchPlan | undefined;
  readonly skippedLabels?: SkippedTaskLabel[] | undefined;
}

const deletionActorSchema = z.object({
  lifecycle_actor_id: z.string().nullable(),
  deleted_by_name: z.string().nullable(),
});

export function applyTaskLabelDiff(
  ctx: WorkspaceMutationContext,
  task: { readonly id: string; readonly identifier: string },
  currentIds: readonly string[],
  input: LabelDiff,
  { onLabelChanges, guardLabelId, batch, skippedLabels }: TaskLabelWriteOptions = {},
): string[] | null {
  if (!batch && !input.addLabelIds?.length && !input.removeLabelIds?.length) return null;

  const labels = batch?.labels ?? new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
  const groups =
    batch?.groups ?? new Map(readTaskLabelGroups(ctx.tx).map((group) => [group.id, group]));
  const { nextIds, unknownAdds, deletedAdds } = planTaskLabelEdits(
    currentIds,
    batch?.edits ?? [input],
    labels,
    groups,
  );
  if (unknownAdds.length > 0) {
    throw new WorkspaceStoreError("INVALID_MUTATION", "This label is no longer available.");
  }
  for (const labelId of deletedAdds) {
    const label = labels.get(labelId);
    if (!label || !skippedLabels) continue;
    const actor = deletionActorSchema.parse(
      ctx.tx.get(
        "SELECT lifecycle_actor_id, deleted_by_name FROM task_labels WHERE id = ?",
        labelId,
      ),
    );
    const deletedByAccountId = actor.lifecycle_actor_id ?? label.updatedBy;
    skippedLabels.push({
      taskId: task.id,
      taskIdentifier: task.identifier,
      labelId,
      labelName: label.name,
      deletedByAccountId,
      deletedByName: actor.deleted_by_name ?? ctx.getMember(deletedByAccountId)?.name ?? null,
    });
  }
  return writeTaskLabelAssignments(ctx, task.id, currentIds, nextIds, labels, {
    operationId: input.labelOperationId,
    onLabelChanges,
    guardLabelId,
    taskRef: batch && task.identifier,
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
    readonly guardLabelId?: string | undefined;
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
  const changes = diffTaskLabelAssignments(currentIds, nextIds);
  const { added, removed } = changes;
  if (added.length || removed.length || options?.guardLabelId) {
    recordTaskLabelWrites(ctx, taskId, currentIds, nextIds, changes, labels, {
      operationId: options?.operationId,
      guardLabelId: options?.guardLabelId,
    });
  }
  if (!added.length && !removed.length) return null;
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

export function assignNewTaskLabels(
  ctx: WorkspaceMutationContext,
  input: {
    readonly id: string;
    readonly labelIds?: string[] | undefined;
    readonly restoreLabelIds?: string[] | undefined;
  },
  identifier: string,
): { labelIds: string[]; skippedLabels: SkippedTaskLabel[] } {
  const skippedLabels: SkippedTaskLabel[] = [];
  const labelIds =
    applyTaskLabelDiff(
      ctx,
      { id: input.id, identifier },
      [],
      { addLabelIds: input.labelIds },
      { skippedLabels },
    ) ?? [];
  if (input.restoreLabelIds?.length)
    restoreSelectedArchivedLabels(ctx, labelIds, input.restoreLabelIds);
  return { labelIds, skippedLabels };
}
