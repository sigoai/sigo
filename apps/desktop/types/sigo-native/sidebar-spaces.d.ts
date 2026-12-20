/**
 * Sidebar Spaces and multi-computer projection slice types (`SigoProjection.sidebarSpaces()`).
 *
 * Ownership: `SIGO-1105` (Spaces sidebar section, worktree nesting, and computer filter).
 */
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
  readonly filter: string;
  readonly signedIn: boolean;
  readonly activeEnvironmentId: string;
  readonly activeSpaceId: string;
  readonly computers: readonly ComputerGroupSliceVm[];
}
