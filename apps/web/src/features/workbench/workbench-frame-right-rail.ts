import { useStore } from "@sigo/state/react";

import { useFilesRailOpen } from "../files/files-rail-state.ts";
import {
  matchesBotTarget,
  resolveWorkbenchRightRailProfile,
  useBotHomeRailOpen,
} from "./right-rail-state.ts";
import { useShortcut } from "./shortcuts.ts";
import type { CurrentBot } from "./workbench-frame-route.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

// Contextual right-rail profile resolution (`files` / `bot-home` / `none`) and shell shortcut registration.

export function useWorkbenchRightRail({
  chromeStore,
  environmentId,
  currentBot,
  hasSidebar,
  coverViewOpen,
  legacyTerminalRoute,
  hasDirectory,
}: {
  readonly chromeStore: WorkbenchStores["chromeStore"];
  readonly environmentId: string;
  readonly currentBot: CurrentBot;
  readonly hasSidebar: boolean;
  readonly coverViewOpen: boolean;
  readonly legacyTerminalRoute: boolean;
  readonly hasDirectory: boolean;
}) {
  const filesRailState = useFilesRailOpen();
  const botHomeRailState = useBotHomeRailOpen();
  const currentBotTarget =
    currentBot.page && currentBot.botId ? { environmentId, botId: currentBot.botId } : null;
  const botHomeBlockedFor = useStore(chromeStore, ({ botHomeBlockedFor }) => botHomeBlockedFor);
  const botFailed = matchesBotTarget(botHomeBlockedFor, currentBotTarget);
  const rightRailProfile = resolveWorkbenchRightRailProfile({
    hasSidebar,
    coverViewOpen,
    legacyTerminalRoute,
    botPage: currentBot.page,
    botFailed,
    hasDirectory,
  });
  const activeRightRail =
    rightRailProfile === "none"
      ? null
      : { files: filesRailState, "bot-home": botHomeRailState }[rightRailProfile];
  const rightRailOpen = activeRightRail?.open ?? false;

  function toggleRightRail(): void | false {
    if (!activeRightRail) return false;
    activeRightRail.toggle();
  }

  useShortcut("toggle-right-panel", toggleRightRail, {
    available: activeRightRail !== null,
    unavailableReason: "Requires a view with a right panel",
    rightPanel: { surface: rightRailProfile, open: rightRailOpen },
  });
  useShortcut("toggle-files", filesRailState.toggle, {
    available: rightRailProfile === "files",
    unavailableReason: "Requires an active Space",
  });

  return {
    filesRailState,
    rightRailProfile,
    activeRightRail,
    rightRailOpen,
  };
}
