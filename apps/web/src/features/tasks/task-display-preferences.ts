import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import {
  EMPTY_TASK_LABEL_FILTER,
  type SubTaskDisplayMode,
  type TaskLabelFilter,
} from "@sigo/tasks/contract";
import { useCallback } from "react";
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

const taskDisplay = createPersistedStore({
  key: { name: "sigo:task-display:v1", medium: "localStorage", retention: "device" },
  schema: z.object({
    subTasks: z.enum(["nested", "flat", "hidden"]),
    collapsedTaskIds: z.array(z.string()),
    labelFilters: z.record(z.string(), labelFilterSchema).default({}),
  }),
  defaultValue: { subTasks: "nested", collapsedTaskIds: [], labelFilters: {} },
  storage: localPreferenceStorage,
  register: true,
});

export function useTaskDisplayPreferences() {
  const subTasks = useStore(taskDisplay, (state) => state.subTasks);
  const collapsedTaskIds = useStore(taskDisplay, (state) => state.collapsedTaskIds);
  return {
    subTasks,
    collapsedTaskIds: new Set(collapsedTaskIds),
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
