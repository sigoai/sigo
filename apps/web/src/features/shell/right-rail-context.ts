import { createPersistedStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import { createContext, use, useLayoutEffect } from "react";
import { z } from "zod";

import { localPreferenceStorage } from "../preferences/local-preference-storage.ts";

export type RightRailPhase = "expanded" | "collapsed" | "expanding" | "collapsing" | "dragging";

export interface BotRightRailTarget {
  readonly environmentId: string;
  readonly botId: string;
}

export function matchesBotTarget(
  a: BotRightRailTarget | null | undefined,
  b: BotRightRailTarget | null | undefined,
): boolean {
  return a != null && b != null && a.environmentId === b.environmentId && a.botId === b.botId;
}

export interface RightRailHostValue {
  readonly hostElement: HTMLDivElement | null;
  readonly phase: RightRailPhase;
  readonly insideShell: boolean;
}

const DEFAULT_RIGHT_RAIL_HOST: RightRailHostValue = {
  hostElement: null,
  phase: "collapsed",
  insideShell: false,
};

export const RightRailHostBridgeContext =
  createContext<RightRailHostValue>(DEFAULT_RIGHT_RAIL_HOST);

export interface BotRightRailController {
  readonly open: boolean;
  setOpen(this: void, next: boolean): void;
  toggle(this: void): void;
  reportBlocked(this: void, target: BotRightRailTarget, blocked: boolean): () => void;
}

export const BotRightRailBridgeContext = createContext<BotRightRailController | null>(null);

export const botHomeRailOpenStore = createPersistedStore({
  key: { name: "sigo:bot-home-rail-open", medium: "localStorage", retention: "device" },
  storage: localPreferenceStorage,
  schema: z.boolean(),
  defaultValue: false,
  decode: (raw: string) => raw === "true",
  encode: String,
  register: true,
});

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
  /** The rail lies over the panes, because the window is narrow. */
  readonly overlay: boolean;
  readonly setOpen: (this: void, open: boolean) => void;
}

/** The Files rail of the Space in front; null where there is none. */
export const FilesRailContext = createContext<FilesRailController | null>(null);

function writeStandaloneBotHomeOpen(next: boolean) {
  try {
    botHomeRailOpenStore.setState(next);
  } catch {
    // Storage unavailable; standalone state stays in memory.
  }
}

/** Live right-rail portal host element when rendered inside a shell; null standalone. */
export function useRightRailHost(): HTMLDivElement | null {
  return use(RightRailHostBridgeContext).hostElement;
}

/** Current visual lifecycle phase of the shell right rail; `"collapsed"` outside a shell. */
export function useRightRailPhase(): RightRailPhase {
  return use(RightRailHostBridgeContext).phase;
}

/** Whether the component is mounted inside a dual-rail shell host (e.g. DeskShell). */
export function useInsideRightRailShell(): boolean {
  return use(RightRailHostBridgeContext).insideShell;
}

/** Open/toggle state for the Bot home right rail, delegating to the active shell or standalone persisted store. */
export function useBotHomeRailOpen() {
  const controller = use(BotRightRailBridgeContext);
  const fallbackOpen = useStore(botHomeRailOpenStore, (value) => value);
  if (controller) {
    return {
      open: controller.open,
      setOpen: controller.setOpen,
      toggle: controller.toggle,
    };
  }
  return {
    open: fallbackOpen,
    setOpen: writeStandaloneBotHomeOpen,
    toggle: () => writeStandaloneBotHomeOpen(!botHomeRailOpenStore.getState()),
  };
}

/**
 * Report whether the active Bot conversation failed to load so a surrounding shell can hide its
 * right rail without overwriting the user's remembered open state.
 */
export function useReportBotRightRailBlocked(
  environmentId: string,
  botId: string,
  blocked: boolean,
): void {
  const controller = use(BotRightRailBridgeContext);
  useLayoutEffect(() => {
    if (!controller) return;
    return controller.reportBlocked({ environmentId, botId }, blocked);
  }, [controller, environmentId, botId, blocked]);
}
