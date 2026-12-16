import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { uuidv7 } from "@sigo/workspaces/contract";

import {
  EDIT_TASK_LABEL_GROUPS_MUTATION,
  STARTER_TASK_LABEL_GROUP_NAME,
  STARTER_TASK_LABELS,
  TASK_LABEL_GROUPS_COLLECTION,
  editTaskLabelGroupsResultSchema,
  type EditTaskLabelGroupsInput,
  type EditTaskLabelGroupsResult,
  type TaskLabelGroupRow,
} from "../contract/task-label-groups.ts";
import { TASK_LABELS_COLLECTION, isCanonicalTaskLabel } from "../contract/task-labels.ts";
import { taskLabelNameKey } from "../domain/task-labels.ts";
import {
  taskLabelGroupsCollectionDescriptor,
  taskLabelsCollectionDescriptor,
} from "./task-collections.ts";

type GroupEdit = Exclude<EditTaskLabelGroupsInput, { kind: "starter" }> | { kind: "starter" };

export function editTaskLabelGroupsOptimistically(
  session: WorkspaceSyncSession,
  edit: GroupEdit,
  accountId: string | null,
): Promise<EditTaskLabelGroupsResult> {
  const groups = session.getCollection(taskLabelGroupsCollectionDescriptor);
  const labels = session.getCollection(taskLabelsCollectionDescriptor);
  const optimistic: WorkspaceOptimisticOp[] = [];
  const now = Date.now();
  let payload: EditTaskLabelGroupsInput;
  const publish = (group: TaskLabelGroupRow) =>
    optimistic.push({ collection: TASK_LABEL_GROUPS_COLLECTION, op: "upsert", item: group });
  const move = (labelId: string, groupId: string | null) =>
    optimistic.push({
      collection: TASK_LABELS_COLLECTION,
      op: "patch",
      id: labelId,
      patch: { groupId, updatedAt: now, updatedBy: accountId ?? "" },
    });

  switch (edit.kind) {
    case "starter": {
      payload = { kind: "starter", groupId: uuidv7(), labelIds: [uuidv7(), uuidv7(), uuidv7()] };
      if (labels.list().some(isCanonicalTaskLabel)) break;
      const name = STARTER_TASK_LABEL_GROUP_NAME;
      const nameKey = taskLabelNameKey(name);
      const existing = groups.list().find((group) => group.nameKey === nameKey);
      const group: TaskLabelGroupRow = {
        id: existing?.id ?? payload.groupId,
        name: existing?.name ?? name,
        nameKey,
        selection: "one",
      };
      publish(group);
      for (const [index, id] of payload.labelIds.entries()) {
        const info = STARTER_TASK_LABELS[index];
        if (!info) continue;
        optimistic.push({
          collection: TASK_LABELS_COLLECTION,
          op: "upsert",
          item: {
            ...info,
            id,
            nameKey: taskLabelNameKey(info.name),
            groupId: group.id,
            mergedIntoId: null,
            archivedAt: null,
            deletedAt: null,
            createdBy: accountId ?? "",
            updatedBy: accountId ?? "",
            createdAt: now,
            updatedAt: now,
          },
        });
      }
      break;
    }
    case "create":
      payload = edit;
      publish({
        id: edit.id,
        name: edit.name,
        nameKey: taskLabelNameKey(edit.name),
        selection: edit.selection,
      });
      break;
    case "move": {
      payload = edit;
      move(edit.labelId, edit.groupId);
      const changes = edit.labelEdit;
      if (changes)
        optimistic.push({
          collection: TASK_LABELS_COLLECTION,
          op: "patch",
          id: edit.labelId,
          patch: {
            ...(changes.name !== undefined && {
              name: changes.name,
              nameKey: taskLabelNameKey(changes.name),
            }),
            ...(changes.description !== undefined && { description: changes.description }),
            ...(changes.color !== undefined && { color: changes.color }),
          },
        });
      break;
    }
    case "delete":
      payload = edit;
      for (const label of labels.list()) if (label.groupId === edit.id) move(label.id, null);
      optimistic.push({ collection: TASK_LABEL_GROUPS_COLLECTION, op: "delete", id: edit.id });
      break;
    case "rename":
    case "selection": {
      payload = edit;
      const group = groups.get(edit.id);
      if (group) {
        optimistic.push({
          collection: TASK_LABEL_GROUPS_COLLECTION,
          op: "patch",
          id: edit.id,
          patch:
            edit.kind === "rename"
              ? { name: edit.name, nameKey: taskLabelNameKey(edit.name) }
              : { selection: edit.selection },
        });
      }
      break;
    }
    case "undo":
      payload = edit;
      break;
  }
  return session
    .mutate({ type: EDIT_TASK_LABEL_GROUPS_MUTATION, mutationId: uuidv7(), payload, optimistic })
    .then(({ result }) => editTaskLabelGroupsResultSchema.parse(result));
}
