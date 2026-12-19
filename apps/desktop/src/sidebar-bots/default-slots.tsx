import type { Accessor } from "nsh";
import { type SidebarBotsSliceVm, SigoProjection, SigoWebSurface } from "sigo-native";

import type { DeskShellSidebarSlots } from "../shell/slots.ts";
import { SidebarBotsSection } from "./SidebarBotsSection.tsx";
import { SidebarExplainersEntry } from "./SidebarExplainersEntry.tsx";
import { SidebarFooter } from "./SidebarFooter.tsx";

function openWebRoute(tabId: string, route: string, title: string) {
  void SigoWebSurface.openTab(tabId, route, title).catch(() => {
    // Non-fatal in standalone shell fixtures without a live web surface controller.
  });
}

export function createDefaultSidebarBotsSlots(options: {
  readonly slice: Accessor<SidebarBotsSliceVm>;
  readonly activeWebRoute: Accessor<string>;
  readonly onOpenSettings: () => void;
}): Pick<DeskShellSidebarSlots, "bots" | "explainers" | "footer"> {
  return {
    bots: () => (
      <SidebarBotsSection
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenBot={(bot) => openWebRoute(`bot:${bot.botId}`, bot.route, bot.name)}
        onNewBot={() => openWebRoute("bot:new", "/?bots=new", "New Bot")}
        onHideBot={(botId) => {
          try {
            SigoProjection.hideBotFromSidebar(botId);
          } catch {
            // Non-fatal in standalone shell fixtures.
          }
        }}
        onSignIn={options.onOpenSettings}
      />
    ),
    explainers: () => (
      <SidebarExplainersEntry
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenExplainers={() => openWebRoute("explainers", "/?explainers", "Explainers")}
      />
    ),
    footer: () => (
      <SidebarFooter
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenWorkspaces={() => {
          const first = options.slice().workspaces[0];
          openWebRoute("workspaces", first?.route ?? "/?workspaces", "Workspaces");
        }}
        onOpenAddPhone={options.onOpenSettings}
        onOpenAccountAndDevices={options.onOpenSettings}
        onOpenSettings={options.onOpenSettings}
      />
    ),
  };
}
