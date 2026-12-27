import type { WorkspaceOptimisticOp, WorkspaceSyncSession } from "@sigo/workspaces/client";
import { generateSortKeyBetween, uuidv7 } from "@sigo/workspaces/contract";

import {
  CREATE_TASK_VIEW_MUTATION,
  DELETE_TASK_VIEW_MUTATION,
  RESTORE_TASK_VIEW_MUTATION,
  TASK_VIEWS_COLLECTION,
  UPDATE_TASK_VIEW_MUTATION,
  compareTaskViews,
  type CreateTaskViewInput,
  type TaskViewRow,
  type TaskViewVisibility,
  type UpdateTaskViewInput,
} from "../contract/task-views.ts";
import { taskViewsCollectionDescriptor } from "./task-collections.ts";

export interface TaskViewMutation {
  readonly mutationId: string;
  readonly confirmed: Promise<unknown>;
}

function mutate(
  session: WorkspaceSyncSession,
  type: string,
  payload: unknown,
  optimistic: WorkspaceOptimisticOp,
): TaskViewMutation {
  const mutationId = uuidv7();
  return {
    mutationId,
    confirmed: session.mutate({ type, mutationId, payload, optimistic: [optimistic] }),
  };
}

function upsert(item: TaskViewRow): WorkspaceOptimisticOp {
  return { collection: TASK_VIEWS_COLLECTION, op: "upsert", item: { ...item } };
}

/** Views with one visibility, in the order they are shown. */
function section(session: WorkspaceSyncSession, visibility: TaskViewVisibility) {
  return session
    .getCollection(taskViewsCollectionDescriptor)
    .list()
    .filter((view) => view.visibility === visibility)
    .toSorted(compareTaskViews);
}

function lastSortKey(session: WorkspaceSyncSession, visibility: TaskViewVisibility): string {
  return generateSortKeyBetween(section(session, visibility).at(-1)?.sortKey, null);
}

export function createTaskViewOptimistically(
  session: WorkspaceSyncSession,
  input: Omit<CreateTaskViewInput, "id" | "sortKey">,
  accountId: string,
): TaskViewMutation & { readonly view: TaskViewRow } {
  const payload = { ...input, id: uuidv7(), sortKey: lastSortKey(session, input.visibility) };
  const now = Date.now();
  const view = {
    ...payload,
    createdBy: accountId,
    updatedBy: accountId,
    createdAt: now,
    updatedAt: now,
  };
  return { view, ...mutate(session, CREATE_TASK_VIEW_MUTATION, payload, upsert(view)) };
}

/** Changes a View. One that changes who sees it goes to the end of the Views it joins. */
export function updateTaskViewOptimistically(
  session: WorkspaceSyncSession,
  view: TaskViewRow,
  changes: Omit<UpdateTaskViewInput, "id">,
): TaskViewMutation {
  const { visibility } = changes;
  const patch = {
    ...changes,
    ...(visibility !== undefined &&
      visibility !== view.visibility &&
      changes.sortKey === undefined && { sortKey: lastSortKey(session, visibility) }),
  };
  return mutate(
    session,
    UPDATE_TASK_VIEW_MUTATION,
    { id: view.id, ...patch },
    { collection: TASK_VIEWS_COLLECTION, op: "patch", id: view.id, patch },
  );
}

/** The sort key that moves `view` one place among the Views with its visibility, if there is one. */
export function taskViewNeighborSortKey(
  views: readonly TaskViewRow[],
  view: TaskViewRow,
  direction: "left" | "right",
): string | undefined {
  const siblings = views
    .filter(({ visibility }) => visibility === view.visibility)
    .toSorted(compareTaskViews);
  const index = siblings.findIndex(({ id }) => id === view.id);
  const near = siblings[direction === "left" ? index - 1 : index + 1];
  if (index < 0 || !near) return undefined;
  const far = siblings[direction === "left" ? index - 2 : index + 2];
  return direction === "left"
    ? generateSortKeyBetween(far?.sortKey, near.sortKey)
    : generateSortKeyBetween(near.sortKey, far?.sortKey);
}

export function deleteTaskViewOptimistically(
  session: WorkspaceSyncSession,
  id: string,
): TaskViewMutation {
  return mutate(
    session,
    DELETE_TASK_VIEW_MUTATION,
    { id },
    { collection: TASK_VIEWS_COLLECTION, op: "delete", id },
  );
}

export function restoreTaskViewOptimistically(
  session: WorkspaceSyncSession,
  view: TaskViewRow,
): TaskViewMutation {
  return mutate(session, RESTORE_TASK_VIEW_MUTATION, { id: view.id }, upsert(view));
}
