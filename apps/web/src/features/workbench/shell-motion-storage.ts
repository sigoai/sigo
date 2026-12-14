import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";
import { clampRightRailWidth } from "./shell-motion-physics.ts";
import { RIGHT_RAIL_PROFILES, type ActiveRightRailProfile } from "./shell-motion-types.ts";

// Device-local persisted right-rail width storage keyed per active right-rail profile.

function rightRailWidthStoreOptions(profile: ActiveRightRailProfile) {
  return {
    schema: z
      .number()
      .finite()
      .transform((width) => clampRightRailWidth(profile, width)),
    storage: localPreferenceStorage,
    defaultValue: RIGHT_RAIL_PROFILES[profile].defaultWidth,
    decode: Number,
    encode: String,
    register: true,
  };
}

const rightRailWidthStores = {
  files: createPersistedStore({
    ...rightRailWidthStoreOptions("files"),
    key: { name: "sigo:files-rail-width", medium: "localStorage", retention: "device" },
  }),
  "bot-home": createPersistedStore({
    ...rightRailWidthStoreOptions("bot-home"),
    key: { name: "sigo:bot-home-rail-width", medium: "localStorage", retention: "device" },
  }),
} as const;

/** Read the device-local remembered width for a right-rail profile. */
export function readStoredRightRailWidth(profile: ActiveRightRailProfile): number {
  return rightRailWidthStores[profile].getState();
}

/** Persist the settled width for a right-rail profile after an explicit resize. */
export function writeStoredRightRailWidth(profile: ActiveRightRailProfile, width: number): void {
  try {
    rightRailWidthStores[profile].setState(width);
  } catch {
    // The current shell already owns its live width.
  }
}
