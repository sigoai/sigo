import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";

import type { Accessor } from "../nsh/index.d.ts";

export interface WebTabVm {
  readonly tabId: string;
  readonly route: string;
  readonly title: string;
  readonly active: boolean;
  /** What the page last reported. The page owns the panel. */
  readonly rightPanel: WebRightPanel;
}

/** What a Web page has at its right edge, for the one command that shows and hides it. */
export interface WebRightPanel {
  readonly kind: "none" | "botHomeClosed" | "botHomeOpen";
}

export interface WebHostFailure {
  readonly kind: "originMissing" | "bundleMissing" | "unreachable" | "crashed";
}

/** What the one WebKit view per window that carries every Web surface is doing. */
export type WebHostPhase =
  | { readonly kind: "dormant" }
  | { readonly kind: "loading"; readonly slow: boolean }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly reason: WebHostFailure };

export interface WebSurfaceSnapshot {
  readonly host: WebHostPhase;
  readonly presentation: { readonly kind: "workbench" | "page" | "peek" };
  readonly activeTabId: string;
  readonly activeRoute: string;
  readonly activeTitle: string;
  readonly mountedTabs: number;
  readonly openTabs: readonly WebTabVm[];
  /** The panel of the page in front; `none` when no page is. */
  readonly rightPanel: WebRightPanel;
  readonly peekTabId: string;
  readonly peekRoute: string;
  readonly peekTitle: string;
  /**
   * The page in front is a dialog over the whole window (New Bot), so the stage keeps showing what
   * was open before: the page at `behindRoute`, or the terminals when that is empty.
   */
  readonly dialog: boolean;
  readonly behindRoute: string;
  readonly theme: string;
  readonly resolvedTheme: string;
  readonly density: string;
  /** Zoom of all Web content, from 50 to 200. */
  readonly pageZoomPercent: number;
  readonly reducedMotion: boolean;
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
  retryLoad(): void;
  /** Zooms the Web content a page or Peek shows. */
  zoomPage(action: DesktopPageZoom): void;
  /** Shows or hides the right panel of the page in front. Does nothing when it has none. */
  toggleRightPanel(): void;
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
