import type { TerminalDirectory } from "@sigo/terminals/contract";
import type { ReactNode } from "react";

import { FilesRailToggleButton } from "../files/files-rail.tsx";
import { SidebarAnchorControls } from "./workbench-chrome.tsx";
import { WorkbenchSidebar } from "./workbench-sidebar.tsx";

// Sidebar and pinned rail-anchor slots for the workbench frame (DeskShell board).

interface FrameChromeInput {
  readonly directory: TerminalDirectory | undefined;
  readonly directoryOffline: boolean;
  readonly sidebarCollapsed: boolean;
  readonly selectedSpace: { coreId: string; spaceId: string } | undefined;
  readonly environmentId: string;
  readonly currentBot: { page: boolean; botId: string | undefined };
  readonly filesOpen: boolean;
  /** Spaces only: Bots and Workspaces never show the Files rail or its toggle. */
  readonly filesSurface: boolean;
  readonly noticeCount: number;
  readonly addPhone: boolean;
  readonly desktop: boolean;
  readonly localEnvironment: boolean;
  readonly unauthorized: boolean;
}

export function frameChrome(input: FrameChromeInput): {
  sidebar: ReactNode;
  leftAnchor: ReactNode;
  rightAnchor: ReactNode;
} {
  const available =
    input.directory ||
    ((input.desktop || input.localEnvironment) && !input.unauthorized) ||
    input.currentBot.page;
  const sidebar = available ? (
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
      sidebar && input.filesSurface ? <FilesRailToggleButton open={input.filesOpen} /> : null,
  };
}
