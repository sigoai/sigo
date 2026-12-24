/**
 * Sidebar Bots, Explainers entry, Workspaces summary, and Footer attention slice types
 * (read-only native projection, `SigoProjection.sidebarBots()`).
 *
 * Ownership: `SIGO-1106` (Bots section, Explainers entry, and auth-aware Footer).
 */
export interface SidebarBotItemSliceVm {
  readonly botId: string;
  readonly environmentId: string;
  readonly name: string;
  readonly avatarSeed: number;
  readonly avatarTone: number;
  readonly unread: boolean;
  readonly needsYouCount: number;
  readonly paused: boolean;
  readonly offlineQueueCount: number;
  readonly offlineComputerName: string | null;
  readonly quotaExhausted: boolean;
  readonly lastMessagePreview: string;
  readonly lastActivityLabel: string;
  readonly route: string;
}

export interface SidebarWorkspaceItemSliceVm {
  readonly workspaceId: string;
  readonly name: string;
  readonly shared: boolean;
  readonly route: string;
}

export interface SidebarBotsSliceVm {
  readonly signedIn: boolean;
  readonly activeBots: readonly SidebarBotItemSliceVm[];
  readonly pausedBots: readonly SidebarBotItemSliceVm[];
  /** Bots that the person hid and that still exist. */
  readonly hiddenBotIds: readonly string[];
  /** Web surface route that opens New Bot on this computer. */
  readonly newBotRoute: string;
  readonly hasWorkspacesEntry: boolean;
  readonly workspaces: readonly SidebarWorkspaceItemSliceVm[];
  readonly explainerEntryVisible: boolean;
  readonly explainerCount: number;
  readonly hasExplainerUnread: boolean;
  readonly footerAttentionDot: boolean;
}
