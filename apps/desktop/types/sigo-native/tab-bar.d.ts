/**
 * Active Space TabBar projection slice types (`SigoProjection.tabBar()`).
 *
 * Ownership: `SIGO-1107` (capsule TabBar, native Create menu, and top-bar indicators).
 */
export interface TabItemSliceVm {
  readonly id: string;
  readonly title: string;
  readonly explicitName: string | null;
  readonly paneCount: number;
  readonly active: boolean;
  readonly zoomed: boolean;
  readonly available: boolean;
  readonly programKey: string | null;
  readonly programName: string | null;
  readonly isAgent: boolean;
  readonly agentState: string | null;
}

export interface TabBarSliceVm {
  readonly environmentId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly activeTabId: string;
  readonly viewerPresence: string;
  readonly directoryFreshness: string;
  readonly tabs: readonly TabItemSliceVm[];
}
