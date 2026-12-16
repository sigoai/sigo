import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  TASK_LABELS_COLLECTION,
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  createTaskLabelInputSchema,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  type CreateTaskLabelResult,
  type TaskLabelRow,
  type TaskLabelChanges,
} from "../contract/task-labels.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import { readTaskLabels } from "./task-label-records.ts";
import { applyTaskUpdate } from "./task-store-mutations.ts";

export function handleCreateTaskLabel(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): CreateTaskLabelResult {
  const parsed = createTaskLabelInputSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const message =
      issue?.code === "custom" || (issue?.code === "too_small" && issue.path[0] === "name")
        ? issue.message
        : "Invalid label input.";
    throw new WorkspaceStoreError("INVALID_MUTATION", message);
  }
  const { id, name, description, taskId, labelOperationId } = parsed.data;
  const nameKey = taskLabelNameKey(name);
  if (!nameKey) throw new WorkspaceStoreError("INVALID_MUTATION", "Enter a label name.");

  const labels = readTaskLabels(ctx.tx);
  if (labels.some((label) => label.id === id)) {
    throw new WorkspaceStoreError("CONFLICT", "Label ID already exists.");
  }
  const canonical = labels.filter(isCanonicalTaskLabel);
  const existing = canonical.find((label) => label.nameKey === nameKey);
  if (!existing && canonical.length >= WORKSPACE_TASK_LABEL_LIMIT) {
    throw new WorkspaceStoreError("INVALID_MUTATION", WORKSPACE_TASK_LABEL_LIMIT_MESSAGE);
  }
  const label: TaskLabelRow = {
    id,
    name,
    nameKey,
    description: description ?? "",
    color: existing?.color ?? leastUsedTaskLabelColor(canonical),
    groupId: null,
    mergedIntoId: existing?.id ?? null,
    archivedAt: null,
    deletedAt: null,
    createdBy: ctx.actorAccountId,
    updatedBy: ctx.actorAccountId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  };
  ctx.tx.run(
    `INSERT INTO task_labels (
       id, name, name_key, description, color, merged_into_id, created_by, updated_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    nameKey,
    label.description,
    label.color,
    label.mergedIntoId,
    label.createdBy,
    label.updatedBy,
    label.createdAt,
    label.updatedAt,
  );
  ctx.emitChange({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: label,
  });
  let labelChanges: TaskLabelChanges | undefined;
  if (taskId !== undefined) {
    applyTaskUpdate(ctx, { id: taskId, addLabelIds: [id], labelOperationId }, (changes) => {
      labelChanges = changes;
    });
  }
  return { label: existing ?? label, ...(labelOperationId && labelChanges && { labelChanges }) };
}
