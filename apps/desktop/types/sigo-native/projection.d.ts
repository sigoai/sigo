import type { Accessor } from "nsh";

export interface WindowChromeSliceVm {
  readonly windowTitle: string;
  readonly activeEnvironmentId: string;
  readonly activeComputerName: string;
  readonly activeSpaceId: string;
  readonly activeSpaceName: string;
  readonly activeTabId: string;
  readonly activePaneId: string;
  readonly connectionState: string;
  readonly directoryFreshness: string;
  readonly viewerPresence: string;
  readonly reducedMotion: boolean;
  readonly signedIn: boolean;
  readonly computerFilter: string;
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

export interface InboxAgentRequestSliceVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly createdAt: number;
  readonly turn: number;
  readonly blockedAt: number;
}

export interface InboxPermissionOptionSliceVm {
  readonly key: string;
  readonly text: string;
}

export interface InboxPermissionPromptSliceVm {
  readonly question: string;
  readonly command: string | null;
  readonly options: readonly InboxPermissionOptionSliceVm[];
  readonly escape: string | null;
}

export interface ExplainerOperationApprovalSliceVm {
  readonly id: string;
  readonly version: number;
  readonly thumbnail: boolean;
  readonly workspaceName: string | null;
  readonly memberCount: number | null;
}

export interface OperationApprovalSliceVm {
  readonly id: string;
  readonly origin: string;
  readonly agent: string;
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly coreId: string;
  readonly terminalId: string;
  readonly action: string;
  readonly target: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly state: string;
  readonly decidedBy: string | null;
  readonly explainer: ExplainerOperationApprovalSliceVm | null;
}

export interface InboxGroupSliceVm {
  readonly label: string;
  readonly count: number;
  readonly collapsed: boolean;
}

export interface InboxEntrySliceVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly spaceName: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly group: string;
  readonly state: string;
  readonly title: string;
  readonly agent: string;
  readonly kind: string;
  readonly message: string | null;
  readonly progress: number | null;
  readonly cwd: string;
  readonly parentCoreId: string | null;
  readonly parentTerminalId: string | null;
  readonly depth: number;
  readonly unread: boolean;
  readonly muted: boolean;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly since: number;
  readonly turn: number;
  readonly request: InboxAgentRequestSliceVm | null;
  readonly permission: InboxPermissionPromptSliceVm | null;
}

export interface InboxFallbackSliceVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
}

export interface InboxHandoffSliceVm {
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly leftAt: number;
  readonly expiresAt: number;
}

export interface SidebarInboxSliceVm {
  readonly connected: boolean;
  readonly inboxCollapsed: boolean;
  readonly needsYouCount: number;
  readonly hasFallback: boolean;
  readonly fallback: readonly InboxFallbackSliceVm[];
  readonly groups: readonly InboxGroupSliceVm[];
  readonly entries: readonly InboxEntrySliceVm[];
  readonly approvals: readonly OperationApprovalSliceVm[];
  readonly handoff: InboxHandoffSliceVm | null;
}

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

export interface PaneChromeSliceVm {
  readonly paneId: string;
  readonly environmentId: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly title: string;
  readonly cwd: string | null;
  readonly progress: number | null;
  readonly programKey: string | null;
  readonly programName: string | null;
  readonly isAgent: boolean;
  readonly agentState: string | null;
  readonly chatAvailable: boolean;
  readonly controlState: string;
  readonly otherHolder: string;
  readonly viewerPresence: string;
  readonly viewers: readonly string[];
  readonly attentionMessage: string | null;
  readonly isRemoteMachine: boolean;
  readonly machineName: string | null;
  readonly filePath: string | null;
  readonly cols: number;
  readonly rows: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly solo: boolean;
  readonly exited: boolean;
  readonly exitCode: number | null;
  readonly fitLocked: boolean;
}

export interface PaletteComputerItemVm {
  readonly environmentId: string;
  readonly name: string;
  readonly isSelf: boolean;
  readonly status: string;
  readonly online: boolean;
  readonly lastSeenAtMs: number | null;
  readonly latencyMs: number | null;
}

export interface PaletteSpaceItemVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly spaceId: string;
  readonly displayName: string;
  readonly branch: string | null;
  readonly nested: boolean;
  readonly parentSpaceId: string | null;
  readonly folder: string;
}

export interface PaletteTerminalItemVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly coreId: string;
  readonly terminalId: string;
  readonly paneId: string | null;
  readonly spaceId: string | null;
  readonly spaceName: string | null;
  readonly title: string;
  readonly programKey: string | null;
  readonly programName: string | null;
  readonly isAgent: boolean;
  readonly agentState: string | null;
  readonly isRemoteMachine: boolean;
  readonly machineName: string | null;
}

export interface PaletteInboxItemVm {
  readonly environmentId: string;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly coreId: string;
  readonly terminalId: string;
  readonly group: string;
  readonly state: string;
  readonly title: string;
  readonly agent: string;
  readonly spaceName: string;
}

export interface PaletteIndexSliceVm {
  readonly computers: readonly PaletteComputerItemVm[];
  readonly spaces: readonly PaletteSpaceItemVm[];
  readonly terminals: readonly PaletteTerminalItemVm[];
  readonly inbox: readonly PaletteInboxItemVm[];
}

export interface SigoProjectionModule {
  windowChrome(): Accessor<WindowChromeSliceVm>;
  sidebarSpaces(): Accessor<SidebarSpacesSliceVm>;
  sidebarInbox(): Accessor<SidebarInboxSliceVm>;
  tabBar(): Accessor<TabBarSliceVm>;
  paneChrome(paneId: string): Accessor<PaneChromeSliceVm>;
  paletteIndex(): Accessor<PaletteIndexSliceVm>;
}
