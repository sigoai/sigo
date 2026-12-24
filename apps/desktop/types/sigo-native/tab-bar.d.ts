/** Tabs of the Space in front (`SigoProjection.tabBar()`, decision 0179). */

/** One tab: a page of panes, named and marked by the agent that leads it. */
export interface TabItemSliceVm {
  readonly id: string;
  readonly title: string;
  /** The name a person gave it, or null while it follows its program. */
  readonly explicitName: string | null;
  readonly active: boolean;
  /** False while its terminals cannot be reached. */
  readonly available: boolean;
  readonly programKey: string | null;
  readonly isAgent: boolean;
  /** The most urgent state of the agents in it, or null without one. */
  readonly agentState: string | null;
  /** An agent in it finished and nobody has looked yet. */
  readonly unread: boolean;
  /** Its terminals, the one its name and icon come from first; empty for a tab of files. */
  readonly terminalIds: readonly string[];
}

export interface TabBarSliceVm {
  readonly environmentId: string;
  /** The core of every terminal in `tabs`; terminal IDs repeat across cores. */
  readonly coreId: string;
  readonly spaceId: string;
  readonly spaceName: string;
  readonly tabs: readonly TabItemSliceVm[];
}
