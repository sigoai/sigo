/**
 * Command palette index projection slice types (`SigoProjection.paletteIndex()`).
 *
 * Ownership: `SIGO-1109` (12-view Command palette and Actions overlay).
 */

import type { InboxTargetVm } from "./sidebar-inbox.d.ts";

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
  /** The core whose layout has it; Space IDs repeat across cores. */
  readonly coreId: string;
  /** The Remote machine it is on; null on the computer itself. */
  readonly machineName: string | null;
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
  readonly target: InboxTargetVm;
  readonly computerName: string;
  readonly computerOffline: boolean;
  readonly group: string;
  readonly state: string;
  readonly title: string;
  readonly agent: string;
  readonly spaceName: string;
}

export interface PaletteBotItemVm {
  readonly botId: string;
  readonly environmentId: string;
  readonly name: string;
  readonly status: string;
  readonly unread: boolean;
  readonly route: string;
  /** Latest message of its one conversation; empty before the first. */
  readonly lastMessagePreview: string;
}

export interface PaletteWorkspaceItemVm {
  readonly workspaceId: string;
  readonly name: string;
  readonly shared: boolean;
  readonly route: string;
}

export interface PaletteWebResultItemVm {
  readonly kind: string;
  readonly id: string;
  readonly title: string;
  readonly subtitle: string;
  readonly route: string;
  readonly workspaceId: string;
  readonly workspaceName: string;
  readonly unread: boolean;
}

export interface PaletteIndexSliceVm {
  readonly computers: readonly PaletteComputerItemVm[];
  readonly spaces: readonly PaletteSpaceItemVm[];
  readonly terminals: readonly PaletteTerminalItemVm[];
  readonly inbox: readonly PaletteInboxItemVm[];
  readonly bots: readonly PaletteBotItemVm[];
  readonly workspaces: readonly PaletteWorkspaceItemVm[];
  readonly webResults: readonly PaletteWebResultItemVm[];
}
