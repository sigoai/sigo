import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import {
  EMPTY_TASK_LABEL_FILTER,
  taskBoardDimension,
  type SubTaskDisplayMode,
  type TaskLabelFilter,
  type TaskLabelGroupRow,
  type TaskOrdering,
  type TaskBoardDimension,
} from "@sigo/tasks/contract";
import { useCallback, useMemo } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const labelId = z.string().min(1).max(64);
const labelOptionsSchema = z
  .array(z.union([labelId, z.null(), z.object({ groupId: labelId })]))
  .max(551);
const labelFilterSchema = z.object({
  any: labelOptionsSchema,
  all: labelOptionsSchema,
  none: labelOptionsSchema,
});

const groupingSchema = z.union([
  z.enum(["status", "priority", "owner", "project", "label"]),
  z.templateLiteral(["label-group:", z.string().min(1).max(64)]),
]);

const defaultGrouping = {
  grouping: "status" as const,
  swimlanes: null as TaskBoardDimension | null,
  showCompleted: false,
  showEmptyColumns: true,
};

const taskDisplay = createPersistedStore({
  key: { name: "sigo:task-display:v1", medium: "localStorage", retention: "device" },
  schema: z.object({
    subTasks: z.enum(["nested", "flat", "hidden"]),
    collapsedTaskIds: z.array(z.string()),
    groupingByView: z
      .record(
        z.string(),
        z.object({
          grouping: groupingSchema,
          swimlanes: z
            .enum(["status", "priority", "owner", "project", "label"])
            .nullable()
            .default(null),
          showCompleted: z.boolean(),
          showEmptyColumns: z.boolean().default(true),
        }),
      )
      .default({}),
    labelFilters: z.record(z.string(), labelFilterSchema).default({}),
    orderingByWorkspace: z
      .record(z.string(), z.enum(["manual", "priority", "dueDate", "updated", "created"]))
      .default({}),
  }),
  defaultValue: {
    subTasks: "nested",
    collapsedTaskIds: [],
    labelFilters: {},
    groupingByView: {},
    orderingByWorkspace: {},
  },
  storage: localPreferenceStorage,
  register: true,
});

export function useTaskOrdering(accountId: string | null, workspaceId: string) {
  const key = JSON.stringify([accountId, workspaceId]);
  const ordering = useStore(taskDisplay, (state) => state.orderingByWorkspace[key] ?? "priority");
  function setOrdering(value: TaskOrdering) {
    taskDisplay.update((current) => ({
      ...current,
      orderingByWorkspace: { ...current.orderingByWorkspace, [key]: value },
    }));
  }
  return { ordering, setOrdering };
}

export function useTaskDisplayPreferences() {
  const subTasks = useStore(taskDisplay, (state) => state.subTasks);
  const collapsedTaskIds = useStore(taskDisplay, (state) => state.collapsedTaskIds);
  return {
    subTasks,
    // Stable identity keeps the collection query from reprojecting 10,000 Tasks on toolbar renders.
    collapsedTaskIds: useMemo(() => new Set(collapsedTaskIds), [collapsedTaskIds]),
    setSubTasks: (subTasks: SubTaskDisplayMode) => {
      taskDisplay.update((current) => ({ ...current, subTasks }));
    },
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

export function useSavedTaskLabelFilter(
  accountId: string | null | undefined,
  workspaceId: string,
  projectId: string | undefined,
) {
  const key = JSON.stringify([accountId, workspaceId, projectId]);
  const value = useStore(
    taskDisplay,
    (state) => state.labelFilters[key] ?? EMPTY_TASK_LABEL_FILTER,
  );
  // The filter normalization effect subscribes to this setter for the current storage key.
  const setValue = useCallback(
    (filter: TaskLabelFilter) => {
      taskDisplay.update((current) => {
        const previous = current.labelFilters[key] ?? EMPTY_TASK_LABEL_FILTER;
        if (JSON.stringify(previous) === JSON.stringify(filter)) return current;
        const labelFilters = { ...current.labelFilters };
        if (filter.any.length + filter.all.length + filter.none.length === 0)
          delete labelFilters[key];
        else
          labelFilters[key] = {
            any: [...filter.any],
            all: [...filter.all],
            none: [...filter.none],
          };
        return { ...current, labelFilters };
      });
    },
    [key],
  );
  return { value, setValue };
}

export function useTaskGrouping(
  accountId: string | null,
  workspaceId: string,
  projectId: string | undefined,
  groups: ReadonlyMap<string, TaskLabelGroupRow>,
) {
  const key = JSON.stringify([accountId, workspaceId, projectId]);
  const value = useStore(taskDisplay, (state) => state.groupingByView[key] ?? defaultGrouping);
  function save(change: Partial<typeof value>) {
    taskDisplay.update((current) => {
      const next = { ...(current.groupingByView[key] ?? defaultGrouping), ...change };
      if (next.swimlanes === taskBoardDimension(next.grouping)) next.swimlanes = null;
      return {
        ...current,
        groupingByView: { ...current.groupingByView, [key]: next },
      };
    });
  }
  const storedGrouping = value.grouping;
  const groupId = storedGrouping.startsWith("label-group:")
    ? storedGrouping.slice("label-group:".length)
    : undefined;
  const labelGroup = groupId === undefined ? undefined : groups.get(groupId);
  const grouping = groupId !== undefined && !labelGroup ? "status" : storedGrouping;
  const availableLabelGroups = [...groups.values()].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  return {
    grouping,
    swimlanes: value.swimlanes === taskBoardDimension(grouping) ? null : value.swimlanes,
    labelGroup,
    groupByLabel: grouping === "label" || labelGroup !== undefined,
    availableLabelGroups,
    showCompleted: value.showCompleted,
    showEmptyColumns: value.showEmptyColumns,
    saveGrouping: save,
  };
}
