import { createPersistedStore } from "@sigo/state";
import { createContext, use, type RefObject } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

// The right rail of the browser shell holds the files of the Space in front, and nothing else. The Bot page lays out
// Bot home itself (ADR-0071, decision 0203).

export const filesRailOpenStore = createPersistedStore({
  key: { name: "sigo:files-rail-open", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.boolean(),
  defaultValue: false,
  decode: (raw: string) => raw === "true",
  encode: String,
  register: true,
});

export interface FilesRailController {
  readonly open: boolean;
  readonly toggleButtonRef: RefObject<HTMLButtonElement | null>;
  /** The rail lies over the panes, because the window is narrow. */
  readonly overlay: boolean;
  readonly setOpen: (this: void, open: boolean) => void;
}

/** The Files rail of the Space in front; null where there is none. */
export const FilesRailContext = createContext<FilesRailController | null>(null);

/** The element that the rail gives to Files. */
export const RightRailHostContext = createContext<HTMLElement | null>(null);

export function useRightRailHost(): HTMLElement | null {
  return use(RightRailHostContext);
}
