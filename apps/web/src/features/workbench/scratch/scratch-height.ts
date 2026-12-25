import { createPersistedStore } from "@sigo/state";
import { z } from "zod";

import { localPreferenceStorage } from "../../preferences/local-preference-storage.ts";

const LOWEST = 120;
const HIGHEST = 4000;
const DEFAULT_SHARE = 0.4;
const HIGHEST_SHARE = 0.85;

/** The height that the person gave the sheet. Undefined until then. */
export const scratchHeightStore = createPersistedStore({
  key: { name: "sigo:scratch-height", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.number().int().min(LOWEST).max(HIGHEST).optional(),
  defaultValue: undefined,
  decode: Number,
  encode: String,
  register: true,
});

/** The heights, in px, that a sheet can have over panes of this height. */
export function heightLimits(panes: number): { readonly min: number; readonly max: number } {
  const min = Math.min(LOWEST, Math.round(panes));
  return { min, max: Math.max(min, Math.floor(panes * HIGHEST_SHARE)) };
}

export function sheetHeight(wanted: number | undefined, panes: number): number {
  const { min, max } = heightLimits(panes);
  return Math.round(Math.min(max, Math.max(min, wanted ?? panes * DEFAULT_SHARE)));
}

export function saveScratchHeight(height: number): void {
  try {
    scratchHeightStore.setState(Math.min(HIGHEST, Math.max(LOWEST, Math.round(height))));
  } catch {
    // Without storage the height lasts until a reload.
  }
}
