import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import {
  sameTaskViewDefinition,
  taskBoardDimension,
  taskViewDefinitionSchema,
  type TaskLabelGroupRow,
  type TaskViewDefinition,
} from "@sigo/tasks/contract";
import { useMemo } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// What one person set up on this device: folded rows, the View each Workspace opens on, and changes
// to a View that nobody saved (Design Decision 0216), and whether rows show their last change (0264).

const taskDisplay = createPersistedStore({
  key: { name: "sigo:task-display:v1", medium: "localStorage", retention: "device" },
  schema: z.object({
    collapsedTaskIds: z.array(z.string()),
    openViews: z.record(z.string(), z.string()).default({}),
    changedViews: z.record(z.string(), taskViewDefinitionSchema).default({}),
    showLastChange: z.boolean().default(false),
  }),
  defaultValue: { collapsedTaskIds: [], openViews: {}, changedViews: {}, showLastChange: false },
  storage: localPreferenceStorage,
  register: true,
});

export function useCollapsedTasks() {
  const collapsedTaskIds = useStore(taskDisplay, (state) => state.collapsedTaskIds);
  return {
    // Stable identity keeps the collection query from reprojecting 10,000 Tasks on toolbar renders.
    collapsedTaskIds: useMemo(() => new Set(collapsedTaskIds), [collapsedTaskIds]),
    toggleTask: (taskId: string) => {
      taskDisplay.update((current) => {
        const collapsed = current.collapsedTaskIds.includes(taskId);
        return {
          ...current,
          collapsedTaskIds: collapsed
            ? current.collapsedTaskIds.filter((id) => id !== taskId)
            : [...current.collapsedTaskIds, taskId],
        };
      });
    },
  };
}

export function useShowLastChange() {
  return {
    showLastChange: useStore(taskDisplay, (state) => state.showLastChange),
    setShowLastChange: (showLastChange: boolean) =>
      taskDisplay.update((current) => ({ ...current, showLastChange })),
  };
}

/** Where a list keeps its View: a Workspace's Task list, or the Task list of one Project. */
export interface TaskViewPlace {
  readonly accountId: string | null;
  readonly workspaceId: string;
  readonly projectId?: string | undefined;
}

function placeKey(place: TaskViewPlace, viewId?: string): string {
  return JSON.stringify([place.accountId, place.workspaceId, place.projectId ?? null, viewId]);
}

/** Without a place there is nothing to look up, so a page whose address names the View draws once. */
export function useRememberedTaskViewId(place: TaskViewPlace | undefined): string | undefined {
  const key = place && placeKey(place);
  return useStore(taskDisplay, (state) => (key === undefined ? undefined : state.openViews[key]));
}

export function rememberTaskView(place: TaskViewPlace, viewId: string): void {
  taskDisplay.update((current) => ({
    ...current,
    openViews: { ...current.openViews, [placeKey(place)]: viewId },
  }));
}

export function useUnsavedTaskView(
  place: TaskViewPlace,
  viewId: string,
): TaskViewDefinition | undefined {
  const key = placeKey(place, viewId);
  return useStore(taskDisplay, (state) => state.changedViews[key]);
}

/** Keeps unsaved changes to a View, and forgets them once they show the same as `saved`. */
export function keepUnsavedTaskView(
  place: TaskViewPlace,
  viewId: string,
  changed: TaskViewDefinition,
  saved: TaskViewDefinition,
): void {
  if (sameTaskViewDefinition(changed, saved)) {
    forgetUnsavedTaskView(place, viewId);
    return;
  }
  taskDisplay.update((current) => ({
    ...current,
    changedViews: { ...current.changedViews, [placeKey(place, viewId)]: changed },
  }));
}

export function forgetUnsavedTaskView(place: TaskViewPlace, viewId: string): void {
  taskDisplay.update((current) => {
    const changedViews = { ...current.changedViews };
    delete changedViews[placeKey(place, viewId)];
    return { ...current, changedViews };
  });
}

export type TaskGroupingPreferences = ReturnType<typeof taskGroupingPreferences>;

/** The grouping a View asks for, or Status while its label group does not exist. */
export function taskGroupingPreferences(
  view: TaskViewDefinition,
  groups: ReadonlyMap<string, TaskLabelGroupRow>,
) {
  const groupId = view.grouping.startsWith("label-group:")
    ? view.grouping.slice("label-group:".length)
    : undefined;
  const labelGroup = groupId === undefined ? undefined : groups.get(groupId);
  const grouping = groupId !== undefined && !labelGroup ? "status" : view.grouping;
  return {
    grouping,
    swimlanes: view.swimlanes === taskBoardDimension(grouping) ? null : view.swimlanes,
    labelGroup,
    groupByLabel: grouping === "label" || labelGroup !== undefined,
    availableLabelGroups: [...groups.values()].sort((left, right) =>
      left.name.localeCompare(right.name),
    ),
    showCompleted: view.showCompleted,
    showEmptyColumns: view.showEmptyColumns,
  };
}
