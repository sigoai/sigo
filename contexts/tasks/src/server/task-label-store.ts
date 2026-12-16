import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  TASK_LABELS_COLLECTION,
  WORKSPACE_TASK_LABEL_LIMIT,
  WORKSPACE_TASK_LABEL_LIMIT_MESSAGE,
  createTaskLabelInputSchema,
  isCanonicalTaskLabel,
  leastUsedTaskLabelColor,
  updateTaskLabelInputSchema,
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
  const { id, name, description, color, groupId, taskId, labelOperationId } = parsed.data;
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
  if (groupId != null && !ctx.tx.get("SELECT id FROM task_label_groups WHERE id = ?", groupId)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This label group no longer exists.");
  }
  const label: TaskLabelRow = {
    id,
    name,
    nameKey,
    description: description ?? "",
    color: existing?.color ?? color ?? leastUsedTaskLabelColor(canonical),
    groupId: existing ? null : (groupId ?? null),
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
       id, name, name_key, description, color, group_id, merged_into_id, created_by, updated_by, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    name,
    nameKey,
    label.description,
    label.color,
    label.groupId,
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
    applyTaskUpdate(
      ctx,
      { id: taskId, addLabelIds: [id], labelOperationId },
      {
        onLabelChanges: (changes) => {
          labelChanges = changes;
        },
      },
    );
  }
  return { label: existing ?? label, ...(labelOperationId && labelChanges && { labelChanges }) };
}

export function handleUpdateTaskLabel(ctx: WorkspaceMutationContext, raw: unknown): TaskLabelRow {
  const parsed = updateTaskLabelInputSchema.safeParse(raw);
  if (!parsed.success) throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label input.");
  const { id, name, description, color } = parsed.data;
  const labels = readTaskLabels(ctx.tx).filter(isCanonicalTaskLabel);
  const current = labels.find((label) => label.id === id);
  if (!current) throw new WorkspaceStoreError("NOT_FOUND", "This label no longer exists.");
  const nameKey = name === undefined ? current.nameKey : taskLabelNameKey(name);
  if (!nameKey) throw new WorkspaceStoreError("INVALID_MUTATION", "Enter a label name.");
  const existing = labels.find((label) => label.id !== id && label.nameKey === nameKey);
  if (existing) throw new WorkspaceStoreError("CONFLICT", `${existing.name} already exists.`);
  const label: TaskLabelRow = {
    ...current,
    name: name ?? current.name,
    nameKey,
    description: description ?? current.description,
    color: color ?? current.color,
  };
  if (
    label.name === current.name &&
    label.description === current.description &&
    label.color === current.color
  ) {
    return current;
  }
  label.updatedAt = ctx.now;
  label.updatedBy = ctx.actorAccountId;
  ctx.tx.run(
    "UPDATE task_labels SET name = ?, name_key = ?, description = ?, color = ?, updated_by = ?, updated_at = ? WHERE id = ?",
    label.name,
    label.nameKey,
    label.description,
    label.color,
    label.updatedBy,
    label.updatedAt,
    id,
  );
  ctx.emitChange({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    entityId: id,
    payload: label,
  });
  return label;
}
