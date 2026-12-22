import type { Accessor } from "../nsh/index.d.ts";

export interface WebTabVm {
  readonly tabId: string;
  readonly route: string;
  readonly title: string;
  readonly active: boolean;
}

export interface WebSurfaceSnapshot {
  readonly mounted: boolean;
  readonly ready: boolean;
  readonly presentation: { readonly kind: "workbench" | "page" | "peek" };
  readonly activeTabId: string;
  readonly activeRoute: string;
  readonly activeTitle: string;
  readonly mountedTabs: number;
  readonly openTabs: readonly WebTabVm[];
  readonly peekTabId: string;
  readonly peekRoute: string;
  readonly peekTitle: string;
  readonly theme: string;
  readonly resolvedTheme: string;
  readonly density: string;
  readonly reducedMotion: boolean;
  readonly devOrigin: string;
  readonly serviceOrigin: string;
  readonly accountId: string;
  readonly lastFocusTarget: string;
  readonly blockedBridgeCount: number;
  readonly blockedNavigationCount: number;
  readonly storeWipeCount: number;
  readonly lastWipedAccountId: string;
  readonly lastWipedStoreUuid: string;
  readonly revision: number;
}

export interface SigoWebSurfaceModule {
  snapshot(): Promise<Accessor<WebSurfaceSnapshot>>;
  openTab(tabId: string, route: string, title: string): Promise<WebSurfaceSnapshot>;
  selectTab(tabId: string): Promise<WebSurfaceSnapshot>;
  closeTab(tabId: string): Promise<WebSurfaceSnapshot>;
  hide(): Promise<WebSurfaceSnapshot>;
  openExplainerPeek(route: string, title: string): Promise<WebSurfaceSnapshot>;
  pinExplainerPeek(): Promise<WebSurfaceSnapshot>;
  closeExplainerPeek(): Promise<WebSurfaceSnapshot>;
  focusWeb(restoreCaret: boolean): Promise<WebSurfaceSnapshot>;
  focusPane(paneId: string): Promise<WebSurfaceSnapshot>;
  setAppearance(theme: string, density: string): Promise<WebSurfaceSnapshot>;
  requestPaletteSearch(query: string, limit: number): Promise<boolean>;
}
