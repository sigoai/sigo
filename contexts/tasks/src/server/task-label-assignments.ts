import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  TASK_LABEL_LIMIT,
  TASK_LABEL_LIMIT_MESSAGE,
  type SkippedTaskLabel,
  type TaskLabelRow,
  type TaskLabelChanges,
} from "../contract/task-labels.ts";
import { planTaskLabelDiff } from "../domain/task-label-diff.ts";
import { resolveTaskLabels } from "../domain/task-labels.ts";
import {
  readTaskLabelGroups,
  readTaskLabels,
  restoreSelectedArchivedLabels,
} from "./task-label-records.ts";
import { recordTaskLabelWrites } from "./task-label-writes.ts";
import { recordTaskEvent } from "./task-store-records.ts";

interface LabelDiff {
  readonly labelOperationId?: string | undefined;
  readonly addLabelIds?: readonly string[] | undefined;
  readonly removeLabelIds?: readonly string[] | undefined;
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
  onLabelChanges?: (changes: TaskLabelChanges) => void,
  skippedLabels?: SkippedTaskLabel[],
): string[] | null {
  if (!input.addLabelIds?.length && !input.removeLabelIds?.length) return null;

  const labels = new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
  const groups = new Map(readTaskLabelGroups(ctx.tx).map((group) => [group.id, group]));
  const { nextIds, unknownAdds, deletedAdds } = planTaskLabelDiff(
    currentIds,
    input,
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
    readonly onLabelChanges?: ((changes: TaskLabelChanges) => void) | undefined;
  },
): string[] | null {
  const nextLabels = resolveTaskLabels(nextIds, labels);
  if (nextLabels.length > TASK_LABEL_LIMIT) {
    throw new WorkspaceStoreError("INVALID_MUTATION", TASK_LABEL_LIMIT_MESSAGE);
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
      undefined,
      skippedLabels,
    ) ?? [];
  if (input.restoreLabelIds?.length)
    restoreSelectedArchivedLabels(ctx, labelIds, input.restoreLabelIds);
  return { labelIds, skippedLabels };
}
