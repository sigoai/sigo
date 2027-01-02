import type { PaletteItem } from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import {
  taskLabelsCollectionDescriptor,
  taskStatusesCollectionDescriptor,
  tasksCollectionDescriptor,
} from "@sigo/tasks/client";
import {
  buildTaskLabelIndex,
  DEFAULT_TASK_STATUSES,
  resolveTaskStatus,
  taskPaletteItems,
  type TaskLabelRow,
  type TaskRow,
  type TaskStatusRow,
} from "@sigo/tasks/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { useMemo } from "react";

import { useActiveWorkspaceTasksBridge } from "./active-workspace-tasks-bridge.ts";

// Command palette Task items (ADR-0065): read the open Workspace's local replica synchronously, so opening the
// palette never starts a request or a sync session. Tasks of Workspaces that are not open come from remote search (SIGO-742).

const EMPTY_TASKS: readonly TaskRow[] = [];
const EMPTY_STATUSES: readonly TaskStatusRow[] = [];
const EMPTY_LABELS: readonly TaskLabelRow[] = [];
const EMPTY_PALETTE_ITEMS: readonly PaletteItem[] = [];
const noop = () => () => undefined;

/** Rows of one collection in an open Workspace replica, read synchronously; `empty` without a session. */
export function useCollectionRows<T extends Record<string, unknown>>(
  session: WorkspaceSyncSession | null,
  read: (session: WorkspaceSyncSession) => {
    readonly list: () => readonly T[];
    readonly subscribe: (listener: () => void) => () => void;
  },
  empty: readonly T[],
): readonly T[] {
  const collection = session ? read(session) : undefined;
  return useStore(
    {
      subscribe: collection ? (listener) => collection.subscribe(listener) : noop,
      getState: collection ? collection.list : () => empty,
      getInitialState: () => empty,
    },
    (rows) => rows,
  );
}

export interface TaskPaletteSource {
  /** Workspace whose replica is open in this window; its Tasks rank a little higher. */
  readonly workspaceId: string | undefined;
  readonly items: readonly PaletteItem[];
  /** Route key for a Task item: its identifier when assigned, otherwise its id. */
  readonly routeKey: (taskId: string) => string | undefined;
  /** Task id behind a route key (identifier or id) in the open Workspace. */
  readonly taskId: (routeKey: string) => string | undefined;
}

/** Task items from the open Workspace's replica; empty outside Workspaces. */
export function useTaskPaletteSource(includeItems: boolean): TaskPaletteSource {
  const bridge = useActiveWorkspaceTasksBridge();
  const session = bridge?.session ?? null;
  const tasks = useCollectionRows(
    session,
    (open) => open.getCollection(tasksCollectionDescriptor),
    EMPTY_TASKS,
  );
  const statuses = useCollectionRows(
    includeItems ? session : null,
    (open) => open.getCollection(taskStatusesCollectionDescriptor),
    EMPTY_STATUSES,
  );
  const labels = useCollectionRows(
    includeItems ? session : null,
    (open) => open.getCollection(taskLabelsCollectionDescriptor),
    EMPTY_LABELS,
  );
  const workspaceId = bridge?.workspace.id;
  const workspaceName = bridge?.workspace.name;
  const items = useMemo(() => {
    if (!includeItems || workspaceId === undefined || workspaceName === undefined) {
      return EMPTY_PALETTE_ITEMS;
    }
    const statusById = new Map(
      (statuses.length > 0 ? statuses : DEFAULT_TASK_STATUSES).map((status) => [status.id, status]),
    );
    return taskPaletteItems({
      workspaceId,
      workspaceName,
      tasks,
      statusName: (statusId) => resolveTaskStatus(statusId, statusById)?.name,
      labels: buildTaskLabelIndex(labels),
    });
  }, [includeItems, workspaceId, workspaceName, statuses, labels, tasks]);
  const collection = session?.getCollection(tasksCollectionDescriptor);
  return {
    workspaceId,
    items,
    routeKey: (taskId) => {
      const task = collection?.get(taskId);
      return task ? (task.identifier ?? task.id) : undefined;
    },
    // Identifiers in links may differ in case (`pay-41`), as the Task view accepts.
    taskId: (routeKey) =>
      collection?.get(routeKey)?.id ??
      tasks.find(({ identifier }) => identifier?.toUpperCase() === routeKey.toUpperCase())?.id,
  };
}
