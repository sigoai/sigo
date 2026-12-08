import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

const visibilityPreference = {
  storage: localPreferenceStorage,
  schema: z.boolean(),
  defaultValue: false,
  decode: (raw: string) => raw === "true",
  encode: String,
  register: true,
};

const sidebar = createPersistedStore({
  ...visibilityPreference,
  key: { name: "sigo:sidebar-collapsed", medium: "localStorage", retention: "device" },
});
const files = createPersistedStore({
  ...visibilityPreference,
  key: { name: "sigo:files-rail-open", medium: "localStorage", retention: "device" },
});

export const readSidebarCollapsed = sidebar.getState;
export const readFilesRailOpen = files.getState;

export function rememberSidebarCollapsed(value: boolean) {
  try {
    sidebar.setState(value);
  } catch {
    // The current Workbench already applied the change in memory.
  }
}

export function rememberFilesRailOpen(value: boolean) {
  try {
    files.setState(value);
  } catch {
    // The current Workbench already applied the change in memory.
  }
}
