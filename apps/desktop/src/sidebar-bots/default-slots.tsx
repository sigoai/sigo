import type { Accessor } from "nsh";
import {
  type SidebarBotsSliceVm,
  SigoProjection,
  SigoWebSurface,
  type WebSurfaceSnapshot,
} from "sigo-native";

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
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly onOpenSettings: () => void;
  readonly computerNotice?: Accessor<boolean>;
  readonly onOpenComputer?: () => void;
  readonly onOpenAddPhone?: () => void;
  readonly onOpenAccountAndDevices?: () => void;
}): Pick<DeskShellSidebarSlots, "bots" | "explainers" | "footer"> {
  const openAccount = options.onOpenAccountAndDevices ?? options.onOpenSettings;
  const openAddPhone = options.onOpenAddPhone ?? options.onOpenSettings;
  return {
    bots: () => (
      <SidebarBotsSection
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenBot={(bot) => openWebRoute(`bot:${bot.botId}`, bot.route, bot.name)}
        onNewBot={() => openWebRoute("bot:new", options.slice().newBotRoute, "New Bot")}
        onHideBot={(botId) => {
          try {
            SigoProjection.hideBotFromSidebar(botId);
          } catch {
            // Non-fatal in standalone shell fixtures.
          }
        }}
        onSignIn={openAccount}
      />
    ),
    explainers: () => (
      <SidebarExplainersEntry
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenExplainers={() => openWebRoute("explainers", "/?explainers=list", "Explainers")}
      />
    ),
    footer: () => (
      <SidebarFooter
        slice={options.slice}
        activeRoute={options.activeWebRoute}
        onOpenWorkspaces={() => {
          if (options.webSurface?.().openTabs.some((tab) => tab.tabId === "workspaces")) {
            void SigoWebSurface.selectTab("workspaces");
            return;
          }
          const first = options.slice().workspaces[0];
          openWebRoute("workspaces", first?.route ?? "/?workspaces=open", "Workspaces");
        }}
        onOpenAddPhone={openAddPhone}
        onOpenAccountAndDevices={openAccount}
        onOpenSettings={options.onOpenSettings}
        {...(options.computerNotice ? { computerNotice: options.computerNotice } : {})}
        {...(options.onOpenComputer ? { onOpenComputer: options.onOpenComputer } : {})}
      />
    ),
  };
}
