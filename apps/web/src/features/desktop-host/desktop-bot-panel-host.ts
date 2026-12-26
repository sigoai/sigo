import type { DesktopBridgeRightPanelState } from "@sigo/desktop-bridge";

import type { BotPanelHost, BotPanelState } from "../bots/bot-panel-host.ts";
import type { DesktopHost } from "./desktop-host.ts";

const REPORTED: Readonly<Record<BotPanelState, DesktopBridgeRightPanelState>> = {
  none: "none",
  closed: "bot-home-closed",
  open: "bot-home-open",
};

/** The Desktop window as the shell of one tab's Bot page: its menus, palette and shortcut. */
export function createDesktopBotPanelHost(
  desktopHost: Pick<DesktopHost, "reportRightPanel" | "onToggleRightPanel">,
  tabId: string,
): BotPanelHost {
  return {
    onToggle: (listener) =>
      desktopHost.onToggleRightPanel((asked) => {
        if (asked === tabId) listener();
      }),
    report: (state) => {
      desktopHost.reportRightPanel({ tabId, state: REPORTED[state] });
    },
  };
}
