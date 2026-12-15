import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { SubTaskDisplayMode } from "@sigo/tasks/contract";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const taskDisplay = createPersistedStore({
  key: { name: "sigo:task-display:v1", medium: "localStorage", retention: "device" },
  schema: z.object({
    subTasks: z.enum(["nested", "flat", "hidden"]),
    collapsedTaskIds: z.array(z.string()),
  }),
  defaultValue: { subTasks: "nested", collapsedTaskIds: [] },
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
