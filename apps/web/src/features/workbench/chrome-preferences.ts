import type { ActiveRightRailProfile } from "@sigo/commands";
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
const rightRailOpenStores = {
  files: createPersistedStore({
    ...visibilityPreference,
    key: { name: "sigo:files-rail-open", medium: "localStorage", retention: "device" },
  }),
  "bot-home": createPersistedStore({
    ...visibilityPreference,
    key: { name: "sigo:bot-home-rail-open", medium: "localStorage", retention: "device" },
  }),
} as const;

function rememberPreference(store: { setState(value: boolean): void }, value: boolean): void {
  try {
    store.setState(value);
  } catch {
    // The current Workbench already applied the change in memory.
  }
}

export const readSidebarCollapsed = sidebar.getState;
export const readFilesRailOpen = rightRailOpenStores.files.getState;
export const readBotHomeRailOpen = rightRailOpenStores["bot-home"].getState;

export function readRightRailOpen(profile: ActiveRightRailProfile): boolean {
  return rightRailOpenStores[profile].getState();
}

export function rememberRightRailOpen(profile: ActiveRightRailProfile, value: boolean): void {
  rememberPreference(rightRailOpenStores[profile], value);
}

export function rememberSidebarCollapsed(value: boolean) {
  rememberPreference(sidebar, value);
}

export function rememberFilesRailOpen(value: boolean) {
  rememberRightRailOpen("files", value);
}

export function rememberBotHomeRailOpen(value: boolean) {
  rememberRightRailOpen("bot-home", value);
}
