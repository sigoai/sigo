import {
  type FilesRailTab,
  SigoFiles,
  SigoSidebarChrome,
  type SidebarChromeSnapshot,
} from "sigo-native";

/** What a window shows before the person has chosen anything. */
export const DEFAULT_SIDEBAR_CHROME: SidebarChromeSnapshot = {
  sidebarCollapsed: false,
  filesRailOpen: false,
  computerFolds: [],
  machineFolds: [],
};

export interface ShellChromeActions {
  readonly toggleSidebar: () => void;
  /** `spaceId` is the Space to list when no pane names one. */
  readonly setFilesRailOpen: (open: boolean, spaceId: string) => void;
  readonly setFilesRailView: (view: FilesRailTab) => void;
}

/** Changes what the native controller keeps; the answer comes back in its snapshot. */
export const nativeShellChromeActions: ShellChromeActions = {
  toggleSidebar: () => SigoSidebarChrome.toggleSidebar(),
  setFilesRailOpen: (open, spaceId) => SigoFiles.setRailOpen(open, spaceId),
  setFilesRailView: (view) => SigoFiles.setRailTab(view),
};
