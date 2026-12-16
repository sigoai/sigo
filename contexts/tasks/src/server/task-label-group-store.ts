import { WorkspaceStoreError, type WorkspaceMutationContext } from "@sigo/workspaces/server";
import { z } from "zod";

import {
  STARTER_TASK_LABEL_GROUP_NAME,
  STARTER_TASK_LABELS,
  TASK_LABEL_GROUPS_COLLECTION,
  TASK_LABEL_GROUP_LIMIT,
  TASK_LABEL_GROUP_LIMIT_MESSAGE,
  editTaskLabelGroupsInputSchema,
  taskLabelGroupRowSchema,
  type EditTaskLabelGroupsInput,
  type EditTaskLabelGroupsResult,
  type TaskLabelGroupRow,
} from "../contract/task-label-groups.ts";
import {
  TASK_LABELS_COLLECTION,
  isCanonicalTaskLabel,
  type TaskLabelRow,
} from "../contract/task-labels.ts";
import { buildTaskLabelIndex } from "../domain/task-label-filter.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import { readTaskLabelGroups, readTaskLabels } from "./task-label-records.ts";
import { handleUpdateTaskLabel } from "./task-label-store.ts";

export function handleEditTaskLabelGroups(
  ctx: WorkspaceMutationContext,
  raw: unknown,
): EditTaskLabelGroupsResult {
  const parsed = editTaskLabelGroupsInputSchema.safeParse(raw);
  if (!parsed.success)
    throw new WorkspaceStoreError("INVALID_MUTATION", "Invalid label group change.");
  const input = parsed.data;
  const groups = readTaskLabelGroups(ctx.tx);
  switch (input.kind) {
    case "starter":
      return addStarters(ctx, input, groups);
    case "undo":
      return undo(ctx, input.operationId, groups);
    case "move":
      return moveLabel(ctx, input, groups);
    case "create": {
      const group = {
        id: input.id,
        name: input.name,
        nameKey: taskLabelNameKey(input.name),
        selection: input.selection,
      };
      validateNewGroup(groups, group);
      validateGroupName(groups, group);
      writeGroup(ctx, group, nextVersion(ctx));
      return { groupName: group.name };
    }
    default:
      return updateGroup(ctx, input, groups);
  }
}

function addStarters(
  ctx: WorkspaceMutationContext,
  input: Extract<EditTaskLabelGroupsInput, { kind: "starter" }>,
  groups: readonly TaskLabelGroupRow[],
): EditTaskLabelGroupsResult {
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
  writeGroup(ctx, group, nextVersion(ctx));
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

function writeGroup(
  ctx: WorkspaceMutationContext,
  group: TaskLabelGroupRow,
  version: number,
): void {
  ctx.tx.run(
    `INSERT INTO task_label_groups (id, name, name_key, selection) VALUES (?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, name_key = excluded.name_key,
       selection = excluded.selection`,
    group.id,
    group.name,
    group.nameKey,
    group.selection,
  );
  writeVersion(ctx, "group", group.id, version);
  ctx.emitChange({
    collection: TASK_LABEL_GROUPS_COLLECTION,
    op: "upsert",
    entityId: group.id,
    payload: group,
  });
}

function validateGroupName(groups: readonly TaskLabelGroupRow[], group: TaskLabelGroupRow) {
  const duplicate = groups.find(({ id, nameKey }) => id !== group.id && group.nameKey === nameKey);
  if (duplicate) throw new WorkspaceStoreError("CONFLICT", `${duplicate.name} already exists.`);
}

function updateGroup(
  ctx: WorkspaceMutationContext,
  input: Extract<EditTaskLabelGroupsInput, { kind: "rename" | "selection" | "delete" }>,
  groups: readonly TaskLabelGroupRow[],
): EditTaskLabelGroupsResult {
  const group = requireGroup(groups, input.id);
  if (input.kind === "rename") {
    if (group.name === input.name) return {};
    const renamed = { ...group, name: input.name, nameKey: taskLabelNameKey(input.name) };
    validateGroupName(groups, renamed);
    writeGroup(ctx, renamed, nextVersion(ctx));
    return { groupName: input.name };
  }
  if (input.kind === "selection") {
    if (group.selection === input.selection) return {};
    const version = nextVersion(ctx);
    writeGroup(ctx, { ...group, selection: input.selection }, version);
    return {
      groupName: group.name,
      affectedTasks:
        input.selection === "one" ? countConflicts(ctx, readTaskLabels(ctx.tx), group.id) : 0,
      operationId: recordUndo(ctx, { group, version, labels: [] }),
    };
  }
  const version = nextVersion(ctx);
  const members = readTaskLabels(ctx.tx).filter(({ groupId }) => groupId === group.id);
  for (const label of members) writeMembership(ctx, label, null, version);
  ctx.tx.run("DELETE FROM task_label_groups WHERE id = ?", group.id);
  writeVersion(ctx, "group", group.id, version);
  ctx.emitChange({
    collection: TASK_LABEL_GROUPS_COLLECTION,
    op: "delete",
    entityId: group.id,
    payload: null,
  });
  return {
    groupName: group.name,
    detachedLabels: members.filter(isCanonicalTaskLabel).length,
    operationId: recordUndo(ctx, {
      group,
      version,
      labels: members.map(({ id, groupId }) => ({ id, groupId })),
    }),
  };
}

function moveLabel(
  ctx: WorkspaceMutationContext,
  input: Extract<EditTaskLabelGroupsInput, { kind: "move" }>,
  groups: readonly TaskLabelGroupRow[],
): EditTaskLabelGroupsResult {
  const labels = readTaskLabels(ctx.tx);
  let label = labels.find(({ id }) => id === input.labelId);
  if (!label || !isCanonicalTaskLabel(label)) {
    throw new WorkspaceStoreError("NOT_FOUND", "This label no longer exists.");
  }
  const group = input.groupId === null ? null : requireGroup(groups, input.groupId);
  if (input.labelEdit) {
    label = handleUpdateTaskLabel(ctx, { ...input.labelEdit, id: label.id });
  }
  if (label.groupId === input.groupId) return {};
  const version = nextVersion(ctx);
  writeMembership(ctx, label, input.groupId, version);
  const nextLabels = [...labels];
  const movedIndex = nextLabels.findIndex(({ id }) => id === input.labelId);
  nextLabels.splice(movedIndex, 1, { ...label, groupId: input.groupId });
  return {
    ...(group && { groupName: group.name }),
    labelName: label.name,
    affectedTasks:
      group?.selection === "one" ? countConflicts(ctx, nextLabels, group.id, label.id) : 0,
    operationId: recordUndo(ctx, { version, labels: [{ id: label.id, groupId: label.groupId }] }),
  };
}

function countConflicts(
  ctx: WorkspaceMutationContext,
  labels: readonly TaskLabelRow[],
  groupId: string,
  movedId?: string,
): number {
  const bindings = [...buildTaskLabelIndex(labels)].flatMap(([id, label]) =>
    label.groupId === groupId ? [[id, label.id]] : [],
  );
  const row = ctx.tx.get(
    `SELECT COUNT(*) AS count FROM (
       SELECT assignment.task_id
       FROM json_each(?) AS source
       JOIN task_label_assignments AS assignment ON assignment.label_id = source.value ->> 0
       JOIN tasks AS task ON task.id = assignment.task_id
       WHERE task.deleted_at IS NULL
       GROUP BY assignment.task_id
       HAVING COUNT(DISTINCT source.value ->> 1) > 1
         AND (? IS NULL OR MAX((source.value ->> 1) = ?) = 1)
     )`,
    JSON.stringify(bindings),
    movedId ?? null,
    movedId ?? null,
  );
  return z.object({ count: z.number().int().nonnegative() }).parse(row).count;
}

function requireGroup(groups: readonly TaskLabelGroupRow[], id: string): TaskLabelGroupRow {
  const group = groups.find((candidate) => candidate.id === id);
  if (!group) throw new WorkspaceStoreError("NOT_FOUND", "This label group no longer exists.");
  return group;
}

function writeMembership(
  ctx: WorkspaceMutationContext,
  current: TaskLabelRow,
  groupId: string | null,
  version: number,
) {
  const label = { ...current, groupId, updatedBy: ctx.actorAccountId, updatedAt: ctx.now };
  ctx.tx.run(
    "UPDATE task_labels SET group_id = ?, updated_by = ?, updated_at = ? WHERE id = ?",
    groupId,
    label.updatedBy,
    label.updatedAt,
    label.id,
  );
  writeVersion(ctx, "membership", label.id, version);
  ctx.emitChange({
    collection: TASK_LABELS_COLLECTION,
    op: "upsert",
    entityId: label.id,
    payload: label,
  });
}

function nextVersion(ctx: WorkspaceMutationContext): number {
  return ctx.nextCounter("task_label_group_version");
}

function writeVersion(
  ctx: WorkspaceMutationContext,
  scope: "group" | "membership",
  id: string,
  version: number,
) {
  ctx.tx.run(
    `INSERT INTO task_label_group_writes (scope, id, version) VALUES (?, ?, ?)
     ON CONFLICT (scope, id) DO UPDATE SET version = excluded.version`,
    scope,
    id,
    version,
  );
}

const undoReceipt = z.object({
  group: taskLabelGroupRowSchema.optional(),
  version: z.number().int(),
  labels: z.array(z.object({ id: z.string(), groupId: z.string().nullable() })),
});

function recordUndo(ctx: WorkspaceMutationContext, receipt: z.infer<typeof undoReceipt>): string {
  ctx.tx.run(
    "INSERT INTO task_label_group_undo (actor_id, operation_id, receipt_json) VALUES (?, ?, ?)",
    ctx.actorAccountId,
    ctx.mutationId,
    JSON.stringify(receipt),
  );
  return ctx.mutationId;
}

function undo(
  ctx: WorkspaceMutationContext,
  operationId: string,
  groups: readonly TaskLabelGroupRow[],
): EditTaskLabelGroupsResult {
  const row = ctx.tx.get(
    "SELECT receipt_json FROM task_label_group_undo WHERE actor_id = ? AND operation_id = ?",
    ctx.actorAccountId,
    operationId,
  );
  if (!row) return refuseGroupUndo("This label group change is no longer available.");
  const { receipt_json } = z.object({ receipt_json: z.string() }).parse(row);
  const receipt = undoReceipt.parse(JSON.parse(receipt_json));
  const { group } = receipt;
  const owns = (scope: "group" | "membership", id: string) =>
    ctx.tx.get(
      "SELECT version FROM task_label_group_writes WHERE scope = ? AND id = ?",
      scope,
      id,
    )?.["version"] === receipt.version;
  if (group) {
    if (!owns("group", group.id)) return refuseGroupUndo("This label group changed after you did.");
    const duplicate = groups.find(
      ({ id, nameKey }) => id !== group.id && nameKey === group.nameKey,
    );
    if (duplicate) return refuseGroupUndo(`Another label group is named ${duplicate.name} now.`);
    if (groups.length >= TASK_LABEL_GROUP_LIMIT && !groups.some(({ id }) => id === group.id)) {
      return refuseGroupUndo(TASK_LABEL_GROUP_LIMIT_MESSAGE);
    }
  }
  const labels = new Map(readTaskLabels(ctx.tx).map((label) => [label.id, label]));
  const memberships = receipt.labels.map((entry) => {
    const label = labels.get(entry.id);
    if (!label || !owns("membership", entry.id))
      return refuseGroupUndo("A label changed groups after you did.");
    if (
      entry.groupId !== null &&
      entry.groupId !== group?.id &&
      !groups.some(({ id }) => id === entry.groupId)
    ) {
      return refuseGroupUndo("The original label group is no longer available.");
    }
    return { label, groupId: entry.groupId };
  });
  const version = nextVersion(ctx);
  if (group) writeGroup(ctx, group, version);
  for (const { label, groupId } of memberships) writeMembership(ctx, label, groupId, version);
  ctx.tx.run(
    "DELETE FROM task_label_group_undo WHERE actor_id = ? AND operation_id = ?",
    ctx.actorAccountId,
    operationId,
  );
  return {};
}

function refuseGroupUndo(reason: string): never {
  throw new WorkspaceStoreError("CONFLICT", reason + " Nothing was changed.");
}
