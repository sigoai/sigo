import type { Accessor } from "nsh";

import type { FilePeekSliceVm, FilesRailSliceVm } from "./files.d.ts";
import type { PaletteIndexSliceVm } from "./palette-index.d.ts";
import type { PaneChromeSliceVm } from "./pane-chrome.d.ts";
import type { SidebarBotsSliceVm } from "./sidebar-bots.d.ts";
import type { SidebarInboxSliceVm } from "./sidebar-inbox.d.ts";
import type { SidebarSpacesSliceVm } from "./sidebar-spaces.d.ts";
import type { TabBarSliceVm } from "./tab-bar.d.ts";
import type { WindowChromeSliceVm } from "./window-chrome.d.ts";

export type * from "./files.d.ts";
export type * from "./palette-index.d.ts";
export type * from "./pane-chrome.d.ts";
export type * from "./sidebar-bots.d.ts";
export type * from "./sidebar-inbox.d.ts";
export type * from "./sidebar-spaces.d.ts";
export type * from "./tab-bar.d.ts";
export type * from "./window-chrome.d.ts";

export interface SigoProjectionModule {
  windowChrome(): Promise<Accessor<WindowChromeSliceVm>>;
  sidebarSpaces(): Promise<Accessor<SidebarSpacesSliceVm>>;
  sidebarBots(): Promise<Accessor<SidebarBotsSliceVm>>;
  sidebarInbox(): Promise<Accessor<SidebarInboxSliceVm>>;
  /** Reads the Bots of this computer now instead of after the pause between two tries. */
  retryBots(): void;
  retryInbox(): void;
  tabBar(): Promise<Accessor<TabBarSliceVm>>;
  paneChrome(paneId: string): Promise<Accessor<PaneChromeSliceVm>>;
  paletteIndex(): Promise<Accessor<PaletteIndexSliceVm>>;
  queryPalette(requestJson: string): string;
  filesRail(): Promise<Accessor<FilesRailSliceVm>>;
  filePeek(): Promise<Accessor<FilePeekSliceVm>>;
}
