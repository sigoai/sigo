import type { TerminalDirectory } from "@sigo/terminals/contract";
import type { ReactNode } from "react";

import type { RightRailProfile } from "./shell-motion.ts";
import { RightRailToggleButton, SidebarAnchorControls } from "./workbench-chrome.tsx";
import { WorkbenchSidebar } from "./workbench-sidebar.tsx";

// Sidebar and pinned rail-anchor slots for the workbench frame (DeskShell board).

interface FrameChromeInput {
  readonly hasSidebar: boolean;
  readonly directory: TerminalDirectory | undefined;
  readonly directoryOffline: boolean;
  readonly sidebarCollapsed: boolean;
  readonly selectedSpace: { coreId: string; spaceId: string } | undefined;
  readonly environmentId: string;
  readonly currentBot: { page: boolean; botId: string | undefined };
  readonly rightRailProfile: RightRailProfile;
  readonly rightRailOpen: boolean;
  readonly noticeCount: number;
  readonly addPhone: boolean;
  readonly desktop: boolean;
}

export function frameChrome(input: FrameChromeInput): {
  sidebar: ReactNode;
  leftAnchor: ReactNode;
  rightAnchor: ReactNode;
} {
  const sidebar = input.hasSidebar ? (
    <WorkbenchSidebar
      directory={input.directory}
      directoryError={input.directoryOffline}
      sidebarCollapsed={input.sidebarCollapsed}
      selectedSpace={
        !input.currentBot.page && input.selectedSpace
          ? { ...input.selectedSpace, environmentId: input.environmentId }
          : undefined
      }
      selectedBotId={input.currentBot.page ? input.currentBot.botId : undefined}
      chrome={{
        noticeCount: input.noticeCount,
        addPhone: input.addPhone,
      }}
    />
  ) : null;
  return {
    sidebar,
    leftAnchor: sidebar ? (
      <SidebarAnchorControls collapsed={input.sidebarCollapsed} showPalette={!input.desktop} />
    ) : null,
    rightAnchor:
      input.rightRailProfile !== "none" ? (
        <RightRailToggleButton profile={input.rightRailProfile} open={input.rightRailOpen} />
      ) : null,
  };
}
