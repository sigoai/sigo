/**
 * Sidebar Spaces and multi-computer projection slice types (`SigoProjection.sidebarSpaces()`).
 *
 * Ownership: `SIGO-1105` (computers, their Spaces and terminals in the sidebar, Decision 0168).
 */
/** One agent or terminal of a Space, in layout order. */
export interface SidebarTerminalSliceVm {
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  /** The name a person gave it: of its pane, or of the tab it is alone in; null without one. */
  readonly givenName: string | null;
  readonly programKey: string;
  readonly isAgent: boolean;
  /** A shell at its prompt, or a program that ended: in the title menu, not in the sidebar. */
  readonly resting: boolean;
}

export interface SidebarSpaceSliceVm {
  readonly environmentId: string;
  readonly spaceId: string;
  readonly displayName: string;
  readonly nested: boolean;
  readonly parentSpaceId: string | null;
  readonly branch: string | null;
  readonly isDefaultBranch: boolean;
  readonly behind: number | null;
  readonly linked: boolean;
  readonly highestAgentState: string | null;
  readonly tabCount: number;
  readonly active: boolean;
  readonly folder: string;
  readonly checkoutPath: string | null;
  readonly terminals: readonly SidebarTerminalSliceVm[];
}

export interface RemoteMachineGroupSliceVm {
  readonly environmentId: string;
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly why: string | null;
  readonly host: string | null;
  readonly online: boolean;
  readonly freshness: string;
  readonly terminalCount: number;
  /** When it entered its present state, in Unix milliseconds; null while it is connected. */
  readonly sinceMs: number | null;
}

export interface ComputerGroupSliceVm {
  readonly environmentId: string;
  readonly name: string;
  readonly isSelf: boolean;
  readonly status: string;
  readonly online: boolean;
  readonly serviceOnline: boolean;
  readonly lastSeenAtMs: number | null;
  readonly latencyMs: number | null;
  readonly statusMessage: string;
  readonly canCreate: boolean;
  readonly canRemove: boolean;
  readonly freshness: string;
  readonly spaces: readonly SidebarSpaceSliceVm[];
  readonly remoteMachines: readonly RemoteMachineGroupSliceVm[];
}

export interface SidebarSpacesSliceVm {
  readonly signedIn: boolean;
  readonly activeEnvironmentId: string;
  readonly activeSpaceId: string;
  readonly computers: readonly ComputerGroupSliceVm[];
}
