import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

function createVisibilityPreference(name: string) {
  return createPersistedStore({
    key: { name, medium: "localStorage", retention: "device" },
    storage: localPreferenceStorage,
    schema: z.boolean(),
    defaultValue: false,
    decode: (raw) => raw === "true",
    encode: (value) => String(value),
    register: true,
  });
}

const sidebar = createVisibilityPreference("sigo:sidebar-collapsed");
const files = createVisibilityPreference("sigo:files-rail-open");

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
