import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";

import {
  STARTER_TASK_LABEL_GROUP_NAME,
  STARTER_TASK_LABELS,
  TASK_LABEL_GROUPS_COLLECTION,
  TASK_LABEL_GROUP_LIMIT,
  TASK_LABEL_GROUP_LIMIT_MESSAGE,
  editTaskLabelGroupsInputSchema,
  type EditTaskLabelGroupsResult,
  type TaskLabelGroupRow,
} from "../contract/task-label-groups.ts";
import {
  TASK_LABELS_COLLECTION,
  isCanonicalTaskLabel,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import { readTaskLabelGroups, readTaskLabels } from "./task-label-records.ts";

export function handleEditTaskLabelGroups(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): EditTaskLabelGroupsResult {
  const parsed = editTaskLabelGroupsInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label group change.");
  const input = parsed.data;
  const groups = readTaskLabelGroups(ctx.tx);
  if (input.kind !== "starter") {
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label group change.");
  }
  const labels = readTaskLabels(ctx.tx);
  if (labels.some(isCanonicalTaskLabel)) return {};
  if (
    new Set(input.labelIds).size !== STARTER_TASK_LABELS.length ||
    labels.some((label) => input.labelIds.includes(label.id))
  ) {
    throw new WorkspaceStoreError("CONFLICT", "Label ID already exists.");
  }
  const name = STARTER_TASK_LABEL_GROUP_NAME;
  const nameKey = taskLabelNameKey(name);
  const existing = groups.find((group) => group.nameKey === nameKey);
  const group: TaskLabelGroupRow = existing
    ? { ...existing, selection: "one" }
    : { id: input.groupId, name, nameKey, selection: "one" };
  if (!existing) validateNewGroup(groups, group);
  writeGroup(ctx, group);
  for (const [index, id] of input.labelIds.entries()) {
    const starter = STARTER_TASK_LABELS[index];
    if (!starter) continue;
    const label: TaskLabelRow = {
      ...starter,
      id,
      nameKey: taskLabelNameKey(starter.name),
      groupId: group.id,
      mergedIntoId: null,
      archivedAt: null,
      deletedAt: null,
      createdBy: ctx.actorAccountId,
      updatedBy: ctx.actorAccountId,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    };
    ctx.tx.run(
      `INSERT INTO task_labels (id, name, name_key, description, color, group_id,
                              created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      label.id,
      label.name,
      label.nameKey,
      label.description,
      label.color,
      label.groupId,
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
  }
  return { groupName: group.name };
}

function validateNewGroup(groups: readonly TaskLabelGroupRow[], group: TaskLabelGroupRow): void {
  if (groups.length >= TASK_LABEL_GROUP_LIMIT) {
    throw new WorkspaceStoreError("INVALID_MUTATION", TASK_LABEL_GROUP_LIMIT_MESSAGE);
  }
  if (groups.some(({ id }) => id === group.id)) {
    throw new WorkspaceStoreError("CONFLICT", "Label group ID already exists.");
  }
}

function writeGroup(ctx: WorkspaceMutationContext, group: TaskLabelGroupRow): void {
  ctx.tx.run(
    `INSERT INTO task_label_groups (id, name, name_key, selection) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key,
       selection = excluded.selection`,
    group.id,
    group.name,
    group.nameKey,
    group.selection,
  );
  ctx.emitChange({
    collection: TASK_LABEL_GROUPS_COLLECTION,
    op: "upsert",
    entityId: group.id,
    payload: group,
  });
}
