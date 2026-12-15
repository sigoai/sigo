import { createPersistedStore, PersistedStoreError } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const hideCompleted = createPersistedStore({
  key: { name: "sigo:hide-completed-sub-tasks:v1", medium: "localStorage", retention: "device" },
  schema: z.boolean(),
  defaultValue: false,
  storage: localPreferenceStorage,
  register: true,
  version: 1,
  migrate: (value, version) => (version === 0 ? value === true : undefined),
});

export function useHideCompletedSubTasks(): boolean {
  return useStore(hideCompleted, (value) => value);
}

export function writeHideCompletedSubTasks(hidden: boolean): boolean {
  try {
    hideCompleted.setState(hidden);
    return true;
  } catch (error) {
    if (!(error instanceof PersistedStoreError)) throw error;
    return false;
  }
}
