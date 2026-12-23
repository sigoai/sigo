import type { Accessor } from "nsh";

export interface ComputerFoldVm {
  readonly environmentId: string;
  readonly open: boolean;
}

/** What the person chose for the frame around the panes; it outlives the app. */
export interface SidebarChromeSnapshot {
  readonly sidebarCollapsed: boolean;
  readonly filesRailOpen: boolean;
  /** Only the Computers the person opened or folded. */
  readonly computerFolds: readonly ComputerFoldVm[];
}

/** `SigoFiles.setRailOpen` changes `filesRailOpen`, because it also loads the rail. */
export interface SigoSidebarChromeModule {
  snapshot(): Promise<Accessor<SidebarChromeSnapshot>>;
  toggleSidebar(): void;
  setComputerOpen(environmentId: string, open: boolean): void;
  hideBot(botId: string): void;
  showHiddenBots(): void;
}
