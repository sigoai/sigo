import type { ActiveRightRailProfile, RightRailProfile } from "@sigo/commands";
import { useStore } from "@sigo/state/react";
import { useLayoutEffect } from "react";

import { rememberRightRailOpen } from "./chrome-preferences.ts";
import {
  useOptionalWorkbenchStores,
  useWorkbenchStores,
  type BotRightRailTarget,
} from "./workbench-stores.tsx";

export type { BotRightRailTarget };

const OPEN_STATE_KEYS = {
  files: "filesOpen",
  "bot-home": "botHomeOpen",
} as const satisfies Record<ActiveRightRailProfile, "filesOpen" | "botHomeOpen">;

export function matchesBotTarget(
  a: BotRightRailTarget | null | undefined,
  b: BotRightRailTarget | null | undefined,
): boolean {
  return a != null && b != null && a.environmentId === b.environmentId && a.botId === b.botId;
}

export function useRightRailOpen(profile: ActiveRightRailProfile) {
  const { chromeStore } = useWorkbenchStores();
  const key = OPEN_STATE_KEYS[profile];
  const open = useStore(chromeStore, (state) => state[key]);
  function setOpen(next: boolean) {
    chromeStore.setState({ [key]: next });
    rememberRightRailOpen(profile, next);
  }
  return { open, setOpen, toggle: () => setOpen(!chromeStore.getState()[key]) };
}

export function useBotHomeRailOpen() {
  return useRightRailOpen("bot-home");
}

/**
 * Report whether the active Bot conversation failed to load so DeskShell drops the right rail
 * to `"none"` (hiding both rail and top-right toggle anchor) without overwriting remembered state.
 */
export function useReportBotRightRailBlocked(
  environmentId: string,
  botId: string,
  blocked: boolean,
): void {
  const stores = useOptionalWorkbenchStores();
  useLayoutEffect(() => {
    if (!stores) return;
    const target: BotRightRailTarget = { environmentId, botId };
    if (blocked) {
      stores.chromeStore.setState({ botHomeBlockedFor: target });
    } else if (matchesBotTarget(stores.chromeStore.getState().botHomeBlockedFor, target)) {
      stores.chromeStore.setState({ botHomeBlockedFor: null });
    }
    return () => {
      if (matchesBotTarget(stores.chromeStore.getState().botHomeBlockedFor, target)) {
        stores.chromeStore.setState({ botHomeBlockedFor: null });
      }
    };
  }, [stores, environmentId, botId, blocked]);
}

export interface WorkbenchRightRailContext {
  readonly hasSidebar: boolean;
  /** Whether a full-canvas cover view (such as the Workspaces overlay) hides the Space workbench. */
  readonly coverViewOpen: boolean;
  readonly legacyTerminalRoute: boolean;
  readonly botPage: boolean;
  /** Whether the active Bot conversation is in a failed / not-found state and must hide the right rail. */
  readonly botFailed?: boolean | undefined;
  readonly hasDirectory: boolean;
}

/** Resolve which contextual right-rail profile is active for the current Workbench frame. */
export function resolveWorkbenchRightRailProfile({
  hasSidebar,
  coverViewOpen,
  legacyTerminalRoute,
  botPage,
  botFailed = false,
  hasDirectory,
}: WorkbenchRightRailContext): RightRailProfile {
  if (!hasSidebar || coverViewOpen || legacyTerminalRoute) {
    return "none";
  }
  if (botPage) {
    return botFailed ? "none" : "bot-home";
  }
  if (!hasDirectory) {
    return "none";
  }
  return "files";
}
